"""Pages publiques d'un vote, accessibles par lien : /e/<slug>/ (infos), /register/ (inscription), /login/ (connexion)."""
import logging
import threading

from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle

from elections_app.auth import issue_token
from elections_app.codes import (
    generate_code, hash_code, hash_matches, lock_remaining_minutes, register_failed_login, reset_failed_logins,
)
from elections_app.models import Election, ElectionVoterEligibility, Voter
from elections_app.registration import (
    find_voter, get_value, login_keys, registration_window_state, same_value, set_value, validate_value,
)
from elections_app.utils import election_window_is_open
from elections_app.voter.views import _voter_account

logger = logging.getLogger(__name__)


class RegisterRateThrottle(AnonRateThrottle):
    """Limite large (un campus entier peut partager la même adresse IP)."""
    scope = 'register'


def _public_fields(election):
    return [{k: v for k, v in f.items()} for f in election.registration_fields]


def _needs_code(election):
    return election.registration_mode == 'open' or election.institution.require_voter_code


@api_view(['GET'])
@authentication_classes([])
@permission_classes([AllowAny])
def public_election(request, slug):
    election = get_object_or_404(Election, slug=slug)
    state, message = registration_window_state(election)
    return Response({
        'title': election.title,
        'description': election.description,
        'institution': election.institution.name,
        'institution_id': election.institution_id,
        'election_id': election.id,
        'registration_mode': election.registration_mode,
        'registration_state': state,
        'registration_message': message,
        'registration_info': election.registration_info,
        'registration_end': election.registration_end,
        'fields': _public_fields(election),
        'login_fields': login_keys(election),
        'needs_access_code': _needs_code(election),
        'voting_open': election_window_is_open(election),
        'start': election.start,
        'end': election.end,
    })


def _send_registration_email(voter_id, election_id, code):
    def send():
        try:
            from django.conf import settings
            from django.core.mail import send_mail
            from elections_app.utils import frontend_base_url
            voter = Voter.objects.get(id=voter_id)
            election = Election.objects.get(id=election_id)
            if not voter.email:
                return
            body = (
                f"Bonjour {voter.name or ''},\n\nVotre inscription au vote « {election.title} » ({election.institution.name}) est enregistrée.\n"
                f"Votre code d'accès personnel : {code}\n"
                f"Pour voter : {frontend_base_url()}/#/e/{election.slug}/login\n\n"
                "Gardez ce code secret : il est nécessaire pour voter.\n"
            )
            send_mail(f"Votre inscription — {election.title}", body, getattr(settings, 'DEFAULT_FROM_EMAIL', 'no-reply@ves'),
                      [voter.email], fail_silently=True)
        except Exception:
            logger.warning('registration email failed', exc_info=True)

    threading.Thread(target=send, daemon=True).start()


NOT_ON_LIST = {'detail': "Vos informations ne correspondent pas à la liste électorale de ce vote. Vérifiez-les ou contactez l'organisateur."}


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([RegisterRateThrottle])
def public_register(request, slug):
    election = get_object_or_404(Election, slug=slug)
    state, message = registration_window_state(election)
    if state != 'open':
        return Response({'detail': message, 'registration_state': state}, status=status.HTTP_409_CONFLICT)

    data = request.data.get('fields') or {}
    values = {}
    for field in election.registration_fields:
        value, error = validate_value(field, data.get(field['key']))
        if error:
            return Response({'detail': error, 'field': field['key']}, status=status.HTTP_400_BAD_REQUEST)
        if field.get('required') and not value:
            return Response({'detail': f"« {field['label']} » est obligatoire.", 'field': field['key']}, status=status.HTTP_400_BAD_REQUEST)
        values[field['key']] = value
    key_value = values['identifier']

    # ---------------------------------------------------------------- mode hybride : on complète la liste importée
    if election.registration_mode == 'hybrid':
        voter = find_voter(election, key_value)
        if voter is None:
            return Response(NOT_ON_LIST, status=status.HTTP_404_NOT_FOUND)
        for field in election.registration_fields:
            if field.get('login') and field['key'] != 'identifier':
                stored = get_value(voter, field['key'])
                if stored and not same_value(field['key'], field['type'], values[field['key']], stored):
                    return Response(NOT_ON_LIST, status=status.HTTP_404_NOT_FOUND)
        for field in election.registration_fields:
            if field['key'] != 'identifier' and values.get(field['key']) and not get_value(voter, field['key']):
                set_value(voter, field['key'], values[field['key']])
        voter.save()
        return Response({'status': 'approved', 'message': 'Vos informations ont bien été enregistrées. Vous pourrez voter à l’ouverture du vote.'})

    # ---------------------------------------------------------------- mode libre : on crée l'inscription
    voter = Voter.objects.filter(institution=election.institution, identifier__iexact=key_value).order_by('-id').first()
    if voter is not None and not voter.eligible:
        return Response({'detail': "Cette inscription n'est pas possible. Contactez l'organisateur."}, status=status.HTTP_403_FORBIDDEN)
    code = generate_code()
    try:
        with transaction.atomic():
            if voter is None:
                voter = Voter(institution=election.institution, election=election, identifier=key_value)
            for field in election.registration_fields:
                if field['key'] != 'identifier' and values.get(field['key']) and not get_value(voter, field['key']):
                    set_value(voter, field['key'], values[field['key']])
            voter.save()
            if ElectionVoterEligibility.objects.filter(election=election, voter=voter).exists():
                return Response({'detail': 'Vous êtes déjà inscrit(e) à ce vote. Utilisez votre code d’accès pour voter.'}, status=status.HTTP_409_CONFLICT)
            approved = election.registration_auto_approve
            ElectionVoterEligibility.objects.create(
                election=election, voter=voter, source='link', registered_at=timezone.now(),
                status='approved' if approved else 'pending', access_code_hash=hash_code(voter.id, code),
            )
    except IntegrityError:
        return Response({'detail': 'Vous êtes déjà inscrit(e) à ce vote.'}, status=status.HTTP_409_CONFLICT)

    if voter.email:
        _send_registration_email(voter.id, election.id, code)
    return Response({
        'status': 'approved' if approved else 'pending',
        'access_code': code,
        'message': ('Inscription confirmée.' if approved else "Inscription reçue : elle doit être validée par l'organisateur.")
                   + ' Notez votre code d’accès personnel : il ne sera plus affiché.',
    }, status=status.HTTP_201_CREATED)


