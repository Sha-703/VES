import base64
import json
import uuid
from datetime import timedelta

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from django.utils import timezone

from elections_app.models import AuditLog, Ballot, Candidate, Election, PaperBureau, Vote, Voter
from elections_app.tests.test_voting import BaseVotingTestCase


def iso(minutes=0):
    return (timezone.now() + timedelta(minutes=minutes)).isoformat()


class RoundsBase(BaseVotingTestCase):
    """Élection à deux tours : 3 candidats (Alice 1, Bob 2, Claire 3) et 6 électeurs."""

    def setUp(self):
        super().setUp()
        Election.objects.filter(id=self.election.id).update(scrutin_type='majoritaire_2tours')
        self.claire = Candidate.objects.create(election=self.election, name='Claire')
        for i in range(3, 7):
            Voter.objects.create(institution=self.inst, identifier=f'M{i:03d}', name=f'V{i}')
        self.voters = list(Voter.objects.filter(institution=self.inst).order_by('id'))
        self.base = f'/api/elections/{self.election.id}'

    def owner(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])

    def vote(self, voter, candidate):
        self.client.credentials()
        self.auth(self.login_voter(voter))
        res = self.cast(candidate)
        self.client.credentials()
        return res

    def round1(self, alice=2, bob=2, claire=1, nul=1):
        plan = [self.alice] * alice + [self.bob] * bob + [self.claire] * claire + [None] * nul
        for voter, cand in zip(self.voters, plan):
            self.assertEqual(self.vote(voter, cand).status_code, 201)

    def close(self):
        self.owner()
        self.assertEqual(self.client.post(f'{self.base}/close_election/').status_code, 200)

    def advance(self, **extra):
        self.owner()
        body = {'start': iso(-1), 'end': iso(120), **extra}
        return self.client.post(f'{self.base}/advance_to_round2/', body, format='json')

    def to_round2(self, **kw):
        self.round1(**kw)
        self.close()
        res = self.advance()
        self.assertEqual(res.status_code, 200, res.content)
        self.client.credentials()
        return res


class AdvancePreconditionTests(RoundsBase):
    def test_refused_while_round_one_is_open(self):
        self.round1()
        self.owner()
        res = self.client.post(f'{self.base}/advance_to_round2/', {'end': iso(60)}, format='json')
        self.assertEqual(res.status_code, 409)
        self.assertIn('encore ouvert', res.data['detail'])

    def test_one_round_election_refused(self):
        Election.objects.filter(id=self.election.id).update(scrutin_type='majoritaire_1tour')
        self.close()
        self.assertEqual(self.advance().status_code, 400)

    def test_requires_votes(self):
        self.close()
        self.assertEqual(self.advance().status_code, 409)

    def test_end_must_be_in_the_future(self):
        self.round1(); self.close()
        self.owner()
        res = self.client.post(f'{self.base}/advance_to_round2/', {'start': iso(-60), 'end': iso(-30)}, format='json')
        self.assertEqual(res.status_code, 400)
        res = self.client.post(f'{self.base}/advance_to_round2/', {}, format='json')
        self.assertEqual(res.status_code, 400)

    def test_not_needed_when_a_candidate_has_the_majority(self):
        self.round1(alice=4, bob=1, claire=1, nul=0)
        self.close()
        res = self.advance()
        self.assertEqual(res.status_code, 409)
        self.assertTrue(res.data['first_round_elected'])

    def test_force_needs_a_reason(self):
        self.round1(alice=4, bob=1, claire=1, nul=0)
        self.close()
        self.assertEqual(self.advance(force=True).status_code, 400)
        res = self.advance(force=True, reason="Règlement : second tour obligatoire", qualified_candidate_ids=[self.alice.id, self.bob.id])
        self.assertEqual(res.status_code, 200)
        self.assertTrue(AuditLog.objects.filter(action='advance_to_round2', detail__forced=True).exists())

    def test_tie_for_second_place_needs_an_explicit_choice(self):
        self.round1(alice=3, bob=1, claire=1, nul=1)
        Election.objects.filter(id=self.election.id).update(majority_threshold=80)
        self.close()
        res = self.advance()
        self.assertEqual(res.status_code, 409)
        self.assertEqual(sorted(res.data['tie']), sorted([self.bob.id, self.claire.id]))
        ok = self.advance(qualified_candidate_ids=[self.alice.id, self.claire.id])
        self.assertEqual(ok.status_code, 200, ok.content)

    def test_invalid_explicit_qualifiers(self):
        self.round1(); self.close()
        self.assertEqual(self.advance(qualified_candidate_ids=[self.alice.id]).status_code, 400)
        self.assertEqual(self.advance(qualified_candidate_ids=[self.alice.id, 99999]).status_code, 400)
        self.assertEqual(self.advance(qualified_candidate_ids=[self.alice.id, self.alice.id]).status_code, 400)

    def test_pending_paper_bureau_blocks_advancing(self):
        self.round1(); self.close()
        self.owner()
        self.client.post(f'{self.base}/paper_bureaus/', {'name': 'Bureau A'}, format='json')
        res = self.advance()
        self.assertEqual(res.status_code, 409)
        self.assertIn('bureau', res.data['detail'])

    def test_cannot_advance_twice(self):
        self.to_round2()
        self.assertEqual(self.advance().status_code, 409)

    def test_only_owner_can_advance(self):
        self.round1(); self.close()
        self.client.credentials()
        self.auth(self.login_voter(self.v1))
        res = self.client.post(f'{self.base}/advance_to_round2/?institution={self.inst.id}', {'end': iso(60)}, format='json')
        self.assertIn(res.status_code, (403, 404))


