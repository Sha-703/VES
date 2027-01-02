from rest_framework import viewsets, status, serializers
from rest_framework.parsers import MultiPartParser, FormParser
from rest_framework.decorators import action, api_view, permission_classes, authentication_classes, throttle_classes
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated, AllowAny
from django.shortcuts import get_object_or_404
from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.contrib.auth.models import User
from django.conf import settings

from elections_app.models import Election, Candidate, Vote, Voter, Institution, AuditLog
from elections_app.models import Ballot, PaperBureau, PaperResultLine, VoterImportFile, FieldAccount, StationCheckin
from elections_app.codes import generate_field_key, hash_field_key
from elections_app.utils import election_window_is_open
from elections_app.auth import IsInstitutionOwnerOrReadOnly, LoginRateThrottle, get_institution, issue_token
from elections_app.tally import full_tally
from elections_app.registration import roll_voters, validate_fields_config
from elections_app.rounds import active_candidates, candidate_active, requested_round, round_window
from elections_app.lock import ElectionLocked, election_is_locked, same_moment
from elections_app.institution.voter_codes import VoterCodesMixin
from elections_app.institution.election_reports import ElectionReportsMixin
from elections_app.cloudinary_storage import upload_candidate_photo
from elections_app.institution.election_registration import ElectionRegistrationMixin, MODES
from elections_app.institution.election_field import ElectionFieldMixin
from elections_app.institution.election_paper import ElectionPaperMixin
from elections_app.institution.serializers import (
    ElectionSerializer, CandidateSerializer, VoterSerializer,
    InstitutionSerializer, InstitutionRegisterSerializer,
    VoterImportFileSerializer,
)
from django.db.models import Count, IntegerField, OuterRef, Prefetch, Q, Subquery, Sum
from django.db.models.functions import Coalesce
from django.db.models.functions import TruncMinute, TruncHour
from django.core.mail import send_mail
import logging

# Twilio import removed; SMS verification endpoints disabled (Option A)


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
def institution_register(request):
    """Register a new institution."""
    # Do not log Authorization headers in production. Keep registration handler minimal.

    serializer = InstitutionRegisterSerializer(data=request.data)
    if serializer.is_valid():
        user = User.objects.create_user(
            username=serializer.validated_data['username'],
            email=serializer.validated_data['email'],
            password=serializer.validated_data['password']
        )
        institution = Institution.objects.create(
            user=user,
            name=serializer.validated_data['institution_name'],
            description=serializer.validated_data.get('institution_description', ''),
            is_verified=True,
        )
        # No email verification: mark the institution as verified so user can log in immediately.
        institution.verification_sent_at = timezone.now()
        institution.save()
        # Do NOT create or return an auth token here; user should log in via the login endpoint.
        AuditLog.objects.create(action='institution_registered', actor=user.username, detail={'institution_id': institution.id})
        # Notify site admins / superusers about the new registration (do not block on errors)
        try:
            recipients = []
            try:
                admins = getattr(settings, 'ADMINS', None)
                if admins:
                    recipients = [a[1] for a in admins if len(a) > 1 and a[1]]
            except Exception:
                recipients = []

            if not recipients:
                # Fallback to superusers' emails
                try:
                    su_emails = list(User.objects.filter(is_superuser=True).values_list('email', flat=True))
                    recipients = [e for e in su_emails if e]
                except Exception:
                    recipients = []

            if recipients:
                subject = f"Nouvelle inscription d'institution — {institution.name}"
                body = (
                    f"L'institution '{institution.name}' vient de s'enregistrer.\n\n"
                    f"Utilisateur : {getattr(user, 'username', '')} ({getattr(user, 'email', '')})\n"
                    f"Institution ID : {institution.id}\n"
                    f"Inscrit à : {institution.created_at.isoformat() if getattr(institution, 'created_at', None) else timezone.now().isoformat()}\n\n"
                    "Vous pouvez vous connecter à l'administration Django pour plus de détails."
                )
                from_email = getattr(settings, 'DEFAULT_FROM_EMAIL', None) or 'no-reply@ves'
                # Envoyer l'e-mail de manière asynchrone (arrière-plan) pour éviter de bloquer la création de compte
                import threading
                threading.Thread(
                    target=send_mail,
                    args=(subject, body, from_email, recipients),
                    kwargs={'fail_silently': True},
                    daemon=True
                ).start()
        except Exception:
            pass

        # Return a simple success message: account created and ready to login
        return Response({'detail': 'Account created. Vous pouvez vous connecter.'}, status=status.HTTP_201_CREATED)
    logging.getLogger(__name__).warning('Institution register validation failed: %s', serializer.errors)
    return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([LoginRateThrottle])
def institution_login(request):
    """Login an institution (via username/password)."""
    # Support legacy 'username' param, but prefer 'institution_name' for login
    institution_name = request.data.get('institution_name') or request.data.get('username')
    password = request.data.get('password')

    if not institution_name or not password:
        return Response({'detail': 'Missing credentials.'}, status=status.HTTP_400_BAD_REQUEST)

    # Find institution by name (case-insensitive) and verify the related user's password
    try:
        inst = Institution.objects.select_related('user').filter(name__iexact=institution_name).first()
        if not inst:
            return Response({'detail': 'Invalid credentials.'}, status=status.HTTP_401_UNAUTHORIZED)
        user = inst.user
        if not user.check_password(password):
            return Response({'detail': 'Invalid credentials.'}, status=status.HTTP_401_UNAUTHORIZED)
    except Exception:
        return Response({'detail': 'Invalid credentials.'}, status=status.HTTP_401_UNAUTHORIZED)
    
    token = issue_token(user)
    # Previously the system required email/SMS verification before login.
    # Verification has been disabled: allow login regardless of `is_verified`.
    return Response({
        'token': token.key,
        'user_id': user.id,
        'institution': {
            'id': inst.id,
            'name': inst.name,
            'description': inst.description
        }
    }, status=status.HTTP_200_OK)



# SMS verification endpoints removed (Option A): endpoints and frontend wrappers deleted, model retained.


