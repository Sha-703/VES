
import os
import sys
from pathlib import Path

import dj_database_url
from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv(path):
    """Charge un fichier .env local (développement) sans écraser les variables déjà définies.

    Sur Render, les variables viennent du tableau de bord : aucun fichier .env n'est nécessaire.
    """
    if not path.is_file():
        return
    for line in path.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, _, value = line.partition('=')
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv(BASE_DIR / '.env')


def _env_bool(name, default=False):
    return os.environ.get(name, str(default)).strip().lower() in ('1', 'true', 'yes', 'oui')


def _env_list(name, default):
    return [item.strip() for item in os.environ.get(name, default).split(',') if item.strip()]


TESTING = 'test' in sys.argv

# En production, DEBUG doit être False (valeur par défaut)
DEBUG = _env_bool('DEBUG', False)

# Clé secrète : OBLIGATOIRE en production (sinon n'importe qui pourrait forger des sessions et des liens signés).
# Générer une clé :  python -c "import secrets; print(secrets.token_urlsafe(64))"
_INSECURE_KEYS = ('', 'dev-secret-change-me', 'CHANGE_ME')
SECRET_KEY = os.environ.get('SECRET_KEY', 'dev-secret-change-me')
if SECRET_KEY in _INSECURE_KEYS and not DEBUG and not TESTING:
    raise ImproperlyConfigured(
        "SECRET_KEY manquante ou par défaut. Définissez une vraie clé secrète dans les variables d'environnement "
        "(Render : onglet Environment). Pour générer une clé : python -c \"import secrets; print(secrets.token_urlsafe(64))\""
    )

# Hôtes autorisés : variable ALLOWED_HOSTS (séparés par des virgules) ; Render fournit RENDER_EXTERNAL_HOSTNAME.
ALLOWED_HOSTS = _env_list('ALLOWED_HOSTS', 'ves-mg2a.onrender.com,localhost,127.0.0.1')
if os.environ.get('RENDER_EXTERNAL_HOSTNAME'):
    ALLOWED_HOSTS.append(os.environ['RENDER_EXTERNAL_HOSTNAME'])

# Pendant le développement local, les emails sont affichés dans la console pour rendre les liens de vérification visibles
# Configuration des emails
# Ordre de priorité :
# 1. Si la variable d'environnement EMAIL_BACKEND est définie, l'utiliser.
# 2. Si DEBUG=True, utiliser le backend console pour le développement local.
# 3. Sinon, utiliser le backend SMTP et lire les paramètres SMTP depuis les variables d'environnement.
if os.environ.get('EMAIL_BACKEND'):
    EMAIL_BACKEND = os.environ.get('EMAIL_BACKEND')
elif DEBUG:
    EMAIL_BACKEND = 'django.core.mail.backends.console.EmailBackend'
else:
    EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'

# Adresse d'expédition par défaut
DEFAULT_FROM_EMAIL = os.environ.get('DEFAULT_FROM_EMAIL', 'no-reply@ves')

# Paramètres SMTP (utilisés lorsque EMAIL_BACKEND est SMTP)
EMAIL_HOST = os.environ.get('EMAIL_HOST', '')
EMAIL_PORT = int(os.environ.get('EMAIL_PORT', 587)) if os.environ.get('EMAIL_PORT') else 587
EMAIL_USE_TLS = os.environ.get('EMAIL_USE_TLS', 'True').lower() in ('1','true','yes')
EMAIL_HOST_USER = os.environ.get('EMAIL_HOST_USER', '')
EMAIL_HOST_PASSWORD = os.environ.get('EMAIL_HOST_PASSWORD', '')

# Configuration Twilio (à définir comme variables d'environnement en production)
# Ne jamais enregistrer de secrets dans le dépôt. Utilisez votre shell ou un gestionnaire de secrets.
TWILIO_ACCOUNT_SID = os.environ.get('TWILIO_ACCOUNT_SID', '')
TWILIO_AUTH_TOKEN = os.environ.get('TWILIO_AUTH_TOKEN', '')
TWILIO_FROM_NUMBER = os.environ.get('TWILIO_FROM_NUMBER', '')
TWILIO_VERIFY_SERVICE_SID = os.environ.get('TWILIO_VERIFY_SERVICE_SID', '')

INSTALLED_APPS = [
    'kora',  # avant django.contrib.admin : thème et dashboard modernes de l'admin
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'rest_framework',
    'rest_framework.authtoken',
    'corsheaders',
    'import_export',
    'elections_app',
]

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'whitenoise.middleware.WhiteNoiseMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'elections_project.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'elections_project.wsgi.application'

