"""Gel d'une élection : dès qu'elle est ouverte ou a reçu un vote, ses règles ne changent plus."""
from datetime import timedelta

from rest_framework import status
from rest_framework.exceptions import APIException

from elections_app.models import Vote
from elections_app.utils import election_window_is_open

# Tolérance pour comparer des dates saisies à la minute avec des dates enregistrées à la seconde
DATE_TOLERANCE = timedelta(seconds=60)


class ElectionLocked(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "Cette élection est verrouillée (ouverte ou déjà votée) : cette modification n'est pas autorisée."
    default_code = 'election_locked'


def election_is_locked(election):
    """True si l'élection est ouverte maintenant ou a déjà reçu au moins un vote."""
    return election_window_is_open(election) or Vote.objects.filter(election=election).exists()


def same_moment(a, b):
    if a is None or b is None:
        return a is b
    return abs(a - b) < DATE_TOLERANCE
