"""API du poste de vote assisté : connexion par clé, recherche, pointage, vote sur borne."""
import logging
import uuid
from datetime import timedelta

from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import status
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from elections_app.auth import IsStation, LoginRateThrottle, get_field_account, issue_token
from elections_app.codes import hash_field_key
from elections_app.institution.serializers import CandidateSerializer
from elections_app.models import AuditLog, Ballot, FieldAccount, StationCheckin, Vote
from elections_app.offline import decrypt_ballot, ensure_station_keys
from elections_app.registration import roll_voters
from elections_app.rounds import active_candidates, round_window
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
            'id': election.id, 'title': election.title, 'institution': election.institution.name, 'round': election.current_round,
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
    candidates = CandidateSerializer(active_candidates(election).order_by('number', 'id'), many=True, context={'request': request}).data
    return Response({
        **station_summary(account),
        'candidates': [{'id': c['id'], 'number': c['number'], 'name': c['name'], 'position': c['position'], 'photo': c['photo']} for c in candidates],
        'waiting': StationCheckin.objects.filter(station=account, status='waiting', round=election.current_round).count(),
        'votes': Vote.objects.filter(station=account, round=election.current_round).count(),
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
    voted = set(Vote.objects.filter(election=election, voter_id__in=ids, round=election.current_round).values_list('voter_id', flat=True))
    waiting = {c.voter_id: c for c in StationCheckin.objects.filter(election=election, voter_id__in=ids, status='waiting', round=election.current_round)}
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
    if Vote.objects.filter(election=election, voter=voter, round=election.current_round).exists():
        return Response({'detail': 'Cet électeur a déjà voté à ce tour.'}, status=status.HTTP_409_CONFLICT)
    existing = StationCheckin.objects.filter(election=election, voter=voter, status='waiting', round=election.current_round).first()
    if existing and existing.station_id != account.id:
        return Response({'detail': f"Cet électeur est déjà pointé au poste « {existing.station.name} »."}, status=status.HTTP_409_CONFLICT)
    if existing is None:
        existing = StationCheckin.objects.create(election=election, station=account, voter=voter, round=election.current_round, assisted=bool(request.data.get('assisted')))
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
    checkin = get_object_or_404(StationCheckin.objects.select_related('voter'), id=request.data.get('checkin_id'), station=account, status='waiting', round=election.current_round)
    if not election_window_is_open(election):
        return Response({'detail': 'Le vote est fermé.'}, status=status.HTTP_400_BAD_REQUEST)
    if not voter_can_vote(election, checkin.voter):
        return Response({'detail': "Cet électeur n'est pas autorisé à voter."}, status=status.HTTP_403_FORBIDDEN)
    candidate_id = request.data.get('candidate_id')
    candidate = None
    if candidate_id not in (None, '', 'null'):
        candidate = active_candidates(election).filter(id=candidate_id).first() if str(candidate_id).isdigit() else None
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


# ----------------------------------------------------------------------------------------------- mode hors ligne
MAX_OFFLINE_ROLL = 20000
SYNC_BATCH = 500
WINDOW_TOLERANCE = timedelta(minutes=10)  # l'horloge d'un appareil hors ligne n'est pas parfaite


@api_view(['GET'])
@permission_classes([IsStation])
def station_bundle(request):
    """Données à télécharger AVANT de passer hors ligne : liste électorale, candidats, clé publique de chiffrement."""
    account = get_field_account(request, 'station')
    election = account.election
    roll = roll_voters(election)
    if roll.count() > MAX_OFFLINE_ROLL:
        return Response({'detail': f"La liste électorale dépasse {MAX_OFFLINE_ROLL} électeurs : le mode hors ligne n'est pas disponible."}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
    voted = set(Vote.objects.filter(election=election, round=election.current_round).values_list('voter_id', flat=True))
    candidates = CandidateSerializer(active_candidates(election).order_by('number', 'id'), many=True, context={'request': request}).data
    return Response({
        **station_summary(account),
        'round': election.current_round,
        'generated_at': timezone.now(),
        'public_key': ensure_station_keys(election),
        'candidates': [{'id': c['id'], 'number': c['number'], 'name': c['name'], 'position': c['position'], 'photo': c['photo']} for c in candidates],
        'roll': [{'id': v.id, 'identifier': v.identifier, 'name': v.name, 'voted': v.id in voted} for v in roll.order_by('name', 'identifier')],
    })


def _parse_uid(value):
    try:
        return uuid.UUID(str(value))
    except (ValueError, AttributeError, TypeError):
        return None


@api_view(['POST'])
@permission_classes([IsStation])
def station_sync(request):
    """Reçoit les pointages et les bulletins chiffrés enregistrés hors ligne (idempotent, par lots de 500).

    Garde-fous : un pointage n'est accepté que pour un électeur de la liste qui n'a pas déjà voté ; et le nombre de bulletins
    acceptés pour ce poste ne peut jamais dépasser le nombre de pointages hors ligne acceptés (impossible de « bourrer » l'urne).
    """
    account = get_field_account(request, 'station')
    election = account.election
    checkins = request.data.get('checkins') or []
    ballots = request.data.get('ballots') or []
    if not isinstance(checkins, list) or not isinstance(ballots, list) or len(checkins) > SYNC_BATCH or len(ballots) > SYNC_BATCH:
        return Response({'detail': f'Envoyez au plus {SYNC_BATCH} éléments par lot.'}, status=status.HTTP_400_BAD_REQUEST)

    now = timezone.now()
    current = election.current_round or 1

    def item_round(item):
        """Tour de l'élément (par défaut le tour en cours) ; None si invalide."""
        try:
            r = int(item.get('round') or current)
        except (TypeError, ValueError):
            return None
        return r if 1 <= r <= current else None

    def in_window(moment, r):
        start, end = round_window(election, r)
        lower = (start - WINDOW_TOLERANCE) if start else None
        upper = min(((end or now) + WINDOW_TOLERANCE), now + WINDOW_TOLERANCE)
        return moment is not None and (lower is None or moment >= lower) and moment <= upper

    out = {'checkins': {'accepted': [], 'rejected': []}, 'ballots': {'accepted': [], 'rejected': []}}

    for item in checkins:
        uid = _parse_uid(item.get('uid') if isinstance(item, dict) else None)
        if uid is None:
            out['checkins']['rejected'].append({'uid': None, 'reason': 'invalide'})
            continue
        if StationCheckin.objects.filter(uid=uid).exists():
            out['checkins']['accepted'].append(str(uid))  # déjà reçu (renvoi après coupure) : on confirme
            continue
        r = item_round(item)
        at = parse_datetime(str(item.get('at') or ''))
        voter = roll_voters(election).filter(id=item.get('voter_id')).first() if str(item.get('voter_id', '')).isdigit() else None
        if r is None or not in_window(at, r):
            reason = 'hors_periode'
        elif voter is None or not voter_can_vote(election, voter):
            reason = 'hors_liste'
        elif Vote.objects.filter(election=election, voter=voter, round=r).exists():
            reason = 'deja_vote'
        else:
            reason = None
        if reason:
            out['checkins']['rejected'].append({'uid': str(uid), 'voter_id': item.get('voter_id'), 'reason': reason})
            continue
        try:
            with transaction.atomic():
                Vote.objects.create(election=election, voter=voter, timestamp=at, channel='offline', station=account, round=r)
                StationCheckin.objects.create(election=election, station=account, voter=voter, status='voted', assisted=bool(item.get('assisted')), created_at=at, uid=uid, round=r)
                AuditLog.objects.create(action='vote_cast', actor=voter.identifier, detail={'election_id': election.id, 'round': r, 'station': account.name, 'offline': True})
            out['checkins']['accepted'].append(str(uid))
        except IntegrityError:
            out['checkins']['rejected'].append({'uid': str(uid), 'voter_id': item.get('voter_id'), 'reason': 'deja_vote'})

    by_round = dict(account.offline_ballots_by_round or {})
    for item in ballots:
        uid = _parse_uid(item.get('uid') if isinstance(item, dict) else None)
        r = item_round(item) if isinstance(item, dict) else None
        if uid is None or r is None:
            out['ballots']['rejected'].append({'uid': None, 'reason': 'invalide'})
            continue
        if Ballot.objects.filter(client_uid=uid).exists():
            out['ballots']['accepted'].append(str(uid))
            continue
        # bulletins acceptés pour CE tour <= pointages hors ligne acceptés pour CE tour (anti-bourrage)
        allowance = Vote.objects.filter(station=account, channel='offline', round=r).count() - int(by_round.get(str(r), 0))
        if allowance <= 0:
            out['ballots']['rejected'].append({'uid': str(uid), 'reason': 'excedent'})
            continue
        try:
            content = decrypt_ballot(election, item.get('ct'))
            candidate_id = content.get('c')
            candidate = active_candidates(election, r).filter(id=candidate_id).first() if candidate_id is not None else None
            if candidate_id is not None and candidate is None:
                raise ValueError('candidat inconnu')
        except ValueError:
            out['ballots']['rejected'].append({'uid': str(uid), 'reason': 'illisible'})
            continue
        hour = parse_datetime(str(item.get('hour') or '')) or now
        try:
            Ballot.objects.create(election=election, candidate=candidate, cast_hour=hour.replace(minute=0, second=0, microsecond=0), client_uid=uid, round=r)
        except IntegrityError:
            out['ballots']['accepted'].append(str(uid))
            continue
        by_round[str(r)] = int(by_round.get(str(r), 0)) + 1
        account.offline_ballots_accepted += 1
        out['ballots']['accepted'].append(str(uid))
    account.offline_ballots_by_round = by_round
    account.save(update_fields=['offline_ballots_accepted', 'offline_ballots_by_round'])
    account.last_seen = now
    account.save(update_fields=['last_seen'])
    AuditLog.objects.create(action='station_sync', actor=account.name, detail={
        'election_id': election.id, 'station': account.name,
        'checkins_accepted': len(out['checkins']['accepted']), 'checkins_rejected': len(out['checkins']['rejected']),
        'ballots_accepted': len(out['ballots']['accepted']), 'ballots_rejected': len(out['ballots']['rejected'])})
    # écart entre pointages et bulletins acceptés pour ce poste (devrait être 0 une fois tout synchronisé)
    out['discrepancy'] = Vote.objects.filter(station=account, channel='offline').count() - account.offline_ballots_accepted
    return Response(out)
