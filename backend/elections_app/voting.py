"""Règles communes d'enregistrement d'un vote (en ligne, poste assisté, synchronisation hors ligne)."""
from django.db import transaction
from django.utils import timezone

from elections_app.models import AuditLog, Ballot, ElectionVoterEligibility, Vote


def voter_can_vote(election, voter):
    """Droit de vote : même institution, électeur éligible, et inscription acceptée si la liste est restreinte."""
    if voter.institution_id != election.institution_id or not voter.eligible:
        return False
    if election.restrict_voters or election.registration_mode == 'open':
        return ElectionVoterEligibility.objects.filter(election=election, voter=voter, status='approved').exists()
    return True


def record_vote(election, voter, candidate, channel='online', station=None, now=None, round_number=None):
    """Enregistre l'émargement ET le bulletin anonyme dans une seule transaction.

    Lève IntegrityError si l'électeur a déjà voté AU TOUR CONCERNÉ (contrainte d'unicité, même en cas de requêtes simultanées).
    """
    now = now or timezone.now()
    r = round_number or election.current_round or 1
    with transaction.atomic():
        Vote.objects.create(election=election, voter=voter, timestamp=now, channel=channel, station=station, round=r)
        Ballot.objects.create(election=election, candidate=candidate, cast_hour=now.replace(minute=0, second=0, microsecond=0), round=r)
        detail = {'election_id': election.id, 'round': r}
        if station is not None:
            detail['station'] = station.name
        AuditLog.objects.create(action='vote_cast', actor=voter.identifier, detail=detail)
    return now
