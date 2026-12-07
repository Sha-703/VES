import React, { useState } from 'react';
import { Alert } from './FormComponents';
import { downloadElectionAuditCsv, downloadProcesVerbal, errorDetail, getElectionAudit, getElectionIntegrity, saveBlob } from '../services/api';

const detailText = (d) => {
  if (!d || typeof d !== 'object') return '';
  if (d.reason) return `Motif : ${d.reason}`;
  if (d.candidate_name) return d.candidate_name;
  if (d.queued !== undefined) return `${d.queued} envoyé(s) sur ${d.pending}`;
  if (d.count !== undefined) return `${d.count} code(s)`;
  if (d.require_code !== undefined) return d.require_code ? 'exigé' : 'non exigé';
  return '';
};

/** Journal d'audit de l'élection, procès-verbal PDF et empreinte d'intégrité. */
export default function ElectionAuditLog({ electionId }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [digest, setDigest] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setError('');
    try { setData((await getElectionAudit(electionId)).data); } catch (e) { setError(await errorDetail(e)); }
  };
  const toggle = async () => { const next = !open; setOpen(next); if (next && !data) await load(); };

  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(await errorDetail(e)); } finally { setBusy(false); } };
  const pv = () => run(async () => saveBlob((await downloadProcesVerbal(electionId)).data, `proces-verbal-election-${electionId}.pdf`));
  const csv = () => run(async () => saveBlob((await downloadElectionAuditCsv(electionId)).data, `journal-audit-election-${electionId}.csv`));
  const integrity = () => run(async () => setDigest((await getElectionIntegrity(electionId)).data.digest));

  return (
    <section className="card" style={{ marginBottom: 18 }} aria-labelledby="audit-title">
      <div className="toolbar" style={{ marginBottom: open ? 12 : 0 }}>
        <h2 id="audit-title" style={{ margin: 0 }}>Traçabilité et procès-verbal</h2>
        <div className="btn-row">
          <button className="btn-primary" onClick={pv} disabled={busy}>Procès-verbal (PDF)</button>
          <button className="btn-secondary" onClick={toggle} aria-expanded={open}>{open ? 'Masquer le journal' : 'Voir le journal'}</button>
        </div>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {open && (
        <>
          <div className="btn-row" style={{ marginBottom: 10 }}>
            <button className="btn-secondary btn-small" onClick={load} disabled={busy}>Actualiser</button>
            <button className="btn-secondary btn-small" onClick={csv} disabled={busy}>Exporter (CSV)</button>
            <button className="btn-secondary btn-small" onClick={integrity} disabled={busy}>Calculer l'empreinte d'intégrité</button>
          </div>
          {digest && (
            <p style={{ fontSize: 13 }}>
              Empreinte actuelle (SHA-256) : <code style={{ wordBreak: 'break-all' }}>{digest}</code><br />
              <span className="muted">Comparez-la à celle imprimée sur le procès-verbal : si elles diffèrent, les bulletins ont changé depuis l'édition du PV.</span>
            </p>
          )}
          {!data ? <p>Chargement…</p> : (
            <>
              <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                {data.votes_recorded} vote(s) enregistré(s). Le journal n'indique jamais le choix des électeurs.
              </p>
              {data.events.length === 0 ? <p>Aucune opération enregistrée.</p> : (
                <div className="table-scroll" style={{ maxHeight: 340, overflowY: 'auto' }}>
                  <table>
                    <thead><tr><th>Date</th><th>Opération</th><th>Acteur</th><th>Précision</th></tr></thead>
                    <tbody>
                      {data.events.map((e) => (
                        <tr key={e.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{new Date(e.timestamp).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                          <td>{e.label}</td>
                          <td>{e.actor || '—'}</td>
                          <td>{detailText(e.detail)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
