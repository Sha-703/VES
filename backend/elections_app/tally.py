"""Dépouillement : comptage des bulletins anonymes."""
from django.db.models import Count

from elections_app.models import Ballot


def tally(election, round_number=None):
    """Retourne (votes_par_candidat, votes_nuls, total) pour UN tour, en une seule requête SQL.

    `votes_par_candidat` est un dict {candidate_id: nombre_de_voix}. Par défaut : le tour en cours.
    """
    r = round_number or election.current_round or 1
    rows = Ballot.objects.filter(election=election, round=r).values('candidate').annotate(n=Count('id'))
    by_candidate = {row['candidate']: row['n'] for row in rows}
    nul = by_candidate.pop(None, 0)
    total = sum(by_candidate.values()) + nul
    return by_candidate, nul, total


def paper_totals(election, round_number=None):
    """Totaux des bureaux papier VALIDÉS : voix par candidat, nuls, bulletins, et avancement de la saisie."""
    from elections_app.models import PaperBureau, PaperResult, PaperResultLine
    r = round_number or election.current_round or 1
    by_candidate, nul, signatures = {}, 0, 0
    lines = PaperResultLine.objects.filter(result__bureau__election=election, result__bureau__round=r, result__bureau__status='validated')
    for cid, votes in lines.values_list('candidate_id', 'votes'):
        by_candidate[cid] = by_candidate.get(cid, 0) + votes
    for null_votes, sig in PaperResult.objects.filter(bureau__election=election, bureau__round=r, bureau__status='validated').values_list('null_votes', 'signatures'):
        nul += null_votes
        signatures += sig or 0
    bureaus = PaperBureau.objects.filter(election=election, round=r)
    return {
        'by_candidate': by_candidate, 'nul': nul, 'ballots': sum(by_candidate.values()) + nul, 'signatures': signatures,
        'bureaus_total': bureaus.count(), 'bureaus_validated': bureaus.filter(status='validated').count(),
    }


def full_tally(election, round_number=None):
    """Résultats complets = bulletins électroniques (en ligne, poste) + bureaux papier validés.

    Retourne (par_candidat, nuls, total, détail) ; `détail` sépare les deux sources.
    """
    online_by, online_nul, online_total = tally(election, round_number)
    paper = paper_totals(election, round_number)
    by_candidate = dict(online_by)
    for cid, n in paper['by_candidate'].items():
        by_candidate[cid] = by_candidate.get(cid, 0) + n
    detail = {'online_by': online_by, 'online_nul': online_nul, 'online_total': online_total, 'paper': paper}
    return by_candidate, online_nul + paper['nul'], online_total + paper['ballots'], detail
