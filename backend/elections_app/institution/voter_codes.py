"""Codes d'accès individuels : génération, état et activation (actions de VoterViewSet)."""
import csv
import io

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from elections_app.codes import generate_code, hash_code
from elections_app.models import AuditLog, Institution


class VoterCodesMixin:
    """À mélanger à VoterViewSet."""

    def _institution(self):
        return get_object_or_404(Institution, user=self.request.user)

    @action(detail=False, methods=['get'])
    def codes_status(self, request):
        institution = self._institution()
        eligible = institution.voters.filter(eligible=True)
        return Response({
            'require_code': institution.require_voter_code,
            'eligible_total': eligible.count(),
            'with_code': eligible.exclude(access_code_hash='').count(),
        })

    @action(detail=False, methods=['post'])
    def generate_codes(self, request):
        """Génère les codes manquants (ou tous avec `regenerate`) et les renvoie UNE SEULE FOIS en CSV.

        Les codes ne sont pas conservés en clair : si le fichier est perdu, il faut régénérer
        (ce qui invalide les anciens codes).
        """
        institution = self._institution()
        regenerate = str(request.data.get('regenerate', '')).lower() in ('1', 'true', 'yes', 'oui')
        voters = institution.voters.filter(eligible=True)
        if not regenerate:
            voters = voters.filter(access_code_hash='')
        voters = list(voters.order_by('identifier'))
        if not voters:
            return Response(
                {'detail': "Tous les électeurs ont déjà un code. Utilisez « régénérer » pour les remplacer (les anciens codes cesseront de fonctionner)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        buffer = io.StringIO()
        buffer.write('\ufeff')  # BOM : Excel ouvre correctement les accents
        writer = csv.writer(buffer, delimiter=';')
        writer.writerow(['identifiant', 'nom', "code d'accès"])
        for voter in voters:
            code = generate_code()
            voter.access_code_hash = hash_code(voter.id, code)
            voter.failed_logins = 0
            voter.locked_until = None
            writer.writerow([voter.identifier, voter.name, code])
        type(voters[0]).objects.bulk_update(voters, ['access_code_hash', 'failed_logins', 'locked_until'], batch_size=500)

        AuditLog.objects.create(
            action='access_codes_generated', actor=request.user.username,
            detail={'institution_id': institution.id, 'count': len(voters), 'regenerate': regenerate},
        )
        response = HttpResponse(buffer.getvalue(), content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = 'attachment; filename="codes-acces-electeurs.csv"'
        response['Cache-Control'] = 'no-store'
        return response

    @action(detail=False, methods=['post'])
    def set_code_policy(self, request):
        """Active/désactive l'obligation de saisir le code d'accès pour se connecter."""
        institution = self._institution()
        require = str(request.data.get('require_code', '')).lower() in ('1', 'true', 'yes', 'oui')
        if require:
            missing = institution.voters.filter(eligible=True, access_code_hash='').count()
            if missing:
                return Response(
                    {'detail': f"{missing} électeur(s) n'ont pas encore de code. Générez les codes avant d'activer l'obligation, sinon ils ne pourraient plus voter."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        if institution.require_voter_code != require:
            institution.require_voter_code = require
            institution.save(update_fields=['require_voter_code'])
            AuditLog.objects.create(
                action='access_code_policy_changed', actor=request.user.username,
                detail={'institution_id': institution.id, 'require_code': require},
            )
        return Response({'require_code': institution.require_voter_code})
