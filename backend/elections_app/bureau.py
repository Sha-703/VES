"""API de l'opérateur d'un bureau de vote papier : connexion par clé, saisie des résultats (double saisie)."""
import json

from django.db import IntegrityError
from rest_framework import status
from rest_framework.decorators import api_view, authentication_classes, parser_classes, permission_classes, throttle_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, BasePermission
from rest_framework.response import Response

from elections_app.auth import LoginRateThrottle, get_field_account, issue_token
from elections_app.codes import hash_field_key
from elections_app.models import AuditLog, FieldAccount, PaperBureau, PaperEntry
from elections_app.paper import entry_total, evaluate_bureau, normalize_entry
from elections_app.rounds import active_candidates
from elections_app.station import account_user

MAX_PROOF_BYTES = 5 * 1024 * 1024
ALLOWED_PROOF_TYPES = ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')


class IsBureauOperator(BasePermission):
    def has_permission(self, request, view):
        return get_field_account(request, 'bureau') is not None


def validate_proof(upload):
    """Retourne un message d'erreur ou None. Vérifie taille, type annoncé et signature du fichier."""
    if upload.size > MAX_PROOF_BYTES:
        return 'Le justificatif dépasse 5 Mo.'
    if upload.content_type not in ALLOWED_PROOF_TYPES:
        return 'Justificatif : photo (JPG, PNG, WebP) ou PDF uniquement.'
    head = upload.read(12)
    upload.seek(0)
    signatures = (b'\xff\xd8\xff', b'\x89PNG', b'%PDF', b'RIFF')
    if not any(head.startswith(sig) for sig in signatures):
        return "Le fichier ne ressemble pas à une photo ou à un PDF."
    return None


def _summary(account):
    bureau = account.bureau
    election = bureau.election
    mine = PaperEntry.objects.filter(bureau=bureau, slot=account.slot).first()
    return {
        'operator': {'name': account.name, 'slot': account.slot},
        'bureau': {'id': bureau.id, 'name': bureau.name, 'status': bureau.status,
                   'note': bureau.conflict_note if bureau.status == 'conflict' else ''},
        'election': {'id': election.id, 'title': election.title, 'institution': election.institution.name},
        'candidates': [{'id': c.id, 'number': c.number, 'name': c.name} for c in active_candidates(election, bureau.round).order_by('number', 'id')],
        'round': bureau.round,
        'my_entry': {**mine.data, 'has_proof': bool(mine.proof), 'at': mine.created_at, 'total': entry_total(mine.data)} if mine else None,
        'other_entered': PaperEntry.objects.filter(bureau=bureau).exclude(slot=account.slot).exists(),
    }


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([LoginRateThrottle])
def bureau_login(request):
    key = request.data.get('key')
    account = (FieldAccount.objects.select_related('bureau__election__institution').filter(key_hash=hash_field_key(key), kind='bureau').first() if key else None)
    if account is None or not account.active or account.bureau is None:
        return Response({'detail': 'Clé invalide ou désactivée.'}, status=status.HTTP_401_UNAUTHORIZED)
    token = issue_token(account_user(account))
    return Response({'token': token.key, **_summary(account)})


@api_view(['GET'])
@permission_classes([IsBureauOperator])
def bureau_me(request):
    return Response(_summary(get_field_account(request, 'bureau')))


@api_view(['POST'])
@permission_classes([IsBureauOperator])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def bureau_entry(request):
    account = get_field_account(request, 'bureau')
    bureau = PaperBureau.objects.select_related('election').get(id=account.bureau_id)
    if bureau.status == 'validated':
        return Response({'detail': "Ce bureau est déjà validé. Pour toute correction, contactez l'organisateur."}, status=status.HTTP_409_CONFLICT)

    raw = request.data
    lines = raw.get('lines')
    if isinstance(lines, str):
        try:
            lines = json.loads(lines)
        except ValueError:
            return Response({'detail': 'Saisie invalide.'}, status=status.HTTP_400_BAD_REQUEST)
    if bureau.round != bureau.election.current_round:
        return Response({'detail': f'Ce bureau concerne le tour {bureau.round}, qui est terminé.'}, status=status.HTTP_409_CONFLICT)
    data, error = normalize_entry(bureau.election, {
        'lines': lines, 'null_votes': raw.get('null_votes'), 'signatures': raw.get('signatures'), 'pv_number': raw.get('pv_number'),
    }, bureau.round)
    if error:
        return Response({'detail': error}, status=status.HTTP_400_BAD_REQUEST)

    proof = request.FILES.get('proof')
    if proof is not None:
        error = validate_proof(proof)
        if error:
            return Response({'detail': error}, status=status.HTTP_400_BAD_REQUEST)

    try:
        entry, _ = PaperEntry.objects.get_or_create(bureau=bureau, slot=account.slot, defaults={'account': account, 'data': data})
    except IntegrityError:
        entry = PaperEntry.objects.get(bureau=bureau, slot=account.slot)
    entry.data, entry.account = data, account
    if proof is not None:
        entry.proof.save(f'bureau{bureau.id}-slot{account.slot}-{proof.name[-40:]}', proof, save=False)
    entry.save()

    bureau = evaluate_bureau(bureau)
    AuditLog.objects.create(action='paper_entry', actor=account.name, detail={'election_id': bureau.election_id, 'bureau': bureau.name, 'slot': account.slot})
    if bureau.status in ('validated', 'conflict'):
        AuditLog.objects.create(action='paper_bureau_validated' if bureau.status == 'validated' else 'paper_bureau_conflict', actor='système',
                                detail={'election_id': bureau.election_id, 'bureau': bureau.name})
    return Response(_summary(account), status=status.HTTP_201_CREATED)
