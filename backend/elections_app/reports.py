"""Procès-verbal PDF et empreinte d'intégrité d'une élection."""
import io
import json
from hashlib import sha256

from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from elections_app.models import AuditLog, Ballot

ACTION_LABELS = {
    'election_opened': 'Élection ouverte',
    'election_closed': 'Élection fermée',
    'election_extended': 'Élection prolongée',
    'election_updated': 'Élection modifiée',
    'election_deleted': 'Élection supprimée',
    'candidate_added': 'Candidat ajouté',
    'candidate_updated': 'Candidat modifié',
    'candidate_deleted': 'Candidat supprimé',
    'finalize_winner': 'Gagnant proclamé',
    'advance_to_round2': 'Passage au second tour',
    'reminders_sent': 'Rappel envoyé aux non-votants',
    'proces_verbal_generated': 'Procès-verbal généré',
    'station_created': 'Poste de vote créé',
    'station_updated': 'Poste de vote modifié',
    'station_checkin': 'Électeur pointé à un poste',
    'registration_config_updated': "Réglages d'inscription modifiés",
    'registrations_decided': 'Inscriptions validées / refusées',
    'access_codes_generated': "Codes d'accès générés",
    'access_code_policy_changed': "Règle du code d'accès modifiée",
    'voters_imported': "Électeurs importés",
}
# Événements propres à l'institution (pas à une élection) utiles à l'audit d'un scrutin
INSTITUTION_LEVEL_ACTIONS = ('access_codes_generated', 'access_code_policy_changed', 'voters_imported')


def election_audit_queryset(election):
    from django.db.models import Q
    return AuditLog.objects.filter(
        Q(detail__election_id=election.id)
        | Q(detail__institution_id=election.institution_id, action__in=INSTITUTION_LEVEL_ACTIONS)
    ).exclude(action='vote_cast')


def integrity_digest(election, by_candidate, nul, total, voted, eligible):
    """Empreinte SHA-256 des résultats ET du contenu des bulletins.

    Elle change si un seul bulletin est ajouté, retiré ou modifié après l'édition du PV.
    """
    ballots = sorted(
        f'{b.candidate_id or 0}|{b.cast_hour.isoformat()}'
        for b in Ballot.objects.filter(election=election).only('candidate_id', 'cast_hour')
    )
    payload = {
        'election': election.id,
        'counts': {str(k): v for k, v in sorted(by_candidate.items())},
        'nul': nul, 'total': total, 'voted': voted, 'eligible': eligible,
        'ballots': sha256('\n'.join(ballots).encode()).hexdigest(),
    }
    return sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _fmt(dt):
    return timezone.localtime(dt).strftime('%d/%m/%Y %H:%M') if dt else '—'