class InstitutionViewSet(viewsets.ModelViewSet):
    """ViewSet for Institution (for authenticated institution users)."""
    queryset = Institution.objects.all()
    serializer_class = InstitutionSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return Institution.objects.filter(user=self.request.user)

    @action(detail=False, methods=['get', 'patch'])
    def my_institution(self, request):
        # Return or update institution info and basic import statistics.
        institution = get_object_or_404(Institution, user=request.user)
        # Initialiser les compteurs liés à l'import en cas d'absence
        created = 0
        updated = 0
        errors = []

        if request.method == 'PATCH':
            # Permettre la mise à jour du nom/description de l'institution et de l'email/mot de passe utilisateur associé
            data = request.data or {}
            user = request.user
            changed = False

            # Champs institution : accepter 'institution_name' ou 'name'
            inst_name = data.get('institution_name') or data.get('name')
            if inst_name is not None and inst_name != institution.name:
                institution.name = inst_name
                changed = True

            inst_desc = data.get('description') or data.get('institution_description')
            if inst_desc is not None and inst_desc != getattr(institution, 'description', None):
                institution.description = inst_desc
                changed = True

            # Mettre à jour l'email utilisateur si fourni
            email = data.get('email')
            if email and email != getattr(user, 'email', None):
                user.email = email
                user.save()
                changed = True

            # Mettre à jour le mot de passe utilisateur si fourni
            password = data.get('password')
            if password:
                try:
                    user.set_password(password)
                    user.save()
                    changed = True
                except Exception as e:
                    errors.append(str(e))

            # Valeurs par défaut appliquées aux futures élections
            if 'default_registration_mode' in data:
                mode = data.get('default_registration_mode')
                if mode not in MODES:
                    errors.append("Mode d'inscription par défaut invalide.")
                elif mode != institution.default_registration_mode:
                    institution.default_registration_mode = mode
                    changed = True
            if 'default_registration_fields' in data:
                clean, field_error = validate_fields_config(data.get('default_registration_fields'))
                if field_error:
                    errors.append(field_error)
                elif clean != institution.default_registration_fields:
                    institution.default_registration_fields = clean
                    changed = True
            if 'default_scrutin_type' in data:
                scrutin = str(data.get('default_scrutin_type') or '')
                if scrutin not in ('majoritaire_1tour', 'majoritaire_2tours'):
                    errors.append("Type de scrutin par défaut invalide.")
                elif scrutin != institution.default_scrutin_type:
                    institution.default_scrutin_type = scrutin
                    changed = True
            for key, bound in (('default_majority_threshold', 100), ('default_advance_threshold', 100)):
                if key in data:
                    try:
                        val = float(data.get(key))
                        if not (0 <= val <= bound):
                            raise ValueError
                        if float(getattr(institution, key)) != val:
                            setattr(institution, key, val)
                            changed = True
                    except (TypeError, ValueError):
                        errors.append(f"{key} doit être un nombre entre 0 et {bound}.")
            for key, bound in (('default_station_count', 100), ('default_bureau_count', 200)):
                if key in data:
                    try:
                        val = int(data.get(key))
                        if not (0 <= val <= bound):
                            raise ValueError
                        if getattr(institution, key) != val:
                            setattr(institution, key, val)
                            changed = True
                    except (TypeError, ValueError):
                        errors.append(f"{key} doit être un entier entre 0 et {bound}.")
            if errors:
                return Response({'detail': ' • '.join(errors)}, status=status.HTTP_400_BAD_REQUEST)

            if changed:
                try:
                    institution.save()
                    AuditLog.objects.create(action='institution_updated', actor=user.username, detail={'institution_id': institution.id})
                except Exception as e:
                    errors.append(str(e))
        total_rows = Voter.objects.filter(institution=institution).count()

        try:
            AuditLog.objects.create(
                action='voters_imported',
                actor=request.user.username,
                detail={'institution_id': institution.id, 'created': created, 'updated': updated, 'total_rows': total_rows},
            )
        except Exception:
            pass

        # Pour compatibilité ascendante, l'endpoint retourne l'objet institution
        # comme racine du JSON (le frontend attend `inst.data` comme institution).
        # Garder les stats d'import sous `last_import` dans le payload institution si le frontend veut les lire plus tard.
        inst_data = InstitutionSerializer(institution).data
        inst_data['last_import'] = {'created': created, 'updated': updated, 'errors': errors, 'total_rows': total_rows}
        return Response(inst_data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['get'], url_path='imports')
    def list_imports(self, request, pk=None):
        institution = get_object_or_404(Institution, id=pk, user=request.user)
        files = VoterImportFile.objects.filter(institution=institution).order_by('-uploaded_at')
        serializer = VoterImportFileSerializer(files, many=True, context={'request': request})
        return Response({'imports': serializer.data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='import_voters', parser_classes=[MultiPartParser, FormParser])
    def import_voters(self, request, pk=None):
        """Upload and import voters CSV/XLSX for the institution.

        Supports a `?preview=true` query parameter to parse the file but not persist changes.
        """
        institution = get_object_or_404(Institution, id=pk, user=request.user)

        f = request.FILES.get('file')
        if not f:
            return Response({'detail': 'file required.'}, status=status.HTTP_400_BAD_REQUEST)

        is_preview = request.query_params.get('preview') in ('1', 'true', 'True')

        # Lire les octets une seule fois
        raw = None
        try:
            raw = f.read()
        except Exception:
            return Response({'detail': 'Could not read uploaded file.'}, status=status.HTTP_400_BAD_REQUEST)

        # Essayer UTF-8 avec BOM puis basculer sur latin-1
        text = None
        for enc in ('utf-8-sig', 'utf-8', 'latin-1'):
            try:
                text = raw.decode(enc)
                break
            except Exception:
                text = None
        if text is None:
            return Response({'detail': 'Could not decode file. Use UTF-8 or Latin-1 encoded CSV.'}, status=status.HTTP_400_BAD_REQUEST)

        import csv
        from io import StringIO

        sio = StringIO(text)
        reader = csv.DictReader(sio)

        total_rows = 0
        eligible_ok = 0
        invalid = 0
        created = 0
        updated = 0

        parsed_rows = []
        for row in reader:
            total_rows += 1
            # Essayer les noms de colonnes courants pour l'identifiant et le nom. On ignore volontairement
            # toute colonne 'eligible' et on considère tous les électeurs importés comme éligibles par défaut.
            identifier = (row.get('identifier') or row.get('id') or row.get('email') or '').strip()
            name = (row.get('name') or row.get('full_name') or row.get('nom') or '').strip()
            # Forcer l'éligibilité à True pour tous les électeurs importés pour simplifier l'import
            eligible_val = True

            if not identifier:
                invalid += 1
                continue

            if eligible_val:
                eligible_ok += 1

            parsed_rows.append({'identifier': identifier, 'name': name, 'eligible': eligible_val})

        # Mode aperçu : ne retourner que les compteurs
        if is_preview:
            return Response({'total_rows': total_rows, 'eligible': eligible_ok, 'invalid': invalid}, status=status.HTTP_200_OK)

        # Si un paramètre `election` est fourni, importer ces électeurs pour l'élection spécifiée
        election_id = request.data.get('election') or request.query_params.get('election')
        election = None
        if election_id:
            try:
                election = Election.objects.get(id=election_id, institution=institution)
            except Election.DoesNotExist:
                return Response({'detail': 'Election not found for this institution.'}, status=status.HTTP_404_NOT_FOUND)

        # Enregistrer le fichier importé (associer l'import à l'institution et éventuellement à l'élection)
        try:
            from django.core.files.base import ContentFile
            imp_kwargs = {'institution': institution, 'file': ContentFile(raw, name=f.name), 'uploaded_by': request.user.username if getattr(request.user, 'username', None) else None, 'total_rows': total_rows}
            if election:
                imp_kwargs['election'] = election
            imp = VoterImportFile.objects.create(**imp_kwargs)
        except Exception as e:
            return Response({'detail': f'Error saving import file: {str(e)}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        # Créer ou mettre à jour les électeurs (soit au niveau de l'institution, soit attachés à l'élection)
        try:
            with transaction.atomic():
                for r in parsed_rows:
                    if election:
                        obj, created_flag = Voter.objects.update_or_create(
                            election=election,
                            identifier=r['identifier'],
                            defaults={'name': r['name'], 'eligible': r['eligible'], 'import_file': imp, 'institution': institution},
                        )
                    else:
                        obj, created_flag = Voter.objects.update_or_create(
                            institution=institution,
                            identifier=r['identifier'],
                            defaults={'name': r['name'], 'eligible': r['eligible'], 'import_file': imp},
                        )

                    if created_flag:
                        created += 1
                    else:
                        updated += 1

                imp.created = created
                imp.updated = updated
                imp.save()
                AuditLog.objects.create(action='voters_imported', actor=request.user.username, detail={'institution_id': institution.id, 'created': created, 'updated': updated, 'total_rows': total_rows, 'election_id': getattr(election, 'id', None)})
        except Exception as e:
            return Response({'detail': f'Error importing voters: {str(e)}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return Response({'created': created, 'updated': updated, 'total_rows': total_rows, 'election_id': getattr(election, 'id', None)}, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='imports/delete')
    def delete_import_file(self, request, pk=None):
        institution = get_object_or_404(Institution, id=pk, user=request.user)
        file_id = request.data.get('file_id')
        if not file_id:
            return Response({'detail': 'file_id required.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            imp = VoterImportFile.objects.get(id=file_id, institution=institution)
        except VoterImportFile.DoesNotExist:
            return Response({'detail': 'Import file not found.'}, status=status.HTTP_404_NOT_FOUND)
        try:
            voters = Voter.objects.filter(import_file=imp)
            voters_with_votes = voters.filter(votes__isnull=False).distinct()
            if voters_with_votes.exists():
                ids = list(voters_with_votes.values_list('identifier', flat=True)[:20])
                return Response({'detail': 'Cannot delete import: some imported voters have recorded votes.', 'blocked_voters_sample': ids, 'blocked_count': voters_with_votes.count()}, status=status.HTTP_400_BAD_REQUEST)

            try:
                voters.delete()
            except Exception:
                pass

            imp.file.delete(save=False)
            imp.delete()
            AuditLog.objects.create(action='import_file_deleted', actor=request.user.username, detail={'file_id': file_id, 'institution_id': institution.id})
            return Response({'detail': 'Deleted.'}, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({'detail': f'Error deleting file: {str(e)}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    @action(detail=True, methods=['post'], url_path='imports/force_delete')
    def force_delete_import(self, request, pk=None):
        institution = get_object_or_404(Institution, id=pk, user=request.user)
        file_id = request.data.get('file_id')
        if not file_id:
            return Response({'detail': 'file_id required.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            imp = VoterImportFile.objects.get(id=file_id, institution=institution)
        except VoterImportFile.DoesNotExist:
            return Response({'detail': 'Import file not found.'}, status=status.HTTP_404_NOT_FOUND)

        from io import StringIO
        import csv as pycsv

        try:
            voters = Voter.objects.filter(import_file=imp)

            out = StringIO()
            writer = pycsv.writer(out)
            # Écrire l'en-tête du CSV de sauvegarde
            writer.writerow(['voter_identifier', 'voter_name', 'eligible', 'created_at', 'votes'])

            import json
            # Pour chaque électeur, ajouter ses votes au CSV
            for v in voters:
                votes = list(Vote.objects.filter(voter=v).values('id', 'election_id', 'timestamp'))
                writer.writerow([v.identifier, v.name, v.eligible, v.created_at.isoformat(), json.dumps(votes, default=str)])

            # Récupérer le contenu du CSV de sauvegarde
            backup_csv = out.getvalue()

            # Suppression des votes et électeurs liés à l'import, puis du fichier
            with transaction.atomic():
                Vote.objects.filter(voter__in=voters).delete()
                voters.delete()
                imp.file.delete(save=False)
                imp.delete()
                AuditLog.objects.create(action='import_file_force_deleted', actor=request.user.username, detail={'file_id': file_id, 'institution_id': institution.id})

            # Sauvegarde sur S3 si configuré
            s3_url = None
            if getattr(settings, 'AWS_S3_BUCKET_NAME', None):
                try:
                    import boto3  # type: ignore
                    s3 = boto3.client(
                        's3',
                        aws_access_key_id=getattr(settings, 'AWS_ACCESS_KEY_ID', None),
                        aws_secret_access_key=getattr(settings, 'AWS_SECRET_ACCESS_KEY', None),
                        region_name=getattr(settings, 'AWS_REGION', None),
                    )
                    import datetime
                    key = f"backups/import_backup_{imp.id}_{datetime.datetime.utcnow().strftime('%Y%m%dT%H%M%SZ')}.csv"
                    s3.put_object(Bucket=settings.AWS_S3_BUCKET_NAME, Key=key, Body=backup_csv.encode('utf-8'), ContentType='text/csv')
                    try:
                        s3_url = s3.generate_presigned_url('get_object', Params={'Bucket': settings.AWS_S3_BUCKET_NAME, 'Key': key}, ExpiresIn=3600)
                    except Exception:
                        s3_url = f"https://{settings.AWS_S3_BUCKET_NAME}.s3.amazonaws.com/{key}"
                except Exception:
                    s3_url = None

            if s3_url:
                return Response({'detail': 'Deleted.', 'backup_url': s3_url}, status=status.HTTP_200_OK)
            return Response({'detail': 'Deleted.', 'backup': backup_csv}, status=status.HTTP_200_OK)
        except Exception as e:
            logging.getLogger(__name__).exception('Error during force delete of import %s', file_id)
            return Response({'detail': 'Error during force delete.'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    @action(detail=False, methods=['get'])
    def voters_summary(self, request):
        institution = get_object_or_404(Institution, user=request.user)
        total_voters = Voter.objects.filter(institution=institution).count()
        eligible_voters = Voter.objects.filter(institution=institution, eligible=True).count()

        last_import = AuditLog.objects.filter(action='voters_imported', actor=request.user.username, detail__institution_id=institution.id).order_by('-timestamp').first()
        last_import_detail = None
        if last_import:
            last_import_detail = {
                'timestamp': last_import.timestamp,
                'detail': last_import.detail,
            }

        return Response({'total_voters': total_voters, 'eligible_voters': eligible_voters, 'last_import': last_import_detail}, status=status.HTTP_200_OK)


def _ballots_subquery(round_number):
    """Nombre de bulletins électroniques d'un candidat à un tour (sous-requête : pas de jointures multipliées)."""
    return Coalesce(Subquery(
        Ballot.objects.filter(candidate=OuterRef('pk'), round=round_number).values('candidate').annotate(n=Count('pk')).values('n')[:1],
        output_field=IntegerField()), 0)


def _paper_subquery(round_number):
    """Voix papier VALIDÉES d'un candidat à un tour."""
    return Coalesce(Subquery(
        PaperResultLine.objects.filter(candidate=OuterRef('pk'), result__bureau__status='validated', result__bureau__round=round_number)
        .values('candidate').annotate(n=Sum('votes')).values('n')[:1],
        output_field=IntegerField()), 0)


class ElectionViewSet(ElectionPaperMixin, ElectionFieldMixin, ElectionRegistrationMixin, ElectionReportsMixin, viewsets.ModelViewSet):
    """ViewSet for Elections (institution can CRUD, voter can list)."""
    queryset = Election.objects.all()
    serializer_class = ElectionSerializer
    permission_classes = [IsInstitutionOwnerOrReadOnly]

    # Champs qui ne peuvent plus changer une fois l'élection verrouillée
    LOCKED_FIELDS = ('scrutin_type', 'majority_threshold', 'advance_threshold')

    def perform_update(self, serializer):
        election = serializer.instance
        data = serializer.validated_data
        if election_is_locked(election):
            changed = [f for f in self.LOCKED_FIELDS if f in data and data[f] != getattr(election, f)]
            if 'start' in data and not same_moment(data['start'], election.start):
                changed.append('start')
            if changed:
                raise ElectionLocked(
                    "Élection verrouillée : le type de scrutin, les seuils et la date de début ne peuvent plus être modifiés "
                    "une fois l'élection ouverte ou votée."
                )
            # Prolongation de la date de fin : autorisée, mais justifiée et tracée
            if 'end' in data and not same_moment(data['end'], election.end):
                new_end, old_end = data['end'], election.end
                if new_end is None or (old_end is not None and new_end < old_end):
                    raise ElectionLocked("Une élection verrouillée ne peut être que prolongée. Pour l'arrêter, utilisez « Fermer ».")
                reason = str(self.request.data.get('extension_reason') or '').strip()
                if len(reason) < 5:
                    raise serializers.ValidationError({'extension_reason': "Indiquez le motif de la prolongation (au moins 5 caractères)."})
                serializer.save()
                AuditLog.objects.create(
                    action='election_extended', actor=self.request.user.username,
                    detail={'election_id': election.id, 'old_end': old_end.isoformat() if old_end else None, 'new_end': new_end.isoformat(), 'reason': reason},
                )
                return
        serializer.save()
        AuditLog.objects.create(action='election_updated', actor=self.request.user.username, detail={'election_id': election.id})

    def perform_destroy(self, instance):
        if Vote.objects.filter(election=instance).exists():
            raise ElectionLocked("Impossible de supprimer une élection qui a déjà reçu des votes : fermez-la plutôt.")
        AuditLog.objects.create(action='election_deleted', actor=self.request.user.username, detail={'election_id': instance.id, 'title': instance.title})
        instance.delete()

    def get_queryset(self):
        """
        - Si utilisateur institution authentifié : retourne toutes ses élections (gestion).
        - Si ?institution=ID fourni (électeur ou anonyme) : retourne uniquement les élections ouvertes de cette institution.
        """
        user = self.request.user
        institution_id = self.request.query_params.get('institution') or self.request.query_params.get('institution_id')
        now = timezone.now()

        # Cas institution connectée (gestion)
        if user.is_authenticated and hasattr(user, 'institution'):
            institution = user.institution
            # Voix par candidat calculées en une seule requête pour tout le tableau de bord
            return Election.objects.filter(institution=institution).prefetch_related(
                Prefetch('candidates', queryset=Candidate.objects.annotate(
                    _b1=_ballots_subquery(1), _b2=_ballots_subquery(2), _p1=_paper_subquery(1), _p2=_paper_subquery(2),
                ))
            )

        # Cas électeur ou anonyme : ne retourner que les élections ouvertes de l'institution demandée
        if institution_id:
            return Election.objects.filter(
                institution__id=institution_id,
                start__lte=now,
                end__gt=now,
                closed=False
            )

        return Election.objects.none()

    def create(self, request, *args, **kwargs):
        response = super().create(request, *args, **kwargs)
        generated = getattr(self, '_generated_defaults', None)
        if generated and response.status_code == status.HTTP_201_CREATED:
            response.data['generated_station_keys'] = generated['station_keys']
            response.data['generated_bureau_keys'] = generated['bureau_keys']
        return response

    def perform_create(self, serializer):
        institution = get_object_or_404(Institution, user=self.request.user)
        # Suppression de la vérification : permettre aux institutions de créer des élections immédiatement.
        # Normaliser les dates de début/fin si fournies (depuis HTML datetime-local ou chaînes ISO)
        start_raw = self.request.data.get('start')
        end_raw = self.request.data.get('end')
        start_dt = None
        end_dt = None
        try:
            if start_raw:
                start_dt = parse_datetime(start_raw)
                if start_dt is not None and timezone.is_naive(start_dt):
                    start_dt = timezone.make_aware(start_dt, timezone.get_current_timezone())
            if end_raw:
                end_dt = parse_datetime(end_raw)
                if end_dt is not None and timezone.is_naive(end_dt):
                    end_dt = timezone.make_aware(end_dt, timezone.get_current_timezone())
        except Exception:
            start_dt = None
            end_dt = None

        # Ne définir start/end à la création que si le client demande explicitement l'ouverture immédiate (via `open_immediately`).
        # Cela garantit que les élections nouvellement créées restent fermées par défaut même si le client a fourni des dates.
        # Par précaution, on retire aussi tout champ `start`/`end` de validated_data si `open_immediately` n'est pas vrai pour éviter leur persistance involontaire.
        import logging
        logger = logging.getLogger(__name__)

        save_kwargs = {'institution': institution}
        # Appliquer les valeurs par défaut de l'institution pour les champs non fournis
        for field, attr in (
            ('scrutin_type', 'default_scrutin_type'),
            ('majority_threshold', 'default_majority_threshold'),
            ('advance_threshold', 'default_advance_threshold'),
            ('registration_mode', 'default_registration_mode'),
            ('registration_fields', 'default_registration_fields'),
        ):
            if field not in self.request.data:
                save_kwargs[field] = getattr(institution, attr)
        if 'registration_mode' not in self.request.data:
            save_kwargs['restrict_voters'] = institution.default_registration_mode == 'open'
        open_immediately = bool(self.request.data.get('open_immediately'))

        # Journaliser les valeurs de la requête entrante pour le debug (temporaire)
        logger.info("perform_create: open_immediately=%s, start_raw=%s, end_raw=%s", open_immediately, start_raw, end_raw)
        logger.info("perform_create: serializer.initial_data keys=%s", list(getattr(serializer, 'initial_data', {}).keys()))
        logger.info("perform_create: serializer.validated_data before cleanup=%s", {k: v for k, v in serializer.validated_data.items() if k in ('start','end')})

        # Si le client demande l'ouverture immédiate et fournit les deux dates, les définir explicitement
        if open_immediately and start_dt is not None and end_dt is not None:
            # validate ordering
            if start_dt >= end_dt:
                raise serializers.ValidationError({'detail': 'start must be before end.'})
            save_kwargs['start'] = start_dt
            save_kwargs['end'] = end_dt
        else:
            # S'assurer que le serializer ne persiste pas accidentellement les champs start/end
            try:
                # validated_data is a dict-like ReturnDict; pop if present
                serializer.validated_data.pop('start', None)
                serializer.validated_data.pop('end', None)
            except Exception:
                pass

        # Sauvegarder et journaliser l'état de l'élection créée pour le debug
        serializer.save(**save_kwargs)
        created = serializer.instance

        # Créer automatiquement les postes et bureaux définis dans les paramètres de l'institution.
        # Les clés ne sont jamais stockées en clair : elles ne sont renvoyées qu'ici, une seule fois.
        generated = {'station_keys': [], 'bureau_keys': []}
        for i in range(min(institution.default_station_count, 100)):
            name = f'Poste {i + 1}'
            key = generate_field_key()
            FieldAccount.objects.create(election=created, kind='station', name=name, key_hash=hash_field_key(key))
            generated['station_keys'].append({'name': name, 'key': key})
            AuditLog.objects.create(action='station_created', actor=self.request.user.username,
                                    detail={'election_id': created.id, 'station': name})
        for i in range(min(institution.default_bureau_count, 200)):
            name = f'Bureau {i + 1}'
            bureau = PaperBureau.objects.create(election=created, name=name, round=created.current_round or 1)
            keys = {}
            for slot in (1, 2):
                key = generate_field_key()
                FieldAccount.objects.create(election=created, kind='bureau', name=f'Opérateur {slot} — {name}',
                                            key_hash=hash_field_key(key), bureau=bureau, slot=slot)
                keys[str(slot)] = key
                AuditLog.objects.create(action='paper_bureau_created', actor=self.request.user.username,
                                        detail={'election_id': created.id, 'bureau': name})
            generated['bureau_keys'].append({'name': name, 'keys': keys})
        self._generated_defaults = generated
        try:
            # compute serializer-level is_open for the created instance
            ser = ElectionSerializer(created, context={'request': self.request})
            is_open_val = ser.data.get('is_open')
            logger.info("Election created id=%s start=%s end=%s is_open=%s", created.id, getattr(created, 'start', None), getattr(created, 'end', None), is_open_val)
        except Exception as e:
            logger.exception('Error logging created election state: %s', e)

        AuditLog.objects.create(
            action='election_created',
            actor=self.request.user.username,
            detail={'election_title': serializer.instance.title}
        )
        # Remarque : la création automatique de bulletins est supprimée — les institutions doivent créer les bulletins explicitement.

    def get_object(self):
        """
        - Institution connectée : accès à toutes ses élections.
        - Électeur/anonyme : accès uniquement aux élections ouvertes de l'institution.
        """
        obj = super().get_object()
        user = self.request.user
        now = timezone.now()
        # Si institution propriétaire connectée, accès total
        if user.is_authenticated and hasattr(user, 'institution') and obj.institution == user.institution:
            return obj
        # Sinon, accès seulement si l'élection est ouverte
        if obj.start and obj.end and obj.start <= now < obj.end and not obj.closed:
            return obj
        from rest_framework.exceptions import NotFound
        raise NotFound("Cette élection est fermée, n'est pas encore ouverte, ou vous n'y avez pas accès. Veuillez vérifier les dates d'ouverture ou contacter l'institution.")

    @action(detail=True, methods=['post'])
    def advance_to_round2(self, request, pk=None):
        """Ouvre le second tour DANS LA MÊME ÉLECTION : mêmes électeurs, mêmes postes et bureaux (à recréer pour le tour 2).

        - le tour 1 doit être terminé et tous ses bureaux papier validés ;
        - seuls les candidats qualifiés restent en lice (les autres gardent leur numéro mais n'apparaissent plus) ;
        - chaque électeur peut voter à nouveau (un vote par tour) ;
        - les résultats du tour 1 restent consultables, séparés de ceux du tour 2.
        """
        election = self.get_object()
        self._require_owner(request, election)
        if election.scrutin_type != 'majoritaire_2tours':
            return Response({'detail': "Cette élection est à un seul tour."}, status=status.HTTP_400_BAD_REQUEST)
        if election.current_round != 1:
            return Response({'detail': 'Le second tour est déjà ouvert.'}, status=status.HTTP_409_CONFLICT)
        if election_window_is_open(election):
            return Response({'detail': "Le premier tour est encore ouvert : fermez-le avant de passer au second tour."}, status=status.HTTP_409_CONFLICT)

        now = timezone.now()
        start = parse_datetime(str(request.data.get('start') or '')) or now
        end = parse_datetime(str(request.data.get('end') or ''))
        if end is None:
            return Response({'detail': 'Indiquez la date et l\'heure de fin du second tour.'}, status=status.HTTP_400_BAD_REQUEST)
        if timezone.is_naive(start):
            start = timezone.make_aware(start)
        if timezone.is_naive(end):
            end = timezone.make_aware(end)
        if end <= start or end <= now:
            return Response({'detail': 'La fin du second tour doit être postérieure à son début et à maintenant.'}, status=status.HTTP_400_BAD_REQUEST)

        pending = PaperBureau.objects.filter(election=election, round=1).exclude(status='validated').count()
        if pending:
            return Response({'detail': f"{pending} bureau(x) papier du premier tour ne sont pas encore validés : validez-les ou arbitrez-les d'abord."}, status=status.HTTP_409_CONFLICT)

        by_candidate, nul, total, _detail = full_tally(election, 1)
        if total == 0:
            return Response({'detail': "Aucun bulletin au premier tour : il n'y a rien à départager."}, status=status.HTTP_409_CONFLICT)
        candidates = list(active_candidates(election, 1))
        ranked = sorted(candidates, key=lambda c: by_candidate.get(c.id, 0), reverse=True)
        force = bool(request.data.get('force'))
        reason = str(request.data.get('reason') or '').strip()
        majority = float(election.majority_threshold or 50)
        leader_pct = by_candidate.get(ranked[0].id, 0) / total * 100 if ranked else 0
        if leader_pct >= majority and not force:
            return Response({'detail': f"{ranked[0].name} a déjà obtenu {leader_pct:.1f} % des bulletins (seuil {majority:g} %) : pas de second tour nécessaire.",
                             'first_round_elected': True}, status=status.HTTP_409_CONFLICT)
        if force and len(reason) < 5:
            return Response({'detail': "Pour ouvrir un second tour malgré une majorité, indiquez un motif (au moins 5 caractères)."}, status=status.HTTP_400_BAD_REQUEST)

        explicit = request.data.get('qualified_candidate_ids')
        if explicit:
            try:
                qualified_ids = [int(x) for x in explicit]
            except (TypeError, ValueError):
                return Response({'detail': 'Liste de qualifiés invalide.'}, status=status.HTTP_400_BAD_REQUEST)
            valid = {c.id for c in candidates}
            if len(set(qualified_ids)) != len(qualified_ids) or not set(qualified_ids) <= valid or len(qualified_ids) < 2:
                return Response({'detail': 'Choisissez au moins deux candidats du premier tour (sans doublon).'}, status=status.HTTP_400_BAD_REQUEST)
        else:
            if len(ranked) > 2 and by_candidate.get(ranked[1].id, 0) == by_candidate.get(ranked[2].id, 0):
                tied = [c.id for c in ranked if by_candidate.get(c.id, 0) == by_candidate.get(ranked[1].id, 0)]
                return Response({'detail': "Égalité pour la deuxième place : choisissez vous-même les candidats qualifiés.", 'tie': tied}, status=status.HTTP_409_CONFLICT)
            qualified_ids = [c.id for c in ranked[:2]]
        if len(qualified_ids) < 2:
            return Response({'detail': "Il faut au moins deux candidats pour un second tour."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            history = dict(election.rounds_history or {})
            history['1'] = {'start': election.start.isoformat() if election.start else None, 'end': election.end.isoformat() if election.end else None}
            Candidate.objects.filter(election=election, out_after_round__isnull=True).exclude(id__in=qualified_ids).update(out_after_round=1)
            election.rounds_history = history
            election.current_round = 2
            election.start, election.end, election.closed = start, end, False
            election.save()
            AuditLog.objects.create(action='advance_to_round2', actor=request.user.username,
                                    detail={'election_id': election.id, 'qualified': qualified_ids, 'forced': force, 'reason': reason})
        election = Election.objects.get(id=election.id)
        return Response(ElectionSerializer(election, context={'request': request}).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'])
    def finalize_winner(self, request, pk=None):
        election = self.get_object()
        self._require_owner(request, election)
        candidate_id = request.data.get('candidate_id')
        if not candidate_id:
            return Response({'detail': 'candidate_id required.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            candidate = Candidate.objects.get(id=candidate_id, election=election)
        except Candidate.DoesNotExist:
            return Response({'detail': 'Candidate not found for this election.'}, status=status.HTTP_404_NOT_FOUND)
        if not candidate_active(candidate, election.current_round):
            return Response({'detail': "Ce candidat n'est pas en lice au tour en cours : il ne peut pas être proclamé."}, status=status.HTTP_400_BAD_REQUEST)
        election.finalized_winner = candidate
        election.save()
        AuditLog.objects.create(action='finalize_winner', actor=request.user.username, detail={'election_id': election.id, 'winner_id': candidate.id})
        return Response({'status': 'finalized', 'winner': CandidateSerializer(candidate, context={'request': request}).data}, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'])
    def open_election(self, request, pk=None):
        """Open all ballots of the election (set status to 'open')."""
        election = self.get_object()
        open_immediately = bool(request.data.get('open_immediately'))
        now = timezone.now()
        opened = []
        if open_immediately:
            # Toujours définir start et end pour garantir l'ouverture
            default_duration = timezone.timedelta(hours=24)
            election.start = now
            election.end = now + default_duration
            election.closed = False
            election.save()
            opened.append(election.id)

        AuditLog.objects.create(action='election_opened', actor=request.user.username, detail={'election_id': election.id, 'opened': opened})
        return Response({'status': 'opened', 'opened': opened, 'opened_ballots': opened}, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'])
    def close_election(self, request, pk=None):
        """Close all ballots of the election (set status to 'closed')."""
        election = self.get_object()
        now = timezone.now()
        # Fermer réellement l'élection : fin ramenée à maintenant si elle était plus tardive/absente
        if not election.end or election.end > now:
            election.end = now
        election.closed = True
        election.save()

        # Return closed ids as a list and include 'closed_ballots' for compatibility
        closed_ids = [election.id]
        AuditLog.objects.create(action='election_closed', actor=request.user.username, detail={'election_id': election.id, 'closed': closed_ids})
        return Response({'status': 'closed', 'closed': closed_ids, 'closed_ballots': closed_ids}, status=status.HTTP_200_OK)

    def _require_owner(self, request, election):
        """Les résultats et statistiques ne sont visibles que par l'institution propriétaire.

        Sans cela, n'importe quel électeur (ou visiteur anonyme) pouvait lire les résultats
        partiels pendant que le vote était encore ouvert.
        """
        institution = get_institution(request)
        if institution is None or election.institution_id != institution.id:
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied("Seule l'institution organisatrice peut consulter les résultats.")

    @action(detail=True, methods=['get'])
    def results(self, request, pk=None):
        """Résultats d'UN tour (paramètre `round`, par défaut le tour en cours), une seule requête SQL pour les bulletins."""
        election = self.get_object()
        self._require_owner(request, election)
        r = requested_round(election, request.query_params.get('round'))
        # bulletins électroniques (en ligne + postes) + bureaux papier validés de ce tour
        by_candidate, nul_count, total_votes, detail = full_tally(election, r)
        paper = detail['paper']

        def pct(n):
            return round((n / total_votes) * 100, 2) if total_votes > 0 else 0.0

        counts = []
        for candidate in active_candidates(election, r).order_by('number', 'id'):
            vcount = by_candidate.get(candidate.id, 0)
            counts.append({'candidate_id': candidate.id, 'number': candidate.number, 'candidate_name': candidate.name, 'votes': vcount, 'percent': pct(vcount),
                           'online_votes': detail['online_by'].get(candidate.id, 0), 'paper_votes': paper['by_candidate'].get(candidate.id, 0)})
        counts.append({'candidate_id': None, 'candidate_name': 'Vote nul', 'votes': nul_count, 'percent': pct(nul_count),
                       'online_votes': detail['online_nul'], 'paper_votes': paper['nul']})

        eligible_voters = roll_voters(election).count()
        voted_voters = Vote.objects.filter(election=election, round=r).count() + paper['ballots']
        winner = election.finalized_winner
        windows = []
        for n in range(1, (election.current_round or 1) + 1):
            start, end = round_window(election, n)
            windows.append({'round': n, 'start': start, 'end': end})

        response = {
            'election_id': election.id,
            'election_title': election.title,
            'scrutin_type': election.scrutin_type,
            'majority_threshold': float(election.majority_threshold) if election.majority_threshold is not None else 50.0,
            'advance_threshold': float(election.advance_threshold) if election.advance_threshold is not None else 0.0,
            'round': r,
            'current_round': election.current_round,
            'rounds': windows,
            'finalized_winner': {'id': winner.id, 'name': winner.name} if winner else None,
            'total_votes': total_votes,
            'eligible_voters': eligible_voters,
            'voted_voters': voted_voters,
            'participation_rate': round((voted_voters / eligible_voters) * 100, 2) if eligible_voters else 0,
            'candidates': counts,
            # Tant que des bureaux papier du tour ne sont pas validés, le résultat est provisoire
            'paper': {'bureaus_total': paper['bureaus_total'], 'bureaus_validated': paper['bureaus_validated'], 'ballots': paper['ballots']},
            'provisional': paper['bureaus_validated'] < paper['bureaus_total'],
        }
        ranked = sorted([c for c in counts if c['candidate_id'] is not None], key=lambda x: x['votes'], reverse=True)

        if election.scrutin_type == 'majoritaire_1tour':
            response['status'] = 'single_round_result' if ranked else 'no_votes'
            if ranked:
                response['winner'] = ranked[0]
            return Response(response, status=status.HTTP_200_OK)

        # Scrutin majoritaire à deux tours
        if r == 2:
            if not total_votes:
                response['status'] = 'no_votes'
            else:
                top = [c for c in ranked if c['votes'] == ranked[0]['votes']]
                if len(top) > 1:
                    response['status'] = 'tie'
                    response['tied_candidates'] = top
                else:
                    response['status'] = 'second_round_result'
                    response['winner'] = ranked[0]
            return Response(response, status=status.HTTP_200_OK)

        majority = float(election.majority_threshold or 50)
        elected = [c for c in ranked if c['percent'] >= majority]
        if elected:
            response['status'] = 'first_round_elected'
            response['winner'] = elected[0]
        elif election.current_round > 1:
            # le second tour a eu lieu : on rappelle qui s'est qualifié
            response['status'] = 'second_round_held'
            response['qualified_candidates'] = [c for c in ranked if candidate_active(Candidate.objects.get(id=c['candidate_id']), 2)]
        else:
            response['status'] = 'second_round_required'
            response['qualified_candidates'] = ranked[:2]
            response['election_current_round'] = election.current_round
            response['election_majority_threshold'] = election.majority_threshold
            response['election_advance_threshold'] = election.advance_threshold
        return Response(response, status=status.HTTP_200_OK)

    @action(detail=True, methods=['get'], url_path='timeline')
    def timeline(self, request, pk=None):
        """Retourne l'évolution de la participation (nombre de votants par intervalle).

        Volontairement SANS détail par candidat : croiser l'heure exacte d'un vote avec son choix
        permettrait de deviner pour qui un électeur a voté.

        Paramètres de requête :
        - unit : 'minute' (par défaut) ou 'hour'
        - start : datetime ISO (optionnel)
        - end : datetime ISO (optionnel)

        Réponse : { timeline: [{ timestamp: ISO, total: int }, ...] }
        """
        election = self.get_object()
        self._require_owner(request, election)
        unit = (request.query_params.get('unit') or 'minute').lower()
        start_raw = request.query_params.get('start')
        end_raw = request.query_params.get('end')

        start = None
        end = None
        try:
            if start_raw:
                start = parse_datetime(start_raw)
            if end_raw:
                end = parse_datetime(end_raw)
        except Exception:
            return Response({'detail': 'Invalid start/end datetime format.'}, status=status.HTTP_400_BAD_REQUEST)

        qs = Vote.objects.filter(election=election, round=requested_round(election, request.query_params.get('round')))
        if start:
            qs = qs.filter(timestamp__gte=start)
        if end:
            qs = qs.filter(timestamp__lte=end)

        if unit == 'hour':
            trunc = TruncHour('timestamp')
        else:
            trunc = TruncMinute('timestamp')

        rows = (
            qs.annotate(bucket=trunc)
              .values('bucket')
              .annotate(total=Count('id'))
              .order_by('bucket')
        )
        timeline = {}
        for r in rows:
            b = r['bucket']
            if b is None:
                continue
            key = b.isoformat()
            timeline[key] = {'timestamp': key, 'total': r['total']}

        # Ensure timeline is returned sorted by timestamp
        out = [timeline[k] for k in sorted(timeline.keys())]

        return Response({'timeline': out}, status=status.HTTP_200_OK)


class CandidateViewSet(viewsets.ModelViewSet):
    queryset = Candidate.objects.all()
    serializer_class = CandidateSerializer
    permission_classes = [IsAuthenticated]
    parser_classes = (MultiPartParser, FormParser)

    def get_queryset(self):
        institution = get_object_or_404(Institution, user=self.request.user)
        return Candidate.objects.filter(election__institution=institution)

    def perform_create(self, serializer):
        institution = get_object_or_404(Institution, user=self.request.user)
        election_id = self.request.data.get('election')
        # L'élection doit appartenir à l'institution connectée (sinon on pourrait ajouter des candidats chez les autres)
        election = get_object_or_404(Election, id=election_id, institution=institution)
        if election_is_locked(election):
            raise ElectionLocked("Élection verrouillée : on ne peut plus ajouter de candidat une fois l'élection ouverte ou votée.")
        photo = serializer.validated_data.pop('photo', None)
        if photo is not None:
            serializer.validated_data['photo'] = upload_candidate_photo(photo) or photo
        serializer.save(election=election)
        AuditLog.objects.create(action='candidate_added', actor=self.request.user.username, detail={'election_id': election.id, 'candidate_name': serializer.instance.name})

    def perform_update(self, serializer):
        if election_is_locked(serializer.instance.election):
            raise ElectionLocked("Élection verrouillée : les candidats ne peuvent plus être modifiés.")
        photo = serializer.validated_data.pop('photo', None)
        if photo is not None:
            serializer.validated_data['photo'] = upload_candidate_photo(photo) or photo
        serializer.save()
        AuditLog.objects.create(action='candidate_updated', actor=self.request.user.username, detail={'election_id': serializer.instance.election_id, 'candidate_name': serializer.instance.name})

    def perform_destroy(self, instance):
        if election_is_locked(instance.election):
            raise ElectionLocked("Élection verrouillée : les candidats ne peuvent plus être supprimés.")
        AuditLog.objects.create(action='candidate_deleted', actor=self.request.user.username, detail={'election_id': instance.election_id, 'candidate_name': instance.name})
        instance.delete()


class VoterViewSet(VoterCodesMixin, viewsets.ModelViewSet):
    queryset = Voter.objects.all()
    serializer_class = VoterSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        institution = get_object_or_404(Institution, user=self.request.user)
        qs = Voter.objects.filter(institution=institution)
        # Un électeur est propre à une élection : soit importé pour elle (Voter.election),
        # soit inscrit via son lien (ElectionVoterEligibility).
        election_id = self.request.query_params.get('election')
        if election_id:
            election = get_object_or_404(Election, id=election_id, institution=institution)
            qs = qs.filter(Q(election=election) | Q(election_eligibilities__election=election)).distinct()
        return qs

    def perform_create(self, serializer):
        institution = get_object_or_404(Institution, user=self.request.user)
        election_id = self.request.data.get('election')
        election = None
        if election_id:
            election = get_object_or_404(Election, id=election_id, institution=institution)
        voter = serializer.save(institution=institution, election=election)
        if election:
            ElectionVoterEligibility.objects.get_or_create(
                election=election, voter=voter,
                defaults={'status': 'approved', 'source': 'manual', 'registered_at': timezone.now()},
            )
        AuditLog.objects.create(action='voter_added', actor=self.request.user.username,
                                detail={'election_id': election.id if election else None, 'voter_id': voter.identifier})

    def perform_destroy(self, instance):
        # Un électeur ayant voté ne peut pas être supprimé : l'émargement doit rester intact.
        if Vote.objects.filter(voter=instance).exists() or StationCheckin.objects.filter(voter=instance).exists():
            from rest_framework.exceptions import ValidationError
            raise ValidationError({'detail': 'Impossible de supprimer un électeur qui a déjà voté ou été pointé.'})
        AuditLog.objects.create(action='voter_deleted', actor=self.request.user.username,
                                detail={'voter_id': instance.identifier, 'election_id': instance.election_id})
        instance.delete()
