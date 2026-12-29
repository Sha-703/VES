from django.utils import timezone

def auto_close_election(election):
    """Si une élection a une date de fin dépassée, s'assurer qu'elle est enregistrée comme clôturée.

    Cette fonction est idempotente : elle crée une seule entrée AuditLog pour
    'election_closed' si elle n'existe pas déjà pour cette élection.
    Retourne True si l'élection est considérée comme clôturée (fin atteinte), False sinon.
    """
    try:
        if not election or not getattr(election, 'end', None):
            return False
        now = timezone.now()
        end = election.end
        # Si la date de fin enregistrée est naïve, la rendre aware avec le fuseau horaire courant
        try:
            if end and timezone.is_naive(end):
                end = timezone.make_aware(end, timezone.get_current_timezone())
        except Exception:
            # en cas de problème, comparer directement
            end = election.end

        if now < end:
            return False

        # Import paresseux pour éviter les imports circulaires
        from elections_app.models import AuditLog

        # Marquer l'élection comme clôturée (flag persistant) et créer un AuditLog si besoin
        try:
            if not getattr(election, 'closed', False):
                election.closed = True
                election.save()
        except Exception:
            # ignorer les erreurs de sauvegarde pour ne pas casser les appels
            pass

        exists = AuditLog.objects.filter(action='election_closed', detail__election_id=election.id).exists()
        if not exists:
            actor = None
            try:
                actor = election.institution.user.username
            except Exception:
                actor = None
            try:
                # Reproduire le payload de clôture manuelle en incluant une liste 'closed' pour compatibilité
                AuditLog.objects.create(action='election_closed', actor=actor, detail={'election_id': election.id, 'closed': [election.id]})
            except Exception:
                # ignorer pour ne pas impacter les endpoints utilisateurs
                pass
        return True
    except Exception:
        return False


def send_verification_email_async(voter_id, email, token):
    """Envoie un email de vérification de manière asynchrone (en utilisant threading).
    
    Cette fonction envoie l'email dans un thread séparé pour ne pas bloquer 
    la requête de connexion. Pour une vraie solution en production, utiliser Celery.
    """
    import threading
    
    def send_email():
        try:
            from django.core.mail import send_mail
            from django.conf import settings
            from elections_app.models import Voter
            
            # Recharger le voter pour s'assurer que le token est à jour
            voter = Voter.objects.get(id=voter_id)
            frontend_url = getattr(settings, 'FRONTEND_URL', 'https://vote-electronique-sur.onrender.com')
            verify_link = f"{frontend_url.rstrip('/')}/#/voter/verify-email?token={token}&voter_id={voter.id}"
            subject = "Vérification de votre email pour le vote électronique"
            body = f"Bonjour,\n\nPour valider votre identité et accéder au vote, veuillez cliquer sur ce lien : {verify_link}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce message."
            from_email = getattr(settings, 'DEFAULT_FROM_EMAIL', 'no-reply@ves')
            send_mail(subject, body, from_email, [email], fail_silently=True)
        except Exception:
            # Ignorer les erreurs pour ne pas impacter l'utilisateur
            pass
    
    thread = threading.Thread(target=send_email, daemon=True)
    thread.start()


def election_window_is_open(election):
    """True si la fenêtre de vote de l'élection est ouverte maintenant.

    Règles (identiques à ElectionSerializer.get_is_open) :
    - start et end : ouvert si start <= maintenant < end ;
    - start seul : ouvert si start <= maintenant ;
    - sinon (end seul ou aucune date) : fermé ;
    - une élection marquée `closed` est toujours fermée.
    """
    if getattr(election, 'closed', False):
        return False
    tz = timezone.get_current_timezone()
    start, end = election.start, election.end
    if start and timezone.is_naive(start):
        start = timezone.make_aware(start, tz)
    if end and timezone.is_naive(end):
        end = timezone.make_aware(end, tz)
    now = timezone.now()
    if start and end:
        return start <= now < end
    if start:
        return start <= now
    return False


def frontend_base_url():
    from django.conf import settings
    return getattr(settings, 'FRONTEND_URL', 'https://vote-electronique-sur.onrender.com').rstrip('/')


def email_is_configured():
    """Vrai quand un serveur SMTP réel est configuré (faux en dev console / absence de SMTP)."""
    from django.conf import settings
    backend = getattr(settings, 'EMAIL_BACKEND', '') or ''
    if any(x in backend for x in ('console', 'locmem', 'dummy')):
        return False
    return bool(getattr(settings, 'EMAIL_HOST', '') and getattr(settings, 'EMAIL_HOST_USER', ''))


def send_vote_confirmation_async(voter_id, election_id, voted_at):
    """Email « vous avez voté » : indique la participation et une référence, JAMAIS le choix.

    Envoyé dans un thread pour ne pas ralentir le vote ; les erreurs d'envoi sont ignorées
    (le vote est déjà enregistré). Pour de gros volumes, utiliser une vraie file d'attente.
    """
    import threading

    def send():
        try:
            from django.conf import settings
            from django.core.mail import send_mail
            from elections_app.codes import receipt_reference
            from elections_app.models import Election, Voter
            voter = Voter.objects.get(id=voter_id)
            if not voter.email:
                return
            election = Election.objects.get(id=election_id)
            ref = receipt_reference(election_id, voter_id, voted_at)
            when = timezone.localtime(voted_at).strftime('%d/%m/%Y à %H:%M')
            body = (
                f"Bonjour {voter.name or ''},\n\n"
                f"Votre vote dans l'élection « {election.title} » ({election.institution.name}) a bien été enregistré le {when}.\n"
                f"Référence de participation : {ref}\n\n"
                "Pour votre sécurité, votre choix n'est ni indiqué dans ce message ni conservé avec votre identité.\n"
                "Si vous n'êtes pas à l'origine de ce vote, signalez-le immédiatement à votre établissement.\n"
            )
            send_mail(
                f"Confirmation de votre vote — {election.title}", body,
                getattr(settings, 'DEFAULT_FROM_EMAIL', 'no-reply@ves'), [voter.email], fail_silently=True,
            )
        except Exception:
            pass

    threading.Thread(target=send, daemon=True).start()


def send_reminders_async(election_id, voter_ids):
    """Envoie un rappel de vote aux électeurs indiqués, avec UNE connexion SMTP réutilisée."""
    import threading

    def send():
        try:
            from django.conf import settings
            from django.core.mail import EmailMessage, get_connection
            from elections_app.models import Election, Voter
            election = Election.objects.get(id=election_id)
            link = f"{frontend_base_url()}/#/voter/login"
            end = timezone.localtime(election.end).strftime('%d/%m/%Y à %H:%M') if election.end else None
            from_email = getattr(settings, 'DEFAULT_FROM_EMAIL', 'no-reply@ves')
            connection = get_connection(fail_silently=True)
            messages = []
            for voter in Voter.objects.filter(id__in=voter_ids).exclude(email=''):
                body = (
                    f"Bonjour {voter.name or ''},\n\n"
                    f"Vous n'avez pas encore voté dans l'élection « {election.title} » ({election.institution.name}).\n"
                    + (f"Le vote se termine le {end}.\n" if end else "")
                    + f"Voter maintenant : {link}\n\n"
                    "Si vous avez déjà voté entre-temps, ignorez ce message.\n"
                )
                messages.append(EmailMessage(f"Rappel : votez dans « {election.title} »", body, from_email, [voter.email], connection=connection))
            if messages:
                connection.send_messages(messages)
        except Exception:
            pass

    threading.Thread(target=send, daemon=True).start()
