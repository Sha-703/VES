import secrets
import uuid

from django.conf import settings
from django.core.files.storage import FileSystemStorage

from django.db import models
from django.utils import timezone
from django.db.models import Q
from django.contrib.auth.models import User


def default_registration_fields():
    # Par défaut : matricule (clé unique, sert à la connexion) + nom
    return [
        {'key': 'identifier', 'label': 'Matricule', 'type': 'text', 'required': True, 'login': True},
        {'key': 'name', 'label': 'Nom complet', 'type': 'text', 'required': True, 'login': False},
    ]


class Institution(models.Model):
    """Représente une organisation (école, entreprise, etc.) qui organise des élections."""
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='institution')
    name = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    # Indicateur de vérification email — l'institution doit vérifier son email avant l'accès complet
    is_verified = models.BooleanField(default=False)
    verification_sent_at = models.DateTimeField(null=True, blank=True)
    # Numéro de téléphone optionnel pour vérification SMS
    phone_number = models.CharField(max_length=32, null=True, blank=True)
    # Si activé, chaque électeur doit saisir son code d'accès individuel (remis par l'établissement)
    # en plus de son matricule pour se connecter : un matricule seul n'est pas secret.
    require_voter_code = models.BooleanField(default=False)

    # ---- Valeurs par défaut appliquées aux nouvelles élections de l'institution ----
    default_registration_mode = models.CharField(
        max_length=10, default='closed',
        choices=[('closed', 'Liste fermée'), ('hybrid', 'Liste + lien'), ('open', 'Inscription libre')],
    )
    default_registration_fields = models.JSONField(default=default_registration_fields, blank=True)
    default_scrutin_type = models.CharField(max_length=40, default='majoritaire_1tour')
    default_majority_threshold = models.DecimalField(max_digits=5, decimal_places=2, default=50.00)
    default_advance_threshold = models.DecimalField(max_digits=5, decimal_places=2, default=0.00)
    # Nombre de postes de vote et de bureaux papier créés automatiquement à la création d'une élection.
    # Les clés générées sont renvoyées une seule fois au créateur.
    default_station_count = models.PositiveSmallIntegerField(default=0)
    default_bureau_count = models.PositiveSmallIntegerField(default=0)

    def __str__(self):
        return self.name


def new_slug():
    return secrets.token_urlsafe(8).replace('_', 'x').replace('-', 'y')[:11]


class Election(models.Model):
    """Représente un type d'élection (ex : "Président de classe 2025")."""
    institution = models.ForeignKey(Institution, on_delete=models.CASCADE, related_name='elections')
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    # Type de scrutin choisi pour cette élection (par ex. majoritaire 1 tour / 2 tours)
    scrutin_type = models.CharField(
        max_length=50,
        choices=[('majoritaire_1tour', 'Scrutin majoritaire à un tour'), ('majoritaire_2tours', 'Scrutin majoritaire à deux tours')],
        default='majoritaire_1tour'
    )
    # Seuils pour scrutin majoritaire à deux tours (pourcentages)
    majority_threshold = models.DecimalField(max_digits=5, decimal_places=2, default=50.00)
    advance_threshold = models.DecimalField(max_digits=5, decimal_places=2, default=0.00)
    # Indique le tour actuellement actif (1 ou 2)
    current_round = models.IntegerField(default=1)
    # Gagnant finalisé (défini par l'institution après validation)
    finalized_winner = models.ForeignKey('Candidate', null=True, blank=True, on_delete=models.SET_NULL, related_name='won_elections')
    created_at = models.DateTimeField(auto_now_add=True)
    # Dates de début/fin optionnelles pour l'élection globale (pas pour les bulletins individuels)
    start = models.DateTimeField(null=True, blank=True)
    end = models.DateTimeField(null=True, blank=True)
    # Indicateur explicite pour enregistrer que l'élection est clôturée (défini par le planificateur/commande de gestion)
    closed = models.BooleanField(default=False)
    # Restreindre le vote à une liste blanche de votants (si True, seuls les votants dans ElectionVoterEligibility peuvent voter)
    restrict_voters = models.BooleanField(default=False)

    # ---- Lien public et inscription des électeurs --------------------------------------------
    # Identifiant public de l'élection, utilisé dans le lien à partager : /#/e/<slug>
    slug = models.CharField(max_length=24, unique=True, null=True, blank=True)
    # closed : liste importée seulement ; hybrid : le lien complète la liste importée ;
    # open : tout le monde peut s'inscrire (avec validation automatique ou manuelle)
    registration_mode = models.CharField(
        max_length=10, default='closed',
        choices=[('closed', 'Liste fermée'), ('hybrid', 'Liste + lien'), ('open', 'Inscription libre')],
    )
    # Formulaire d'inscription conçu par l'organisateur (voir registration.py pour le format)
    registration_fields = models.JSONField(default=default_registration_fields, blank=True)
    registration_start = models.DateTimeField(null=True, blank=True)
    registration_end = models.DateTimeField(null=True, blank=True)
    registration_max = models.PositiveIntegerField(null=True, blank=True)
    registration_auto_approve = models.BooleanField(default=True)
    registration_info = models.TextField(blank=True)

    # ---- Postes hors ligne : les bulletins sont chiffrés sur l'appareil avec la clé publique ; la clé privée (elle-même
    # chiffrée avec la SECRET_KEY du serveur) ne sert qu'à la synchronisation.
    station_public_key = models.TextField(blank=True)
    # Fenêtres de vote des tours déjà terminés : {"1": {"start": iso, "end": iso}} (start/end = fenêtre du tour en cours)
    rounds_history = models.JSONField(default=dict, blank=True)
    station_private_key = models.TextField(blank=True)

    def save(self, *args, **kwargs):
        if not self.slug:
            self.slug = new_slug()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.title} ({self.institution.name})"


