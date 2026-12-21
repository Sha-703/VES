#!/usr/bin/env bash
set -e

PORT=${PORT:-8000}

echo "Running Django migrations..."
python manage.py migrate --noinput

echo "Collecting static files..."
python manage.py collectstatic --noinput

echo "Starting Gunicorn on port ${PORT}..."
# Plusieurs processus + threads : indispensable pour absorber les pics de connexions (possible depuis PostgreSQL).
# Réglables par variables : WEB_CONCURRENCY (processus), GUNICORN_THREADS, GUNICORN_TIMEOUT.
exec gunicorn elections_project.wsgi:application --bind 0.0.0.0:${PORT} \
  --workers "${WEB_CONCURRENCY:-2}" --threads "${GUNICORN_THREADS:-4}" --timeout "${GUNICORN_TIMEOUT:-60}" --access-logfile -
