"""Codes d'accès individuels des électeurs et références d'attestation de vote.

- Les codes d'accès ne sont JAMAIS stockés en clair : on garde un HMAC-SHA256 (clé = SECRET_KEY).
  Un code de 8 caractères sur 32 symboles = 40 bits ; combiné au verrouillage après 5 essais
  ratés, la force brute en ligne est impraticable.
- La référence d'attestation est un HMAC de (élection, électeur, heure du vote) : elle prouve
  qu'une participation a eu lieu sans jamais révéler le choix.
"""
import hmac
import secrets
from datetime import timedelta
from hashlib import sha256

from django.conf import settings
from django.utils import timezone

# Alphabet sans caractères ambigus (pas de 0/O, 1/I/L)
ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
CODE_LENGTH = 8
MAX_FAILED_LOGINS = 5
LOCK_MINUTES = 15


def generate_code():
    """Retourne un code lisible du type 'K7QM-3XPD'."""
    raw = ''.join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))
    return f'{raw[:4]}-{raw[4:]}'


def normalize_code(code):
    return ''.join(ch for ch in str(code or '').upper() if ch.isalnum())


def _hmac(message):
    return hmac.new(settings.SECRET_KEY.encode(), message.encode(), sha256).hexdigest()


def hash_code(voter_id, code):
    return _hmac(f'code:{voter_id}:{normalize_code(code)}')


def code_matches(voter, code):
    if not voter.access_code_hash or not normalize_code(code):
        return False
    return hmac.compare_digest(voter.access_code_hash, hash_code(voter.id, code))


def hash_matches(stored_hash, voter_id, code):
    """Compare un code saisi à une empreinte stockée (sur Voter ou sur l'inscription à une élection)."""
    if not stored_hash or not normalize_code(code):
        return False
    return hmac.compare_digest(stored_hash, hash_code(voter_id, code))


def lock_remaining_minutes(voter):
    """Minutes restantes avant la fin du verrouillage (0 si non verrouillé)."""
    if voter.locked_until and voter.locked_until > timezone.now():
        return max(1, int((voter.locked_until - timezone.now()).total_seconds() // 60) + 1)
    return 0


def register_failed_login(voter):
    voter.failed_logins = (voter.failed_logins or 0) + 1
    if voter.failed_logins >= MAX_FAILED_LOGINS:
        voter.locked_until = timezone.now() + timedelta(minutes=LOCK_MINUTES)
        voter.failed_logins = 0
    voter.save(update_fields=['failed_logins', 'locked_until'])


def reset_failed_logins(voter):
    if voter.failed_logins or voter.locked_until:
        voter.failed_logins = 0
        voter.locked_until = None
        voter.save(update_fields=['failed_logins', 'locked_until'])


# ----------------------------------------------------------------------------- attestation de vote
def receipt_reference(election_id, voter_id, voted_at):
    tag = _hmac(f'receipt:{election_id}:{voter_id}:{voted_at.isoformat()}')[:10].upper()
    return f'VES-{election_id}-{voter_id}-{tag}'


def parse_receipt_reference(ref):
    """Retourne (election_id, voter_id, tag) ou None si le format est invalide."""
    try:
        prefix, election_id, voter_id, tag = str(ref).strip().split('-')
        if prefix != 'VES':
            return None
        return int(election_id), int(voter_id), tag.upper()
    except (ValueError, AttributeError):
        return None


# ----------------------------------------------------------------------------- clés de poste / de bureau
def generate_field_key():
    """Clé d'accès d'un poste de vote ou d'un opérateur de bureau, du type 'K7QM-3XPD-9F'."""
    raw = ''.join(secrets.choice(ALPHABET) for _ in range(10))
    return f'{raw[:4]}-{raw[4:8]}-{raw[8:]}'


def hash_field_key(key):
    return _hmac(f'fieldkey:{normalize_code(key)}')
