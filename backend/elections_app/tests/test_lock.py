from datetime import timedelta

from django.utils import timezone

from elections_app.models import AuditLog, Candidate, Election, Vote
from elections_app.tests.test_voting import BaseVotingTestCase


class ElectionLockTests(BaseVotingTestCase):
    def setUp(self):
        super().setUp()
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])
        self.url = f'/api/elections/{self.election.id}/'
        # une élection pas encore ouverte, pour comparer
        now = timezone.now()
        self.draft = Election.objects.create(institution=self.inst, title='Brouillon', scrutin_type='majoritaire_1tour',
                                             start=now + timedelta(days=1), end=now + timedelta(days=2))

    def test_open_election_is_flagged_locked(self):
        data = self.client.get(self.url).data
        self.assertTrue(data['locked'])
        self.assertFalse(self.client.get(f'/api/elections/{self.draft.id}/').data['locked'])

    def test_draft_election_can_be_fully_edited(self):
        res = self.client.patch(f'/api/elections/{self.draft.id}/', {'scrutin_type': 'majoritaire_2tours'}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        res = self.client.post('/api/candidates/', {'election': self.draft.id, 'name': 'Nouveau'}, format='multipart')
        self.assertEqual(res.status_code, 201, res.content)

    def test_cannot_change_rules_of_open_election(self):
        res = self.client.patch(self.url, {'scrutin_type': 'majoritaire_2tours'}, format='json')
        self.assertEqual(res.status_code, 409)
        self.election.refresh_from_db()
        self.assertEqual(self.election.scrutin_type, 'majoritaire_1tour')

    def test_cannot_change_start_of_open_election_but_same_start_is_fine(self):
        later = (self.election.start + timedelta(hours=1)).isoformat()
        self.assertEqual(self.client.patch(self.url, {'start': later}, format='json').status_code, 409)
        # même début (précision à la minute, comme le formulaire) + nouveau titre -> accepté
        same = self.election.start.replace(second=0, microsecond=0).isoformat()
        res = self.client.patch(self.url, {'title': 'Nouveau titre', 'start': same}, format='json')
        self.assertEqual(res.status_code, 200, res.content)

    def test_cannot_touch_candidates_of_open_election(self):
        self.assertEqual(self.client.post('/api/candidates/', {'election': self.election.id, 'name': 'Tard'}, format='multipart').status_code, 409)
        self.assertEqual(self.client.patch(f'/api/candidates/{self.alice.id}/', {'name': 'Autre'}, format='multipart').status_code, 409)
        self.assertEqual(self.client.delete(f'/api/candidates/{self.alice.id}/').status_code, 409)
        self.assertTrue(Candidate.objects.filter(id=self.alice.id, name='Alice').exists())
        self.assertFalse(Candidate.objects.filter(name='Tard').exists())

    def test_extension_needs_reason_and_is_audited(self):
        new_end = (self.election.end + timedelta(hours=2)).isoformat()
        res = self.client.patch(self.url, {'end': new_end}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertIn('extension_reason', res.data)
        res = self.client.patch(self.url, {'end': new_end, 'extension_reason': 'Coupure internet sur le campus'}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        log = AuditLog.objects.get(action='election_extended')
        self.assertEqual(log.detail['election_id'], self.election.id)
        self.assertEqual(log.detail['reason'], 'Coupure internet sur le campus')

    def test_cannot_shorten_or_remove_end_of_locked_election(self):
        sooner = (self.election.end - timedelta(minutes=30)).isoformat()
        self.assertEqual(self.client.patch(self.url, {'end': sooner, 'extension_reason': 'raccourcir ?'}, format='json').status_code, 409)
        self.assertEqual(self.client.patch(self.url, {'end': None, 'extension_reason': 'retirer la fin'}, format='json').status_code, 409)

    def test_election_with_votes_cannot_be_deleted_even_when_closed(self):
        Vote.objects.create(election=self.election, voter=self.v1)
        self.client.post(f'{self.url}close_election/')
        self.assertEqual(self.client.delete(self.url).status_code, 409)
        self.assertTrue(Election.objects.filter(id=self.election.id).exists())
        # rester verrouillée après la clôture : un vote a eu lieu
        self.assertTrue(self.client.get(self.url).data['locked'])

    def test_election_without_votes_can_be_deleted(self):
        self.assertEqual(self.client.delete(f'/api/elections/{self.draft.id}/').status_code, 204)
        self.assertTrue(AuditLog.objects.filter(action='election_deleted').exists())

    def test_candidate_events_are_audited_with_election_id(self):
        res = self.client.post('/api/candidates/', {'election': self.draft.id, 'name': 'Tracé'}, format='multipart')
        self.assertEqual(res.status_code, 201)
        self.assertTrue(AuditLog.objects.filter(action='candidate_added', detail__election_id=self.draft.id).exists())
