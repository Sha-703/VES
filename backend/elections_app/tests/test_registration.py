from datetime import timedelta
from unittest import mock

from django.utils import timezone

from elections_app.models import Election, ElectionVoterEligibility
from elections_app.registration import norm, same_value, validate_fields_config
from elections_app.tests.test_voting import BaseVotingTestCase

OPEN_FIELDS = [
    {'key': 'identifier', 'label': 'Matricule', 'type': 'text', 'required': True, 'login': True},
    {'key': 'name', 'label': 'Nom complet', 'type': 'text', 'required': True, 'login': False},
    {'key': 'email', 'label': 'Email', 'type': 'email', 'required': False, 'login': False},
]


class RegistrationBase(BaseVotingTestCase):
    def setUp(self):
        super().setUp()
        self.slug = self.election.slug
        # pas d'envoi d'email réel (thread) pendant les tests
        patcher = mock.patch('elections_app.public._send_registration_email')
        patcher.start()
        self.addCleanup(patcher.stop)

    def set_times(self, start, end):
        # update() : ne réécrit pas les autres champs (évite d'écraser la config modifiée via l'API)
        Election.objects.filter(id=self.election.id).update(start=start, end=end)

    def schedule_future(self):
        now = timezone.now()
        self.set_times(now + timedelta(days=1), now + timedelta(days=2))

    def open_voting(self):
        now = timezone.now()
        self.set_times(now - timedelta(hours=1), now + timedelta(hours=5))

    def owner(self):
        res = self.client.post('/api/auth/institution/login/', {'institution_name': 'ISP Test', 'password': 'pass12345'}, format='json')
        self.auth(res.data['token'])

    def configure(self, **data):
        self.owner()
        res = self.client.post(f'/api/elections/{self.election.id}/registration/', data, format='json')
        self.client.credentials()
        return res

    def register(self, fields, device_id=None):
        body = {'fields': fields}
        if device_id is not None:
            body['device_id'] = device_id
        return self.client.post(f'/api/e/{self.slug}/register/', body, format='json')

    def login(self, fields, code=None):
        body = {'fields': fields}
        if code:
            body['access_code'] = code
        return self.client.post(f'/api/e/{self.slug}/login/', body, format='json')


class ConfigTests(RegistrationBase):
    def test_slug_generated_and_public_info(self):
        self.assertTrue(self.slug)
        data = self.client.get(f'/api/e/{self.slug}/').data
        self.assertEqual(data['title'], 'Présidentielle')
        self.assertEqual(data['registration_mode'], 'closed')
        self.assertEqual(data['registration_state'], 'disabled')
        self.assertEqual(data['login_fields'], ['identifier'])
        self.assertTrue(data['voting_open'])

    def test_unknown_slug_404(self):
        self.assertEqual(self.client.get('/api/e/nope/').status_code, 404)

    def test_fields_validation(self):
        self.assertIsNotNone(validate_fields_config([])[1])
        self.assertIsNotNone(validate_fields_config([{'key': 'name', 'label': 'Nom', 'type': 'text'}])[1])  # pas d'identifiant
        bad_key = [{'key': 'Bad Key', 'label': 'X', 'type': 'text'}]
        self.assertIsNotNone(validate_fields_config(bad_key)[1])
        select = OPEN_FIELDS + [{'key': 'promo', 'label': 'Promotion', 'type': 'select', 'options': ['L1']}]
        self.assertIsNotNone(validate_fields_config(select)[1])  # 1 seul choix
        ok, err = validate_fields_config(OPEN_FIELDS + [{'key': 'promo', 'label': 'Promotion', 'type': 'select', 'options': ['L1', 'L2']}])
        self.assertIsNone(err)
        ident = [f for f in ok if f['key'] == 'identifier'][0]
        self.assertTrue(ident['required'] and ident['login'])

    def test_owner_can_configure_and_it_sets_restrict_voters(self):
        self.schedule_future()
        res = self.configure(registration_mode='open', registration_fields=OPEN_FIELDS)
        self.assertEqual(res.status_code, 200, res.content)
        self.election.refresh_from_db()
        self.assertTrue(self.election.restrict_voters)
        self.assertEqual(self.election.registration_mode, 'open')

    def test_voter_cannot_configure(self):
        self.auth(self.login_voter(self.v1))
        res = self.client.post(f'/api/elections/{self.election.id}/registration/?institution={self.inst.id}', {'registration_mode': 'open'}, format='json')
        self.assertEqual(res.status_code, 403)

    def test_structure_frozen_once_registrations_exist_but_dates_editable(self):
        self.schedule_future()
        self.configure(registration_mode='open', registration_fields=OPEN_FIELDS)
        self.register({'identifier': 'N1', 'name': 'Nouveau Un'})
        self.assertEqual(self.configure(registration_mode='hybrid').status_code, 409)
        self.assertEqual(self.configure(registration_max=50, registration_info='Bienvenue').status_code, 200)

    def test_structure_frozen_when_election_locked(self):
        # l'élection est ouverte (verrouillée) : le mode ne peut plus changer
        self.assertEqual(self.configure(registration_mode='open').status_code, 409)


