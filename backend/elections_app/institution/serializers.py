from rest_framework import serializers
from elections_app.models import Institution, Election, Candidate, Voter, AuditLog, Vote
from elections_app.auth import get_institution
from elections_app.rounds import candidate_active
from django.contrib.auth.models import User
from django.utils import timezone


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ('id', 'username', 'email')


class InstitutionSerializer(serializers.ModelSerializer):
    user = UserSerializer(read_only=True)

    class Meta:
        model = Institution
        fields = (
            'id', 'user', 'name', 'description', 'created_at', 'is_verified', 'require_voter_code',
            'default_registration_mode', 'default_registration_fields', 'default_scrutin_type',
            'default_majority_threshold', 'default_advance_threshold',
            'default_station_count', 'default_bureau_count',
        )
        read_only_fields = ('created_at',)


class InstitutionRegisterSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, min_length=8)
    institution_name = serializers.CharField(max_length=200)
    institution_description = serializers.CharField(required=False, allow_blank=True)

    def validate_username(self, value):
        if User.objects.filter(username=value).exists():
            raise serializers.ValidationError("Username already exists.")
        return value

    def validate_email(self, value):
        if User.objects.filter(email=value).exists():
            raise serializers.ValidationError("Email already exists.")
        return value


class CandidateSerializer(serializers.ModelSerializer):
    vote_count = serializers.SerializerMethodField()
    photo = serializers.ImageField(required=False, allow_null=True)  # Permet l'upload ET la lecture
    
    class Meta:
        model = Candidate
        # Exposer le champ photo pour permettre l'upload via l'API
        fields = ('id', 'number', 'name', 'bio', 'position', 'photo', 'vote_count', 'out_after_round', 'election', 'created_at')
        read_only_fields = ('created_at', 'out_after_round')

    def validate_number(self, value):
        election_id = self.initial_data.get('election') or (self.instance.election_id if self.instance else None)
        if value is not None and election_id:
            clash = Candidate.objects.filter(election_id=election_id, number=value)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError(f"Le numéro {value} est déjà attribué à un autre candidat de cette élection.")
        return value

    def get_photo_url(self, obj):
        """Retourne l'URL de la photo (Cloudinary ou stockage local en URL absolue)."""
        if not obj.photo:
            return None
        value = str(obj.photo)
        if value.startswith(('http://', 'https://')):
            return value
        request = self.context.get('request')
        if request:
            return request.build_absolute_uri(obj.photo.url)
        return obj.photo.url

    def get_vote_count(self, obj):
        # Les voix par candidat ne sont visibles que par l'institution propriétaire : sinon tout
        # visiteur voyait les résultats partiels pendant le vote.
        request = self.context.get('request')
        institution = get_institution(request) if request else None
        if institution is None:
            return None
        # Ensemble des élections de l'institution, calculé une seule fois par requête (évite 1 requête par candidat)
        rounds = self.context.get('_owned_rounds')
        if rounds is None:
            rounds = dict(institution.elections.values_list('id', 'current_round'))
            self.context['_owned_rounds'] = rounds
        if obj.election_id not in rounds:
            return None
        r = rounds[obj.election_id] or 1
        # Comptes du tour en cours, pré-calculés par ElectionViewSet.get_queryset quand disponibles
        count = getattr(obj, f'_b{r}', None)
        paper = getattr(obj, f'_p{r}', None)
        if count is None:
            from elections_app.tally import paper_totals
            count = obj.ballots.filter(round=r).count()
            paper = paper_totals(obj.election, r)['by_candidate'].get(obj.id, 0)
        return count + (paper or 0)
    
    def to_representation(self, instance):
        """Override to return absolute URL for photo in responses."""
        ret = super().to_representation(instance)
        # Remplacer l'URL relative de photo par l'URL absolue
        ret['photo'] = self.get_photo_url(instance)
        return ret


# Ballot model removed; vote-related per-election fields are computed on Election


