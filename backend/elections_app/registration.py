"""Inscription des électeurs par lien : formulaire configurable, rapprochement avec la liste, connexion.

Format de `Election.registration_fields` : liste de
    {'key', 'label', 'type' (text|email|phone|number|date|select), 'required', 'login', 'options'?}
Clés standard : identifier (clé unique, toujours requise et utilisée pour se connecter), name, email, phone.
Toute autre clé est un champ personnalisé stocké dans `Voter.extra`.
"""
import re
import unicodedata

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db.models import Q
from django.utils import timezone

STANDARD_KEYS = ('identifier', 'name', 'email', 'phone')
FIELD_TYPES = ('text', 'email', 'phone', 'number', 'date', 'select')
KEY_RE = re.compile(r'^[a-z][a-z0-9_]{0,30}$')
MAX_FIELDS = 12


# ------------------------------------------------------------------------------ configuration
def validate_fields_config(fields):
    """Valide le formulaire conçu par l'organisateur. Retourne (liste nettoyée, message d'erreur|None)."""
    if not isinstance(fields, list) or not fields:
        return None, "Le formulaire doit contenir au moins le champ d'identification."
    if len(fields) > MAX_FIELDS:
        return None, f'Au plus {MAX_FIELDS} champs.'
    clean, seen = [], set()
    for raw in fields:
        if not isinstance(raw, dict):
            return None, 'Champ invalide.'
        key = str(raw.get('key', '')).strip()
        label = str(raw.get('label', '')).strip()
        ftype = raw.get('type', 'text')
        if not KEY_RE.match(key) or key in seen:
            return None, f"Clé de champ invalide ou en double : « {key} »."
        if not label or len(label) > 60:
            return None, f"Le champ « {key} » doit avoir un libellé (60 caractères maximum)."
        if ftype not in FIELD_TYPES:
            return None, f"Type inconnu pour « {label} »."
        field = {'key': key, 'label': label, 'type': ftype, 'required': bool(raw.get('required')), 'login': bool(raw.get('login'))}
        if ftype == 'select':
            options = [str(o).strip() for o in (raw.get('options') or []) if str(o).strip()]
            if not 2 <= len(options) <= 20:
                return None, f"« {label} » : indiquez de 2 à 20 choix."
            field['options'] = options
        if key == 'identifier':
            field.update(required=True, login=True)
        if field['login'] and ftype == 'select':
            return None, 'Un champ à choix ne peut pas servir à se connecter.'
        seen.add(key)
        clean.append(field)
    if 'identifier' not in seen:
        return None, "Le champ d'identification (clé « identifier ») est obligatoire."
    if not any(f['login'] for f in clean):
        return None, 'Au moins un champ doit servir à se connecter.'
    return clean, None


def login_keys(election):
    return [f['key'] for f in election.registration_fields if f.get('login')]


# ------------------------------------------------------------------------------ normalisation
def _strip_accents(text):
    return ''.join(c for c in unicodedata.normalize('NFKD', str(text)) if not unicodedata.combining(c))


def norm(text):
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]+', ' ', _strip_accents(text).lower())).strip()


GMAIL_DOMAINS = frozenset({'gmail.com', 'googlemail.com'})


def norm_email(value):
    """Canonise une adresse email pour l'unicité par élection.

    - minuscules et espaces retirés ;
    - alias « +tag » retirés pour tous les domaines ;
    - points ignorés et googlemail.com unifié vers gmail.com (comportement de Gmail).
    """
    value = str(value or '').strip().lower()
    if '@' not in value:
        return value
    local, domain = value.rsplit('@', 1)
    local = local.split('+', 1)[0]
    if domain in GMAIL_DOMAINS:
        local = local.replace('.', '')
        domain = 'gmail.com'
    return f'{local}@{domain}'


def is_disposable_email(value):
    """Vrai si le domaine appartient à la liste des fournisseurs d'emails jetables."""
    from elections_app.disposable_domains import DISPOSABLE_DOMAINS
    domain = str(value or '').strip().lower().rsplit('@', 1)[-1]
    return domain in DISPOSABLE_DOMAINS or any(domain.endswith('.' + d) for d in DISPOSABLE_DOMAINS)


def same_value(key, ftype, a, b):
    """Comparaison tolérante : accents, majuscules, ordre des mots d'un nom, format d'un téléphone."""
    if ftype == 'phone':
        da, db = re.sub(r'\D', '', str(a)), re.sub(r'\D', '', str(b))
        return bool(da and db) and da[-9:] == db[-9:]
    if key == 'name':
        return sorted(norm(a).split()) == sorted(norm(b).split())
    return norm(a) == norm(b)


def get_value(voter, key):
    if key in STANDARD_KEYS:
        return getattr(voter, key, '') or ''
    return (voter.extra or {}).get(key, '') or ''


def set_value(voter, key, value):
    if key in STANDARD_KEYS:
        setattr(voter, key, value)
    else:
        extra = dict(voter.extra or {})
        extra[key] = value
        voter.extra = extra


def validate_value(field, value):
    """Retourne (valeur nettoyée, erreur|None) pour une saisie d'électeur."""
    value = str(value or '').strip()
    if not value:
        return '', None
    if len(value) > 200:
        return value, f"« {field['label']} » est trop long."
    ftype = field['type']
    if ftype == 'email':
        try:
            validate_email(value)
        except DjangoValidationError:
            return value, f"« {field['label']} » : adresse email invalide."
    elif ftype == 'phone' and len(re.sub(r'\D', '', value)) < 8:
        return value, f"« {field['label']} » : numéro de téléphone invalide."
    elif ftype == 'number' and not re.fullmatch(r'-?\d+([.,]\d+)?', value):
        return value, f"« {field['label']} » doit être un nombre."
    elif ftype == 'select' and value not in field.get('options', []):
        return value, f"« {field['label']} » : choix invalide."
    elif ftype == 'date' and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        return value, f"« {field['label']} » : date invalide."
    return value, None


# ------------------------------------------------------------------------------ liste électorale
def roll_voters(election):
    """Électeurs autorisés à voter dans cette élection (utilisé par la connexion par lien, le poste de vote, etc.)."""
    from elections_app.models import Voter
    base = Voter.objects.filter(institution=election.institution, eligible=True)
    if election.registration_mode == 'open' or election.restrict_voters:
        return base.filter(election_eligibilities__election=election, election_eligibilities__status='approved')
    return base.filter(Q(election__isnull=True) | Q(election=election))


def find_voter(election, key_value):
    key_value = str(key_value or '').strip()
    if not key_value:
        return None
    return roll_voters(election).filter(identifier__iexact=key_value).order_by('-id').first()


def registration_window_state(election, now=None):
    """('open'|'not_started'|'ended'|'full'|'disabled', message)"""
    now = now or timezone.now()
    if election.registration_mode == 'closed':
        return 'disabled', "Les inscriptions ne sont pas ouvertes pour ce vote."
    if election.registration_start and now < election.registration_start:
        return 'not_started', "Les inscriptions n'ont pas encore commencé."
    if election.registration_end and now > election.registration_end:
        return 'ended', 'Les inscriptions sont terminées.'
    if election.registration_max:
        from elections_app.models import ElectionVoterEligibility
        taken = ElectionVoterEligibility.objects.filter(election=election, source='link').exclude(status='rejected').count()
        if taken >= election.registration_max:
            return 'full', "Le nombre maximum d'inscrits est atteint."
    return 'open', ''
