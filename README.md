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

- Backend : `cd backend && python manage.py test elections_app` (200 tests : vote, anonymat des bulletins, permissions, résultats, codes d'accès, gel d'élection, attestations, procès-verbal, rappels)
- Frontend : `cd frontend && npm run build`

## Variables d'environnement utiles

> Base de données PostgreSQL (Neon) et déploiement : voir `backend/MIGRATION_POSTGRES.md`. `.env.example` liste toutes les variables.

| Variable | Rôle | Défaut |
|---|---|---|
| `DATABASE_URL` | Chaîne PostgreSQL (vide = SQLite locale) | — |
| `SECRET_KEY` | Clé secrète, **obligatoire en production** | — |
| `DEBUG` | Mode développement | `False` |
| `ALLOWED_HOSTS` | Hôtes autorisés (séparés par des virgules) | domaine Render |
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

Sur la page d'accueil, seul l'espace électeur est visible. **Ctrl + Espace** affiche (ou masque) l'espace institution et **Échap** le masque ; le titre et le logo ne sont pas cliquables. Ce n'est qu'une discrétion d'interface : la vraie protection reste côté serveur (mot de passe, limitation des tentatives, tokens à durée limitée). L'adresse `/#/institution/login` reste accessible directement.

## Fonctionnalités de confiance (vote)

