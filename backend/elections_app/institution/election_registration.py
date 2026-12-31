"""Réglages d'inscription et validation des inscrits (actions de ElectionViewSet)."""
import csv
import io

from django.http import HttpResponse
from django.utils.dateparse import parse_datetime
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from elections_app.lock import election_is_locked
from elections_app.models import AuditLog, ElectionVoterEligibility
from elections_app.registration import get_value, roll_voters, validate_fields_config

MODES = ('closed', 'hybrid', 'open')
SETTINGS_ALWAYS_EDITABLE = ('registration_start', 'registration_end', 'registration_max', 'registration_auto_approve', 'registration_info')


def _config(election):
    link_rows = ElectionVoterEligibility.objects.filter(election=election, source='link')
    return {
        'slug': election.slug,
        'registration_mode': election.registration_mode,
        'registration_fields': election.registration_fields,
        'registration_start': election.registration_start,
        'registration_end': election.registration_end,
        'registration_max': election.registration_max,
        'registration_auto_approve': election.registration_auto_approve,
        'registration_info': election.registration_info,
        'counts': {
            'approved': link_rows.filter(status='approved').count(),
            'pending': link_rows.filter(status='pending').count(),
            'rejected': link_rows.filter(status='rejected').count(),
            'roll': roll_voters(election).count(),
        },
        'locked': election_is_locked(election),
    }


