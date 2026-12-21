import csv
import io
from datetime import timedelta

from django.utils import timezone

from elections_app.codes import MAX_FAILED_LOGINS, normalize_code
from elections_app.models import Voter
from elections_app.tests.test_voting import BaseVotingTestCase


class AccessCodeTests(BaseVotingTestCase):
    def inst_login(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])

    def generate(self, regenerate=False):
        self.inst_login()
        res = self.client.post('/api/voters/generate_codes/', {'regenerate': regenerate}, format='json')
        self.client.credentials()
        return res

    def parse_codes(self, res):
        text = res.content.decode('utf-8').lstrip('\ufeff')
        rows = list(csv.reader(io.StringIO(text), delimiter=';'))
        return {r[0]: r[2] for r in rows[1:]}

    def login(self, identifier, code=None):
        body = {'identifier': identifier, 'institution_id': self.inst.id}
        if code is not None:
            body['access_code'] = code
        return self.client.post('/api/auth/voter/login/', body, format='json')

    def test_codes_generated_once_and_not_stored_in_clear(self):
        res = self.generate()
        self.assertEqual(res.status_code, 200)
        self.assertIn('text/csv', res['Content-Type'])
        codes = self.parse_codes(res)
        self.assertEqual(set(codes), {'M001', 'M002'})
        self.v1.refresh_from_db()
        self.assertTrue(self.v1.access_code_hash)
        self.assertNotIn(normalize_code(codes['M001']), self.v1.access_code_hash)
        # un second appel sans régénération ne renvoie rien (les codes ne peuvent plus être relus)
        self.assertEqual(self.generate().status_code, 400)

    def test_policy_requires_codes_first(self):
        self.inst_login()
        res = self.client.post('/api/voters/set_code_policy/', {'require_code': True}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertIn('2 électeur', res.data['detail'])

    def enable_policy(self):
        codes = self.parse_codes(self.generate())
        self.inst_login()
        self.assertEqual(self.client.post('/api/voters/set_code_policy/', {'require_code': True}, format='json').status_code, 200)
        self.client.credentials()
        return codes

    def test_login_requires_code_when_policy_on(self):
        codes = self.enable_policy()
        res = self.login('M001')
        self.assertEqual(res.status_code, 400)
        self.assertTrue(res.data['access_code_required'])
        self.assertEqual(self.login('M001', 'WRONG-CODE').status_code, 401)
        ok = self.login('M001', codes['M001'])
        self.assertEqual(ok.status_code, 200)
        self.assertIn('token', ok.data)

    def test_code_is_case_and_dash_insensitive(self):
        codes = self.enable_policy()
        sloppy = codes['M002'].lower().replace('-', ' ')
        self.assertEqual(self.login('M002', sloppy).status_code, 200)

    def test_code_of_another_voter_does_not_work(self):
        codes = self.enable_policy()
        self.assertEqual(self.login('M001', codes['M002']).status_code, 401)

    def test_unknown_matricule_gives_same_error_as_wrong_code(self):
        self.enable_policy()
        unknown = self.login('NOPE', 'AAAA-BBBB')
        wrong = self.login('M001', 'AAAA-BBBB')
        self.assertEqual(unknown.status_code, wrong.status_code)
        self.assertEqual(unknown.data['detail'], wrong.data['detail'])

    def test_lockout_after_repeated_failures(self):
        codes = self.enable_policy()
        for _ in range(MAX_FAILED_LOGINS):
            self.assertEqual(self.login('M001', 'AAAA-BBBB').status_code, 401)
        # même avec le BON code, le compte est verrouillé
        locked = self.login('M001', codes['M001'])
        self.assertEqual(locked.status_code, 429)
        # et se débloque après le délai
        Voter.objects.filter(identifier='M001').update(locked_until=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.login('M001', codes['M001']).status_code, 200)

    def test_legacy_login_unchanged_when_policy_off(self):
        self.assertEqual(self.login('M001').status_code, 200)
        self.assertEqual(self.login('NOPE').status_code, 404)

    def test_regenerate_invalidates_old_codes(self):
        old = self.enable_policy()
        new = self.parse_codes(self.generate(regenerate=True))
        self.assertEqual(self.login('M001', old['M001']).status_code, 401)
        self.assertEqual(self.login('M001', new['M001']).status_code, 200)

    def test_voter_cannot_use_code_endpoints(self):
        self.auth(self.login_voter(self.v1))
        self.assertIn(self.client.post('/api/voters/generate_codes/', {}, format='json').status_code, (403, 404))

    def test_login_stores_declared_email(self):
        res = self.client.post('/api/auth/voter/login/', {'identifier': 'M001', 'institution_id': self.inst.id, 'email': 'etu@exemple.cd'}, format='json')
        self.assertEqual(res.status_code, 200)
        self.v1.refresh_from_db()
        self.assertEqual(self.v1.email, 'etu@exemple.cd')