class NormalisationTests(RegistrationBase):
    def test_tolerant_comparisons(self):
        self.assertEqual(norm('  Élodie   N’Gombé '), 'elodie n gombe')
        self.assertTrue(same_value('name', 'text', 'Mukendi Alice', 'alice MUKENDI'))
        self.assertFalse(same_value('name', 'text', 'Mukendi Alice', 'Mukendi Bob'))
        self.assertTrue(same_value('phone', 'phone', '+243 81 234 5678', '0812345678'))
        self.assertFalse(same_value('phone', 'phone', '0812345678', '0899999999'))


class OpenRegistrationTests(RegistrationBase):
    def setUp(self):
        super().setUp()
        # on repart d'une élection pas encore ouverte pour pouvoir changer le mode
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)

    def test_register_login_vote_flow(self):
        res = self.register({'identifier': 'N1', 'name': 'Nouveau Un', 'email': 'n1@exemple.cd'})
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.data['status'], 'approved')
        code = res.data['access_code']
        self.assertRegex(code, r'^[A-Z0-9]{4}-[A-Z0-9]{4}$')
        # le code n'est pas stocké en clair
        elig = ElectionVoterEligibility.objects.get(election=self.election)
        self.assertNotIn(code.replace('-', ''), elig.access_code_hash)
        self.open_voting()
        # sans code -> refusé ; mauvais code -> refusé ; bon code -> connecté
        self.assertEqual(self.login({'identifier': 'N1'}).data['access_code_required'], True)
        self.assertEqual(self.login({'identifier': 'N1'}, 'AAAA-BBBB').status_code, 401)
        ok = self.login({'identifier': 'n1'}, code)  # insensible à la casse
        self.assertEqual(ok.status_code, 200, ok.content)
        self.auth(ok.data['token'])
        self.assertEqual(self.cast(self.alice).status_code, 201)
        self.assertEqual(self.cast(self.bob).status_code, 409)

    def test_double_registration_refused(self):
        self.assertEqual(self.register({'identifier': 'N1', 'name': 'A B'}).status_code, 201)
        self.assertEqual(self.register({'identifier': 'N1', 'name': 'A B'}).status_code, 409)

    def test_required_and_typed_fields(self):
        self.assertEqual(self.register({'identifier': 'N2'}).status_code, 400)  # nom obligatoire
        res = self.register({'identifier': 'N2', 'name': 'X Y', 'email': 'pas-un-email'})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data['field'], 'email')

    def test_manual_approval_flow(self):
        self.configure(registration_auto_approve=False)
        res = self.register({'identifier': 'N3', 'name': 'Trois Trois'})
        self.assertEqual((res.status_code, res.data['status']), (201, 'pending'))
        code = res.data['access_code']
        self.open_voting()
        pending = self.login({'identifier': 'N3'}, code)
        self.assertEqual(pending.status_code, 403)
        # l'organisateur valide
        self.owner()
        rows = self.client.get(f'/api/elections/{self.election.id}/registrations/?status=pending').data
        self.assertEqual(rows['counts']['pending'], 1)
        res = self.client.post(f'/api/elections/{self.election.id}/registrations_decide/', {'ids': [rows['results'][0]['id']], 'decision': 'approve'}, format='json')
        self.assertEqual(res.data['updated'], 1)
        self.client.credentials()
        self.assertEqual(self.login({'identifier': 'N3'}, code).status_code, 200)

    def test_rejected_cannot_login_or_vote(self):
        self.configure(registration_auto_approve=False)
        code = self.register({'identifier': 'N4', 'name': 'Quatre Q'}).data['access_code']
        self.owner()
        row = self.client.get(f'/api/elections/{self.election.id}/registrations/').data['results'][0]
        self.client.post(f'/api/elections/{self.election.id}/registrations_decide/', {'ids': [row['id']], 'decision': 'reject'}, format='json')
        self.client.credentials()
        self.open_voting()
        self.assertEqual(self.login({'identifier': 'N4'}, code).status_code, 403)

    def test_registered_voter_cannot_bypass_code_with_legacy_login(self):
        self.register({'identifier': 'N5', 'name': 'Cinq C'})
        res = self.client.post('/api/auth/voter/login/', {'identifier': 'N5', 'institution_id': self.inst.id}, format='json')
        self.assertEqual(res.status_code, 403)

    def test_unregistered_voter_cannot_vote_even_with_legacy_token(self):
        self.open_voting()
        self.auth(self.login_voter(self.v1))  # électeur de la liste d'institution, pas inscrit à ce vote ouvert
        self.assertEqual(self.cast(self.alice).status_code, 403)

    def test_wrong_codes_lock_the_voter(self):
        code = self.register({'identifier': 'N6', 'name': 'Six S'}).data['access_code']
        self.open_voting()
        for _ in range(5):
            self.assertEqual(self.login({'identifier': 'N6'}, 'AAAA-BBBB').status_code, 401)
        self.assertEqual(self.login({'identifier': 'N6'}, code).status_code, 429)

    def test_unknown_identifier_gives_generic_error(self):
        a = self.login({'identifier': 'INCONNU'}, 'AAAA-BBBB')
        self.register({'identifier': 'N7', 'name': 'Sept S'})
        b = self.login({'identifier': 'N7'}, 'AAAA-BBBB')
        self.assertEqual((a.status_code, a.data['detail']), (b.status_code, b.data['detail']))

    def test_window_states(self):
        now = timezone.now()
        self.configure(registration_start=(now + timedelta(hours=1)).isoformat())
        self.assertEqual(self.register({'identifier': 'N8', 'name': 'Huit H'}).status_code, 409)
        self.assertEqual(self.client.get(f'/api/e/{self.slug}/').data['registration_state'], 'not_started')
        self.configure(registration_start=None, registration_end=(now - timedelta(hours=1)).isoformat())
        self.assertEqual(self.client.get(f'/api/e/{self.slug}/').data['registration_state'], 'ended')
        self.configure(registration_end=None, registration_max=1)
        self.assertEqual(self.register({'identifier': 'N9', 'name': 'Neuf N'}).status_code, 201)
        full = self.register({'identifier': 'N10', 'name': 'Dix D'})
        self.assertEqual(full.status_code, 409)
        self.assertEqual(full.data['registration_state'], 'full')

    def test_participation_uses_this_elections_roll(self):
        self.register({'identifier': 'N11', 'name': 'Onze O'})
        self.open_voting()
        self.owner()
        res = self.client.get(f'/api/elections/{self.election.id}/results/')
        self.assertEqual(res.data['eligible_voters'], 1)  # 1 inscrit, pas les 2 électeurs d'institution

    def test_export_and_owner_only(self):
        self.register({'identifier': 'N12', 'name': 'Douze D', 'email': 'd@exemple.cd'})
        self.owner()
        res = self.client.get(f'/api/elections/{self.election.id}/registrations_export/')
        text = res.content.decode('utf-8')
        self.assertIn('Matricule;Nom complet;Email;statut', text)
        self.assertIn('N12;Douze D;d@exemple.cd;approved', text)
        self.client.credentials()
        self.open_voting()  # visible publiquement : l'accès aux inscrits doit pourtant rester réservé à l'organisateur
        self.assertEqual(self.client.get(f'/api/elections/{self.election.id}/registrations/?institution={self.inst.id}').status_code, 403)