class ElectionSerializer(serializers.ModelSerializer):
    candidates = CandidateSerializer(many=True, read_only=True)
    voted_voters_count = serializers.SerializerMethodField()
    eligible_voters = serializers.SerializerMethodField()
    is_open = serializers.SerializerMethodField()
    majority_threshold = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=False, required=False, min_value=0, max_value=100)
    advance_threshold = serializers.DecimalField(max_digits=5, decimal_places=2, read_only=False, required=False, min_value=0, max_value=100)
    current_round = serializers.IntegerField(read_only=True)
    finalized_winner = CandidateSerializer(read_only=True)
    start = serializers.DateTimeField(required=False, allow_null=True)
    end = serializers.DateTimeField(required=False, allow_null=True)
    # Verrouillée : ouverte ou déjà votée -> règles, dates de début et candidats ne peuvent plus changer
    locked = serializers.SerializerMethodField()

    class Meta:
        model = Election
        fields = ('id', 'title', 'description', 'scrutin_type', 'majority_threshold', 'advance_threshold', 'start', 'end', 'current_round', 'finalized_winner', 'candidates', 'voted_voters_count', 'eligible_voters', 'is_open', 'locked', 'created_at', 'slug', 'registration_mode')
        read_only_fields = ('created_at', 'slug', 'registration_mode')

    def validate(self, data):
        """Vérifie que la date de début est antérieure à la date de fin si les deux sont fournies."""
        start = data.get('start')
        end = data.get('end')
        if start and end and start >= end:
            raise serializers.ValidationError({'end': 'La date de fin doit être postérieure à la date de début.'})
        return data

    def to_representation(self, instance):
        """Override to ensure context is passed to nested candidate serializers."""
        ret = super().to_representation(instance)
        # verrouillée : ouverte, ou déjà votée (à n'importe quel tour)
        ret['locked'] = bool(ret.get('is_open') or ret.get('voted_voters_count') or instance.current_round > 1
                             or Vote.objects.filter(election=instance).exists())
        # Les électeurs ne voient que les candidats EN LICE au tour en cours ; l'organisateur voit tous les candidats
        request = self.context.get('request')
        institution = get_institution(request) if request else None
        is_owner = institution is not None and institution.id == instance.institution_id
        rnd = instance.current_round or 1
        listed = sorted(instance.candidates.all(), key=lambda c: (c.number if c.number is not None else 10**6, c.id))
        if not is_owner:
            listed = [c for c in listed if candidate_active(c, rnd)]
        candidates_serializer = CandidateSerializer(listed, many=True, context=self.context)
        ret['candidates'] = candidates_serializer.data
        for row, cand in zip(ret['candidates'], listed):
            row['active'] = candidate_active(cand, rnd)
        # Also pass context to finalized_winner
        if instance.finalized_winner:
            winner_serializer = CandidateSerializer(instance.finalized_winner, context=self.context)
            ret['finalized_winner'] = winner_serializer.data
        return ret

    def get_locked(self, obj):
        # Valeur réelle calculée dans to_representation (évite une requête SQL de plus par élection)
        return False

    def get_voted_voters_count(self, obj):
        try:
            # compter les électeurs distincts ayant au moins un vote pour cette élection
            return Vote.objects.filter(election=obj, round=obj.current_round).count()
        except Exception:
            return 0

    def get_eligible_voters(self, obj):
        # Nombre d'électeurs propres à CETTE élection (import ciblé ou inscrits via son lien),
        # exactement le même périmètre que /api/voters/?election=<id> et la carte « Votants ».
        from django.db.models import Q
        from elections_app.models import Voter
        return Voter.objects.filter(institution=obj.institution).filter(
            Q(election=obj) | Q(election_eligibilities__election=obj)
        ).distinct().count()

    def get_is_open(self, obj):
        try:
            now = timezone.now()
            # Considérer l'élection comme ouverte lorsque :
            # - start et end sont définis et maintenant est dans la fenêtre
            # - start est défini et end non, et maintenant est après start (ouverte jusqu'à fermeture explicite)
            # Remarque : traiter `end` comme exclusif, donc end == maintenant ferme l'élection
            if obj.start and obj.end:
                return obj.start <= now < obj.end
            if obj.start and not obj.end:
                return obj.start <= now
            # If start not set, treat as closed by default
            return False
        except Exception:
            return False


class VoterSerializer(serializers.ModelSerializer):
    class Meta:
        model = Voter
        fields = ('id', 'identifier', 'name', 'eligible', 'election', 'created_at')
        read_only_fields = ('created_at',)


class AuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = AuditLog
        fields = ('id', 'action', 'actor', 'detail', 'timestamp')


class VoterImportFileSerializer(serializers.ModelSerializer):
    file_url = serializers.SerializerMethodField()

    class Meta:
        model = None
        # sera défini dynamiquement ci-dessous
        fields = ('id', 'file_url', 'uploaded_by', 'uploaded_at', 'total_rows', 'created', 'updated')

    def get_file_url(self, obj):
        try:
            return obj.file.url
        except Exception:
            return None

# import model lazily to avoid circular import issues
from elections_app.models import VoterImportFile
VoterImportFileSerializer.Meta.model = VoterImportFile
