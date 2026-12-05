"""Dépouillement : comptage des bulletins anonymes."""
from django.db.models import Count

from elections_app.models import Ballot


def tally(election):
    """Retourne (votes_par_candidat, votes_nuls, total) en une seule requête SQL.

    `votes_par_candidat` est un dict {candidate_id: nombre_de_voix}.
    """
    rows = Ballot.objects.filter(election=election).values('candidate').annotate(n=Count('id'))
    by_candidate = {r['candidate']: r['n'] for r in rows}
    nul = by_candidate.pop(None, 0)
    total = sum(by_candidate.values()) + nul
    return by_candidate, nul, total
