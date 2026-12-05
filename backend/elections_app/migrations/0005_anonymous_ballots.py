"""Sépare le bulletin (anonyme) de l'émargement (qui a voté).

1. Crée `Ballot` (sans lien avec l'électeur) et le lien explicite `Voter.user`.
2. Copie les anciens votes vers `Ballot` : mélangés au hasard, horodatage arrondi à l'heure,
   pour qu'on ne puisse plus rapprocher un bulletin d'un électeur après coup.
3. Retire `candidate` de `Vote` et efface `candidate_id` des anciennes entrées d'audit `vote_cast`.

ATTENTION : l'opération est à sens unique pour les données. Le retour arrière recrée le champ
`Vote.candidate` vide ; le lien électeur -> candidat n'est volontairement pas reconstituable.
"""
import random
import uuid

from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


def split_votes(apps, schema_editor):
    Vote = apps.get_model('elections_app', 'Vote')
    Ballot = apps.get_model('elections_app', 'Ballot')
    AuditLog = apps.get_model('elections_app', 'AuditLog')

    rows = list(Vote.objects.exclude(election__isnull=True).values_list('election_id', 'candidate_id', 'timestamp'))
    random.SystemRandom().shuffle(rows)
    Ballot.objects.bulk_create(
        [
            Ballot(
                id=uuid.uuid4(),
                election_id=election_id,
                candidate_id=candidate_id,
                cast_hour=ts.replace(minute=0, second=0, microsecond=0),
            )
            for election_id, candidate_id, ts in rows
        ],
        batch_size=500,
    )

    # Efface le lien électeur -> candidat conservé dans le journal d'audit.
    batch = []
    for log in AuditLog.objects.filter(action='vote_cast').iterator():
        if isinstance(log.detail, dict) and 'candidate_id' in log.detail:
            log.detail = {k: v for k, v in log.detail.items() if k != 'candidate_id'}
            batch.append(log)
        if len(batch) >= 500:
            AuditLog.objects.bulk_update(batch, ['detail'])
            batch = []
    if batch:
        AuditLog.objects.bulk_update(batch, ['detail'])


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ('elections_app', '0004_add_election_fk_to_voter'),
    ]

    operations = [
        migrations.CreateModel(
            name='Ballot',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('cast_hour', models.DateTimeField()),
                ('candidate', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='ballots', to='elections_app.candidate')),
                ('election', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='ballots', to='elections_app.election')),
            ],
        ),
        migrations.AddField(
            model_name='voter',
            name='user',
            field=models.OneToOneField(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='voter_profile', to=settings.AUTH_USER_MODEL),
        ),
        migrations.RunPython(split_votes, migrations.RunPython.noop),
        migrations.RemoveField(
            model_name='vote',
            name='candidate',
        ),
    ]