GENERIC_LOGIN_ERROR = {'detail': "Informations ou code d'accès incorrects."}


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
def public_login(request, slug):
    election = get_object_or_404(Election, slug=slug)
    values = request.data.get('fields') or {}
    code = request.data.get('access_code')
    key_value = str(values.get('identifier') or '').strip()
    if not key_value:
        return Response({'detail': "Renseignez votre identifiant."}, status=status.HTTP_400_BAD_REQUEST)

    eligibility = None
    if election.registration_mode == 'open':
        eligibility = (ElectionVoterEligibility.objects.select_related('voter')
                       .filter(election=election, voter__institution=election.institution, voter__identifier__iexact=key_value).first())
        if eligibility is not None and eligibility.status == 'pending':
            return Response({'detail': "Votre inscription est en attente de validation par l'organisateur."}, status=status.HTTP_403_FORBIDDEN)
        if eligibility is not None and eligibility.status == 'rejected':
            return Response({'detail': "Votre inscription n'a pas été acceptée."}, status=status.HTTP_403_FORBIDDEN)
        voter = eligibility.voter if eligibility and eligibility.voter.eligible else None
    else:
        voter = find_voter(election, key_value)
    if voter is None:
        return Response(GENERIC_LOGIN_ERROR, status=status.HTTP_401_UNAUTHORIZED)

    wait = lock_remaining_minutes(voter)
    if wait:
        return Response({'detail': f'Trop de tentatives. Réessayez dans {wait} minute(s).'}, status=status.HTTP_429_TOO_MANY_REQUESTS)

    # Autres champs de connexion choisis par l'organisateur (nom, téléphone…) : ils doivent correspondre
    for field in election.registration_fields:
        if field.get('login') and field['key'] != 'identifier':
            stored = get_value(voter, field['key'])
            given = values.get(field['key'])
            if not stored or not given or not same_value(field['key'], field['type'], given, stored):
                register_failed_login(voter)
                return Response(GENERIC_LOGIN_ERROR, status=status.HTTP_401_UNAUTHORIZED)

    # Code d'accès : propre à l'élection (inscription libre) ou à l'électeur (code d'institution)
    if _needs_code(election):
        if not code:
            return Response({'detail': "Le code d'accès est requis.", 'access_code_required': True}, status=status.HTTP_400_BAD_REQUEST)
        stored_hash = eligibility.access_code_hash if election.registration_mode == 'open' else voter.access_code_hash
        if not hash_matches(stored_hash, voter.id, code):
            register_failed_login(voter)
            return Response(GENERIC_LOGIN_ERROR, status=status.HTTP_401_UNAUTHORIZED)

    reset_failed_logins(voter)
    token = issue_token(_voter_account(voter))
    return Response({
        'token': token.key, 'voter_id': voter.id, 'identifier': voter.identifier, 'name': voter.name,
        'election_id': election.id, 'institution_id': election.institution_id,
    })