# NOTE: The `Ballot` model has been removed in favor of election-level voting.
# If you need to keep per-round windows, consider adding explicit start/end
# fields on `Election` or a separate Round model.


class Candidate(models.Model):
    """Représente un candidat dans une élection."""
    # Les candidats sont maintenant liés directement à une Election (et non à un Bulletin)
    election = models.ForeignKey(Election, on_delete=models.CASCADE, related_name='candidates')
    name = models.CharField(max_length=200)
    bio = models.TextField(blank=True)
    # Photo du candidat (optionnelle)
    photo = models.ImageField(upload_to='candidates/', null=True, blank=True, max_length=500)
    position = models.CharField(max_length=100, blank=True)  # ex : "Président de classe"
    # Numéro du candidat (affiché sur l'écran de vote, les affiches et les résultats : le même numéro que sur le bulletin papier)
    number = models.PositiveSmallIntegerField(null=True, blank=True)
    # Dernier tour auquel le candidat a participé (None = toujours en lice). Non qualifié au 2e tour => 1.
    out_after_round = models.PositiveSmallIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['election', 'number'], condition=models.Q(number__isnull=False), name='unique_candidate_number_per_election')]

    def save(self, *args, **kwargs):
        if self.number is None and self.election_id:
            last = Candidate.objects.filter(election_id=self.election_id).aggregate(m=models.Max('number'))['m'] or 0
            self.number = last + 1
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.election.title})"


