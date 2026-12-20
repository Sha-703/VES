"""Résultats des bureaux de vote papier : validation des saisies, double saisie et contrôles de cohérence."""
from django.db import transaction
from django.utils import timezone

from elections_app.models import PaperResult, PaperResultLine, Vote
from elections_app.registration import roll_voters

MAX_VOTES = 1_000_000


def _int(value, label, allow_none=False):
    if value in (None, ''):
        if allow_none:
            return None, None
        return 0, None
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None, f"« {label} » doit être un nombre entier."
    if number < 0 or number > MAX_VOTES:
        return None, f"« {label} » doit être compris entre 0 et {MAX_VOTES}."
    return number, None


def normalize_entry(election, raw, round_number=None):
    """Valide une saisie d'opérateur. Retourne (données normalisées, message d'erreur|None)."""
    from elections_app.rounds import active_candidates
    candidates = {str(c.id): c for c in active_candidates(election, round_number)}
    raw_lines = raw.get('lines') or {}
    if not isinstance(raw_lines, dict):
        return None, 'Saisie invalide.'
    unknown = [k for k in raw_lines if str(k) not in candidates]
    if unknown:
        return None, "Candidat inconnu dans la saisie."
    lines = {}
    for cid, cand in candidates.items():
        number, error = _int(raw_lines.get(cid), f'Voix de {cand.name}')
        if error:
            return None, error
        lines[cid] = number
    null_votes, error = _int(raw.get('null_votes'), 'Votes nuls / blancs')
    if error:
        return None, error
    signatures, error = _int(raw.get('signatures'), "Signatures d'émargement", allow_none=True)
    if error:
        return None, error
    total = sum(lines.values()) + null_votes
    if signatures is not None and total > signatures:
        return None, f"Le total des bulletins ({total}) dépasse le nombre de signatures d'émargement ({signatures}). Vérifiez votre saisie."
    return {'lines': lines, 'null_votes': null_votes, 'signatures': signatures, 'pv_number': str(raw.get('pv_number') or '').strip()[:60]}, None


def entry_total(data):
    return sum(data['lines'].values()) + data['null_votes']


def differences(first, second, election, round_number=None):
    """Liste lisible des champs qui diffèrent entre les deux saisies."""
    from elections_app.rounds import active_candidates
    names = {str(c.id): f'N° {c.number} {c.name}' if c.number else c.name for c in active_candidates(election, round_number)}
    diff = [names.get(cid, cid) for cid in first['lines'] if first['lines'].get(cid) != second['lines'].get(cid)]
    if first['null_votes'] != second['null_votes']:
        diff.append('Votes nuls / blancs')
    if first['signatures'] != second['signatures']:
        diff.append("Signatures d'émargement")
    if first['pv_number'].lower() != second['pv_number'].lower():
        diff.append('Numéro du PV')
    return diff


def validated_paper_ballots(election, exclude_bureau=None, round_number=1):
    qs = PaperResult.objects.filter(bureau__election=election, bureau__round=round_number, bureau__status='validated')
    if exclude_bureau is not None:
        qs = qs.exclude(bureau=exclude_bureau)
    total = 0
    for result in qs.prefetch_related('lines'):
        total += result.null_votes + sum(l.votes for l in result.lines.all())
    return total


def exceeds_electorate(election, ballots, bureau):
    """Vrai si ce bureau ferait dépasser le nombre d'inscrits (votes en ligne/poste + papier > liste électorale)."""
    voted_electronic = Vote.objects.filter(election=election, round=bureau.round).count()
    return voted_electronic + validated_paper_ballots(election, exclude_bureau=bureau, round_number=bureau.round) + ballots > roll_voters(election).count()


def write_result(bureau, data, validated_by, reason=''):
    """Crée ou remplace le résultat validé d'un bureau (transaction)."""
    with transaction.atomic():
        PaperResult.objects.filter(bureau=bureau).delete()
        result = PaperResult.objects.create(
            bureau=bureau, null_votes=data['null_votes'], signatures=data['signatures'], pv_number=data['pv_number'],
            validated_by=validated_by, override_reason=reason, validated_at=timezone.now(),
        )
        PaperResultLine.objects.bulk_create([PaperResultLine(result=result, candidate_id=int(cid), votes=v) for cid, v in data['lines'].items()])
        bureau.status = 'validated'
        bureau.conflict_note = ''
        bureau.save(update_fields=['status', 'conflict_note'])
    return result


def evaluate_bureau(bureau):
    """Recalcule l'état d'un bureau après une saisie : en cours, divergence ou validé."""
    election = bureau.election
    entries = {e.slot: e for e in bureau.entries.all()}
    if len(entries) < 2:
        bureau.status, bureau.conflict_note = 'open', ''
        PaperResult.objects.filter(bureau=bureau).delete()
        bureau.save(update_fields=['status', 'conflict_note'])
        return bureau
    first, second = entries[1].data, entries[2].data
    diff = differences(first, second, election, bureau.round)
    if diff:
        PaperResult.objects.filter(bureau=bureau).delete()
        bureau.status, bureau.conflict_note = 'conflict', 'Les deux saisies diffèrent sur : ' + ', '.join(diff)
        bureau.save(update_fields=['status', 'conflict_note'])
        return bureau
    if exceeds_electorate(election, entry_total(first), bureau):
        PaperResult.objects.filter(bureau=bureau).delete()
        bureau.status = 'conflict'
        bureau.conflict_note = "Les saisies concordent mais le total des bulletins (en ligne + papier) dépasserait le nombre d'inscrits : vérifier la liste électorale."
        bureau.save(update_fields=['status', 'conflict_note'])
        return bureau
    write_result(bureau, first, 'double_entry')
    return bureau
