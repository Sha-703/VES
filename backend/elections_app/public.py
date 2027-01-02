"""Pages publiques d'un vote, accessibles par lien : /e/<slug>/ (infos), /register/ (inscription), /login/ (connexion)."""
import logging
import secrets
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
from elections_app.codes import _hmac
from elections_app.codes import (
    generate_code, hash_code, hash_matches, lock_remaining_minutes, register_failed_login, reset_failed_logins,
)
from elections_app.models import AuditLog, Election, ElectionVoterEligibility, Voter
from elections_app.registration import (
    find_voter, get_value, is_disposable_email, login_keys, norm_email, registration_window_state, same_value, set_value, validate_value,
)
from elections_app.utils import election_window_is_open, email_is_configured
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


def _send_verification_email(voter_id, election_id, token):
    """Lien de confirmation d'inscription envoyé après une inscription par lien."""
    def send():
        try:
            from django.conf import settings
            from django.core.mail import send_mail
            from elections_app.utils import frontend_base_url
            voter = Voter.objects.get(id=voter_id)
            election = Election.objects.get(id=election_id)
            if not voter.email:
                return
            link = f"{frontend_base_url()}/#/e/{election.slug}/verify-email?token={token}"
            body = (
                f"Bonjour {voter.name or ''},\n\n"
                f"Vous avez demandé votre inscription au vote « {election.title} » ({election.institution.name}).\n"
                "Confirmez votre adresse email en ouvrant ce lien :\n"
                f"{link}\n\n"
                "Votre code d'accès personnel vous sera envoyé après cette confirmation.\n"
                "Si vous n'êtes pas à l'origine de cette inscription, ignorez ce message.\n"
            )
            send_mail(f"Confirmez votre inscription — {election.title}", body,
                      getattr(settings, 'DEFAULT_FROM_EMAIL', 'no-reply@ves'), [voter.email], fail_silently=True)
        except Exception:
            logger.warning('verification email failed', exc_info=True)

    threading.Thread(target=send, daemon=True).start()




def _submitted_emails(election, values):
    emails = set()
    for field in election.registration_fields:
        if field.get('type') == 'email' and values.get(field['key']):
            emails.add(norm_email(values[field['key']]))
    return {e for e in emails if e}


