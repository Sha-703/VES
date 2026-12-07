from unittest import mock

from django.core import mail
from django.test import override_settings

from elections_app.models import Vote
from elections_app.tests.test_voting import BaseVotingTestCase


class SyncThread:
    """Exécute la cible tout de suite : les vrais threads ne voient pas les données d'un TestCase (transaction)."""
    def __init__(self, target=None, daemon=None, **kwargs):
        self._target = target

    def start(self):
        self._target()


@override_settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend')
class ReceiptTests(BaseVotingTestCase):
    def vote(self, voter, candidate, email=None):
        body = {'identifier': voter.identifier, 'institution_id': self.inst.id}
        if email:
            body['email'] = email
        res = self.client.post('/api/auth/voter/login/', body, format='json')
        self.auth(res.data['token'])
        return self.cast(candidate)

    def test_cast_vote_returns_reference_and_receipt_matches(self):
        res = self.vote(self.v1, self.alice)
        self.assertEqual(res.status_code, 201)
        ref = res.data['reference']
        self.assertTrue(ref.startswith('VES-'))
        receipt = self.client.get(f'/api/votes/receipt/?election_id={self.election.id}')
        self.assertEqual(receipt.status_code, 200)
        self.assertEqual(receipt.data['reference'], ref)
        self.assertEqual(receipt.data['voter_identifier'], 'M001')
        # l'attestation ne contient JAMAIS le choix
        self.assertNotIn('candidate', ' '.join(receipt.data.keys()))
        self.assertNotIn('Alice', str(receipt.data))

    def test_receipt_404_when_not_voted(self):
        self.auth(self.login_voter(self.v1))
        self.assertEqual(self.client.get(f'/api/votes/receipt/?election_id={self.election.id}').status_code, 404)

    def test_receipt_requires_voter_token(self):
        self.assertEqual(self.client.get(f'/api/votes/receipt/?election_id={self.election.id}').status_code, 401)

    def test_public_verification(self):
        ref = self.vote(self.v1, self.alice).data['reference']
        self.client.credentials()
        ok = self.client.get('/api/receipts/verify/', {'ref': ref})
        self.assertTrue(ok.data['valid'])
        self.assertEqual(ok.data['election_title'], 'Présidentielle')
        # aucune donnée personnelle ni choix dans la vérification publique
        self.assertNotIn('V1', str(ok.data))
        self.assertNotIn('M001', str(ok.data))
        # référence falsifiée / mal formée
        forged = ref[:-1] + ('A' if ref[-1] != 'A' else 'B')
        self.assertFalse(self.client.get('/api/receipts/verify/', {'ref': forged}).data['valid'])
        self.assertFalse(self.client.get('/api/receipts/verify/', {'ref': 'n-importe-quoi'}).data['valid'])
        self.assertFalse(self.client.get('/api/receipts/verify/', {'ref': 'VES-999-1-AAAAAAAAAA'}).data['valid'])

    def test_reference_of_other_voter_is_not_valid_for_me(self):
        r1 = self.vote(self.v1, self.alice).data['reference']
        r2 = self.vote(self.v2, self.bob).data['reference']
        self.assertNotEqual(r1, r2)
        swapped = r1.rsplit('-', 1)[0] + '-' + r2.rsplit('-', 1)[1]
        self.client.credentials()
        self.assertFalse(self.client.get('/api/receipts/verify/', {'ref': swapped}).data['valid'])

    @mock.patch('threading.Thread', SyncThread)
    def test_confirmation_email_has_no_choice(self):
        self.vote(self.v1, self.alice, email='etu@exemple.cd')
        confirmations = [m for m in mail.outbox if m.subject.startswith('Confirmation de votre vote')]
        self.assertEqual(len(confirmations), 1)
        msg = confirmations[0]
        self.assertEqual(msg.to, ['etu@exemple.cd'])
        self.assertIn('Présidentielle', msg.subject)
        self.assertIn('VES-', msg.body)
        self.assertNotIn('Alice', msg.body)
        self.assertNotIn('Bob', msg.body)

    @mock.patch('threading.Thread', SyncThread)
    def test_no_confirmation_without_declared_address(self):
        self.vote(self.v2, self.bob)
        self.assertEqual([m for m in mail.outbox if m.subject.startswith('Confirmation')], [])
