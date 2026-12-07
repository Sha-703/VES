import logging
import secrets
import uuid

from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from elections_app.auth import IsVoter, get_voter, issue_token
from elections_app.codes import (
    code_matches, lock_remaining_minutes, parse_receipt_reference, receipt_reference,
    register_failed_login, reset_failed_logins, _hmac,
)
from elections_app.models import (
    AuditLog, Ballot, Candidate, Election, ElectionVoterEligibility, Institution, Vote, Voter,
)
from elections_app.utils import (
    auto_close_election, election_window_is_open, send_verification_email_async, send_vote_confirmation_async,
)
from elections_app.voter.serializers import VoterLoginSerializer

logger = logging.getLogger(__name__)


@api_view(['POST'])
@permission_classes([AllowAny])
def verify_voter_email(request):
    """Vérifie le token de vérification email pour un électeur."""
    voter_id = request.data.get('voter_id')
    token = request.data.get('token')
    if not voter_id or not token:
        return Response({'detail': 'Missing voter_id or token.'}, status=status.HTTP_400_BAD_REQUEST)
    try:
        voter = Voter.objects.get(id=voter_id)
    except (Voter.DoesNotExist, ValueError):
        return Response({'detail': 'Voter not found.'}, status=status.HTTP_404_NOT_FOUND)
    # Comparaison à temps constant du jeton de vérification
    if not voter.email_verification_token or not secrets.compare_digest(voter.email_verification_token, str(token)):
        return Response({'detail': 'Invalid verification token.'}, status=status.HTTP_400_BAD_REQUEST)
    voter.email_verified = True
    voter.email_verification_token = None
    voter.save(update_fields=["email_verified", "email_verification_token"])
    return Response({'detail': 'Email vérifié avec succès.'}, status=status.HTTP_200_OK)


def _voter_account(voter):
    """Retourne (en le créant au besoin) le compte technique lié à l'électeur."""
    if voter.user_id:
        return voter.user
    user = User(username=f"voter-{uuid.uuid4().hex[:24]}")
    user.set_unusable_password()
    user.save()
    voter.user = user
    voter.save(update_fields=['user'])
    return user


