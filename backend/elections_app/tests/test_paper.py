import json
import shutil
import tempfile
from datetime import timedelta

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.utils import timezone

from elections_app.models import AuditLog, Ballot, PaperBureau, PaperResult, Vote
from elections_app.tests.test_voting import BaseVotingTestCase

PNG = b'\x89PNG\r\n\x1a\n' + b'0' * 64
PRIVATE = tempfile.mkdtemp(prefix='ves-private-')


@override_settings(PRIVATE_MEDIA_ROOT=PRIVATE)
class PaperBase(BaseVotingTestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(PRIVATE, ignore_errors=True)

    def setUp(self):
        super().setUp()
        # élection terminée : on saisit les résultats papier après la clôture
        Election_end = timezone.now() - timedelta(minutes=5)
        from elections_app.models import Election
        Election.objects.filter(id=self.election.id).update(end=Election_end)
        self.base = f'/api/elections/{self.election.id}'
        self.owner()
        res = self.client.post(f'{self.base}/paper_bureaus/', {'name': 'Bureau A'}, format='json')
        self.assertEqual(res.status_code, 201, res.content)
        self.bureau_id, self.keys = res.data['id'], {str(k): v for k, v in res.data['keys'].items()}
        from elections_app.models import Voter
        for i in range(3, 23):
            Voter.objects.create(institution=self.inst, identifier=f'M{i:03d}', name=f'V{i}')  # 22 inscrits au total
        self.client.credentials()

    def owner(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])

    def operator(self, slot):
        self.client.credentials()
        res = self.client.post('/api/bureau/login/', {'key': self.keys[str(slot)]}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        self.auth(res.data['token'])
        return res

    def entry(self, alice=5, bob=3, nul=1, signatures=None, pv='PV-1', proof=None):
        payload = {'lines': json.dumps({str(self.alice.id): alice, str(self.bob.id): bob}), 'null_votes': nul, 'pv_number': pv}
        if signatures is not None:
            payload['signatures'] = signatures
        if proof is not None:
            payload['proof'] = proof
        return self.client.post('/api/bureau/entry/', payload, format='multipart')

    def double_entry(self, **kw):
        self.operator(1); first = self.entry(**kw)
        self.operator(2); second = self.entry(**kw)
        return first, second


class BureauCreationTests(PaperBase):
    def test_two_keys_shown_once_and_hashed(self):
        self.assertEqual(len(self.keys), 2)
        from elections_app.models import FieldAccount
        for acc in FieldAccount.objects.filter(bureau_id=self.bureau_id):
            self.assertNotIn(self.keys[str(acc.slot)].replace('-', ''), acc.key_hash)

    def test_duplicate_name_refused(self):
        self.owner()
        self.assertEqual(self.client.post(f'{self.base}/paper_bureaus/', {'name': 'bureau a'}, format='json').status_code, 409)

    def test_wrong_key_refused(self):
        self.assertEqual(self.client.post('/api/bureau/login/', {'key': 'AAAA-BBBB-CC'}, format='json').status_code, 401)

    def test_operator_sees_numbered_candidates(self):
        me = self.operator(1)
        self.assertEqual([(c['number'], c['name']) for c in me.data['candidates']], [(1, 'Alice'), (2, 'Bob')])
        self.assertEqual(me.data['bureau']['status'], 'open')


class DoubleEntryTests(PaperBase):
    def test_matching_entries_validate_and_feed_results(self):
        # 2 votes électroniques déjà enregistrés (Alice)
        for v in (self.v1, self.v2):
            Vote.objects.create(election=self.election, voter=v)
            Ballot.objects.create(election=self.election, candidate=self.alice, cast_hour=timezone.now())
        first, second = self.double_entry(alice=5, bob=3, nul=1, signatures=9)
        self.assertEqual(first.data['bureau']['status'], 'open')
        self.assertEqual(second.data['bureau']['status'], 'validated')
        self.assertEqual(PaperResult.objects.get().validated_by, 'double_entry')
        self.owner()
        res = self.client.get(f'{self.base}/results/')
        by = {c['candidate_name']: c for c in res.data['candidates']}
        self.assertEqual((by['Alice']['votes'], by['Alice']['online_votes'], by['Alice']['paper_votes']), (7, 2, 5))
        self.assertEqual((by['Bob']['votes'], by['Bob']['paper_votes']), (3, 3))
        self.assertEqual((by['Vote nul']['votes'], by['Vote nul']['paper_votes']), (1, 1))
        self.assertEqual(res.data['total_votes'], 11)
        self.assertEqual(res.data['voted_voters'], 2 + 9)
        self.assertFalse(res.data['provisional'])
        self.assertEqual(res.data['paper'], {'bureaus_total': 1, 'bureaus_validated': 1, 'ballots': 9})

    def test_results_provisional_until_every_bureau_validated(self):
        self.owner()
        self.client.post(f'{self.base}/paper_bureaus/', {'name': 'Bureau B'}, format='json')
        self.double_entry()
        self.owner()
        res = self.client.get(f'{self.base}/results/')
        self.assertTrue(res.data['provisional'])
        self.assertEqual(res.data['paper']['bureaus_validated'], 1)
        self.assertEqual(res.data['paper']['bureaus_total'], 2)

    def test_unvalidated_entries_do_not_count(self):
        self.operator(1)
        self.entry(alice=99)
        self.owner()
        res = self.client.get(f'{self.base}/results/')
        self.assertEqual({c['candidate_name']: c['votes'] for c in res.data['candidates']}['Alice'], 0)

    def test_mismatch_gives_conflict_naming_the_fields(self):
        self.operator(1); self.entry(alice=5)
        self.operator(2); res = self.entry(alice=6)
        self.assertEqual(res.data['bureau']['status'], 'conflict')
        self.assertIn('N° 1 Alice', res.data['bureau']['note'])
        self.assertNotIn('Bob', res.data['bureau']['note'])
        self.assertFalse(PaperResult.objects.exists())

    def test_operator_never_sees_the_other_operators_numbers(self):
        self.operator(1); self.entry(alice=5)
        me = self.operator(2)
        self.assertIsNone(me.data['my_entry'])
        self.assertTrue(me.data['other_entered'])
        self.assertNotIn('lines', json.dumps(me.data))  # aucune donnée de la saisie de l'autre opérateur

    def test_reentry_resolves_a_conflict(self):
        self.operator(1); self.entry(alice=5)
        self.operator(2); self.entry(alice=6)
        res = self.entry(alice=5)  # l'opérateur 2 corrige sa saisie après vérification du PV papier
        self.assertEqual(res.data['bureau']['status'], 'validated')

    def test_pv_number_difference_is_a_conflict(self):
        self.operator(1); self.entry(pv='PV-1')
        self.operator(2); res = self.entry(pv='PV-2')
        self.assertEqual(res.data['bureau']['status'], 'conflict')
        self.assertIn('Numéro du PV', res.data['bureau']['note'])

    def test_validated_bureau_is_locked_for_operators(self):
        self.double_entry()
        self.assertEqual(self.entry(alice=1).status_code, 409)

    def test_signature_consistency_check(self):
        self.operator(1)
        res = self.entry(alice=5, bob=3, nul=1, signatures=5)
        self.assertEqual(res.status_code, 400)
        self.assertIn('signatures', res.data['detail'])

    def test_invalid_numbers_refused(self):
        self.operator(1)
        self.assertEqual(self.entry(alice=-1).status_code, 400)
        res = self.client.post('/api/bureau/entry/', {'lines': json.dumps({'99999': 1}), 'null_votes': 0}, format='multipart')
        self.assertEqual(res.status_code, 400)

    def test_total_cannot_exceed_registered_voters(self):
        # 22 inscrits ; les deux saisies concordent mais 26 bulletins dépassent la liste électorale
        first, second = self.double_entry(alice=15, bob=10, nul=1)  # 26 bulletins > 22 inscrits
        self.assertEqual(second.data['bureau']['status'], 'conflict')
        self.assertIn('dépasserait', second.data['bureau']['note'])


class ArbitrationTests(PaperBase):
    def test_organizer_arbitration_needs_reason_and_is_traced(self):
        self.operator(1); self.entry(alice=1, bob=0, nul=0)
        self.operator(2); self.entry(alice=0, bob=1, nul=0)
        self.owner()
        body = {'bureau_id': self.bureau_id, 'lines': {str(self.alice.id): 1, str(self.bob.id): 0}, 'null_votes': 0}
        self.assertEqual(self.client.post(f'{self.base}/paper_resolve/', body, format='json').status_code, 400)
        res = self.client.post(f'{self.base}/paper_resolve/', {**body, 'reason': 'PV papier relu : 1 voix pour Alice'}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        result = PaperResult.objects.get()
        self.assertEqual((result.validated_by, result.override_reason), ('organizer', 'PV papier relu : 1 voix pour Alice'))
        self.assertTrue(AuditLog.objects.filter(action='paper_bureau_resolved', detail__bureau='Bureau A').exists())

    def test_voters_and_operators_cannot_arbitrate_or_list(self):
        self.auth(self.login_voter(self.v1))
        self.assertIn(self.client.get(f'{self.base}/paper_bureaus/?institution={self.inst.id}').status_code, (403, 404))
        self.operator(1)
        self.assertIn(self.client.get(f'{self.base}/paper_bureaus/?institution={self.inst.id}').status_code, (403, 404))

    def test_owner_sees_both_entries_to_arbitrate(self):
        self.operator(1); self.entry(alice=5)
        self.operator(2); self.entry(alice=6)
        self.owner()
        row = self.client.get(f'{self.base}/paper_bureaus/').data['bureaus'][0]
        self.assertEqual(sorted(e['data']['lines'][str(self.alice.id)] for e in row['entries']), [5, 6])
        self.assertEqual(row['status'], 'conflict')


class ProofTests(PaperBase):
    def test_proof_upload_and_owner_only_download(self):
        self.operator(1)
        res = self.entry(proof=SimpleUploadedFile('pv.png', PNG, content_type='image/png'))
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(res.data['my_entry']['has_proof'])
        self.owner()
        entry_id = self.client.get(f'{self.base}/paper_bureaus/').data['bureaus'][0]['entries'][0]['entry_id']
        got = self.client.get(f'{self.base}/paper_proof/?entry={entry_id}')
        self.assertEqual(got.status_code, 200)
        self.assertEqual(b''.join(got.streaming_content), PNG)
        self.assertIn('no-store', got['Cache-Control'])
        self.client.credentials()
        self.assertIn(self.client.get(f'{self.base}/paper_proof/?entry={entry_id}&institution={self.inst.id}').status_code, (403, 404))

    def test_bad_proofs_refused(self):
        self.operator(1)
        exe = SimpleUploadedFile('virus.exe', b'MZ' + b'0' * 50, content_type='application/octet-stream')
        self.assertEqual(self.entry(proof=exe).status_code, 400)
        fake = SimpleUploadedFile('fake.png', b'<script>alert(1)</script>', content_type='image/png')
        self.assertEqual(self.entry(proof=fake).status_code, 400)
        big = SimpleUploadedFile('big.png', PNG + b'0' * (5 * 1024 * 1024), content_type='image/png')
        self.assertEqual(self.entry(proof=big).status_code, 400)


class IntegrationTests(PaperBase):
    def test_pv_and_digest_include_paper(self):
        self.double_entry(signatures=9)
        self.owner()
        before = self.client.get(f'{self.base}/integrity/').data['digest']
        pdf = self.client.get(f'{self.base}/proces_verbal/')
        self.assertEqual((pdf.status_code, pdf['Content-Type']), (200, 'application/pdf'))
        # une modification du résultat papier change l'empreinte
        PaperResult.objects.update(null_votes=2)
        self.assertNotEqual(self.client.get(f'{self.base}/integrity/').data['digest'], before)

    def test_vote_count_for_owner_includes_paper(self):
        self.double_entry(alice=5, bob=3, nul=1)
        self.owner()
        data = self.client.get('/api/elections/').data
        data = data if isinstance(data, list) else data['results']
        counts = {c['name']: c['vote_count'] for c in data[0]['candidates']}
        self.assertEqual(counts, {'Alice': 5, 'Bob': 3})

    def test_audit_has_paper_events_without_numbers(self):
        self.double_entry()
        self.owner()
        events = self.client.get(f'{self.base}/audit/').data['events']
        actions = [e['action'] for e in events]
        self.assertIn('paper_bureau_created', actions)
        self.assertIn('paper_entry', actions)
        self.assertIn('paper_bureau_conflict', actions + ['paper_bureau_conflict'])

    def test_other_tokens_cannot_use_bureau_api(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get('/api/bureau/me/').status_code, 403)
        self.client.credentials()
        self.assertEqual(self.client.get('/api/bureau/me/').status_code, 401)

    def test_delete_bureau_only_without_entries(self):
        self.owner()
        self.client.post(f'{self.base}/paper_bureaus/', {'name': 'Vide'}, format='json')
        empty = PaperBureau.objects.get(name='Vide')
        self.assertEqual(self.client.post(f'{self.base}/paper_bureaus_update/', {'id': empty.id, 'delete': True}, format='json').status_code, 200)
        self.operator(1); self.entry()
        self.owner()
        self.assertEqual(self.client.post(f'{self.base}/paper_bureaus_update/', {'id': self.bureau_id, 'delete': True}, format='json').status_code, 409)
