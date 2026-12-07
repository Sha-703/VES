from datetime import timedelta

from django.utils import timezone

from elections_app.models import AuditLog, Ballot, Candidate, Election, FieldAccount, StationCheckin, Vote
from elections_app.tests.test_voting import BaseVotingTestCase


class CandidateNumberTests(BaseVotingTestCase):
    def owner(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])

    def test_numbers_auto_assigned_sequentially(self):
        self.assertEqual([c.number for c in Candidate.objects.filter(election=self.election).order_by('id')], [1, 2])
        third = Candidate.objects.create(election=self.election, name='Claire')
        self.assertEqual(third.number, 3)

    def test_numbers_are_per_election(self):
        other = Election.objects.create(institution=self.inst, title='Autre', scrutin_type='majoritaire_1tour')
        self.assertEqual(Candidate.objects.create(election=other, name='X').number, 1)

    def test_duplicate_number_refused_through_api(self):
        now = timezone.now()
        Election.objects.filter(id=self.election.id).update(start=now + timedelta(days=1), end=now + timedelta(days=2))
        self.owner()
        res = self.client.patch(f'/api/candidates/{self.bob.id}/', {'number': 1}, format='multipart')
        self.assertEqual(res.status_code, 400)
        self.assertIn('number', res.data)
        res = self.client.patch(f'/api/candidates/{self.bob.id}/', {'number': 7}, format='multipart')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.client.get(f'/api/candidates/{self.bob.id}/').data['number'], 7)

    def test_number_exposed_in_public_election_payload(self):
        data = self.client.get(f'/api/elections/?institution={self.inst.id}').data
        data = data if isinstance(data, list) else data['results']
        self.assertEqual([c['number'] for c in data[0]['candidates']], [1, 2])


class StationBase(BaseVotingTestCase):
    def setUp(self):
        super().setUp()
        self.owner()
        res = self.client.post(f'/api/elections/{self.election.id}/stations/', {'name': 'Bureau 1'}, format='json')
        self.assertEqual(res.status_code, 201, res.content)
        self.key = res.data['key']
        self.station_id = res.data['id']
        self.client.credentials()

    def owner(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])

    def station_login(self, key=None):
        res = self.client.post('/api/station/login/', {'key': key or self.key}, format='json')
        if res.status_code == 200:
            self.auth(res.data['token'])
        return res

    def checkin(self, voter, **extra):
        return self.client.post('/api/station/checkin/', {'voter_id': voter.id, **extra}, format='json')

    def cast(self, checkin_id, candidate=None):
        return self.client.post('/api/station/cast/', {'checkin_id': checkin_id, 'candidate_id': candidate.id if candidate else None}, format='json')