class SecondRoundVotingTests(RoundsBase):
    def test_state_after_advancing(self):
        res = self.to_round2()
        self.assertEqual(res.data['current_round'], 2)
        self.election.refresh_from_db()
        self.assertEqual(self.election.current_round, 2)
        self.assertIn('1', self.election.rounds_history)
        self.assertEqual(self.election.finalized_winner, None)
        self.claire.refresh_from_db(); self.alice.refresh_from_db()
        self.assertEqual((self.claire.out_after_round, self.alice.out_after_round), (1, None))
        self.assertEqual(self.claire.number, 3)

    def test_voters_see_only_qualified_candidates_owner_sees_all(self):
        self.to_round2()
        public = self.client.get(f'/api/elections/?institution={self.inst.id}').data
        public = public if isinstance(public, list) else public['results']
        self.assertEqual(sorted(c['name'] for c in public[0]['candidates']), ['Alice', 'Bob'])
        self.owner()
        mine = self.client.get(f'{self.base}/').data
        self.assertEqual({c['name']: c['active'] for c in mine['candidates']}, {'Alice': True, 'Bob': True, 'Claire': False})

    def test_everyone_can_vote_again_once_per_round(self):
        self.to_round2()
        voter = self.voters[0]
        self.client.credentials()
        self.auth(self.login_voter(voter))
        url = f'/api/votes/has_voted/?election_id={self.election.id}'
        self.assertFalse(self.client.get(url).data['voted'])
        self.assertEqual(self.cast(self.alice).status_code, 201)
        self.assertTrue(self.client.get(url).data['voted'])
        self.assertEqual(self.cast(self.bob).status_code, 409)
        self.assertEqual(sorted(Vote.objects.filter(voter=voter).values_list('round', flat=True)), [1, 2])

    def test_eliminated_candidate_cannot_receive_votes(self):
        self.to_round2()
        res = self.vote(self.voters[0], self.claire)
        self.assertEqual(res.status_code, 400)
        self.assertIn("pas en lice", res.data['detail'])
        self.assertEqual(Ballot.objects.filter(round=2).count(), 0)

    def test_blank_vote_allowed_in_round_two(self):
        self.to_round2()
        self.assertEqual(self.vote(self.voters[0], None).status_code, 201)

    def test_receipts_per_round_and_both_verifiable(self):
        self.to_round2()
        voter = self.voters[0]
        self.client.credentials()
        self.auth(self.login_voter(voter))
        ref2 = self.cast(self.alice).data['reference']
        r2 = self.client.get(f'/api/votes/receipt/?election_id={self.election.id}')
        r1 = self.client.get(f'/api/votes/receipt/?election_id={self.election.id}&round=1')
        self.assertEqual((r2.data['round'], r1.data['round']), (2, 1))
        self.assertNotEqual(r1.data['reference'], r2.data['reference'])
        self.assertEqual(r2.data['reference'], ref2)
        self.client.credentials()
        for ref, rnd in ((r1.data['reference'], 1), (r2.data['reference'], 2)):
            res = self.client.get('/api/receipts/verify/', {'ref': ref})
            self.assertTrue(res.data['valid'])
            self.assertEqual(res.data['round'], rnd)

    def test_reminders_follow_the_current_round(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice)
        self.owner()
        self.assertEqual(self.client.get(f'{self.base}/reminder_status/').data['pending'], 5)