def _email_already_registered(election, values):
    """Un email ne peut servir qu'à une seule inscription par élection (mode libre)."""
    submitted = _submitted_emails(election, values)
    if not submitted:
        return False
    email_fields = [f['key'] for f in election.registration_fields if f.get('type') == 'email']
    rows = ElectionVoterEligibility.objects.filter(election=election).exclude(status='rejected').select_related('voter')
    for row in rows:
        voter = row.voter
        existing = {norm_email(voter.email)} if voter.email else set()
        for key in email_fields:
            val = get_value(voter, key)
            if val:
                existing.add(norm_email(val))
        if submitted & existing:
            return True
    return False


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
    for field in election.registration_fields:
        if field.get('type') == 'email' and values.get(field['key']) and is_disposable_email(values[field['key']]):
            return Response({'detail': "Les adresses email temporaires ou jetables ne sont pas acceptées. Utilisez une adresse permanente."}, status=status.HTTP_400_BAD_REQUEST)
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
    voter = Voter.objects.filter(institution=election.institution, election=election, identifier__iexact=key_value).order_by('-id').first()
    if voter is not None and not voter.eligible:
        return Response({'detail': "Cette inscription n'est pas possible. Contactez l'organisateur."}, status=status.HTTP_403_FORBIDDEN)
    code = generate_code()
    raw_device = str(request.data.get('device_id') or '').strip()
    device_hash = _hmac(f'device:{election.id}:{raw_device}')[:64] if 8 <= len(raw_device) <= 128 else ''
    device_signal = False
    try:
        with transaction.atomic():
            # Sérialise les inscriptions concurrentes d'une même élection (PostgreSQL)
            list(ElectionVoterEligibility.objects.filter(election=election).select_for_update())
            if _email_already_registered(election, values):
                return Response({'detail': 'Cette adresse email est déjà inscrite à ce vote. Une seule inscription par adresse email est autorisée.'}, status=status.HTTP_409_CONFLICT)
            if device_hash:
                same_device = ElectionVoterEligibility.objects.filter(
                    election=election, device_hash=device_hash
                ).exclude(status='rejected').count()
                if same_device:
                    device_signal = True
                    AuditLog.objects.create(
                        action='multi_registration_signal', actor='system',
                        detail={'election_id': election.id, 'same_device_count': same_device},
                    )
            if voter is None:
                voter = Voter(institution=election.institution, election=election, identifier=key_value)
            for field in election.registration_fields:
                if field['key'] != 'identifier' and values.get(field['key']) and not get_value(voter, field['key']):
                    set_value(voter, field['key'], values[field['key']])
            voter.save()
            if ElectionVoterEligibility.objects.filter(election=election, voter=voter).exists():
                return Response({'detail': 'Vous êtes déjà inscrit(e) à ce vote. Utilisez votre code d’accès pour voter.'}, status=status.HTTP_409_CONFLICT)
            approved = election.registration_auto_approve
            # Si un SMTP est configuré et que l'électeur a fourni une adresse email,
            # l'inscription est d'abord confirmée par un lien envoyé à cette adresse.
            verify_by_email = email_is_configured() and bool(voter.email)
            token = secrets.token_urlsafe(32) if verify_by_email else ''
            eligibility = ElectionVoterEligibility.objects.create(
                election=election, voter=voter, source='link', registered_at=timezone.now(),
                status='pending' if (verify_by_email or device_signal or not approved) else 'approved',
                access_code_hash=hash_code(voter.id, code),
                email_verified=not verify_by_email,
                email_verification_token=token,
                device_hash=device_hash,
                device_signal=device_signal,
            )
    except IntegrityError:
        return Response({'detail': 'Vous êtes déjà inscrit(e) à ce vote.'}, status=status.HTTP_409_CONFLICT)

    if verify_by_email:
        _send_verification_email(voter.id, election.id, token)
        return Response({
            'status': 'email_verification_required',
            'message': 'Un email de confirmation a été envoyé à votre adresse. Votre code d’accès vous sera envoyé après validation.',
        }, status=status.HTTP_201_CREATED)

    final_status = 'pending' if (device_signal or not approved) else 'approved'
    if voter.email and final_status == 'approved':
        _send_registration_email(voter.id, election.id, code)
    message = ("Inscription enregistrée : un autre compte a déjà été créé depuis cet appareil pour ce vote, "
               "elle est en attente de vérification par l'organisateur." if device_signal else
               ('Inscription confirmée.' if approved else "Inscription reçue : elle doit être validée par l'organisateur."))
    if not device_signal:
        message += ' Notez votre code d’accès personnel : il ne sera plus affiché.'
    return Response({
        'status': final_status,
        'access_code': None if device_signal else code,
        'message': message,
    }, status=status.HTTP_201_CREATED)


GENERIC_LOGIN_ERROR = {'detail': "Informations ou code d'accès incorrects."}


@api_view(['GET', 'POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([RegisterRateThrottle])
def public_verify_registration(request, slug):
    """Confirme l'adresse email d'une inscription par lien et envoie le code d'accès."""
    election = get_object_or_404(Election, slug=slug)
    token = str((request.query_params.get('token') or request.data.get('token') or '')).strip()
    if not token:
        return Response({'detail': 'Lien de confirmation invalide.'}, status=status.HTTP_400_BAD_REQUEST)
    eligibility = (ElectionVoterEligibility.objects.select_related('voter')
                   .filter(election=election, email_verification_token=token).first())
    if eligibility is None or not secrets.compare_digest(eligibility.email_verification_token, token):
        return Response({'detail': 'Lien de confirmation invalide ou déjà utilisé.'}, status=status.HTTP_400_BAD_REQUEST)

    with transaction.atomic():
        eligibility.email_verification_token = ''
        eligibility.email_verified = True
        code = generate_code()
        eligibility.access_code_hash = hash_code(eligibility.voter_id, code)
        if election.registration_auto_approve and not eligibility.device_signal and eligibility.status == 'pending':
            eligibility.status = 'approved'
        eligibility.save(update_fields=['email_verification_token', 'email_verified', 'access_code_hash', 'status'])

    if eligibility.status == 'approved':
        _send_registration_email(eligibility.voter_id, election.id, code)
    return Response({
        'status': eligibility.status,
        'message': ("Adresse email confirmée. Votre code d'accès vient de vous être envoyé par email."
                    if eligibility.status == 'approved' else
                    "Adresse email confirmée. Votre inscription attend maintenant la validation de l'organisateur."),
    }, status=status.HTTP_200_OK)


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
        if eligibility is not None and eligibility.email_verification_token:
            return Response({'detail': "Confirmez votre adresse email via le lien reçu par email avant de voter."}, status=status.HTTP_403_FORBIDDEN)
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
