# Passer VES sur PostgreSQL (Neon) — mode d'emploi

> Aucun secret ne doit jamais être écrit dans un fichier du dépôt. Le mot de passe de la base vit **uniquement** dans les
> variables d'environnement (fichier `.env` local ignoré par Git, et onglet *Environment* de Render).

## 0. Une fois : sécuriser l'accès
1. Dans la console Neon : **Roles → neondb_owner → Reset password** (si l'ancienne URL a été partagée quelque part).
2. Copiez la nouvelle chaîne de connexion **« Pooled connection »** (le nom d'hôte contient `-pooler`).

## 1. En local (sur votre ordinateur)
```bash
cd backend
cp .env.example .env          # puis éditez .env : SECRET_KEY=..., DATABASE_URL=postgresql://...
pip install -r requirements.txt
python manage.py migrate      # crée toutes les tables dans Neon
```
Générer une clé secrète : `python -c "import secrets; print(secrets.token_urlsafe(64))"`

## 2. Reprendre les données de l'ancienne base SQLite (si vous en avez à conserver)
Faites-le sur **une copie** du dépôt, avec `DATABASE_URL` **vide** pour la première étape :
```bash
# a) mettre la base SQLite à jour puis l'exporter
DEBUG=True DATABASE_URL= python manage.py migrate
DEBUG=True DATABASE_URL= python manage.py dumpdata --natural-foreign --natural-primary \
  -e contenttypes -e auth.permission -e sessions -e admin.logentry --indent 0 -o data.json

# b) l'importer dans Neon (DATABASE_URL défini dans .env)
python manage.py migrate
python manage.py loaddata data.json
```
Contrôlé en test : 219 objets importés, numérotation des nouveaux enregistrements correcte. Supprimez `data.json` ensuite
(il contient des données personnelles).

## 3. Sur Render
Dans le service du backend → **Environment** :

| Variable | Valeur |
|---|---|
| `DATABASE_URL` | la chaîne Neon (pooled) |
| `SECRET_KEY` | une clé aléatoire (voir ci-dessus) |
| `DEBUG` | `False` |
| `ALLOWED_HOSTS` | `ves-mg2a.onrender.com` (votre domaine, pas `*`) |
| `CORS_ALLOWED_ORIGINS` | l'adresse du site frontend |
| `FRONTEND_URL` | l'adresse du site frontend |

Le démarrage exécute `migrate` automatiquement. **Sans `SECRET_KEY`, le serveur refuse de démarrer** (volontairement).
Frontend : `VITE_API_BASE_URL` = `https://ves-mg2a.onrender.com` (**sans** `/api/` à la fin, l'application l'ajoute).

## 4. Bon à savoir
- **Région** : mettez le serveur Render et la base Neon dans la **même région** (ex. Oregon ↔ `us-west-2`), sinon chaque requête SQL paie la latence entre les deux.
  Pour des utilisateurs en RDC, une région européenne est généralement plus proche ; un projet Neon se recrée en quelques minutes.
- **Plan gratuit Neon** : la base se met en veille après 5 minutes d'inactivité (réveil en moins d'une seconde) et l'historique
  de restauration est court. Pour un vrai scrutin : plan payant sans mise en veille + serveur Render toujours allumé.
- **Photos** (candidats, procès-verbaux) : elles sont encore stockées sur le disque du serveur, effacé à chaque redéploiement
  sur l'offre gratuite. Prévoir un stockage d'objets (S3, Cloudflare R2, Cloudinary…) avant un vrai scrutin.
- **Tests sur PostgreSQL** : `TEST_DATABASE_URL=postgresql://... python manage.py test` (jamais sur la base de production).
