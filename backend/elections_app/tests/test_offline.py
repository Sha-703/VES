import base64
import json
import uuid
from datetime import timedelta

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from django.utils import timezone

from elections_app.models import AuditLog, Ballot, Election, StationCheckin, Vote
from elections_app.tests.test_station import StationBase


def encrypt(public_pem, candidate_id, nonce='x'):
    key = serialization.load_pem_public_key(public_pem.encode())
    ct = key.encrypt(json.dumps({'c': candidate_id, 'n': nonce}).encode(),
                     padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    return base64.b64encode(ct).decode()


class OfflineBase(StationBase):
    def setUp(self):
        super().setUp()
        self.station_login()
        self.bundle = self.client.get('/api/station/bundle/').data

    def now(self, minutes=0):
        return (timezone.now() + timedelta(minutes=minutes)).isoformat()

    def checkin_item(self, voter, **kw):
        return {'uid': str(uuid.uuid4()), 'voter_id': voter.id, 'assisted': False, 'at': self.now(-1), **kw}

    def ballot_item(self, candidate, **kw):
        return {'uid': str(uuid.uuid4()), 'ct': encrypt(self.bundle['public_key'], candidate.id if candidate else None), 'hour': self.now(-1), **kw}

    def sync(self, checkins=(), ballots=()):
        return self.client.post('/api/station/sync/', {'checkins': list(checkins), 'ballots': list(ballots)}, format='json')


class BundleTests(OfflineBase):
    def test_bundle_content(self):
        b = self.bundle
        self.assertTrue(b['public_key'].startswith('-----BEGIN PUBLIC KEY-----'))
        self.assertEqual([c['number'] for c in b['candidates']], [1, 2])
        self.assertEqual(sorted(v['identifier'] for v in b['roll']), ['M001', 'M002'])
        self.assertTrue(all(v['voted'] is False for v in b['roll']))
        self.assertNotIn('vote_count', b['candidates'][0])

    def test_private_key_never_leaves_server_and_is_encrypted_at_rest(self):
        self.assertNotIn('PRIVATE', json.dumps(self.bundle, default=str))
        e = Election.objects.get(id=self.election.id)
        self.assertTrue(e.station_private_key)
        self.assertNotIn('PRIVATE KEY', e.station_private_key)  # chiffrée (Fernet), pas en PEM clair

    def test_key_pair_is_stable_between_downloads(self):
        again = self.client.get('/api/station/bundle/').data
        self.assertEqual(again['public_key'], self.bundle['public_key'])

    def test_already_voted_flagged(self):
        Vote.objects.create(election=self.election, voter=self.v1)
        roll = {v['identifier']: v['voted'] for v in self.client.get('/api/station/bundle/').data['roll']}
        self.assertEqual(roll, {'M001': True, 'M002': False})

    def test_bundle_requires_station_token(self):
        self.client.credentials()
        self.assertEqual(self.client.get('/api/station/bundle/').status_code, 401)
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get('/api/station/bundle/').status_code, 403)