class StationFlowTests(StationBase):
    def test_key_not_stored_in_clear_and_login(self):
        account = FieldAccount.objects.get(id=self.station_id)
        self.assertNotIn(self.key.replace('-', ''), account.key_hash)
        res = self.station_login(self.key.lower())
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data['station']['name'], 'Bureau 1')
        self.assertTrue(res.data['election']['voting_open'])

    def test_wrong_key_refused(self):
        self.assertEqual(self.station_login('AAAA-BBBB-CC').status_code, 401)

    def test_me_lists_numbered_candidates_without_counts(self):
        self.station_login()
        me = self.client.get('/api/station/me/').data
        self.assertEqual([(c['number'], c['name']) for c in me['candidates']], [(1, 'Alice'), (2, 'Bob')])
        self.assertNotIn('vote_count', me['candidates'][0])

    def test_search_checkin_vote_flow(self):
        self.station_login()
        found = self.client.get('/api/station/voters/?q=V1').data['results']
        self.assertEqual([(r['identifier'], r['state']) for r in found], [('M001', 'ok')])
        res = self.checkin(self.v1, assisted=True)
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(self.client.get('/api/station/voters/?q=V1').data['results'][0]['state'], 'waiting')
        done = self.cast(res.data['checkin_id'], self.alice)
        self.assertEqual(done.status_code, 201, done.content)
        vote = Vote.objects.get(voter=self.v1)
        self.assertEqual((vote.channel, vote.station_id), ('station', self.station_id))
        self.assertEqual(Ballot.objects.filter(candidate=self.alice).count(), 1)
        self.assertEqual(self.client.get('/api/station/voters/?q=V1').data['results'][0]['state'], 'voted')
        self.assertTrue(StationCheckin.objects.get(voter=self.v1).assisted)

    def test_no_link_between_checkin_and_choice(self):
        self.station_login()
        cid = self.checkin(self.v1).data['checkin_id']
        self.cast(cid, self.bob)
        self.assertNotIn('candidate', {f.name for f in StationCheckin._meta.get_fields()})
        log = AuditLog.objects.filter(action='vote_cast').latest('id')
        self.assertNotIn('candidate_id', log.detail)
        self.assertEqual(log.detail['station'], 'Bureau 1')

    def test_double_vote_across_channels_refused(self):
        # a déjà voté en ligne -> pointage refusé
        self.auth(self.login_voter(self.v1))
        super_cast = self.client.post('/api/votes/cast_vote/', {'election_id': self.election.id, 'candidate_id': self.alice.id}, format='json')
        self.assertEqual(super_cast.status_code, 201)
        self.client.credentials()
        self.station_login()
        self.assertEqual(self.checkin(self.v1).status_code, 409)

    def test_checkin_then_online_vote_blocks_station_vote(self):
        self.station_login()
        cid = self.checkin(self.v2).data['checkin_id']
        # l'électeur vote en ligne pendant qu'il est pointé
        self.client.credentials()
        self.auth(self.login_voter(self.v2))
        self.client.post('/api/votes/cast_vote/', {'election_id': self.election.id, 'candidate_id': self.alice.id}, format='json')
        self.client.credentials()
        self.station_login()
        self.assertEqual(self.cast(cid, self.bob).status_code, 409)
        self.assertEqual(Vote.objects.filter(voter=self.v2).count(), 1)

    def test_cannot_cast_twice_with_same_checkin(self):
        self.station_login()
        cid = self.checkin(self.v1).data['checkin_id']
        self.assertEqual(self.cast(cid, self.alice).status_code, 201)
        self.assertEqual(self.cast(cid, self.bob).status_code, 404)  # le pointage n'est plus « en attente »

    def test_voter_only_from_this_roll(self):
        from elections_app.models import Institution, Voter
        from django.contrib.auth.models import User
        other = Institution.objects.create(user=User.objects.create_user('z', 'z@z.cd', 'x12345678'), name='Autre')
        stranger = Voter.objects.create(institution=other, identifier='Z1', name='Étranger')
        self.station_login()
        self.assertEqual(self.checkin(stranger).status_code, 404)
        self.assertEqual(self.client.get('/api/station/voters/?q=Z1').data['results'], [])

    def test_checkin_refused_when_voting_closed(self):
        Election.objects.filter(id=self.election.id).update(end=timezone.now() - timedelta(minutes=1))
        self.station_login()
        self.assertEqual(self.checkin(self.v1).status_code, 400)

    def test_same_voter_cannot_be_checked_in_at_two_stations(self):
        self.owner()
        second = self.client.post(f'/api/elections/{self.election.id}/stations/', {'name': 'Bureau 2'}, format='json').data
        self.client.credentials()
        self.station_login()
        self.assertEqual(self.checkin(self.v1).status_code, 201)
        self.client.credentials()
        self.station_login(second['key'])
        busy = self.checkin(self.v1)
        self.assertEqual(busy.status_code, 409)
        self.assertIn('Bureau 1', busy.data['detail'])

    def test_cancel_checkin(self):
        self.station_login()
        cid = self.checkin(self.v1).data['checkin_id']
        self.assertEqual(self.client.post('/api/station/cancel/', {'checkin_id': cid}, format='json').status_code, 200)
        self.assertEqual(self.cast(cid, self.alice).status_code, 404)

    def test_invalid_candidate_refused(self):
        other = Election.objects.create(institution=self.inst, title='Autre', scrutin_type='majoritaire_1tour')
        foreign = Candidate.objects.create(election=other, name='Intrus')
        self.station_login()
        cid = self.checkin(self.v1).data['checkin_id']
        self.assertEqual(self.cast(cid, foreign).status_code, 400)
        self.assertFalse(Vote.objects.filter(voter=self.v1).exists())

    def test_blank_vote_at_station(self):
        self.station_login()
        cid = self.checkin(self.v1).data['checkin_id']
        self.assertEqual(self.cast(cid, None).status_code, 201)
        self.assertEqual(Ballot.objects.filter(candidate__isnull=True).count(), 1)