- **Codes d'accès individuels** : l'institution génère un code par électeur (CSV, affiché une seule fois ; seule l'empreinte HMAC est stockée), puis peut exiger ce code à la connexion. 5 essais ratés = compte bloqué 15 minutes.
- **Gel de l'élection** : dès qu'elle est ouverte ou a reçu un vote, le type de scrutin, les seuils, la date de début et les candidats ne changent plus. Seule la prolongation de la clôture reste possible, avec un motif obligatoire tracé dans le journal. Une élection qui a reçu des votes ne peut pas être supprimée.
- **Attestation de participation** : après le vote, l'électeur reçoit une référence (HMAC) et une page imprimable, sans le choix exprimé. Une page publique `/#/verify` vérifie l'authenticité d'une référence. Un email de confirmation (sans le choix) est envoyé si l'électeur a déclaré une adresse.
- **Procès-verbal PDF** (provisoire pendant le vote, final après) avec empreinte SHA-256 des résultats et des bulletins ; l'empreinte peut être recalculée dans VES pour détecter toute modification ultérieure.
- **Journal d'audit** par élection (consultable, exportable en CSV) : ouverture/fermeture, prolongations, modifications, candidats, codes, rappels, PV. Il n'enregistre jamais le choix des électeurs.
- **Rappels aux non-votants** (email, 1 par heure maximum) et message prêt à copier pour WhatsApp/SMS.

## Ouvrir le vote à tout organisateur

- **Lien du vote** (`/#/e/<slug>`, avec QR code et affiche imprimable) : page publique du vote, inscription et connexion.
- **Trois modes de liste** : *fermée* (liste importée), *hybride* (le lien complète la liste importée : l'électeur retrouve son nom et ajoute email/téléphone), *libre* (toute personne peut s'inscrire ; validation automatique ou manuelle ; chacun reçoit un code d'accès personnel affiché une seule fois).
- **Formulaire d'inscription conçu par l'organisateur** : matricule, nom, email, téléphone, champs personnalisés (texte, nombre, date, liste de choix). Les champs cochés « Connexion » sont ceux demandés pour voter. Dates d'ouverture/fermeture, nombre maximum d'inscrits, texte d'accueil.

## Électeurs sans téléphone

- **Numéro de candidat** : le même numéro sur l'écran, les affiches, le bulletin papier, les résultats et le PV.
- **Poste de vote assisté** (`/#/station`) : l'organisateur crée des postes et remet une clé à chaque agent. L'agent retrouve l'électeur sur la liste, le pointe (remplace la signature, empêche le double vote), puis l'électeur vote seul sur l'écran (borne plein écran, gros boutons, confirmation). Feuille d'émargement et liste électorale à signer en PDF.
- **Résultats papier** (`/#/bureau`) : chaque bureau a deux opérateurs qui saisissent indépendamment les chiffres du procès-verbal (avec photo du PV). Validé seulement si les deux saisies concordent ; divergence arbitrée par l'organisateur avec motif obligatoire. Contrôles : total ≤ signatures, total général ≤ inscrits. Les résultats sont « provisoires » tant que tous les bureaux ne sont pas validés ; le PV détaille électronique / papier par bureau, et l'empreinte d'intégrité couvre aussi le papier.
- **Mode hors ligne** : le poste télécharge la liste et une clé publique, fonctionne sans internet (rechargement possible grâce au service worker), chiffre chaque bulletin sur l'appareil et le range dans une file séparée de celle des pointages (aucun lien électeur/choix sur l'appareil). Synchronisation automatique au retour d'internet : pointages d'abord, puis bulletins, avec garde-fou anti-bourrage (bulletins acceptés ≤ pointages acceptés).

### Limites connues
- Le mode hors ligne exige **https** (ou localhost) pour le chiffrement du navigateur, et un téléchargement préalable des données.
- Si un électeur pointé hors ligne a aussi voté ailleurs, son pointage est refusé à la synchronisation et un bulletin du poste est écarté (lequel ? impossible à savoir, c'est le prix du secret) : l'intégrité (autant de bulletins que de votants) est préservée, et l'écart est signalé.
- Les justificatifs papier sont stockés dans `PRIVATE_MEDIA_ROOT` : sur un hébergement à disque éphémère (Render gratuit), prévoir un stockage persistant.
- Les postes de vote et les chiffres papier reposent sur l'honnêteté des agents : VES contrôle (double saisie, émargement, journal) mais ne peut pas prouver.

## Second tour dans la même élection

Pour un scrutin à deux tours, le second tour se déroule dans **la même élection** (mêmes électeurs, mêmes liens, postes et bureaux à recréer pour le tour 2) :
- **Ouverture** (page des résultats → « Ouvrir le 2e tour ») : le tour 1 doit être fermé, tous les bureaux papier du tour 1 validés ; les qualifiés sont proposés (2 premiers, ou choix manuel en cas d'égalité) ; si un candidat a déjà la majorité, il faut forcer avec un motif.
- **Un vote par électeur et par tour** ; seuls les candidats qualifiés sont proposés (en ligne, au poste, hors ligne, papier). Les numéros ne changent jamais.
- **Résultats séparés par tour** (onglets « Tour 1 / Tour 2 ») ; le tour 1 reste intact. Le procès-verbal et l'empreinte d'intégrité couvrent les deux tours. Attestations de vote par tour.
- **Postes hors ligne** : les éléments portent le tour ; ceux du tour 1 sont encore acceptés après l'ouverture du tour 2 (fenêtre du tour 1 archivée). Pensez à **synchroniser tous les postes avant d'ouvrir le tour 2**.

## Photos des candidats : stockage gratuit sur Cloudinary

Par défaut, les photos sont enregistrées sur le disque du serveur (`MEDIA_ROOT`), ce qui les perd à chaque redéploiement sur une offre gratuite (Render). Pour les stocker gratuitement et durablement sur **Cloudinary** (plan Free : 25 crédits/mois, largement suffisant pour des photos de candidats) :

1. Crée un compte gratuit sur https://cloudinary.com/users/register_free
2. Dans le tableau de bord **Cloudinary**, relève les trois valeurs de la section *Product Settings* :
   - **Cloud Name**
   - **API Key**
   - **API Secret**
3. Copie `backend/.env.example` vers `backend/.env` (déjà fait en local) et renseigne :
   ```
   CLOUDINARY_CLOUD_NAME=ton_cloud_name
   CLOUDINARY_API_KEY=ta_cle_api
   CLOUDINARY_API_SECRET=ton_secret_api
   ```
   Sur **Render**, ajoute ces trois variables dans *Environment* (ne jamais les committer dans Git).
4. Redémarre le backend. Dès que les trois variables sont présentes, chaque photo ajoutée ou modifiée depuis « Gérer les candidats » est envoyée sur Cloudinary dans le dossier `ves/candidates`, et seule l'URL HTTPS est enregistrée dans la base. Les photos existantes restent inchangées.
5. Vérification : ajoute un candidat avec photo, puis regarde l'onglet *Media Library* de Cloudinary — la photo doit apparaître dans `ves/candidates`.

Notes :
- Aucune dépendance Python supplémentaire n'est requise : l'upload signé utilise `requests` (déjà installé).
- Les clés Cloudinary restent **côté serveur** : le navigateur n'en reçoit jamais.
- Si une variable manque, VES retombe automatiquement sur le stockage local, sans erreur.
- Les photos des procès-verbaux papier restent, elles, dans `PRIVATE_MEDIA_ROOT` (non publiques) : prévoir un stockage persistant séparé avant un scrutin réel.

## Validation de l'inscription par email (mode inscription libre)

Quand un serveur **SMTP est configuré** (`EMAIL_HOST` + `EMAIL_HOST_USER`, voir `.env.example`), une personne qui s'inscrit via le lien public avec une adresse email reçoit d'abord un **email de confirmation** contenant un lien personnel (`/#/e/<slug>/verify-email?token=…`) :

1. L'inscription est créée en attente (`email_verification_required`) ; **aucun code d'accès n'est envoyé ni affiché** à ce stade, et la connexion est refusée.
2. En cliquant sur le lien, l'adresse est vérifiée :
   - si la validation automatique est activée, l'inscription passe « Accepté » et le **code d'accès personnel** est envoyé par email ;
   - si la validation manuelle est choisie, l'inscription reste « En attente » jusqu'à l'accord de l'organisateur, puis le code est envoyé.
3. Sans SMTP configuré (développement local en backend console), l'ancien comportement s'applique : code affiché une seule fois à l'inscription.

Cela confirme que l'adresse email appartient bien à la personne qui s'inscrit, mais **ne prouve pas son identité réelle** (voir la section sur les limites de l'inscription libre).

## Tâches à faire plus tard — autres types de scrutin

Aujourd'hui `Election.scrutin_type` ne propose que `majoritaire_1tour` et `majoritaire_2tours`. Voici les évolutions notées pour plus tard, par ordre de complexité :

1. **Référendum Oui / Non (avec quorum optionnel)** — *le plus simple*
   - Modifier le bulletin pour accepter `oui` / `non` au lieu d'un `candidate_id`, adapter le dépouillement (`full_tally`), les résultats, le PV et l'écran de vote.
   - Ajouter un quorum de participation optionnel (pourcentage d'électeurs inscrits) et son statut dans les résultats.

2. **Plurinominal / plusieurs postes (ex. élire un bureau complet en une seule élection)** — *le plus utile pour une institution étudiante/associative*
   - Permettre plusieurs postes (ou plusieurs sièges) au sein d'une même élection, avec un bulletin par poste ou une sélection multiple de candidats.
   - Adapter la liste des candidats, le bulletin papier, le décompte, les résultats par poste et le procès-verbal.

3. **Proportionnelle avec listes et sièges** — *le plus lourd*
   - Nouveaux modèles `PartyList`, `Seat` ; moteur de répartition des sièges (quotient de Hare/Droop, seuil électoral, répartition des restes).
   - Bulletins papier et écran de vote adaptés aux listes (bloquées ou panachées), PV et journal d'audit mis à jour.

À noter : ces évolutions toucheront le modèle `Ballot`, `full_tally`, les sérialiseurs de résultats, les pages de vote/résultats et les bulletins papier ; elles doivent être précédées de tests de non-régression sur le scrutin majoritaire actuel.
