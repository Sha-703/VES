from datetime import timedelta

from django.contrib.auth.models import User
from unittest import mock

from django.utils import timezone
from rest_framework.authtoken.models import Token
from rest_framework.test import APITestCase

from elections_app.auth import LoginRateThrottle
from elections_app.models import (
    AuditLog, Ballot, Candidate, Election, ElectionVoterEligibility, Institution, Vote, Voter,
)


class BaseVotingTestCase(APITestCase):
    def setUp(self):
        # le compteur anti force-brute (cache) ne doit pas se propager d'un test à l'autre
        from django.core.cache import cache
        cache.clear()
        now = timezone.now()
        self.user = User.objects.create_user('admin1', 'a@x.cd', 'pass12345')
        self.inst = Institution.objects.create(user=self.user, name='ISP Test', is_verified=True)
        self.election = Election.objects.create(
            institution=self.inst, title='Présidentielle', scrutin_type='majoritaire_1tour',
            start=now - timedelta(hours=1), end=now + timedelta(hours=1),
        )
        self.alice = Candidate.objects.create(election=self.election, name='Alice')
        self.bob = Candidate.objects.create(election=self.election, name='Bob')
        self.v1 = Voter.objects.create(institution=self.inst, identifier='M001', name='V1')
        self.v2 = Voter.objects.create(institution=self.inst, identifier='M002', name='V2')

    def login_voter(self, voter):
        res = self.client.post('/api/auth/voter/login/', {'identifier': voter.identifier, 'institution_id': self.inst.id}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        return res.data['token']

    def auth(self, token):
        self.client.credentials(HTTP_AUTHORIZATION=f'Token {token}')

    def cast(self, candidate=None, election=None):
        return self.client.post('/api/votes/cast_vote/', {
            'election_id': (election or self.election).id,
            'candidate_id': candidate.id if candidate else None,
        }, format='json')


class CastVoteAuthTests(BaseVotingTestCase):
    def test_anonymous_cannot_vote(self):
        res = self.cast(self.alice)
        self.assertEqual(res.status_code, 401)
        self.assertEqual(Vote.objects.count(), 0)

    def test_voter_id_in_body_is_ignored(self):
        """Impossible de voter à la place d'un autre en changeant voter_id dans la requête."""
        self.auth(self.login_voter(self.v1))
        res = self.client.post('/api/votes/cast_vote/', {
            'election_id': self.election.id, 'candidate_id': self.alice.id, 'voter_id': self.v2.id,
        }, format='json')
        self.assertEqual(res.status_code, 201)
        self.assertTrue(Vote.objects.filter(voter=self.v1).exists())
        self.assertFalse(Vote.objects.filter(voter=self.v2).exists())

    def test_institution_token_cannot_vote(self):
        token = Token.objects.create(user=self.user)
        self.auth(token.key)
        self.assertEqual(self.cast(self.alice).status_code, 403)

    def test_expired_token_rejected(self):
        token_key = self.login_voter(self.v1)
        Token.objects.filter(key=token_key).update(created=timezone.now() - timedelta(hours=25))
        self.auth(token_key)
        self.assertEqual(self.cast(self.alice).status_code, 401)

    def test_new_login_revokes_previous_token(self):
        first = self.login_voter(self.v1)
        second = self.login_voter(self.v1)
        self.assertNotEqual(first, second)
        self.auth(first)
        self.assertEqual(self.cast(self.alice).status_code, 401)


class CastVoteRulesTests(BaseVotingTestCase):
    def test_vote_recorded_and_double_vote_refused(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.cast(self.alice).status_code, 201)
        self.assertEqual(self.cast(self.bob).status_code, 409)
        self.assertEqual(Vote.objects.filter(voter=self.v1).count(), 1)
        self.assertEqual(Ballot.objects.count(), 1)

    def test_has_voted(self):
        self.auth(self.login_voter(self.v1))
        url = f'/api/votes/has_voted/?election_id={self.election.id}'
        self.assertFalse(self.client.get(url).data['voted'])
        self.cast(self.alice)
        self.assertTrue(self.client.get(url).data['voted'])

    def test_blank_vote_allowed(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.cast(None).status_code, 201)
        self.assertEqual(Ballot.objects.filter(candidate__isnull=True).count(), 1)

    def test_closed_window_refused(self):
        self.election.end = timezone.now() - timedelta(minutes=1)
        self.election.save()
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.cast(self.alice).status_code, 400)

    def test_closed_flag_refused(self):
        self.election.closed = True
        self.election.save()
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.cast(self.alice).status_code, 400)

    def test_candidate_of_other_election_refused(self):
        other = Election.objects.create(institution=self.inst, title='Autre', scrutin_type='majoritaire_1tour',
                                        start=timezone.now(), end=timezone.now() + timedelta(hours=1))
        stranger = Candidate.objects.create(election=other, name='Intrus')
        self.auth(self.login_voter(self.v1))
        res = self.cast(stranger)
        self.assertEqual(res.status_code, 404)
        self.assertEqual(Vote.objects.count(), 0)

    def test_voter_from_other_institution_refused(self):
        other_user = User.objects.create_user('admin2', 'b@x.cd', 'pass12345')
        other_inst = Institution.objects.create(user=other_user, name='Autre ISP', is_verified=True)
        outsider = Voter.objects.create(institution=other_inst, identifier='X1', name='X')
        res = self.client.post('/api/auth/voter/login/', {'identifier': 'X1', 'institution_id': other_inst.id}, format='json')
        self.auth(res.data['token'])
        self.assertEqual(self.cast(self.alice).status_code, 403)
        self.assertFalse(Vote.objects.filter(voter=outsider).exists())

    def test_ineligible_voter_refused(self):
        self.v1.eligible = False
        self.v1.save()
        res = self.client.post('/api/auth/voter/login/', {'identifier': 'M001', 'institution_id': self.inst.id}, format='json')
        self.assertEqual(res.status_code, 403)

    def test_whitelist_enforced(self):
        self.election.restrict_voters = True
        self.election.save()
        ElectionVoterEligibility.objects.create(election=self.election, voter=self.v2)
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.cast(self.alice).status_code, 403)
        self.auth(self.login_voter(self.v2))
        self.assertEqual(self.cast(self.alice).status_code, 201)