class HybridRegistrationTests(RegistrationBase):
    FIELDS = [
        {'key': 'identifier', 'label': 'Matricule', 'type': 'text', 'required': True, 'login': True},
        {'key': 'name', 'label': 'Nom complet', 'type': 'text', 'required': True, 'login': True},
        {'key': 'phone', 'label': 'Téléphone', 'type': 'phone', 'required': False, 'login': False},
    ]

    def setUp(self):
        super().setUp()
        self.schedule_future()
        self.v1.name = 'Alice Mukendi'
        self.v1.save()
        self.assertEqual(self.configure(registration_mode='hybrid', registration_fields=self.FIELDS).status_code, 200)
        self.open_voting()

    def test_registration_completes_missing_info_of_imported_voter(self):
        res = self.register({'identifier': 'M001', 'name': 'MUKENDI alice', 'phone': '+243 81 000 0000'})
        self.assertEqual(res.status_code, 200, res.content)
        self.v1.refresh_from_db()
        self.assertEqual(self.v1.phone, '+243 81 000 0000')
        self.assertEqual(self.v1.name, 'Alice Mukendi')  # une valeur existante n'est jamais écrasée

    def test_person_not_on_list_or_wrong_name_is_refused_with_same_message(self):
        unknown = self.register({'identifier': 'ZZZ', 'name': 'Inconnu Total'})
        wrong_name = self.register({'identifier': 'M001', 'name': 'Quelqu un Dautre'})
        self.assertEqual((unknown.status_code, wrong_name.status_code), (404, 404))
        self.assertEqual(unknown.data['detail'], wrong_name.data['detail'])

    def test_login_uses_organizer_chosen_fields(self):
        ok = self.login({'identifier': 'M001', 'name': 'mukendi ALICE'})
        self.assertEqual(ok.status_code, 200, ok.content)
        self.auth(ok.data['token'])
        self.assertEqual(self.cast(self.alice).status_code, 201)
        self.client.credentials()
        self.assertEqual(self.login({'identifier': 'M002', 'name': 'Faux Nom'}).status_code, 401)
        # le nom est demandé : sans lui, la connexion échoue
        self.assertEqual(self.login({'identifier': 'M001'}).status_code, 401)

    def test_hybrid_login_respects_institution_code_policy(self):
        self.owner()
        codes = self.client.post('/api/voters/generate_codes/', {}, format='json').content.decode('utf-8-sig')
        code = [l.split(';')[2].strip() for l in codes.strip().split('\n')[1:] if l.startswith('M001')][0]
        self.client.post('/api/voters/set_code_policy/', {'require_code': True}, format='json')
        self.client.credentials()
        self.assertEqual(self.login({'identifier': 'M001', 'name': 'Alice Mukendi'}).status_code, 400)
        self.assertEqual(self.login({'identifier': 'M001', 'name': 'Alice Mukendi'}, code).status_code, 200)