@api_view(['POST'])
@permission_classes([AllowAny])
def voter_login(request):
    """Connexion d'un électeur via identifiant + institution. Retourne un token d'API."""
    serializer = VoterLoginSerializer(data=request.data)
    if not serializer.is_valid():
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    identifier = serializer.validated_data['identifier']
    institution_id = serializer.validated_data.get('institution_id')
    google_token = serializer.validated_data.get('google_token')
    email = serializer.validated_data.get('email')
    access_code = serializer.validated_data.get('access_code')

    if not institution_id:
        return Response({'detail': 'Missing institution_id.'}, status=status.HTTP_400_BAD_REQUEST)

    institution = Institution.objects.filter(id=institution_id).first() if str(institution_id).isdigit() else None
    code_mode = bool(institution and institution.require_voter_code)

    voters_qs = Voter.objects.filter(institution_id=institution_id, identifier=identifier).order_by('-id')
    voter = voters_qs.first()
    if voter is None:
        if code_mode:
            # Même réponse qu'un mauvais code : on ne révèle pas si le matricule existe
            return Response({'detail': "Matricule ou code d'accès incorrect."}, status=status.HTTP_401_UNAUTHORIZED)
        return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)

    # Un inscrit par lien avec un code propre à son vote doit passer par le lien de ce vote (sinon le code serait contourné)
    if voter.election_eligibilities.exclude(access_code_hash='').exists():
        return Response({'detail': "Pour voter, utilisez le lien de connexion qui vous a été communiqué pour ce vote."}, status=status.HTTP_403_FORBIDDEN)

    # Code d'accès individuel (si l'établissement l'exige) : verrouillage après plusieurs échecs
    if code_mode:
        wait = lock_remaining_minutes(voter)
        if wait:
            return Response({'detail': f'Trop de tentatives. Réessayez dans {wait} minute(s).'}, status=status.HTTP_429_TOO_MANY_REQUESTS)
        if not access_code:
            return Response({'detail': "Le code d'accès fourni par votre établissement est requis.", 'access_code_required': True}, status=status.HTTP_400_BAD_REQUEST)
        if not code_matches(voter, access_code):
            register_failed_login(voter)
            return Response({'detail': "Matricule ou code d'accès incorrect."}, status=status.HTTP_401_UNAUTHORIZED)
        reset_failed_logins(voter)

    if not voter.eligible:
        return Response({'detail': 'Voter not eligible.'}, status=status.HTTP_403_FORBIDDEN)

    # Si un token Google est fourni, vérifier l'email avec google-auth
    if google_token:
        try:
            from google.auth.transport import requests as google_requests
            from google.oauth2 import id_token
            idinfo = id_token.verify_oauth2_token(google_token, google_requests.Request())
            google_email = idinfo.get('email')
            if not google_email or not email or google_email.lower() != email.lower():
                return Response({'detail': "L'email Google ne correspond pas à l'email fourni."}, status=status.HTTP_401_UNAUTHORIZED)
        except Exception:
            logger.warning('Google token verification failed for voter %s', voter.id, exc_info=True)
            return Response({'detail': 'Vérification Google impossible.'}, status=status.HTTP_401_UNAUTHORIZED)

    # Mémorise l'email déclaré (confirmation de vote, rappels)
    if email and voter.email != email:
        voter.email = email
        voter.save(update_fields=['email'])

    # Vérification de l'email : envoyer le mail en arrière-plan si nécessaire
    if email and (not voter.email_verified or voter.email_verification_token is None):
        token = secrets.token_urlsafe(32)
        voter.email_verification_token = token
        voter.save(update_fields=["email_verification_token"])
        send_verification_email_async(voter.id, email, token)

    api_token = issue_token(_voter_account(voter))

    return Response(
        {'voter_id': voter.id, 'identifier': voter.identifier, 'name': voter.name, 'token': api_token.key},
        status=status.HTTP_200_OK,
    )