class Voter(models.Model):
    """Représente un électeur éligible pour une institution."""
    institution = models.ForeignKey(Institution, on_delete=models.CASCADE, related_name='voters')
    # Optionnel : un électeur peut être rattaché à une élection spécifique.
    # Si `election` est non-null, l'électeur est considéré comme spécifique à cette élection.
    election = models.ForeignKey('Election', null=True, blank=True, on_delete=models.SET_NULL, related_name='election_voters')
    identifier = models.CharField(max_length=200)  # ex : identifiant étudiant ou email
    name = models.CharField(max_length=200, blank=True)
    eligible = models.BooleanField(default=True)
    email_verified = models.BooleanField(default=False)
    import_file = models.ForeignKey('VoterImportFile', null=True, blank=True, on_delete=models.SET_NULL, related_name='voters')
    created_at = models.DateTimeField(auto_now_add=True)
    email_verification_token = models.CharField(max_length=64, blank=True, null=True)
    # Compte technique utilisé uniquement pour émettre le token d'API de l'électeur (lien explicite,
    # on ne se base plus sur une convention de nom d'utilisateur qui pouvait entrer en collision).
    user = models.OneToOneField(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='voter_profile')
    # Email déclaré par l'électeur (confirmation de vote, rappels). Non vérifié sauf `email_verified`.
    email = models.EmailField(blank=True, default='')
    phone = models.CharField(max_length=32, blank=True, default='')
    # Champs personnalisés définis par l'organisateur (clé -> valeur)
    extra = models.JSONField(default=dict, blank=True)
    # Code d'accès individuel : on ne stocke que son empreinte (HMAC), jamais le code en clair.
    access_code_hash = models.CharField(max_length=64, blank=True, default='')
    failed_logins = models.PositiveSmallIntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)

    class Meta:
        # Remplacer l'unicité par institution par des contraintes conditionnelles :
        # - Si `election` est NULL => unicité par (institution, identifier)
        # - Si `election` n'est pas NULL => unicité par (election, identifier)
        constraints = [
            models.UniqueConstraint(fields=['institution', 'identifier'], condition=Q(election__isnull=True), name='unique_institution_identifier_when_no_election'),
            models.UniqueConstraint(fields=['election', 'identifier'], condition=Q(election__isnull=False), name='unique_election_identifier_when_election'),
        ]

    def __str__(self):
        if self.election:
            return f"{self.identifier} ({self.election.title})"
        return f"{self.identifier} ({self.institution.name})"


class VoterImportFile(models.Model):
    """Stocke les fichiers d'import d'électeurs pour chaque institution afin qu'elles puissent gérer leurs imports."""
    institution = models.ForeignKey(Institution, on_delete=models.CASCADE, related_name='import_files')
    # Optionnel : l'import peut cibler une élection spécifique (pour créer des électeurs par élection)
    election = models.ForeignKey('Election', null=True, blank=True, on_delete=models.SET_NULL, related_name='election_imports')
    file = models.FileField(upload_to='voter_imports/')
    uploaded_by = models.CharField(max_length=200, blank=True, null=True)
    uploaded_at = models.DateTimeField(auto_now_add=True)
    total_rows = models.IntegerField(null=True, blank=True)
    created = models.IntegerField(null=True, blank=True)
    updated = models.IntegerField(null=True, blank=True)

    def __str__(self):
        return f"Import {self.id} for {self.institution.name} @ {self.uploaded_at}"


class Vote(models.Model):
    """Émargement : enregistre QUE l'électeur X a voté dans l'élection Y.

    Cette table ne contient volontairement AUCUN lien vers le candidat choisi : le contenu du
    vote est stocké dans `Ballot`, sans référence à l'électeur (secret du scrutin).
    """
    election = models.ForeignKey(Election, null=True, blank=True, on_delete=models.SET_NULL, related_name='votes')
    voter = models.ForeignKey(Voter, on_delete=models.CASCADE, related_name='votes')
    timestamp = models.DateTimeField(default=timezone.now)
    round = models.PositiveSmallIntegerField(default=1)
    # Canal du vote : online (téléphone/ordinateur de l'électeur) | station (poste de vote assisté) | offline (poste hors ligne synchronisé)
    channel = models.CharField(max_length=10, default='online')
    station = models.ForeignKey('FieldAccount', null=True, blank=True, on_delete=models.SET_NULL, related_name='votes')

    class Meta:
        unique_together = ('election', 'voter', 'round')  # un seul vote par électeur, par élection ET par tour

    def __str__(self):
        if self.election:
            return f"{self.voter.identifier} a voté dans l'élection {self.election.title}"
        return f"{self.voter.identifier} a voté"