class RoundResultsTests(RoundsBase):
    def results(self, rnd=None):
        self.owner()
        suffix = f'?round={rnd}' if rnd is not None else ''
        return self.client.get(f'{self.base}/results/{suffix}').data

    def test_round_one_results_untouched_by_round_two(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice)
        r1 = self.results(1)
        self.assertEqual({c['candidate_name']: c['votes'] for c in r1['candidates']}, {'Alice': 2, 'Bob': 2, 'Claire': 1, 'Vote nul': 1})
        self.assertEqual((r1['round'], r1['current_round'], r1['status']), (1, 2, 'second_round_held'))
        self.assertEqual(r1['total_votes'], 6)
        self.assertEqual(sorted(q['candidate_name'] for q in r1['qualified_candidates']), ['Alice', 'Bob'])

    def test_round_two_results_only_qualified_and_winner(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice); self.vote(self.voters[1], self.alice); self.vote(self.voters[2], self.bob)
        r2 = self.results()
        self.assertEqual(r2['round'], 2)
        self.assertEqual([c['candidate_name'] for c in r2['candidates']], ['Alice', 'Bob', 'Vote nul'])
        self.assertEqual((r2['status'], r2['winner']['candidate_name']), ('second_round_result', 'Alice'))
        self.assertEqual((r2['total_votes'], r2['voted_voters']), (3, 3))
        self.assertEqual(len(r2['rounds']), 2)

    def test_tie_in_round_two(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice); self.vote(self.voters[1], self.bob)
        r2 = self.results()
        self.assertEqual(r2['status'], 'tie')
        self.assertEqual(sorted(c['candidate_name'] for c in r2['tied_candidates']), ['Alice', 'Bob'])

    def test_round_parameter_is_clamped(self):
        self.to_round2()
        self.assertEqual(self.results(9)['round'], 2)
        self.assertEqual(self.results(0)['round'], 1)

    def test_round_one_status_before_advancing(self):
        self.round1(); self.close()
        r1 = self.results()
        self.assertEqual(r1['status'], 'second_round_required')
        self.assertEqual(sorted(q['candidate_name'] for q in r1['qualified_candidates']), ['Alice', 'Bob'])

    def test_finalize_only_candidates_in_the_final_round(self):
        self.to_round2()
        self.owner()
        self.assertEqual(self.client.post(f'{self.base}/finalize_winner/', {'candidate_id': self.claire.id}, format='json').status_code, 400)
        self.assertEqual(self.client.post(f'{self.base}/finalize_winner/', {'candidate_id': self.alice.id}, format='json').status_code, 200)

    def test_timeline_per_round(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice)
        self.owner()
        t1 = self.client.get(f'{self.base}/timeline/?round=1').data['timeline']
        t2 = self.client.get(f'{self.base}/timeline/').data['timeline']
        self.assertEqual((sum(x['total'] for x in t1), sum(x['total'] for x in t2)), (6, 1))

    def test_dashboard_vote_count_is_for_the_current_round(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice)
        self.owner()
        data = self.client.get('/api/elections/').data
        data = data if isinstance(data, list) else data['results']
        counts = {c['name']: c['vote_count'] for c in data[0]['candidates']}
        self.assertEqual((counts['Alice'], counts['Bob']), (1, 0))

    def test_candidates_locked_after_advancing(self):
        self.to_round2()
        self.owner()
        self.assertEqual(self.client.post('/api/candidates/', {'election': self.election.id, 'name': 'Tard'}, format='multipart').status_code, 409)

    def test_pv_covers_both_rounds_and_digest_tracks_round_two(self):
        self.to_round2()
        self.vote(self.voters[0], self.alice)
        self.owner()
        before = self.client.get(f'{self.base}/integrity/').data['digest']
        pdf = self.client.get(f'{self.base}/proces_verbal/')
        self.assertEqual((pdf.status_code, pdf['Content-Type']), (200, 'application/pdf'))
        self.assertEqual(self.client.get(f'{self.base}/integrity/').data['digest'], before)
        Ballot.objects.filter(round=2).update(candidate=self.bob)
        self.assertNotEqual(self.client.get(f'{self.base}/integrity/').data['digest'], before)


