from datetime import timedelta
from unittest import mock

from django.contrib.auth.models import User
from django.core import mail
from django.test import override_settings
from django.utils import timezone

from elections_app.models import AuditLog, Ballot, Election, Institution, Vote
from elections_app.tests.test_receipts import SyncThread
from elections_app.tests.test_voting import BaseVotingTestCase


class OwnerMixin:
    def login_owner(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])


class ProcesVerbalTests(OwnerMixin, BaseVotingTestCase):
    def setUp(self):
        super().setUp()
        for v, c in ((self.v1, self.alice), (self.v2, self.alice)):
            Vote.objects.create(election=self.election, voter=v)
            Ballot.objects.create(election=self.election, candidate=c, cast_hour=timezone.now().replace(minute=0, second=0, microsecond=0))
        self.base = f'/api/elections/{self.election.id}'

    def test_pdf_for_owner_provisional_while_open(self):
        self.login_owner()
        res = self.client.get(f'{self.base}/proces_verbal/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res['Content-Type'], 'application/pdf')
        self.assertTrue(res.content.startswith(b'%PDF'))
        self.assertIn('provisoire', res['Content-Disposition'])
        self.assertGreater(len(res.content), 2000)
        self.assertTrue(AuditLog.objects.filter(action='proces_verbal_generated', detail__provisional=True).exists())

    def test_final_pdf_after_close(self):
        self.login_owner()
        self.client.post(f'{self.base}/close_election/')
        res = self.client.get(f'{self.base}/proces_verbal/')
        self.assertIn('final', res['Content-Disposition'])

    def test_pdf_denied_to_voters_and_anonymous(self):
        self.assertEqual(self.client.get(f'{self.base}/proces_verbal/?institution={self.inst.id}').status_code, 403)
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get(f'{self.base}/proces_verbal/?institution={self.inst.id}').status_code, 403)

    def test_integrity_digest_matches_pdf_log_and_detects_tampering(self):
        self.login_owner()
        digest = self.client.get(f'{self.base}/integrity/').data['digest']
        self.assertEqual(len(digest), 64)
        self.client.get(f'{self.base}/proces_verbal/')
        logged = AuditLog.objects.get(action='proces_verbal_generated').detail['digest']
        self.assertEqual(logged, digest)
        # stable tant que rien ne change
        self.assertEqual(self.client.get(f'{self.base}/integrity/').data['digest'], digest)
        # un bulletin ajouté en douce change l'empreinte
        Ballot.objects.create(election=self.election, candidate=self.bob, cast_hour=timezone.now().replace(minute=0, second=0, microsecond=0))
        self.assertNotEqual(self.client.get(f'{self.base}/integrity/').data['digest'], digest)

    def test_digest_changes_if_a_ballot_choice_is_altered(self):
        self.login_owner()
        digest = self.client.get(f'{self.base}/integrity/').data['digest']
        Ballot.objects.filter(election=self.election).first().__class__.objects.filter(election=self.election).update(candidate=self.bob)
        self.assertNotEqual(self.client.get(f'{self.base}/integrity/').data['digest'], digest)


class AuditJournalTests(OwnerMixin, BaseVotingTestCase):
    def setUp(self):
        super().setUp()
        self.login_owner()
        self.base = f'/api/elections/{self.election.id}'

    def test_journal_lists_election_events_without_vote_details(self):
        self.client.post(f'{self.base}/close_election/')
        draft = Election.objects.create(institution=self.inst, title='Brouillon', scrutin_type='majoritaire_1tour')
        self.client.post('/api/candidates/', {'election': draft.id, 'name': 'Zed'}, format='multipart')
        AuditLog.objects.create(action='vote_cast', actor='M001', detail={'election_id': self.election.id})
        data = self.client.get(f'{self.base}/audit/').data
        actions = [e['action'] for e in data['events']]
        self.assertIn('election_closed', actions)
        self.assertNotIn('vote_cast', actions)
        self.assertNotIn('candidate_added', actions)  # événement d'une AUTRE élection
        self.assertEqual(data['votes_recorded'], 0)
        self.assertTrue(all('label' in e for e in data['events']))

    def test_journal_includes_institution_level_code_events(self):
        self.client.post('/api/voters/generate_codes/', {}, format='json')
        actions = [e['action'] for e in self.client.get(f'{self.base}/audit/').data['events']]
        self.assertIn('access_codes_generated', actions)

    def test_csv_export(self):
        self.client.post(f'{self.base}/close_election/')
        res = self.client.get(f'{self.base}/audit/?export=csv')
        self.assertEqual(res.status_code, 200)
        self.assertIn('text/csv', res['Content-Type'])
        self.assertIn('Élection fermée', res.content.decode('utf-8'))

    def test_other_institution_cannot_read_journal(self):
        other = User.objects.create_user('admin2', 'b@x.cd', 'pass12345')
        Institution.objects.create(user=other, name='Autre ISP', is_verified=True)
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'Autre ISP', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])
        self.assertEqual(self.client.get(f'{self.base}/audit/').status_code, 404)

    def test_voter_cannot_read_journal(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get(f'{self.base}/audit/?institution={self.inst.id}').status_code, 403)


@override_settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend')
class ReminderTests(OwnerMixin, BaseVotingTestCase):
    def setUp(self):
        super().setUp()
        self.v1.email = 'v1@exemple.cd'
        self.v1.save()
        self.v3 = type(self.v1).objects.create(institution=self.inst, identifier='M003', name='V3')  # sans email
        self.login_owner()
        self.base = f'/api/elections/{self.election.id}'

    def test_status_counts_pending_and_emails(self):
        data = self.client.get(f'{self.base}/reminder_status/').data
        self.assertEqual((data['pending'], data['with_email']), (3, 1))

    @mock.patch('threading.Thread', SyncThread)
    def test_reminders_go_only_to_non_voters_with_email(self):
        Vote.objects.create(election=self.election, voter=self.v2)
        res = self.client.post(f'{self.base}/send_reminders/')
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual((res.data['pending'], res.data['queued'], res.data['no_email']), (2, 1, 1))
        self.assertEqual([m.to for m in mail.outbox], [['v1@exemple.cd']])
        self.assertIn('Présidentielle', mail.outbox[0].subject)
        self.assertIn('/#/voter/login', mail.outbox[0].body)

    @mock.patch('threading.Thread', SyncThread)
    def test_voter_who_already_voted_gets_no_reminder(self):
        Vote.objects.create(election=self.election, voter=self.v1)
        res = self.client.post(f'{self.base}/send_reminders/')
        self.assertEqual(res.data['queued'], 0)
        self.assertEqual(len(mail.outbox), 0)

    @mock.patch('threading.Thread', SyncThread)
    def test_cooldown_between_reminders(self):
        self.assertEqual(self.client.post(f'{self.base}/send_reminders/').status_code, 200)
        self.assertEqual(self.client.post(f'{self.base}/send_reminders/').status_code, 429)
        AuditLog.objects.filter(action='reminders_sent').update(timestamp=timezone.now() - timedelta(hours=2))
        self.assertEqual(self.client.post(f'{self.base}/send_reminders/').status_code, 200)

    def test_no_reminder_when_election_closed(self):
        self.client.post(f'{self.base}/close_election/')
        self.assertEqual(self.client.post(f'{self.base}/send_reminders/').status_code, 400)

    def test_voter_cannot_send_reminders(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.post(f'{self.base}/send_reminders/?institution={self.inst.id}').status_code, 403)