def build_proces_verbal(election, by_candidate, nul, total, voted, eligible, is_open, digest, events):
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm, topMargin=1.8 * cm, bottomMargin=1.8 * cm,
                            title=f'Procès-verbal — {election.title}', author='VES')
    styles = getSampleStyleSheet()
    h1 = ParagraphStyle('h1', parent=styles['Title'], fontSize=18, spaceAfter=4)
    h2 = ParagraphStyle('h2', parent=styles['Heading2'], fontSize=12, spaceBefore=14, spaceAfter=6, textColor=colors.HexColor('#0b3d91'))
    body = ParagraphStyle('body', parent=styles['BodyText'], fontSize=10, leading=14)
    small = ParagraphStyle('small', parent=body, fontSize=8, leading=10, textColor=colors.HexColor('#444444'))
    mono = ParagraphStyle('mono', parent=small, fontName='Courier', fontSize=8)
    banner_color = colors.HexColor('#b45309') if is_open else colors.HexColor('#166534')
    banner = ParagraphStyle('banner', parent=body, alignment=TA_CENTER, textColor=colors.white, backColor=banner_color, fontSize=11, leading=18, spaceAfter=10)

    def table(data, widths, header=True):
        t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
        style = [('FONTSIZE', (0, 0), (-1, -1), 9), ('GRID', (0, 0), (-1, -1), 0.4, colors.HexColor('#999999')),
                 ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'), ('TOPPADDING', (0, 0), (-1, -1), 4), ('BOTTOMPADDING', (0, 0), (-1, -1), 4)]
        if header:
            style += [('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#e8eefb')), ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold')]
        t.setStyle(TableStyle(style))
        return t

    story = [Paragraph('PROCÈS-VERBAL DE SCRUTIN', h1), Paragraph(election.institution.name, ParagraphStyle('c', parent=body, alignment=TA_CENTER, fontSize=12)), Spacer(1, 8)]
    story.append(Paragraph('PROCÈS-VERBAL PROVISOIRE — élection en cours' if is_open else 'PROCÈS-VERBAL FINAL', banner))

    scrutin = 'Majoritaire à deux tours' if election.scrutin_type == 'majoritaire_2tours' else 'Majoritaire à un tour'
    story.append(Paragraph('Élection', h2))
    story.append(table([
        ['Intitulé', Paragraph(election.title, body)], ['Type de scrutin', scrutin], ['Tour', str(election.current_round)],
        ['Ouverture', _fmt(election.start)], ['Clôture', _fmt(election.end)], ['Document édité le', _fmt(timezone.now())],
    ], [4.5 * cm, 12.5 * cm], header=False))

    story.append(Paragraph('Participation', h2))
    rate = f'{voted / eligible * 100:.2f} %' if eligible else '—'
    story.append(table([
        ['Électeurs inscrits (éligibles)', str(eligible)], ['Votants (émargements)', str(voted)], ['Taux de participation', rate],
        ['Abstentions', str(max(eligible - voted, 0))], ['Bulletins dans l\'urne', str(total)], ['Votes nuls / blancs', str(nul)],
    ], [8.5 * cm, 8.5 * cm], header=False))

    story.append(Paragraph('Résultats par candidat', h2))
    rows = [['Candidat', 'Voix', '% des bulletins']]
    for cand in election.candidates.order_by('number', 'id'):
        n = by_candidate.get(cand.id, 0)
        rows.append([Paragraph((f'N° {cand.number} — ' if cand.number else '') + cand.name, body), str(n), f'{n / total * 100:.2f} %' if total else '0.00 %'])
    rows.append(['Votes nuls / blancs', str(nul), f'{nul / total * 100:.2f} %' if total else '0.00 %'])
    story.append(table(rows, [9 * cm, 3.5 * cm, 4.5 * cm]))
    if election.finalized_winner and not is_open:
        story.append(Spacer(1, 8))
        story.append(Paragraph(f'<b>Candidat proclamé élu :</b> {election.finalized_winner.name}', body))

    story.append(Paragraph("Journal des opérations (extrait)", h2))
    if events:
        rows = [['Date', 'Opération', 'Acteur', 'Précision']]
        for ev in events[:40]:
            extra = ''
            if isinstance(ev.detail, dict):
                if ev.detail.get('reason'):
                    extra = f"Motif : {ev.detail['reason']}"
                elif ev.detail.get('candidate_name'):
                    extra = ev.detail['candidate_name']
            rows.append([_fmt(ev.timestamp), ACTION_LABELS.get(ev.action, ev.action), ev.actor or '—', Paragraph(extra, small)])
        story.append(table(rows, [3.2 * cm, 5 * cm, 3.3 * cm, 5.5 * cm]))
    else:
        story.append(Paragraph('Aucune opération enregistrée.', body))

    story.append(Paragraph("Empreinte d'intégrité (SHA-256)", h2))
    story.append(Paragraph(digest, mono))
    story.append(Paragraph("Cette empreinte résume les résultats et le contenu de tous les bulletins au moment de l'édition. "
                           "Si un bulletin est ajouté, retiré ou modifié par la suite, l'empreinte recalculée dans VES sera différente.", small))

    story.append(Spacer(1, 26))
    sign = Table([['Le président de la commission électorale', 'Les scrutateurs'], ['\n\n\n', '\n\n\n']], colWidths=[8.5 * cm, 8.5 * cm])
    sign.setStyle(TableStyle([('FONTSIZE', (0, 0), (-1, -1), 9), ('LINEBELOW', (0, 1), (-1, 1), 0.5, colors.black), ('ALIGN', (0, 0), (-1, 0), 'CENTER')]))
    story.append(sign)

    def footer(canvas, doc_):
        canvas.saveState()
        canvas.setFont('Helvetica', 7)
        canvas.setFillColor(colors.HexColor('#666666'))
        canvas.drawString(2 * cm, 1 * cm, f'VES — {election.title} — empreinte {digest[:16]}…')
        canvas.drawRightString(A4[0] - 2 * cm, 1 * cm, f'Page {doc_.page}')
        canvas.restoreState()

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()


def build_emargement(election, title, rows, columns, signature_label='Signature'):
    """Feuille d'émargement : numéro, identité et colonne de signature. `rows` = liste de listes (sans numéro)."""
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=1.6 * cm, rightMargin=1.6 * cm, topMargin=1.6 * cm, bottomMargin=1.6 * cm,
                            title=title, author='VES')
    styles = getSampleStyleSheet()
    h1 = ParagraphStyle('h1', parent=styles['Title'], fontSize=15, spaceAfter=2)
    body = ParagraphStyle('b', parent=styles['BodyText'], fontSize=9, leading=12)
    story = [Paragraph(title, h1),
             Paragraph(f'{election.institution.name} — {election.title}', ParagraphStyle('c', parent=body, alignment=TA_CENTER)),
             Paragraph(f'Édité le {_fmt(timezone.now())} — {len(rows)} ligne(s)', ParagraphStyle('c2', parent=body, alignment=TA_CENTER, textColor=colors.HexColor('#555555'))),
             Spacer(1, 10)]
    data = [['N°'] + columns + [signature_label]]
    for i, row in enumerate(rows, 1):
        data.append([str(i)] + [Paragraph(str(c), body) if isinstance(c, str) and len(c) > 22 else c for c in row] + [''])
    widths = [1.1 * cm] + [(18 - 1.1 - 5.2) * cm / len(columns)] * len(columns) + [5.2 * cm]
    table = Table(data, colWidths=widths, repeatRows=1, rowHeights=[0.7 * cm] + [0.95 * cm] * (len(data) - 1))
    table.setStyle(TableStyle([
        ('FONTSIZE', (0, 0), (-1, -1), 9), ('GRID', (0, 0), (-1, -1), 0.4, colors.HexColor('#888888')),
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#e8eefb')), ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
    ]))
    story.append(table)
    story.append(Spacer(1, 18))
    story.append(Paragraph('Le président du bureau : ______________________   Date et heure de clôture : ______________________', body))

    def footer(canvas, doc_):
        canvas.saveState()
        canvas.setFont('Helvetica', 7)
        canvas.setFillColor(colors.HexColor('#666666'))
        canvas.drawString(1.6 * cm, 0.9 * cm, f'VES — {title}')
        canvas.drawRightString(A4[0] - 1.6 * cm, 0.9 * cm, f'Page {doc_.page}')
        canvas.restoreState()

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()