class SyncTests(OfflineBase):
    def test_happy_path_votes_and_ballots_are_recorded_unlinked(self):
        c1, c2 = self.checkin_item(self.v1, assisted=True), self.checkin_item(self.v2)
        res = self.sync([c1, c2], [self.ballot_item(self.alice), self.ballot_item(self.bob)])
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual((len(res.data['checkins']['accepted']), len(res.data['ballots']['accepted'])), (2, 2))
        self.assertEqual(res.data['discrepancy'], 0)
        self.assertEqual(Vote.objects.filter(channel='offline', station_id=self.station_id).count(), 2)
        self.assertEqual(sorted(Ballot.objects.values_list('candidate__name', flat=True)), ['Alice', 'Bob'])
        # aucun lien électeur -> choix
        self.assertNotIn('voter', {f.name for f in Ballot._meta.get_fields()})
        self.assertTrue(StationCheckin.objects.get(voter=self.v1).assisted)
        self.assertEqual(AuditLog.objects.filter(action='vote_cast', detail__offline=True).count(), 2)

    def test_resend_is_idempotent(self):
        payload = ([self.checkin_item(self.v1)], [self.ballot_item(self.alice)])
        self.sync(*payload)
        again = self.sync(*payload)
        self.assertEqual(again.status_code, 200)
        self.assertEqual(Vote.objects.filter(voter=self.v1).count(), 1)
        self.assertEqual(Ballot.objects.count(), 1)
        self.assertEqual(len(again.data['checkins']['accepted']), 1)  # confirmé, pas dupliqué

    def test_already_voted_online_is_rejected(self):
        Vote.objects.create(election=self.election, voter=self.v1)
        res = self.sync([self.checkin_item(self.v1)], [])
        self.assertEqual(res.data['checkins']['rejected'][0]['reason'], 'deja_vote')
        self.assertEqual(Vote.objects.filter(voter=self.v1).count(), 1)

    def test_cannot_stuff_ballots_without_checkins(self):
        res = self.sync([], [self.ballot_item(self.alice) for _ in range(5)])
        self.assertEqual(len(res.data['ballots']['accepted']), 0)
        self.assertEqual({r['reason'] for r in res.data['ballots']['rejected']}, {'excedent'})
        self.assertEqual(Ballot.objects.count(), 0)

    def test_ballots_capped_at_accepted_checkins_across_batches(self):
        self.sync([self.checkin_item(self.v1)], [self.ballot_item(self.alice)])
        extra = self.sync([], [self.ballot_item(self.bob)])  # 2e bulletin pour 1 seul pointage
        self.assertEqual(extra.data['ballots']['rejected'][0]['reason'], 'excedent')
        self.assertEqual(Ballot.objects.count(), 1)

    def test_ballot_before_its_checkin_batch_is_accepted_later(self):
        # les bulletins peuvent arriver dans un lot postérieur aux pointages
        self.sync([self.checkin_item(self.v1), self.checkin_item(self.v2)], [self.ballot_item(self.alice)])
        later = self.sync([], [self.ballot_item(self.bob)])
        self.assertEqual(len(later.data['ballots']['accepted']), 1)
        self.assertEqual(later.data['discrepancy'], 0)

    def test_tampered_or_foreign_ciphertext_rejected(self):
        self.sync([self.checkin_item(self.v1)], [])
        forged = {'uid': str(uuid.uuid4()), 'ct': base64.b64encode(b'x' * 256).decode(), 'hour': self.now()}
        res = self.sync([], [forged])
        self.assertEqual(res.data['ballots']['rejected'][0]['reason'], 'illisible')
        other = Election.objects.create(institution=self.inst, title='Autre', scrutin_type='majoritaire_1tour')
        from elections_app.models import Candidate
        stranger = Candidate.objects.create(election=other, name='Intrus')
        res = self.sync([], [self.ballot_item(stranger)])  # chiffré avec la bonne clé mais candidat d'une autre élection
        self.assertEqual(res.data['ballots']['rejected'][0]['reason'], 'illisible')
        self.assertEqual(Ballot.objects.count(), 0)

    def test_checkin_outside_voting_window_rejected(self):
        res = self.sync([self.checkin_item(self.v1, at=(timezone.now() - timedelta(days=3)).isoformat())], [])
        self.assertEqual(res.data['checkins']['rejected'][0]['reason'], 'hors_periode')
        res = self.sync([self.checkin_item(self.v1, at=(timezone.now() + timedelta(days=3)).isoformat())], [])
        self.assertEqual(res.data['checkins']['rejected'][0]['reason'], 'hors_periode')
        self.assertEqual(Vote.objects.count(), 0)

    def test_sync_accepted_after_window_closed_if_votes_were_cast_inside(self):
        Election.objects.filter(id=self.election.id).update(end=timezone.now() - timedelta(minutes=2))
        res = self.sync([self.checkin_item(self.v1, at=(timezone.now() - timedelta(minutes=30)).isoformat())], [self.ballot_item(self.alice)])
        self.assertEqual((len(res.data['checkins']['accepted']), len(res.data['ballots']['accepted'])), (1, 1))

    def test_voter_not_on_roll_rejected(self):
        from elections_app.models import Institution, Voter
        from django.contrib.auth.models import User
        other = Institution.objects.create(user=User.objects.create_user('q', 'q@q.cd', 'x12345678'), name='Autre')
        stranger = Voter.objects.create(institution=other, identifier='Z9', name='Z')
        res = self.sync([self.checkin_item(stranger)], [])
        self.assertEqual(res.data['checkins']['rejected'][0]['reason'], 'hors_liste')

    def test_invalid_items_and_batch_size(self):
        res = self.sync([{'uid': 'pas-un-uuid', 'voter_id': self.v1.id, 'at': self.now()}], [{'uid': 'x', 'ct': 'y'}])
        self.assertEqual(res.data['checkins']['rejected'][0]['reason'], 'invalide')
        self.assertEqual(res.data['ballots']['rejected'][0]['reason'], 'invalide')
        too_many = [self.checkin_item(self.v1) for _ in range(501)]
        self.assertEqual(self.sync(too_many).status_code, 400)

    def test_sync_requires_station_token(self):
        self.client.credentials()
        self.assertEqual(self.sync().status_code, 401)

    def test_blank_vote_offline(self):
        res = self.sync([self.checkin_item(self.v1)], [self.ballot_item(None)])
        self.assertEqual(len(res.data['ballots']['accepted']), 1)
        self.assertEqual(Ballot.objects.filter(candidate__isnull=True).count(), 1)

    def test_sync_is_audited_without_choices(self):
        self.sync([self.checkin_item(self.v1)], [self.ballot_item(self.alice)])
        log = AuditLog.objects.get(action='station_sync')
        self.assertEqual((log.detail['checkins_accepted'], log.detail['ballots_accepted']), (1, 1))
        self.assertNotIn('Alice', json.dumps(log.detail))
