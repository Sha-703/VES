"""Postes de vote assistés (création, clés, feuilles d'émargement) : actions de ElectionViewSet."""
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from elections_app.codes import generate_field_key, hash_field_key
from elections_app.models import AuditLog, FieldAccount, StationCheckin, Vote
from elections_app.registration import roll_voters
from elections_app.reports import build_emargement
from elections_app.rounds import requested_round

MAX_STATIONS = 100


def _station_row(account):
    r = account.election.current_round or 1
    return {
        'id': account.id, 'name': account.name, 'active': account.active, 'last_seen': account.last_seen,
        'checkins': StationCheckin.objects.filter(station=account, round=r).exclude(status='cancelled').count(),
        'waiting': StationCheckin.objects.filter(station=account, status='waiting', round=r).count(),
        'votes': Vote.objects.filter(station=account, round=r).count(),
        'assisted': StationCheckin.objects.filter(station=account, status='voted', assisted=True, round=r).count(),
    }


def _new_key():
    # collision quasi impossible (50 bits), mais la colonne est unique : on réessaie par prudence
    while True:
        key = generate_field_key()
        if not FieldAccount.objects.filter(key_hash=hash_field_key(key)).exists():
            return key


class ElectionFieldMixin:
    """À mélanger à ElectionViewSet (utilise get_object et _require_owner)."""

    @action(detail=True, methods=['get', 'post'])
    def stations(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        if request.method == 'GET':
            accounts = FieldAccount.objects.filter(election=election, kind='station').order_by('id')
            return Response({'stations': [_station_row(a) for a in accounts]})
        name = str(request.data.get('name') or '').strip()[:100]
        if not name:
            return Response({'detail': 'Donnez un nom au poste (ex. « Bureau 1 — Hall A »).'}, status=status.HTTP_400_BAD_REQUEST)
        if FieldAccount.objects.filter(election=election, kind='station').count() >= MAX_STATIONS:
            return Response({'detail': f'Maximum {MAX_STATIONS} postes par élection.'}, status=status.HTTP_400_BAD_REQUEST)
        key = _new_key()
        account = FieldAccount.objects.create(election=election, kind='station', name=name, key_hash=hash_field_key(key))
        AuditLog.objects.create(action='station_created', actor=request.user.username, detail={'election_id': election.id, 'station': name})
        return Response({**_station_row(account), 'key': key}, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def stations_update(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        account = FieldAccount.objects.filter(election=election, kind='station', id=request.data.get('id')).first()
        if account is None:
            return Response({'detail': 'Poste introuvable.'}, status=status.HTTP_404_NOT_FOUND)
        payload = {}
        if 'active' in request.data:
            account.active = bool(request.data['active'])
        if request.data.get('reset_key'):
            payload['key'] = _new_key()
            account.key_hash = hash_field_key(payload['key'])
            if account.user_id:  # l'ancien token cesse de fonctionner
                from rest_framework.authtoken.models import Token
                Token.objects.filter(user=account.user).delete()
        account.save()
        AuditLog.objects.create(action='station_updated', actor=request.user.username,
                                detail={'election_id': election.id, 'station': account.name, 'active': account.active, 'key_reset': bool(payload)})
        return Response({**_station_row(account), **payload})

    @action(detail=True, methods=['get'])
    def emargement_pdf(self, request, pk=None):
        """Feuille d'émargement : électeurs ayant voté à un poste, ou liste électorale complète à faire signer."""
        election = self.get_object()
        self._require_owner(request, election)
        if request.query_params.get('mode') == 'roll':
            voters = roll_voters(election).order_by('name', 'identifier')
            pdf = build_emargement(election, 'Liste électorale à émarger', [[v.identifier, v.name or '—'] for v in voters], ['Matricule / identifiant', 'Nom'])
            name = f'liste-electorale-election-{election.id}.pdf'
        else:
            account = FieldAccount.objects.filter(election=election, kind='station', id=request.query_params.get('station')).first()
            if account is None:
                return Response({'detail': 'Poste introuvable.'}, status=status.HTTP_404_NOT_FOUND)
            rnd = requested_round(election, request.query_params.get('round'))
            votes = Vote.objects.filter(election=election, station=account, round=rnd).select_related('voter').order_by('timestamp')
            assisted = set(StationCheckin.objects.filter(station=account, assisted=True, round=rnd).values_list('voter_id', flat=True))
            rows = [[v.voter.identifier, v.voter.name or '—', timezone.localtime(v.timestamp).strftime('%H:%M'), 'oui' if v.voter_id in assisted else ''] for v in votes]
            pdf = build_emargement(election, f'Feuille d’émargement — {account.name}', rows, ['Identifiant', 'Nom', 'Heure', 'Aidé'])
            name = f'emargement-poste-{account.id}.pdf'
        response = HttpResponse(pdf, content_type='application/pdf')
        response['Content-Disposition'] = f'attachment; filename="{name}"'
        response['Cache-Control'] = 'no-store'
        return response