# Base de données : PostgreSQL via DATABASE_URL (Neon, Render, Supabase…) ; SQLite locale si la variable est absente.
# Pendant les tests, on n'utilise JAMAIS la base distante : SQLite, ou TEST_DATABASE_URL si on veut tester sur PostgreSQL.
_database_url = os.environ.get('TEST_DATABASE_URL') if TESTING else os.environ.get('DATABASE_URL')
if _database_url:
    DATABASES = {'default': dj_database_url.parse(
        _database_url,
        conn_max_age=int(os.environ.get('DB_CONN_MAX_AGE', '60')),  # réutilise les connexions (moins de latence)
        conn_health_checks=True,
    )}
    # Avec le « pooler » de Neon (PgBouncer en mode transaction), les curseurs côté serveur ne sont pas supportés
    if 'pooler' in (DATABASES['default'].get('HOST') or ''):
        DATABASES['default']['DISABLE_SERVER_SIDE_CURSORS'] = True
else:
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': BASE_DIR / 'db.sqlite3',
        }
    }

AUTH_PASSWORD_VALIDATORS = []

# Hachage rapide UNIQUEMENT pendant les tests. (Avant, ce réglage dépendait de DEBUG : dangereux maintenant que DEBUG se règle
# par variable d'environnement — il aurait empêché de vérifier les mots de passe existants et affaibli les nouveaux.)
if TESTING:
    PASSWORD_HASHERS = [
        'django.contrib.auth.hashers.MD5PasswordHasher',
    ]

LANGUAGE_CODE = 'fr'
# Kinshasa local time zone (République démocratique du Congo)
# See the IANA tz database name: Africa/Kinshasa
TIME_ZONE = 'Africa/Kinshasa'
USE_I18N = True
USE_TZ = True
# Personnalisation de l'administration Django via Kora (thème moderne, dashboard, Ctrl+K, exports)
KORA = {
    'brand': 'VES — Vote Électronique Sûr',
    'accent': '#0069d9',
    'dashboard': True,
    'command_palette': True,
}

STATIC_URL = '/static/'
MEDIA_URL = '/media/'
MEDIA_ROOT = BASE_DIR / 'media'
# Directory where `collectstatic` will collect static files for production.
# In Docker/Render we'll default to /app/static via environment or use a repo-local folder.
STATIC_ROOT = Path(os.environ.get('STATIC_ROOT', BASE_DIR / 'staticfiles'))

# Use WhiteNoise for serving static files in production.
STATICFILES_STORAGE = 'whitenoise.storage.CompressedManifestStaticFilesStorage'
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Allow local frontend dev
# Restrict CORS origins in production. During local development we allow all origins
# to make it easy to run the frontend with Vite (dev server) and the backend locally.
# In production, set the environment variable `CORS_ALLOWED_ORIGINS` to a comma-separated
# list of allowed origins (for example: `https://vote-electronique-sur.onrender.com`).
if DEBUG:
    CORS_ALLOW_ALL_ORIGINS = True
else:
    CORS_ALLOW_ALL_ORIGINS = False
    # Read allowed origins from env var or default to the known frontend origin
    _cors_origins = os.environ.get('CORS_ALLOWED_ORIGINS', 'https://vote-electronique-sur.onrender.com')
    CORS_ALLOWED_ORIGINS = [o.strip() for o in _cors_origins.split(',') if o.strip()]
# Allow sending cookies if needed (disabled by default). Configure via env var.
CORS_ALLOW_CREDENTIALS = os.environ.get('CORS_ALLOW_CREDENTIALS', 'False').lower() in ('1', 'true', 'yes')
# Configure CSRF trusted origins for cross-site protection (comma-separated)
CSRF_TRUSTED_ORIGINS = _env_list('CSRF_TRUSTED_ORIGINS', 'https://vote-electronique-sur.onrender.com,https://ves-mg2a.onrender.com')

# REST Framework configuration
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': [
        # Token DRF avec durée de vie limitée (voir AUTH_TOKEN_TTL_HOURS)
        'elections_app.auth.ExpiringTokenAuthentication',
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
    ],
    # Anti force-brute sur la connexion institution (par IP)
    'DEFAULT_THROTTLE_RATES': {
        'login': os.environ.get('LOGIN_THROTTLE_RATE', '20/min'),
        'register': os.environ.get('REGISTER_THROTTLE_RATE', '120/min'),
    },
    # Nombre de proxies devant l'application (Render = 1) pour lire la vraie IP du client
    'NUM_PROXIES': int(os.environ.get('NUM_PROXIES', '1')),
}

# Durée de validité des tokens d'API (institution et électeur)
AUTH_TOKEN_TTL_HOURS = int(os.environ.get('AUTH_TOKEN_TTL_HOURS', '24'))

# Justificatifs privés (photos des procès-verbaux papier) : jamais servis publiquement.
# Attention : sur un hébergement à disque éphémère (Render gratuit), prévoir un stockage persistant.
PRIVATE_MEDIA_ROOT = os.environ.get('PRIVATE_MEDIA_ROOT', str(BASE_DIR / 'private_media'))
