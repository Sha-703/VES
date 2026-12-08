"""Mode hors ligne des postes de vote : chiffrement des bulletins sur l'appareil, déchiffrement à la synchronisation.

Principe : l'appareil reçoit la CLÉ PUBLIQUE de l'élection. Chaque vote y est chiffré (RSA-OAEP) puis rangé dans une file de
bulletins SÉPARÉE de la file des pointages, sans aucun lien entre les deux. Ainsi l'appareil ne contient jamais « qui a voté
pour qui », même s'il est volé. La clé privée reste sur le serveur (elle-même chiffrée avec la SECRET_KEY).
"""
import base64
import json
from hashlib import sha256

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from django.conf import settings


def _fernet():
    return Fernet(base64.urlsafe_b64encode(sha256(f'station-key:{settings.SECRET_KEY}'.encode()).digest()))


def ensure_station_keys(election):
    """Crée (une seule fois) la paire de clés de l'élection. Retourne la clé publique PEM."""
    if election.station_public_key and election.station_private_key:
        return election.station_public_key
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    public_pem = private.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    election.station_public_key = public_pem.decode()
    election.station_private_key = _fernet().encrypt(private_pem).decode()
    election.save(update_fields=['station_public_key', 'station_private_key'])
    return election.station_public_key


def decrypt_ballot(election, ciphertext_b64):
    """Retourne le contenu du bulletin {'c': id_candidat|None, 'n': aléa}. Lève ValueError si illisible."""
    try:
        private = serialization.load_pem_private_key(_fernet().decrypt(election.station_private_key.encode()), password=None)
        plain = private.decrypt(
            base64.b64decode(ciphertext_b64, validate=True),
            padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None),
        )
        data = json.loads(plain.decode())
        if not isinstance(data, dict) or 'c' not in data:
            raise ValueError('bulletin invalide')
        return data
    except Exception as exc:  # contenu falsifié, mauvaise clé, base64 invalide…
        raise ValueError('bulletin illisible') from exc