class StationSecurityTests(StationBase):
    def test_deactivated_station_loses_access_immediately(self):
        self.station_login()
        self.assertEqual(self.client.get('/api/station/me/').status_code, 200)
        self.client.credentials()
        self.owner()
        self.client.post(f'/api/elections/{self.election.id}/stations_update/', {'id': self.station_id, 'active': False}, format='json')
        self.client.credentials()
        self.assertEqual(self.station_login().status_code, 401)

    def test_reset_key_invalidates_old_key_and_token(self):
        old_token = self.station_login().data['token']
        self.client.credentials()
        self.owner()
        new = self.client.post(f'/api/elections/{self.election.id}/stations_update/', {'id': self.station_id, 'reset_key': True}, format='json').data['key']
        self.client.credentials()
        self.assertEqual(self.station_login(self.key).status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION=f'Token {old_token}')
        self.assertEqual(self.client.get('/api/station/me/').status_code, 401)
        self.client.credentials()
        self.assertEqual(self.station_login(new).status_code, 200)

    def test_station_token_cannot_use_other_apis(self):
        self.station_login()
        self.assertEqual(self.client.post('/api/votes/cast_vote/', {'election_id': self.election.id}, format='json').status_code, 403)
        self.assertEqual(self.client.get(f'/api/elections/{self.election.id}/results/?institution={self.inst.id}').status_code, 403)
        self.assertEqual(self.client.post('/api/voters/generate_codes/', {}, format='json').status_code in (403, 404), True)

    def test_voter_and_anonymous_cannot_use_station_api(self):
        self.assertEqual(self.client.get('/api/station/me/').status_code, 401)
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get('/api/station/me/').status_code, 403)

    def test_only_owner_manages_stations(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.post(f'/api/elections/{self.election.id}/stations/?institution={self.inst.id}', {'name': 'X'}, format='json').status_code, 403)


class EmargementTests(StationBase):
    def test_station_sheet_and_roll_pdf(self):
        self.station_login()
        cid = self.checkin(self.v1).data['checkin_id']
        self.cast(cid, self.alice)
        self.client.credentials()
        self.owner()
        res = self.client.get(f'/api/elections/{self.election.id}/emargement_pdf/?station={self.station_id}')
        self.assertEqual((res.status_code, res['Content-Type']), (200, 'application/pdf'))
        self.assertTrue(res.content.startswith(b'%PDF'))
        roll = self.client.get(f'/api/elections/{self.election.id}/emargement_pdf/?mode=roll')
        self.assertEqual(roll.status_code, 200)
        self.assertTrue(roll.content.startswith(b'%PDF'))

    def test_stations_list_counts(self):
        self.station_login()
        self.cast(self.checkin(self.v1, assisted=True).data['checkin_id'], self.alice)
        self.client.credentials()
        self.owner()
        row = self.client.get(f'/api/elections/{self.election.id}/stations/').data['stations'][0]
        self.assertEqual((row['votes'], row['checkins'], row['assisted'], row['waiting']), (1, 1, 1, 0))
