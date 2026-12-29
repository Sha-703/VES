"""Stockage gratuit des photos de candidats sur Cloudinary.

Configuration (variables d'environnement ou backend/.env) :
    CLOUDINARY_CLOUD_NAME=...
    CLOUDINARY_API_KEY=...
    CLOUDINARY_API_SECRET=...

Sans ces trois variables, VES continue d'utiliser le stockage local (MEDIA_ROOT).
Aucune dépendance supplémentaire : l'upload signé utilise `requests` et `hashlib`.
"""
import hashlib
import os
import time

import requests
from rest_framework.exceptions import ValidationError


CLOUDINARY_FOLDER = 'ves/candidates'


def cloudinary_configured():
    return all(os.environ.get(k) for k in (
        'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'
    ))


def upload_candidate_photo(uploaded_file):
    """Envoie la photo sur Cloudinary et renvoie son URL HTTPS, ou None si non configuré."""
    if not cloudinary_configured():
        return None

    cloud_name = os.environ['CLOUDINARY_CLOUD_NAME'].strip()
    api_key = os.environ['CLOUDINARY_API_KEY'].strip()
    api_secret = os.environ['CLOUDINARY_API_SECRET'].strip()

    timestamp = int(time.time())
    to_sign = f'folder={CLOUDINARY_FOLDER}&timestamp={timestamp}{api_secret}'
    signature = hashlib.sha1(to_sign.encode('utf-8')).hexdigest()

    try:
        uploaded_file.seek(0)
        response = requests.post(
            f'https://api.cloudinary.com/v1_1/{cloud_name}/image/upload',
            data={
                'api_key': api_key,
                'timestamp': timestamp,
                'signature': signature,
                'folder': CLOUDINARY_FOLDER,
            },
            files={'file': (uploaded_file.name or 'photo', uploaded_file.read(), uploaded_file.content_type or 'image/jpeg')},
            timeout=20,
        )
        response.raise_for_status()
        return response.json().get('secure_url')
    except Exception as exc:
        raise ValidationError({'photo': f"Échec de l'envoi de la photo sur Cloudinary : {exc}"})