class Ballot(models.Model):
    """Bulletin anonyme : le choix exprimé (candidat ou vote nul), sans aucun lien avec l'électeur.

    - Clé primaire aléatoire (UUID) : pas d'ordre d'insertion exposé qui permettrait de rapprocher
      un bulletin de la ligne d'émargement (`Vote`) correspondante.
    - L'horodatage est volontairement arrondi à l'heure pour la même raison.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    election = models.ForeignKey(Election, on_delete=models.CASCADE, related_name='ballots')
    # NULL = vote nul / blanc
    candidate = models.ForeignKey(Candidate, null=True, blank=True, on_delete=models.SET_NULL, related_name='ballots')
    cast_hour = models.DateTimeField()
    round = models.PositiveSmallIntegerField(default=1)
    # Identifiant aléatoire généré par l'appareil hors ligne (idempotence de la synchronisation ; sans lien avec l'électeur)
    client_uid = models.UUIDField(null=True, blank=True, unique=True)

    def __str__(self):
        cand = self.candidate.name if self.candidate else 'Vote nul'
        return f"Bulletin ({cand}) - élection {self.election_id}"


class FieldAccount(models.Model):
    """Accès « terrain » d'une élection : poste de vote assisté (station) ou opérateur de bureau papier (bureau).

    On n'enregistre que l'empreinte de la clé (affichée une seule fois à la création).
    """
    election = models.ForeignKey(Election, on_delete=models.CASCADE, related_name='field_accounts')
    kind = models.CharField(max_length=10, choices=[('station', 'Poste de vote'), ('bureau', 'Opérateur de bureau')], default='station')
    name = models.CharField(max_length=100)
    key_hash = models.CharField(max_length=64, unique=True)
    user = models.OneToOneField(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='field_account')
    active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_seen = models.DateTimeField(null=True, blank=True)
    # Opérateur de bureau papier : bureau concerné et numéro de saisie (1 ou 2)
    bureau = models.ForeignKey('PaperBureau', null=True, blank=True, on_delete=models.CASCADE, related_name='operators')
    slot = models.PositiveSmallIntegerField(null=True, blank=True)
    # Bulletins hors ligne déjà acceptés : ne peut jamais dépasser le nombre de votes hors ligne pointés (anti-bourrage)
    offline_ballots_accepted = models.PositiveIntegerField(default=0)  # total (historique)
    offline_ballots_by_round = models.JSONField(default=dict, blank=True)  # {"1": n, "2": m}

    def __str__(self):
        return f"{self.get_kind_display()} « {self.name} » ({self.election_id})"


# Les justificatifs (photos des procès-verbaux papier) ne sont jamais servis publiquement
def get_private_storage():
    # évalué à l'usage (pas à l'import) : le dossier peut être changé par la configuration ou les tests
    return FileSystemStorage(location=settings.PRIVATE_MEDIA_ROOT)


class PaperBureau(models.Model):
    """Bureau de vote papier dont les résultats sont saisis à la main (double saisie)."""
    election = models.ForeignKey(Election, on_delete=models.CASCADE, related_name='paper_bureaus')
    name = models.CharField(max_length=100)
    status = models.CharField(max_length=10, default='open', choices=[('open', 'En cours de saisie'), ('conflict', 'Divergence'), ('validated', 'Validé')])
    conflict_note = models.CharField(max_length=300, blank=True)
    round = models.PositiveSmallIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('election', 'name', 'round')

    def __str__(self):
        return f"Bureau papier « {self.name} » ({self.status})"


class PaperEntry(models.Model):
    """Une des deux saisies indépendantes d'un bureau (opérateur 1 ou 2)."""
    bureau = models.ForeignKey(PaperBureau, on_delete=models.CASCADE, related_name='entries')
    slot = models.PositiveSmallIntegerField()
    account = models.ForeignKey(FieldAccount, null=True, on_delete=models.SET_NULL, related_name='entries')
    # {'lines': {candidate_id: voix}, 'null_votes': n, 'signatures': n|None, 'pv_number': str}
    data = models.JSONField(default=dict)
    proof = models.FileField(upload_to='paper_proofs/', storage=get_private_storage, null=True, blank=True)
    created_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ('bureau', 'slot')


class PaperResult(models.Model):
    """Résultat validé d'un bureau papier (les deux saisies concordent, ou arbitrage motivé de l'organisateur)."""
    bureau = models.OneToOneField(PaperBureau, on_delete=models.CASCADE, related_name='result')
    null_votes = models.PositiveIntegerField(default=0)
    signatures = models.PositiveIntegerField(null=True, blank=True)
    pv_number = models.CharField(max_length=60, blank=True)
    validated_by = models.CharField(max_length=12, default='double_entry')  # double_entry | organizer
    override_reason = models.CharField(max_length=300, blank=True)
    validated_at = models.DateTimeField(default=timezone.now)