class EmailUniquenessTests(RegistrationBase):
    def test_same_email_different_identifier_rejected(self):
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        first = self.register({'identifier': 'E001', 'name': 'Alice', 'email': 'Unique@Example.com'})
        self.assertEqual(first.status_code, 201, first.content)
        second = self.register({'identifier': 'E002', 'name': 'Bob', 'email': 'unique@example.com '})
        self.assertEqual(second.status_code, 409, second.content)
        self.assertIn('email', second.json()['detail'].lower())

    def test_different_email_same_identifier_rejected(self):
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        self.assertEqual(self.register({'identifier': 'E003', 'name': 'Alice', 'email': 'a@example.com'}).status_code, 201)
        second = self.register({'identifier': 'e003', 'name': 'Alice 2', 'email': 'b@example.com'})
        self.assertEqual(second.status_code, 409, second.content)


class EmailAntiFraudTests(RegistrationBase):
    def test_gmail_aliases_and_dots_count_as_same_email(self):
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        first = self.register({'identifier': 'G001', 'name': 'Alice', 'email': 'sha703@gmail.com'})
        self.assertEqual(first.status_code, 201, first.content)
        for alias in ['sha703+vote@gmail.com', 's.h.a.703@googlemail.com']:
            res = self.register({'identifier': 'G002', 'name': 'Bob', 'email': alias})
            self.assertEqual(res.status_code, 409, (alias, res.content))

    def test_disposable_email_rejected(self):
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        for addr in ['test@mailinator.com', 'essai@yopmail.com', 'x@10minutemail.com']:
            res = self.register({'identifier': 'D001', 'name': 'Bob', 'email': addr})
            self.assertEqual(res.status_code, 400, (addr, res.content))
            self.assertIn('jetable', res.json()['detail'].lower())


