"""Authentification et permissions de l'API."""
from datetime import timedelta

from django.conf import settings
from django.utils import timezone
from rest_framework.authentication import TokenAuthentication
from rest_framework.authtoken.models import Token
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.permissions import SAFE_METHODS, BasePermission
from rest_framework.throttling import AnonRateThrottle


class ExpiringTokenAuthentication(TokenAuthentication):
    """Token DRF classique, mais refusé au-delà de `AUTH_TOKEN_TTL_HOURS` (24 h par défaut)."""

    def authenticate_credentials(self, key):
        user, token = super().authenticate_credentials(key)
        ttl = timedelta(hours=getattr(settings, 'AUTH_TOKEN_TTL_HOURS', 24))
        if timezone.now() - token.created > ttl:
            token.delete()
            raise AuthenticationFailed('Token expiré, veuillez vous reconnecter.')
        return user, token


def issue_token(user):
    """Émet un token neuf à chaque connexion (l'ancien est révoqué et l'horloge d'expiration repart)."""
    Token.objects.filter(user=user).delete()
    return Token.objects.create(user=user)


def get_voter(request):
    """Retourne l'électeur lié au token de la requête, ou None."""
    user = getattr(request, 'user', None)
    if not user or not user.is_authenticated:
        return None
    return getattr(user, 'voter_profile', None)


def get_institution(request):
    """Retourne l'institution liée au token de la requête, ou None."""
    user = getattr(request, 'user', None)
    if not user or not user.is_authenticated:
        return None
    return getattr(user, 'institution', None)


class IsVoter(BasePermission):
    """Autorise uniquement un électeur connecté (token émis par /auth/voter/login/)."""

    def has_permission(self, request, view):
        return get_voter(request) is not None


class IsInstitutionOwnerOrReadOnly(BasePermission):
    """Lecture libre ; toute modification exige d'être l'institution propriétaire de l'élection.

    Empêche un électeur (qui possède lui aussi un token) d'appeler close_election,
    finalize_winner, etc.
    """

    def has_permission(self, request, view):
        if request.method in SAFE_METHODS:
            return True
        return get_institution(request) is not None

    def has_object_permission(self, request, view, obj):
        if request.method in SAFE_METHODS:
            return True
        institution = get_institution(request)
        return institution is not None and obj.institution_id == institution.id


class LoginRateThrottle(AnonRateThrottle):
    """Limite les tentatives de connexion institution (mot de passe) par adresse IP."""
    scope = 'login'


def get_field_account(request, kind):
    """Compte de terrain actif (poste ou bureau) lié au token de la requête, ou None."""
    user = getattr(request, 'user', None)
    if not user or not user.is_authenticated:
        return None
    account = getattr(user, 'field_account', None)
    return account if account and account.active and account.kind == kind else None


class IsStation(BasePermission):
    """Autorise uniquement un poste de vote assisté actif."""

    def has_permission(self, request, view):
        return get_field_account(request, 'station') is not None
