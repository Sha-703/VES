"""API du poste de vote assisté : connexion par clé, recherche, pointage, vote sur borne."""
import logging

from django.contrib.auth.models import User
from django.db import IntegrityError
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from elections_app.auth import IsStation, LoginRateThrottle, get_field_account, issue_token
from elections_app.codes import hash_field_key
from elections_app.institution.serializers import CandidateSerializer
from elections_app.models import AuditLog, FieldAccount, StationCheckin, Vote
from elections_app.registration import roll_voters
from elections_app.utils import election_window_is_open
from elections_app.voting import record_vote, voter_can_vote

logger = logging.getLogger(__name__)


def account_user(account):
    """Compte technique portant le token du poste (créé à la première connexion)."""
    if account.user_id:
        return account.user
    user = User(username=f'field-{account.kind}-{account.id}-{timezone.now().timestamp():.0f}')
    user.set_unusable_password()
    user.save()
    account.user = user
    account.save(update_fields=['user'])
    return user


def station_summary(account):
    election = account.election
    return {
        'station': {'id': account.id, 'name': account.name},
        'election': {
            'id': election.id, 'title': election.title, 'institution': election.institution.name,
            'voting_open': election_window_is_open(election), 'start': election.start, 'end': election.end,
        },
    }


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([LoginRateThrottle])
def station_login(request):
    key = request.data.get('key')
    account = FieldAccount.objects.select_related('election__institution').filter(key_hash=hash_field_key(key), kind='station').first() if key else None
    if account is None or not account.active:
        return Response({'detail': 'Clé de poste invalide ou désactivée.'}, status=status.HTTP_401_UNAUTHORIZED)
    token = issue_token(account_user(account))
    account.last_seen = timezone.now()
    account.save(update_fields=['last_seen'])
    return Response({'token': token.key, **station_summary(account)})


def _touch(account):
    account.last_seen = timezone.now()
    account.save(update_fields=['last_seen'])


@api_view(['GET'])
@permission_classes([IsStation])
def station_me(request):
    account = get_field_account(request, 'station')
    _touch(account)
    election = account.election
    candidates = CandidateSerializer(election.candidates.order_by('number', 'id'), many=True, context={'request': request}).data
    return Response({
        **station_summary(account),
        'candidates': [{'id': c['id'], 'number': c['number'], 'name': c['name'], 'position': c['position'], 'photo': c['photo']} for c in candidates],
        'waiting': StationCheckin.objects.filter(station=account, status='waiting').count(),
        'votes': Vote.objects.filter(station=account).count(),
    })


@api_view(['GET'])
@permission_classes([IsStation])
def station_voters(request):
    account = get_field_account(request, 'station')
    election = account.election
    query = (request.query_params.get('q') or '').strip()
    if len(query) < 2:
        return Response({'results': []})
    voters = list(roll_voters(election).filter(Q(identifier__icontains=query) | Q(name__icontains=query)).order_by('name', 'identifier')[:20])
    ids = [v.id for v in voters]
    voted = set(Vote.objects.filter(election=election, voter_id__in=ids).values_list('voter_id', flat=True))
    waiting = {c.voter_id: c for c in StationCheckin.objects.filter(election=election, voter_id__in=ids, status='waiting')}
    return Response({'results': [{
        'id': v.id, 'identifier': v.identifier, 'name': v.name,
        'state': 'voted' if v.id in voted else ('waiting' if v.id in waiting else 'ok'),
        'checkin_id': waiting[v.id].id if v.id in waiting and waiting[v.id].station_id == account.id else None,
    } for v in voters]})


@api_view(['POST'])
@permission_classes([IsStation])
def station_checkin(request):
    account = get_field_account(request, 'station')
    election = account.election
    if not election_window_is_open(election):
        return Response({'detail': "Le vote n'est pas ouvert : pointage impossible."}, status=status.HTTP_400_BAD_REQUEST)
    voter = roll_voters(election).filter(id=request.data.get('voter_id')).first() if str(request.data.get('voter_id', '')).isdigit() else None
    if voter is None or not voter_can_vote(election, voter):
        return Response({'detail': "Cet électeur ne figure pas sur la liste électorale."}, status=status.HTTP_404_NOT_FOUND)
    if Vote.objects.filter(election=election, voter=voter).exists():
        return Response({'detail': 'Cet électeur a déjà voté.'}, status=status.HTTP_409_CONFLICT)
    existing = StationCheckin.objects.filter(election=election, voter=voter, status='waiting').first()
    if existing and existing.station_id != account.id:
        return Response({'detail': f"Cet électeur est déjà pointé au poste « {existing.station.name} »."}, status=status.HTTP_409_CONFLICT)
    if existing is None:
        existing = StationCheckin.objects.create(election=election, station=account, voter=voter, assisted=bool(request.data.get('assisted')))
        AuditLog.objects.create(action='station_checkin', actor=voter.identifier, detail={'election_id': election.id, 'station': account.name, 'assisted': existing.assisted})
    return Response({'checkin_id': existing.id, 'voter': {'id': voter.id, 'identifier': voter.identifier, 'name': voter.name}}, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@permission_classes([IsStation])
def station_cancel(request):
    account = get_field_account(request, 'station')
    checkin = get_object_or_404(StationCheckin, id=request.data.get('checkin_id'), station=account, status='waiting')
    checkin.status = 'cancelled'
    checkin.save(update_fields=['status'])
    return Response({'ok': True})


@api_view(['POST'])
@permission_classes([IsStation])
def station_cast(request):
    """Vote de l'électeur pointé, sur l'appareil du poste."""
    account = get_field_account(request, 'station')
    election = account.election
    checkin = get_object_or_404(StationCheckin.objects.select_related('voter'), id=request.data.get('checkin_id'), station=account, status='waiting')
    if not election_window_is_open(election):
        return Response({'detail': 'Le vote est fermé.'}, status=status.HTTP_400_BAD_REQUEST)
    if not voter_can_vote(election, checkin.voter):
        return Response({'detail': "Cet électeur n'est pas autorisé à voter."}, status=status.HTTP_403_FORBIDDEN)
    candidate_id = request.data.get('candidate_id')
    candidate = None
    if candidate_id not in (None, '', 'null'):
        candidate = election.candidates.filter(id=candidate_id).first() if str(candidate_id).isdigit() else None
        if candidate is None:
            return Response({'detail': 'Candidat invalide.'}, status=status.HTTP_400_BAD_REQUEST)
    try:
        record_vote(election, checkin.voter, candidate, channel='station', station=account)
    except IntegrityError:
        checkin.status = 'cancelled'
        checkin.save(update_fields=['status'])
        return Response({'detail': 'Cet électeur a déjà voté.'}, status=status.HTTP_409_CONFLICT)
    except Exception:
        logger.exception('station vote failed')
        return Response({'detail': "Erreur d'enregistrement du vote."}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
    checkin.status = 'voted'
    checkin.save(update_fields=['status'])
    return Response({'ok': True}, status=status.HTTP_201_CREATED)
