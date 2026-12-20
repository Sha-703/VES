"""Gestion des tours d'une élection (scrutin à deux tours dans la MÊME élection).

- Les votes, bulletins, pointages et bureaux papier portent le numéro du tour.
- Un candidat non qualifié reçoit `out_after_round = 1` : il n'apparaît plus au tour 2.
- La fenêtre de vote du tour en cours est `election.start/end` ; celles des tours terminés sont dans `rounds_history`.
"""
from django.db.models import Q
from django.utils.dateparse import parse_datetime

MAX_ROUNDS = 2


def active_candidates(election, round_number=None):
    """Candidats en lice au tour donné (par défaut le tour en cours)."""
    r = round_number or election.current_round or 1
    return election.candidates.filter(Q(out_after_round__isnull=True) | Q(out_after_round__gte=r))


def candidate_active(candidate, round_number):
    return candidate.out_after_round is None or candidate.out_after_round >= round_number


def round_window(election, round_number):
    """(début, fin) du tour demandé : fenêtre actuelle pour le tour en cours, archivée pour un tour passé."""
    if round_number == (election.current_round or 1):
        return election.start, election.end
    saved = (election.rounds_history or {}).get(str(round_number)) or {}
    return parse_datetime(saved.get('start') or ''), parse_datetime(saved.get('end') or '')


def requested_round(election, raw):
    """Tour demandé par un paramètre `round` (borné entre 1 et le tour en cours ; défaut : tour en cours)."""
    current = election.current_round or 1
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return current
    return min(max(value, 1), current)
