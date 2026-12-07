# VES — Vote Électronique Sûr

Project: VES (Vote Électronique Sûr)

Stack:
- Backend: Django + Django REST Framework
- Frontend: React (Vite)

But: this scaffold is minimal. Follow "How to run" below.

How to run (dev):
1. Backend
   - cd backend
   - python -m venv .venv
   - .\.venv\Scripts\Activate.ps1
   - pip install -r requirements.txt
   - python manage.py migrate
   - python manage.py createsuperuser
   - python manage.py runserver

2. Frontend
   - cd frontend
   - npm install
   - npm run dev

This project (VES) provides simple models: Election, Candidate, Voter, Vote and basic API endpoints.

## Tests

- Backend : `cd backend && python manage.py test elections_app` (70 tests : vote, anonymat des bulletins, permissions, résultats, codes d'accès, gel d'élection, attestations, procès-verbal, rappels)
- Frontend : `cd frontend && npm run build`

## Variables d'environnement utiles

| Variable | Rôle | Défaut |
|---|---|---|
| `AUTH_TOKEN_TTL_HOURS` | Durée de validité des tokens (institution et électeur) | `24` |
| `LOGIN_THROTTLE_RATE` | Limite de tentatives de connexion institution (par IP) | `20/min` |
| `NUM_PROXIES` | Nombre de proxies devant l'API (Render = 1), pour lire la vraie IP | `1` |
| `VITE_API_BASE_URL` | URL de l'API (frontend) | URL Render actuelle |
| `VITE_GOOGLE_CLIENT_ID` | Identifiant client Google OAuth (frontend) | identifiant actuel |

## Sécurité du vote (résumé)

- L'électeur est identifié par son token, jamais par un paramètre de la requête.
- `Vote` = émargement (qui a voté). `Ballot` = bulletin anonyme (pour qui), sans lien avec l'électeur.
- Résultats et statistiques réservés à l'institution organisatrice.

## Accès institution

Sur la page d'accueil, seul l'espace électeur est visible. Sur ordinateur, **Ctrl + Espace** affiche (ou masque) l'espace institution et **Échap** le masque. Sur téléphone/tablette, **5 appuis rapides (en 2 s) sur le titre « VES »** font la même chose. Ce n'est qu'une discrétion d'interface : la vraie protection reste côté serveur (mot de passe, limitation des tentatives, tokens à durée limitée). L'adresse `/#/institution/login` reste accessible directement.

## Fonctionnalités de confiance (vote)

- **Codes d'accès individuels** : l'institution génère un code par électeur (CSV, affiché une seule fois ; seule l'empreinte HMAC est stockée), puis peut exiger ce code à la connexion. 5 essais ratés = compte bloqué 15 minutes.
- **Gel de l'élection** : dès qu'elle est ouverte ou a reçu un vote, le type de scrutin, les seuils, la date de début et les candidats ne changent plus. Seule la prolongation de la clôture reste possible, avec un motif obligatoire tracé dans le journal. Une élection qui a reçu des votes ne peut pas être supprimée.
- **Attestation de participation** : après le vote, l'électeur reçoit une référence (HMAC) et une page imprimable, sans le choix exprimé. Une page publique `/#/verify` vérifie l'authenticité d'une référence. Un email de confirmation (sans le choix) est envoyé si l'électeur a déclaré une adresse.
- **Procès-verbal PDF** (provisoire pendant le vote, final après) avec empreinte SHA-256 des résultats et des bulletins ; l'empreinte peut être recalculée dans VES pour détecter toute modification ultérieure.
- **Journal d'audit** par élection (consultable, exportable en CSV) : ouverture/fermeture, prolongations, modifications, candidats, codes, rappels, PV. Il n'enregistre jamais le choix des électeurs.
- **Rappels aux non-votants** (email, 1 par heure maximum) et message prêt à copier pour WhatsApp/SMS.