class DeviceSignalTests(RegistrationBase):
    def test_same_device_second_registration_is_flagged_pending(self):
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        first = self.register({'identifier': 'DV001', 'name': 'Alice', 'email': 'alice@example.com'}, device_id='device-abc-12345678')
        self.assertEqual(first.status_code, 201, first.content)
        self.assertEqual(first.json()['status'], 'approved')
        second = self.register({'identifier': 'DV002', 'name': 'Bob', 'email': 'bob@example.com'}, device_id='device-abc-12345678')
        self.assertEqual(second.status_code, 201, second.content)
        self.assertEqual(second.json()['status'], 'pending')
        self.assertIsNone(second.json()['access_code'])
        from elections_app.models import AuditLog, ElectionVoterEligibility  # noqa: F401
        self.assertTrue(ElectionVoterEligibility.objects.filter(election=self.election, device_signal=True).exists())
        self.assertTrue(AuditLog.objects.filter(action='multi_registration_signal').exists())

    def test_different_device_stays_approved(self):
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        self.register({'identifier': 'DV003', 'name': 'Alice', 'email': 'a@example.com'}, device_id='device-aaa-12345678')
        res = self.register({'identifier': 'DV004', 'name': 'Bob', 'email': 'b@example.com'}, device_id='device-bbb-12345678')
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.json()['status'], 'approved')


class VoterElectionScopeTests(RegistrationBase):
    def test_voters_are_scoped_per_election(self):
        from elections_app.models import Election
        self.schedule_future()
        self.assertEqual(self.configure(registration_mode='open', registration_fields=OPEN_FIELDS).status_code, 200)
        other = Election.objects.create(institution=self.inst, title='Autre élection', slug='autre-election',
                                        registration_mode='open', registration_fields=OPEN_FIELDS,
                                        registration_auto_approve=True)
        res = self.register({'identifier': 'SCOPE1', 'name': 'Alice', 'email': 'alice@example.com'})
        self.assertEqual(res.status_code, 201, res.content)

        self.owner()
        r1 = self.client.get(f'/api/voters/?election={self.election.id}')
        r2 = self.client.get(f'/api/voters/?election={other.id}')
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r2.status_code, 200)
        self.assertEqual([v['identifier'] for v in r1.data], ['SCOPE1'])
        self.assertEqual(list(r2.data), [])

        # Le tableau du dashboard doit afficher un nombre d'électeurs propre à chaque élection
        from elections_app.institution.serializers import ElectionSerializer
        self.assertEqual(ElectionSerializer(self.election).data['eligible_voters'], 1)
        self.assertEqual(ElectionSerializer(other).data['eligible_voters'], 0)