class ElectionRegistrationMixin:
    """À mélanger à ElectionViewSet (utilise get_object et _require_owner)."""

    @action(detail=True, methods=['get', 'post'])
    def registration(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        if request.method == 'GET':
            return Response(_config(election))

        data = request.data
        locked = election_is_locked(election)
        has_registrations = ElectionVoterEligibility.objects.filter(election=election, source='link').exists()
        structural = ('registration_mode' in data and data['registration_mode'] != election.registration_mode) or \
                     ('registration_fields' in data and data['registration_fields'] != election.registration_fields)
        if structural and (locked or has_registrations):
            return Response({'detail': "Le mode et le formulaire ne peuvent plus changer : le vote est ouvert ou des électeurs se sont déjà inscrits. "
                                       "Vous pouvez encore modifier les dates, le maximum et le texte d'information."}, status=status.HTTP_409_CONFLICT)

        if 'registration_mode' in data:
            if data['registration_mode'] not in MODES:
                return Response({'detail': "Mode d'inscription invalide."}, status=status.HTTP_400_BAD_REQUEST)
            election.registration_mode = data['registration_mode']
            election.restrict_voters = election.registration_mode == 'open'
        if 'registration_fields' in data:
            clean, error = validate_fields_config(data['registration_fields'])
            if error:
                return Response({'detail': error}, status=status.HTTP_400_BAD_REQUEST)
            election.registration_fields = clean
        for key in ('registration_start', 'registration_end'):
            if key in data:
                value = data[key]
                parsed = parse_datetime(value) if value else None
                if value and parsed is None:
                    return Response({'detail': 'Date invalide.'}, status=status.HTTP_400_BAD_REQUEST)
                setattr(election, key, parsed)
        if election.registration_start and election.registration_end and election.registration_end <= election.registration_start:
            return Response({'detail': "La fin des inscriptions doit être après leur début."}, status=status.HTTP_400_BAD_REQUEST)
        if 'registration_max' in data:
            value = data['registration_max']
            if value in (None, ''):
                election.registration_max = None
            else:
                try:
                    election.registration_max = int(value)
                    assert election.registration_max > 0
                except (TypeError, ValueError, AssertionError):
                    return Response({'detail': 'Le maximum doit être un nombre positif.'}, status=status.HTTP_400_BAD_REQUEST)
        if 'registration_auto_approve' in data:
            election.registration_auto_approve = bool(data['registration_auto_approve'])
        if 'registration_info' in data:
            election.registration_info = str(data['registration_info'] or '')[:2000]
        election.save()
        AuditLog.objects.create(action='registration_config_updated', actor=request.user.username,
                                detail={'election_id': election.id, 'mode': election.registration_mode})
        return Response(_config(election))

    @action(detail=True, methods=['get'])
    def registrations(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        rows = ElectionVoterEligibility.objects.filter(election=election, source='link').select_related('voter')
        wanted = request.query_params.get('status')
        if wanted in ('approved', 'pending', 'rejected'):
            rows = rows.filter(status=wanted)
        query = (request.query_params.get('q') or '').strip()
        if query:
            rows = rows.filter(voter__identifier__icontains=query) | rows.filter(voter__name__icontains=query)
        rows = rows.order_by('-registered_at', '-id')[:500]
        device_counts = {}
        if rows:
            from django.db.models import Count
            for row in ElectionVoterEligibility.objects.filter(election=election, device_hash__gt='').values('device_hash').annotate(n=Count('id')):
                device_counts[row['device_hash']] = row['n']
        return Response({'results': [{
            'id': r.id, 'status': r.status, 'registered_at': r.registered_at,
            'identifier': r.voter.identifier, 'name': r.voter.name, 'email': r.voter.email,
            'phone': r.voter.phone, 'extra': r.voter.extra,
            'device_signal': r.device_signal,
            'device_count': device_counts.get(r.device_hash, 0) if r.device_hash else 0,
        } for r in rows], 'counts': _config(election)['counts']})

    @action(detail=True, methods=['post'])
    def registrations_decide(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        decision = request.data.get('decision')
        if decision not in ('approve', 'reject'):
            return Response({'detail': 'Décision invalide.'}, status=status.HTTP_400_BAD_REQUEST)
        ids = request.data.get('ids') or []
        if not isinstance(ids, list) or not ids:
            return Response({'detail': 'Aucune inscription sélectionnée.'}, status=status.HTTP_400_BAD_REQUEST)
        new_status = 'approved' if decision == 'approve' else 'rejected'
        to_approve = list(ElectionVoterEligibility.objects.filter(
            election=election, source='link', id__in=ids, device_signal=True
        ).exclude(status='approved')) if decision == 'approve' else []
        updated = ElectionVoterEligibility.objects.filter(election=election, source='link', id__in=ids).exclude(status=new_status).update(status=new_status)
        # Envoie le code d'accès aux inscriptions signalées que l'organisateur vient d'accepter
        if to_approve:
            from elections_app.codes import generate_code, hash_code
            from elections_app.public import _send_registration_email
            for row in to_approve:
                code = generate_code()
                row.access_code_hash = hash_code(row.voter_id, code)
                row.save(update_fields=['access_code_hash'])
                if row.voter.email:
                    _send_registration_email(row.voter_id, election.id, code)
        AuditLog.objects.create(action='registrations_decided', actor=request.user.username,
                                detail={'election_id': election.id, 'decision': new_status, 'count': updated})
        return Response({'updated': updated, 'counts': _config(election)['counts']})

    @action(detail=True, methods=['get'])
    def registrations_export(self, request, pk=None):
        """Liste électorale (inscrits acceptés ou en attente), avec les champs définis par l'organisateur."""
        election = self.get_object()
        self._require_owner(request, election)
        fields = election.registration_fields
        buffer = io.StringIO()
        buffer.write('\ufeff')
        writer = csv.writer(buffer, delimiter=';')
        writer.writerow([f['label'] for f in fields] + ['statut', 'inscrit le'])
        rows = ElectionVoterEligibility.objects.filter(election=election, source='link').select_related('voter').order_by('voter__identifier')
        for r in rows:
            writer.writerow([get_value(r.voter, f['key']) for f in fields] + [r.status, r.registered_at.strftime('%d/%m/%Y %H:%M') if r.registered_at else ''])
        response = HttpResponse(buffer.getvalue(), content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="inscrits-election-{election.id}.csv"'
        return response
