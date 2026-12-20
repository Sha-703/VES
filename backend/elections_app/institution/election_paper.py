"""Bureaux de vote papier : création, clés des opérateurs, arbitrage des divergences, justificatifs."""
from django.http import FileResponse
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from elections_app.codes import hash_field_key
from elections_app.institution.election_field import _new_key
from elections_app.models import AuditLog, FieldAccount, PaperBureau, PaperEntry
from elections_app.paper import entry_total, exceeds_electorate, normalize_entry, write_result
from elections_app.rounds import requested_round

MAX_BUREAUS = 200


def _bureau_row(bureau):
    entries = {e.slot: e for e in bureau.entries.all()}
    result = getattr(bureau, 'result', None) if bureau.status == 'validated' else None
    return {
        'id': bureau.id, 'name': bureau.name, 'status': bureau.status, 'note': bureau.conflict_note, 'round': bureau.round,
        'entries': [{'slot': slot, 'entry_id': e.id, 'at': e.created_at, 'has_proof': bool(e.proof), 'total': entry_total(e.data),
                     'data': e.data} for slot, e in sorted(entries.items())],
        'operators': [{'slot': a.slot, 'name': a.name, 'active': a.active, 'last_seen': a.last_seen} for a in bureau.operators.order_by('slot')],
        'validated_by': result.validated_by if result else None,
        'override_reason': result.override_reason if result else '',
        'ballots': (result.null_votes + sum(l.votes for l in result.lines.all())) if result else None,
    }


class ElectionPaperMixin:
    """À mélanger à ElectionViewSet (utilise get_object et _require_owner)."""

    @action(detail=True, methods=['get', 'post'])
    def paper_bureaus(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        if request.method == 'GET':
            r = requested_round(election, request.query_params.get('round'))
            bureaus = PaperBureau.objects.filter(election=election, round=r).prefetch_related('entries', 'operators').order_by('id')
            return Response({'bureaus': [_bureau_row(b) for b in bureaus], 'round': r})
        name = str(request.data.get('name') or '').strip()[:100]
        if not name:
            return Response({'detail': 'Donnez un nom au bureau.'}, status=status.HTTP_400_BAD_REQUEST)
        r = election.current_round or 1
        if PaperBureau.objects.filter(election=election, round=r).count() >= MAX_BUREAUS:
            return Response({'detail': f'Maximum {MAX_BUREAUS} bureaux.'}, status=status.HTTP_400_BAD_REQUEST)
        if PaperBureau.objects.filter(election=election, round=r, name__iexact=name).exists():
            return Response({'detail': 'Un bureau porte déjà ce nom.'}, status=status.HTTP_409_CONFLICT)
        bureau = PaperBureau.objects.create(election=election, name=name, round=r)
        keys = {}
        for slot in (1, 2):
            key = _new_key()
            FieldAccount.objects.create(election=election, kind='bureau', name=f'Opérateur {slot} — {name}', key_hash=hash_field_key(key), bureau=bureau, slot=slot)
            keys[slot] = key
        AuditLog.objects.create(action='paper_bureau_created', actor=request.user.username, detail={'election_id': election.id, 'bureau': name})
        return Response({**_bureau_row(bureau), 'keys': keys}, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def paper_bureaus_update(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        bureau = PaperBureau.objects.filter(election=election, id=request.data.get('id')).first()
        if bureau is None:
            return Response({'detail': 'Bureau introuvable.'}, status=status.HTTP_404_NOT_FOUND)
        if request.data.get('delete'):
            if bureau.entries.exists():
                return Response({'detail': 'Ce bureau a déjà des saisies : il ne peut pas être supprimé.'}, status=status.HTTP_409_CONFLICT)
            FieldAccount.objects.filter(bureau=bureau).delete()
            bureau.delete()
            AuditLog.objects.create(action='paper_bureau_deleted', actor=request.user.username, detail={'election_id': election.id, 'bureau': bureau.name})
            return Response({'deleted': True})
        slot = request.data.get('reset_key')
        if slot in (1, 2, '1', '2'):
            account = FieldAccount.objects.filter(bureau=bureau, slot=int(slot)).first()
            key = _new_key()
            account.key_hash = hash_field_key(key)
            account.save(update_fields=['key_hash'])
            if account.user_id:
                from rest_framework.authtoken.models import Token
                Token.objects.filter(user=account.user).delete()
            return Response({'slot': int(slot), 'key': key})
        return Response({'detail': 'Aucune action demandée.'}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def paper_resolve(self, request, pk=None):
        """Arbitrage de l'organisateur : fixe le résultat d'un bureau (motif obligatoire, tracé)."""
        election = self.get_object()
        self._require_owner(request, election)
        bureau = PaperBureau.objects.filter(election=election, id=request.data.get('bureau_id')).first()
        if bureau is None:
            return Response({'detail': 'Bureau introuvable.'}, status=status.HTTP_404_NOT_FOUND)
        reason = str(request.data.get('reason') or '').strip()
        if len(reason) < 5:
            return Response({'detail': "Indiquez le motif de l'arbitrage (au moins 5 caractères)."}, status=status.HTTP_400_BAD_REQUEST)
        data, error = normalize_entry(election, request.data, bureau.round)
        if error:
            return Response({'detail': error}, status=status.HTTP_400_BAD_REQUEST)
        if exceeds_electorate(election, entry_total(data), bureau):
            return Response({'detail': "Ce total dépasserait le nombre d'inscrits (votes en ligne + papier)."}, status=status.HTTP_400_BAD_REQUEST)
        write_result(bureau, data, 'organizer', reason)
        AuditLog.objects.create(action='paper_bureau_resolved', actor=request.user.username,
                                detail={'election_id': election.id, 'bureau': bureau.name, 'reason': reason})
        return Response(_bureau_row(PaperBureau.objects.prefetch_related('entries', 'operators').get(id=bureau.id)))

    @action(detail=True, methods=['get'])
    def paper_proof(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        entry = PaperEntry.objects.filter(bureau__election=election, id=request.query_params.get('entry')).first()
        if entry is None or not entry.proof:
            return Response({'detail': 'Justificatif introuvable.'}, status=status.HTTP_404_NOT_FOUND)
        response = FileResponse(entry.proof.open('rb'))
        response['Cache-Control'] = 'private, no-store'
        response['X-Content-Type-Options'] = 'nosniff'
        return response