class BallotSecrecyTests(BaseVotingTestCase):
    def test_no_link_between_voter_and_choice(self):
        self.auth(self.login_voter(self.v1))
        self.cast(self.alice)
        field_names = {f.name for f in Ballot._meta.get_fields()}
        self.assertNotIn('voter', field_names)
        self.assertNotIn('candidate', {f.name for f in Vote._meta.get_fields()})
        log = AuditLog.objects.get(action='vote_cast')
        self.assertNotIn('candidate_id', log.detail)

    def test_ballot_time_rounded_to_hour(self):
        self.auth(self.login_voter(self.v1))
        self.cast(self.alice)
        b = Ballot.objects.get()
        self.assertEqual((b.cast_hour.minute, b.cast_hour.second, b.cast_hour.microsecond), (0, 0, 0))


class ResultsAccessTests(BaseVotingTestCase):
    def vote_all(self):
        self.auth(self.login_voter(self.v1)); self.cast(self.alice)
        self.auth(self.login_voter(self.v2)); self.cast(self.alice)
        self.client.credentials()

    def test_results_hidden_from_anonymous_and_voters(self):
        self.vote_all()
        url = f'/api/elections/{self.election.id}/results/?institution={self.inst.id}'
        self.assertEqual(self.client.get(url).status_code, 403)
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get(url).status_code, 403)

    def test_results_for_owner(self):
        self.vote_all()
        token = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json').data['token']
        self.auth(token)
        res = self.client.get(f'/api/elections/{self.election.id}/results/')
        self.assertEqual(res.status_code, 200, res.content)
        by_name = {c['candidate_name']: c['votes'] for c in res.data['candidates']}
        self.assertEqual(by_name, {'Alice': 2, 'Bob': 0, 'Vote nul': 0})
        self.assertEqual(res.data['total_votes'], 2)
        self.assertEqual(res.data['participation_rate'], 100.0)
        # champs dont la page de résultats a besoin (type de scrutin, seuils, participation, gagnant final)
        self.assertEqual(res.data['scrutin_type'], 'majoritaire_1tour')
        self.assertEqual(res.data['current_round'], 1)
        self.assertEqual((res.data['eligible_voters'], res.data['voted_voters']), (2, 2))
        self.assertIsNone(res.data['finalized_winner'])
        self.election.finalized_winner = self.alice
        self.election.save()
        res = self.client.get(f'/api/elections/{self.election.id}/results/')
        self.assertEqual(res.data['finalized_winner'], {'id': self.alice.id, 'name': 'Alice'})

    def test_vote_count_not_leaked_in_public_election_payload(self):
        self.vote_all()
        res = self.client.get(f'/api/elections/?institution={self.inst.id}')
        self.assertEqual(res.status_code, 200)
        for cand in res.data[0]['candidates'] if isinstance(res.data, list) else res.data['results'][0]['candidates']:
            self.assertIsNone(cand['vote_count'])

    def test_timeline_has_no_candidate_breakdown(self):
        self.vote_all()
        token = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json').data['token']
        self.auth(token)
        res = self.client.get(f'/api/elections/{self.election.id}/timeline/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(sum(t['total'] for t in res.data['timeline']), 2)
        self.assertNotIn('by_candidate', res.data['timeline'][0])


class PermissionTests(BaseVotingTestCase):
    def test_voter_cannot_close_or_finalize_election(self):
        self.auth(self.login_voter(self.v1))
        base = f'/api/elections/{self.election.id}'
        self.assertEqual(self.client.post(f'{base}/close_election/?institution={self.inst.id}').status_code, 403)
        self.assertEqual(self.client.post(f'{base}/finalize_winner/?institution={self.inst.id}', {'candidate_id': self.bob.id}, format='json').status_code, 403)
        self.election.refresh_from_db()
        self.assertFalse(self.election.closed)
        self.assertIsNone(self.election.finalized_winner)

    def test_owner_can_close_election_even_with_future_end(self):
        token = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json').data['token']
        self.auth(token)
        res = self.client.post(f'/api/elections/{self.election.id}/close_election/')
        self.assertEqual(res.status_code, 200)
        self.election.refresh_from_db()
        self.assertTrue(self.election.closed)
        self.assertLessEqual(self.election.end, timezone.now())

    def test_cannot_add_candidate_to_foreign_election(self):
        other_user = User.objects.create_user('admin2', 'b@x.cd', 'pass12345')
        Institution.objects.create(user=other_user, name='Autre ISP', is_verified=True)
        token = Token.objects.create(user=other_user)
        self.auth(token.key)
        res = self.client.post('/api/candidates/', {'election': self.election.id, 'name': 'Pirate'}, format='multipart')
        self.assertEqual(res.status_code, 404)
        self.assertFalse(Candidate.objects.filter(name='Pirate').exists())

    @mock.patch.object(LoginRateThrottle, 'THROTTLE_RATES', {'login': '3/min'})
    def test_institution_login_throttled(self):
        from django.core.cache import cache
        cache.clear()
        codes = [
            self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'wrong'}, format='json').status_code
            for _ in range(5)
        ]
        self.assertEqual(codes[:3], [401, 401, 401])
        self.assertIn(429, codes[3:])


class DashboardQueryTests(BaseVotingTestCase):
    def test_election_list_queries_do_not_grow_with_candidates(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        token = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json').data['token']
        self.auth(token)

        def count_queries():
            with CaptureQueriesContext(connection) as ctx:
                res = self.client.get('/api/elections/')
                self.assertEqual(res.status_code, 200)
            return len(ctx)

        before = count_queries()
        for i in range(6):
            Candidate.objects.create(election=self.election, name=f'Extra {i}')
        self.assertEqual(count_queries(), before)

    def test_owner_sees_vote_counts_in_election_list(self):
        self.auth(self.login_voter(self.v1)); self.cast(self.alice)
        token = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json').data['token']
        self.auth(token)
        data = self.client.get('/api/elections/').data
        data = data if isinstance(data, list) else data['results']
        counts = {c['name']: c['vote_count'] for c in data[0]['candidates']}
        self.assertEqual(counts, {'Alice': 1, 'Bob': 0})
