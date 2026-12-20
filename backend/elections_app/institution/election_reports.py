"""Procès-verbal, journal d'audit, empreinte d'intégrité et rappels (actions de ElectionViewSet)."""
import csv
import io
from datetime import timedelta

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from elections_app.models import AuditLog, Vote
from elections_app.reports import (
    ACTION_LABELS, build_proces_verbal, election_audit_queryset, integrity_digest,
)
from elections_app.registration import roll_voters
from elections_app.tally import full_tally
from elections_app.utils import election_window_is_open, send_reminders_async

REMINDER_COOLDOWN = timedelta(hours=1)
MAX_REMINDERS_PER_CALL = 5000


class ElectionReportsMixin:
    """À mélanger à ElectionViewSet (utilise get_object et _require_owner)."""

    def _rounds(self, election):
        """Chiffres de chaque tour (1..tour en cours) : voix, nuls, participation, détail électronique/papier."""
        eligible = roll_voters(election).count()
        rounds = []
        for r in range(1, (election.current_round or 1) + 1):
            by_candidate, nul, total, detail = full_tally(election, r)
            voted = Vote.objects.filter(election=election, round=r).count() + detail['paper']['ballots']
            rounds.append({'round': r, 'by_candidate': by_candidate, 'nul': nul, 'total': total, 'voted': voted, 'eligible': eligible, 'detail': detail})
        return rounds

    @action(detail=True, methods=['get'])
    def proces_verbal(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        rounds = self._rounds(election)
        digest = integrity_digest(election, rounds)
        is_open = election_window_is_open(election)
        # le PV ne garde que l'essentiel (les imports d'électeurs restent visibles dans le journal complet)
        events = list(election_audit_queryset(election).exclude(action='voters_imported').order_by('timestamp'))
        pdf = build_proces_verbal(election, rounds, is_open, digest, events)
        AuditLog.objects.create(action='proces_verbal_generated', actor=request.user.username,
                                detail={'election_id': election.id, 'digest': digest, 'provisional': is_open})
        response = HttpResponse(pdf, content_type='application/pdf')
        kind = 'provisoire' if is_open else 'final'
        response['Content-Disposition'] = f'attachment; filename="proces-verbal-{kind}-election-{election.id}.pdf"'
        response['Cache-Control'] = 'no-store'
        return response

    @action(detail=True, methods=['get'])
    def integrity(self, request, pk=None):
        """Empreinte actuelle : à comparer à celle imprimée sur le procès-verbal."""
        election = self.get_object()
        self._require_owner(request, election)
        digest = integrity_digest(election, self._rounds(election))
        return Response({'digest': digest, 'computed_at': timezone.now()})

    @action(detail=True, methods=['get'])
    def audit(self, request, pk=None):
        """Journal d'audit de l'élection (sans le détail des votes, qui serait de la surveillance de masse)."""
        election = self.get_object()
        self._require_owner(request, election)
        events = list(election_audit_queryset(election).order_by('-timestamp')[:500])
        rows = [{
            'id': e.id, 'action': e.action, 'label': ACTION_LABELS.get(e.action, e.action),
            'actor': e.actor, 'detail': e.detail, 'timestamp': e.timestamp,
        } for e in events]

        if request.query_params.get('export') == 'csv':
            buffer = io.StringIO()
            buffer.write('\ufeff')
            writer = csv.writer(buffer, delimiter=';')
            writer.writerow(['date', 'opération', 'acteur', 'détail'])
            for r in reversed(rows):
                writer.writerow([timezone.localtime(r['timestamp']).strftime('%d/%m/%Y %H:%M:%S'), r['label'], r['actor'] or '', r['detail'] or ''])
            response = HttpResponse(buffer.getvalue(), content_type='text/csv; charset=utf-8')
            response['Content-Disposition'] = f'attachment; filename="journal-audit-election-{election.id}.csv"'
            return response

        return Response({
            'events': rows,
            'votes_recorded': Vote.objects.filter(election=election).count(),
        })

    # ------------------------------------------------------------------ rappels aux non-votants
    def _pending_voters(self, election):
        voted_ids = Vote.objects.filter(election=election, round=election.current_round).values('voter_id')
        return roll_voters(election).exclude(id__in=voted_ids)

    @action(detail=True, methods=['get'])
    def reminder_status(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        pending = self._pending_voters(election)
        last = AuditLog.objects.filter(action='reminders_sent', detail__election_id=election.id).order_by('-timestamp').first()
        return Response({
            'pending': pending.count(),
            'with_email': pending.exclude(email='').count(),
            'last_sent': last.timestamp if last else None,
            'is_open': election_window_is_open(election),
        })

    @action(detail=True, methods=['post'])
    def send_reminders(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        if not election_window_is_open(election):
            return Response({'detail': "Les rappels ne peuvent être envoyés que pendant que l'élection est ouverte."}, status=status.HTTP_400_BAD_REQUEST)
        last = AuditLog.objects.filter(action='reminders_sent', detail__election_id=election.id).order_by('-timestamp').first()
        if last and timezone.now() - last.timestamp < REMINDER_COOLDOWN:
            wait = int((REMINDER_COOLDOWN - (timezone.now() - last.timestamp)).total_seconds() // 60) + 1
            return Response({'detail': f'Un rappel a déjà été envoyé récemment. Réessayez dans {wait} minute(s).'}, status=status.HTTP_429_TOO_MANY_REQUESTS)

        pending = self._pending_voters(election)
        pending_total = pending.count()
        ids = list(pending.exclude(email='').values_list('id', flat=True)[:MAX_REMINDERS_PER_CALL])
        if ids:
            send_reminders_async(election.id, ids)
        AuditLog.objects.create(action='reminders_sent', actor=request.user.username,
                                detail={'election_id': election.id, 'queued': len(ids), 'pending': pending_total})
        return Response({'pending': pending_total, 'queued': len(ids), 'no_email': pending_total - len(ids)})