class VoteViewSet(viewsets.ViewSet):
    """Vote : l'électeur est TOUJOURS déduit du token, jamais d'un paramètre de la requête."""
    permission_classes = [IsVoter]

    @action(detail=False, methods=['post'])
    def cast_vote(self, request):
        voter = get_voter(request)
        election_id = request.data.get('election_id')
        if not election_id:
            return Response({'detail': 'election_id is required.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            election = get_object_or_404(Election, id=int(election_id))
        except (TypeError, ValueError):
            return Response({'detail': 'Invalid election_id.'}, status=status.HTTP_400_BAD_REQUEST)

        # Cloture automatique si la date de fin est dépassée, puis contrôle de la fenêtre de vote
        auto_close_election(election)
        if not election_window_is_open(election):
            return Response({'detail': 'Voting window closed or not started.'}, status=status.HTTP_400_BAD_REQUEST)

        # Droit de vote : même institution, électeur éligible, et liste blanche si l'élection en a une
        if voter.institution_id != election.institution_id or not voter.eligible:
            return Response({'detail': 'Voter not allowed to vote in this election.'}, status=status.HTTP_403_FORBIDDEN)
        if (election.restrict_voters or election.registration_mode == 'open') and not ElectionVoterEligibility.objects.filter(election=election, voter=voter, status='approved').exists():
            return Response({'detail': 'Voter not allowed to vote in this election.'}, status=status.HTTP_403_FORBIDDEN)

        # Choix : candidat de CETTE élection, ou vote nul/blanc (candidate_id vide)
        candidate_id = request.data.get('candidate_id')
        if candidate_id is None or str(candidate_id).strip().lower() in ('', 'null', 'none'):
            candidate = None
        else:
            try:
                candidate = get_object_or_404(Candidate, id=int(candidate_id), election=election)
            except (TypeError, ValueError):
                return Response({'detail': 'Invalid candidate_id.'}, status=status.HTTP_400_BAD_REQUEST)

        now = timezone.now()
        try:
            with transaction.atomic():
                # 1) émargement : la contrainte d'unicité (election, voter) empêche tout double vote,
                #    même si deux requêtes arrivent en même temps.
                Vote.objects.create(election=election, voter=voter, timestamp=now)
                # 2) bulletin anonyme, sans lien avec l'électeur
                Ballot.objects.create(
                    election=election,
                    candidate=candidate,
                    cast_hour=now.replace(minute=0, second=0, microsecond=0),
                )
                # Journal d'audit : qui a voté (sans le choix), dans quelle élection
                AuditLog.objects.create(action='vote_cast', actor=voter.identifier, detail={'election_id': election.id})
        except IntegrityError:
            return Response({'detail': 'Voter already voted in this election.'}, status=status.HTTP_409_CONFLICT)
        except Exception:
            logger.exception('Error recording vote (election=%s, voter=%s)', election.id, voter.id)
            return Response({'detail': 'Error recording vote.'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        # Confirmation par email (participation seulement) si l'électeur a déclaré une adresse
        if voter.email:
            send_vote_confirmation_async(voter.id, election.id, now)

        return Response({'detail': 'Vote recorded.', 'reference': receipt_reference(election.id, voter.id, now)}, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'], url_path='has_voted', url_name='has_voted')
    def has_voted(self, request):
        """Indique si l'électeur connecté a déjà voté dans l'élection `election_id`."""
        voter = get_voter(request)
        election_id = request.query_params.get('election_id')
        if not election_id:
            return Response({'detail': 'Missing election_id.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            election = get_object_or_404(Election, id=int(election_id))
        except (TypeError, ValueError):
            return Response({'detail': 'Invalid election_id.'}, status=status.HTTP_400_BAD_REQUEST)
        voted = Vote.objects.filter(election=election, voter=voter).exists()
        return Response({'voted': voted}, status=status.HTTP_200_OK)

    @action(detail=False, methods=['get'])
    def receipt(self, request):
        """Attestation de participation de l'électeur connecté (jamais le choix exprimé)."""
        voter = get_voter(request)
        election_id = request.query_params.get('election_id')
        try:
            vote = Vote.objects.select_related('election__institution').get(election_id=int(election_id), voter=voter)
        except (TypeError, ValueError, Vote.DoesNotExist):
            return Response({'detail': "Aucun vote enregistré pour cette élection."}, status=status.HTTP_404_NOT_FOUND)
        return Response({
            'reference': receipt_reference(vote.election_id, voter.id, vote.timestamp),
            'election_title': vote.election.title,
            'institution': vote.election.institution.name,
            'voter_name': voter.name,
            'voter_identifier': voter.identifier,
            'voted_at': vote.timestamp,
        })


@api_view(['GET'])
@permission_classes([AllowAny])
def verify_receipt(request):
    """Vérifie l'authenticité d'une référence d'attestation (sans révéler l'identité ni le choix)."""
    parsed = parse_receipt_reference(request.query_params.get('ref', ''))
    if not parsed:
        return Response({'valid': False}, status=status.HTTP_200_OK)
    election_id, voter_id, tag = parsed
    vote = Vote.objects.select_related('election__institution').filter(election_id=election_id, voter_id=voter_id).first()
    if not vote:
        return Response({'valid': False}, status=status.HTTP_200_OK)
    expected = receipt_reference(election_id, voter_id, vote.timestamp).rsplit('-', 1)[1]
    if not secrets.compare_digest(expected, tag):
        return Response({'valid': False}, status=status.HTTP_200_OK)
    return Response({
        'valid': True,
        'election_title': vote.election.title,
        'institution': vote.election.institution.name,
        'voted_at': vote.timestamp,
    })