class PaperRoundsTests(RoundsBase):
    def setUp(self):
        super().setUp()
        for i in range(7, 25):
            Voter.objects.create(institution=self.inst, identifier=f'M{i:03d}', name=f'V{i}')

    def operator(self, key):
        self.client.credentials()
        res = self.client.post('/api/bureau/login/', {'key': key}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        self.auth(res.data['token'])
        return res

    def entry(self, lines, nul=0):
        return self.client.post('/api/bureau/entry/', {'lines': json.dumps({str(k): v for k, v in lines.items()}), 'null_votes': nul}, format='multipart')

    @staticmethod
    def key(keys, slot):
        return keys[slot] if slot in keys else keys[str(slot)]

    def validated_bureau(self, name, lines):
        self.owner()
        keys = self.client.post(f'{self.base}/paper_bureaus/', {'name': name}, format='json').data['keys']
        for slot in (1, 2):
            self.operator(self.key(keys, slot))
            res = self.entry(lines)
        self.assertEqual(res.data['bureau']['status'], 'validated', res.content)
        return keys

    def test_paper_is_separate_per_round(self):
        self.round1(alice=1, bob=1, claire=1, nul=0)
        self.close()
        self.validated_bureau('Bureau A', {self.alice.id: 3, self.bob.id: 2, self.claire.id: 1})
        res = self.advance(qualified_candidate_ids=[self.alice.id, self.bob.id])
        self.assertEqual(res.status_code, 200, res.content)
        self.owner()
        self.assertEqual(self.client.get(f'{self.base}/paper_bureaus/').data['bureaus'], [])
        self.assertEqual(self.client.get(f'{self.base}/paper_bureaus/?round=1').data['bureaus'][0]['name'], 'Bureau A')
        again = self.client.post(f'{self.base}/paper_bureaus/', {'name': 'Bureau A'}, format='json')
        self.assertEqual(again.status_code, 201)
        self.assertEqual(PaperBureau.objects.get(id=again.data['id']).round, 2)
        me = self.operator(self.key(again.data['keys'], 1))
        self.assertEqual(sorted(c['name'] for c in me.data['candidates']), ['Alice', 'Bob'])
        self.assertEqual(me.data['round'], 2)
        self.owner()
        by1 = {c['candidate_name']: c['votes'] for c in self.client.get(f'{self.base}/results/?round=1').data['candidates']}
        self.assertEqual((by1['Alice'], by1['Bob'], by1['Claire']), (4, 3, 2))
        self.assertEqual(self.client.get(f'{self.base}/results/').data['paper']['ballots'], 0)

    def test_round_two_paper_counts_in_round_two_results(self):
        self.round1(alice=1, bob=1, claire=1, nul=0); self.close()
        self.advance(qualified_candidate_ids=[self.alice.id, self.bob.id])
        self.validated_bureau('Bureau B', {self.alice.id: 5, self.bob.id: 7})
        self.owner()
        r2 = self.client.get(f'{self.base}/results/').data
        self.assertEqual({c['candidate_name']: c['votes'] for c in r2['candidates']}, {'Alice': 5, 'Bob': 7, 'Vote nul': 0})
        self.assertEqual((r2['status'], r2['winner']['candidate_name']), ('second_round_result', 'Bob'))

    def test_eliminated_candidate_rejected_in_round_two_paper_entry(self):
        self.round1(alice=1, bob=1, claire=1, nul=0); self.close()
        self.advance(qualified_candidate_ids=[self.alice.id, self.bob.id])
        self.owner()
        keys = self.client.post(f'{self.base}/paper_bureaus/', {'name': 'Bureau C'}, format='json').data['keys']
        self.operator(self.key(keys, 1))
        self.assertEqual(self.entry({self.claire.id: 2}).status_code, 400)

    def test_round_one_bureau_cannot_be_edited_after_advancing(self):
        self.round1(alice=1, bob=1, claire=1, nul=0); self.close()
        keys = self.validated_bureau('Bureau A', {self.alice.id: 1})
        self.advance(qualified_candidate_ids=[self.alice.id, self.bob.id])
        self.operator(self.key(keys, 1))
        self.assertEqual(self.entry({self.alice.id: 9}).status_code, 409)


class StationRoundsTests(RoundsBase):
    def setUp(self):
        super().setUp()
        self.owner()
        res = self.client.post(f'{self.base}/stations/', {'name': 'Bureau 1'}, format='json')
        self.key, self.station_id = res.data['key'], res.data['id']
        self.client.credentials()

    def station(self):
        self.client.credentials()
        res = self.client.post('/api/station/login/', {'key': self.key}, format='json')
        self.auth(res.data['token'])
        return res

    def test_station_flow_in_round_two_for_a_round_one_voter(self):
        self.to_round2()
        self.station()
        me = self.client.get('/api/station/me/').data
        self.assertEqual(me['election']['round'], 2)
        self.assertEqual(sorted(c['name'] for c in me['candidates']), ['Alice', 'Bob'])
        self.assertEqual(me['votes'], 0)
        voter = self.voters[0]
        self.assertEqual(self.client.get('/api/station/voters/?q=M001').data['results'][0]['state'], 'ok')
        cid = self.client.post('/api/station/checkin/', {'voter_id': voter.id}, format='json').data['checkin_id']
        self.assertEqual(self.client.post('/api/station/cast/', {'checkin_id': cid, 'candidate_id': self.claire.id}, format='json').status_code, 400)
        self.assertEqual(self.client.post('/api/station/cast/', {'checkin_id': cid, 'candidate_id': self.alice.id}, format='json').status_code, 201)
        self.assertEqual(Vote.objects.get(voter=voter, round=2).channel, 'station')
        self.assertEqual(self.client.post('/api/station/checkin/', {'voter_id': voter.id}, format='json').status_code, 409)


class OfflineRoundsTests(StationRoundsTests):
    def setUp(self):
        super().setUp()
        self.extra = [Voter.objects.create(institution=self.inst, identifier=f'X{i:02d}', name=f'Extra {i}') for i in range(1, 4)]

    @staticmethod
    def encrypt(pem, candidate_id):
        key = serialization.load_pem_public_key(pem.encode())
        ct = key.encrypt(json.dumps({'c': candidate_id, 'n': 'x'}).encode(),
                         padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
        return base64.b64encode(ct).decode()

    def post_sync(self, checkins=(), ballots=()):
        return self.client.post('/api/station/sync/', {'checkins': list(checkins), 'ballots': list(ballots)}, format='json')

    def test_round_one_items_synced_after_round_two_opened_and_round_two_items(self):
        self.station()
        bundle1 = self.client.get('/api/station/bundle/').data
        self.assertEqual(bundle1['round'], 1)
        pem = bundle1['public_key']
        x1 = self.extra[0]
        offline_c1 = {'uid': str(uuid.uuid4()), 'voter_id': x1.id, 'at': iso(-30), 'round': 1}
        offline_b1 = {'uid': str(uuid.uuid4()), 'ct': self.encrypt(pem, self.alice.id), 'hour': iso(-30), 'round': 1}
        self.round1()
        self.close()
        self.assertEqual(self.advance().status_code, 200)
        self.station()
        res = self.post_sync([offline_c1], [offline_b1])
        self.assertEqual(len(res.data['checkins']['accepted']), 1, res.content)
        self.assertEqual(len(res.data['ballots']['accepted']), 1, res.content)
        self.assertEqual(Vote.objects.get(voter=x1).round, 1)
        bundle2 = self.client.get('/api/station/bundle/').data
        self.assertEqual(bundle2['round'], 2)
        self.assertEqual(sorted(c['name'] for c in bundle2['candidates']), ['Alice', 'Bob'])
        self.assertFalse({v['id']: v['voted'] for v in bundle2['roll']}[x1.id])
        c2 = {'uid': str(uuid.uuid4()), 'voter_id': x1.id, 'at': iso(-5), 'round': 2}
        good = {'uid': str(uuid.uuid4()), 'ct': self.encrypt(pem, self.bob.id), 'hour': iso(-5), 'round': 2}
        res = self.post_sync([c2], [good])
        self.assertEqual((len(res.data['checkins']['accepted']), len(res.data['ballots']['accepted'])), (1, 1), res.content)
        c3 = {'uid': str(uuid.uuid4()), 'voter_id': self.extra[1].id, 'at': iso(-4), 'round': 2}
        eliminated = {'uid': str(uuid.uuid4()), 'ct': self.encrypt(pem, self.claire.id), 'hour': iso(-4), 'round': 2}
        res = self.post_sync([c3], [eliminated])
        self.assertEqual(res.data['ballots']['rejected'][0]['reason'], 'illisible')

    def test_ballot_allowance_is_per_round(self):
        self.station()
        pem = self.client.get('/api/station/bundle/').data['public_key']
        self.to_round2()
        self.station()
        self.post_sync([{'uid': str(uuid.uuid4()), 'voter_id': self.extra[0].id, 'at': iso(-30), 'round': 1}])
        stuffed = {'uid': str(uuid.uuid4()), 'ct': self.encrypt(pem, self.alice.id), 'hour': iso(-1), 'round': 2}
        res = self.post_sync([], [stuffed])
        self.assertEqual(res.data['ballots']['rejected'][0]['reason'], 'excedent')

    def test_future_round_rejected(self):
        self.station()
        res = self.post_sync([{'uid': str(uuid.uuid4()), 'voter_id': self.voters[0].id, 'at': iso(-1), 'round': 2}])
        self.assertEqual(res.data['checkins']['rejected'][0]['reason'], 'hors_periode')
