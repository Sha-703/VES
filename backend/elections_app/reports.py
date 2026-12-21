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
    'station_sync': 'Synchronisation d\'un poste hors ligne',
    'registration_config_updated': "Réglages d'inscription modifiés",
    'registrations_decided': 'Inscriptions validées / refusées',
    'paper_bureau_created': 'Bureau papier créé',
    'paper_bureau_deleted': 'Bureau papier supprimé',
    'paper_entry': 'Saisie des résultats papier',
    'paper_bureau_validated': 'Bureau papier validé (double saisie concordante)',
    'paper_bureau_conflict': 'Divergence entre les deux saisies',
    'paper_bureau_resolved': 'Résultat papier arbitré par l’organisateur',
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


def integrity_digest(election, rounds):
    """Empreinte SHA-256 des résultats ET du contenu des bulletins, de TOUS les tours.

    Elle change si un seul bulletin est ajouté, retiré ou modifié après l'édition du PV.
    `rounds` : liste de dicts {round, by_candidate, nul, total, voted, eligible}.
    """
    from elections_app.models import PaperResult
    ballots = sorted(
        f'{b.round}|{b.candidate_id or 0}|{b.cast_hour.isoformat()}'
        for b in Ballot.objects.filter(election=election).only('round', 'candidate_id', 'cast_hour')
    )
    paper_lines = []
    for r in PaperResult.objects.filter(bureau__election=election, bureau__status='validated').select_related('bureau').prefetch_related('lines'):
        paper_lines.append(f"{r.bureau.round}|{r.bureau.name}|nul={r.null_votes}|sig={r.signatures}|pv={r.pv_number}|"
                           + ','.join(f'{l.candidate_id}:{l.votes}' for l in sorted(r.lines.all(), key=lambda l: l.candidate_id)))
    payload = {
        'election': election.id,
        'rounds': [{
            'round': rd['round'], 'counts': {str(k): v for k, v in sorted(rd['by_candidate'].items())},
            'nul': rd['nul'], 'total': rd['total'], 'voted': rd['voted'], 'eligible': rd['eligible'],
        } for rd in rounds],
        'paper': sha256('\n'.join(sorted(paper_lines)).encode()).hexdigest(),
        'ballots': sha256('\n'.join(ballots).encode()).hexdigest(),
    }
    return sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _fmt(dt):
    return timezone.localtime(dt).strftime('%d/%m/%Y %H:%M') if dt else '—'


def build_proces_verbal(election, rounds, is_open, digest, events):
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

    from elections_app.models import PaperBureau
    from elections_app.rounds import active_candidates, round_window
    multi = len(rounds) > 1
    scrutin = 'Majoritaire à deux tours' if election.scrutin_type == 'majoritaire_2tours' else 'Majoritaire à un tour'
    story.append(Paragraph('Élection', h2))
    info = [['Intitulé', Paragraph(election.title, body)], ['Type de scrutin', scrutin], ['Tour en cours', str(election.current_round)]]
    for rd in rounds:
        start, end = round_window(election, rd['round'])
        info.append([f"Tour {rd['round']}" if multi else 'Vote', f'du {_fmt(start)} au {_fmt(end)}'])
    info.append(['Document édité le', _fmt(timezone.now())])
    story.append(table(info, [4.5 * cm, 12.5 * cm], header=False))

    for rd in rounds:
        r, by_candidate, nul, total, voted, eligible, detail = rd['round'], rd['by_candidate'], rd['nul'], rd['total'], rd['voted'], rd['eligible'], rd['detail']
        suffix = f' — Tour {r}' if multi else ''
        story.append(Paragraph(f'Participation{suffix}', h2))
        rate = f'{voted / eligible * 100:.2f} %' if eligible else '—'
        story.append(table([
            ['Électeurs inscrits (éligibles)', str(eligible)], ['Votants (émargements)', str(voted)], ['Taux de participation', rate],
            ['Abstentions', str(max(eligible - voted, 0))], ['Bulletins dans l\'urne', str(total)], ['Votes nuls / blancs', str(nul)],
        ], [8.5 * cm, 8.5 * cm], header=False))

        story.append(Paragraph(f'Résultats par candidat{suffix}', h2))
        paper = detail.get('paper') if detail else None
        has_paper = bool(paper and paper['bureaus_total'])
        rows = [['Candidat', 'Électronique', 'Papier', 'Total', '%']] if has_paper else [['Candidat', 'Voix', '% des bulletins']]
        for cand in active_candidates(election, r).order_by('number', 'id'):
            n = by_candidate.get(cand.id, 0)
            label = Paragraph((f'N° {cand.number} — ' if cand.number else '') + cand.name, body)
            pct = f'{n / total * 100:.2f} %' if total else '0.00 %'
            if has_paper:
                rows.append([label, str(detail['online_by'].get(cand.id, 0)), str(paper['by_candidate'].get(cand.id, 0)), str(n), pct])
            else:
                rows.append([label, str(n), pct])
        nul_pct = f'{nul / total * 100:.2f} %' if total else '0.00 %'
        if has_paper:
            rows.append(['Votes nuls / blancs', str(detail['online_nul']), str(paper['nul']), str(nul), nul_pct])
            story.append(table(rows, [6.4 * cm, 2.6 * cm, 2.6 * cm, 2.6 * cm, 2.8 * cm]))
        else:
            rows.append(['Votes nuls / blancs', str(nul), nul_pct])
            story.append(table(rows, [9 * cm, 3.5 * cm, 4.5 * cm]))
        if has_paper and paper['bureaus_validated'] < paper['bureaus_total']:
            story.append(Spacer(1, 6))
            story.append(Paragraph(f"<b>Résultats provisoires :</b> {paper['bureaus_validated']} bureau(x) papier validé(s) sur {paper['bureaus_total']}.", body))

        if has_paper:
            story.append(Paragraph(f'Bureaux de vote papier{suffix}', h2))
            brows = [['Bureau', 'Statut', 'Validation', 'Bulletins', 'Signatures', 'N° PV']]
            bureaus = PaperBureau.objects.filter(election=election, round=r).order_by('id')
            for b in bureaus:
                res = getattr(b, 'result', None) if b.status == 'validated' else None
                brows.append([Paragraph(b.name, body), {'validated': 'Validé', 'conflict': 'Divergence', 'open': 'En cours'}[b.status],
                              ('Double saisie' if res and res.validated_by == 'double_entry' else ('Arbitrage organisateur' if res else '—')),
                              str(res.null_votes + sum(l.votes for l in res.lines.all())) if res else '—',
                              str(res.signatures) if res and res.signatures is not None else '—', res.pv_number if res and res.pv_number else '—'])
            story.append(table(brows, [4.4 * cm, 2.3 * cm, 3.4 * cm, 2.2 * cm, 2.4 * cm, 2.3 * cm]))
            for b in bureaus.filter(status='validated'):
                if b.result.validated_by == 'organizer':
                    story.append(Paragraph(f'Arbitrage « {b.name} » : {b.result.override_reason}', small))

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