class PaperResultLine(models.Model):
    result = models.ForeignKey(PaperResult, on_delete=models.CASCADE, related_name='lines')
    candidate = models.ForeignKey(Candidate, on_delete=models.CASCADE, related_name='paper_lines')
    votes = models.PositiveIntegerField(default=0)

    class Meta:
        unique_together = ('result', 'candidate')


class StationCheckin(models.Model):
    """Pointage d'un électeur par l'agent d'un poste : il est présent et va voter sur l'appareil."""
    election = models.ForeignKey(Election, on_delete=models.CASCADE, related_name='checkins')
    station = models.ForeignKey(FieldAccount, on_delete=models.CASCADE, related_name='checkins')
    voter = models.ForeignKey(Voter, on_delete=models.CASCADE, related_name='checkins')
    status = models.CharField(max_length=10, default='waiting', choices=[('waiting', 'En attente'), ('voted', 'A voté'), ('cancelled', 'Annulé')])
    assisted = models.BooleanField(default=False)
    created_at = models.DateTimeField(default=timezone.now)
    round = models.PositiveSmallIntegerField(default=1)
    uid = models.UUIDField(null=True, blank=True, unique=True)  # généré par l'appareil hors ligne (idempotence)

    def __str__(self):
        return f"Pointage {self.voter_id} @ {self.station_id} ({self.status})"


class ElectionVoterEligibility(models.Model):
    """Spécifie quelle liste de votants est autorisée à voter pour une élection donnée.
    
    Utilisé quand restrict_voters=True sur Election. Permet de créer des listes blanches
    par élection pour restreindre qui peut participer.
    """
    election = models.ForeignKey(Election, on_delete=models.CASCADE, related_name='eligible_voters')
    voter = models.ForeignKey(Voter, on_delete=models.CASCADE, related_name='election_eligibilities')
    added_at = models.DateTimeField(auto_now_add=True)
    # Inscription par lien : approved (peut voter), pending (à valider), rejected
    status = models.CharField(max_length=10, default='approved', choices=[('approved', 'Accepté'), ('pending', 'En attente'), ('rejected', 'Refusé')])
    source = models.CharField(max_length=10, default='manual')  # manual | link
    registered_at = models.DateTimeField(null=True, blank=True)
    # Code d'accès propre à cette élection (inscription libre) : empreinte seulement
    access_code_hash = models.CharField(max_length=64, blank=True, default='')
    # Vérification de l'adresse email lors d'une inscription par lien (si SMTP configuré)
    email_verified = models.BooleanField(default=False)
    email_verification_token = models.CharField(max_length=64, blank=True, default='')
    # Frein opportuniste : empreinte HMAC d'un jeton aléatoire stocké dans le navigateur,
    # sans lien avec le bulletin. Un appareil réutilisé marque l'inscription « en attente ».
    device_hash = models.CharField(max_length=64, blank=True, default='')
    device_signal = models.BooleanField(default=False)

    class Meta:
        unique_together = ('election', 'voter')  # Une entrée par (élection, votant)

    def __str__(self):
        return f"{self.voter.identifier} eligible for {self.election.title}"


class AuditLog(models.Model):
    """Journalise toutes les actions pour la traçabilité/audit."""
    action = models.CharField(max_length=200)
    actor = models.CharField(max_length=200, blank=True, null=True)
    detail = models.JSONField(null=True, blank=True)
    timestamp = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.action} @ {self.timestamp}"


class SMSVerification(models.Model):
    """Stocke les codes de vérification SMS pour les institutions."""
    institution = models.ForeignKey(Institution, on_delete=models.CASCADE, related_name='sms_verifications')
    code = models.CharField(max_length=10)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    attempts = models.IntegerField(default=0)

    def __str__(self):
        return f"SMSVerification for {self.institution_id} code={self.code}"
