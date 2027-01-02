import React, { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Alert } from '../components/FormComponents';
import { LoadingButton, LoadingBlock } from '../components/Loading';
import {
  downloadElectionAuditCsv, downloadProcesVerbal, errorDetail,
  getElectionAudit, getElectionIntegrity, getElections, saveBlob,
} from '../services/api';

const detailText = (d) => {
  if (!d || typeof d !== 'object') return '';
  if (d.reason) return `Motif : ${d.reason}`;
  if (d.candidate_name) return d.candidate_name;
  if (d.queued !== undefined) return `${d.queued} envoyé(s) sur ${d.pending}`;
  if (d.count !== undefined) return `${d.count} code(s)`;
  if (d.require_code !== undefined) return d.require_code ? 'exigé' : 'non exigé';
  return '';
};

/** Page dédiée : journal d'audit, procès-verbal PDF et empreinte d'intégrité. */
export default function ElectionAuditPage() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [elections, setElections] = useState([]);
  const [digest, setDigest] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 20;

  const load = useCallback(async () => {
    setError('');
    try { setData((await getElectionAudit(electionId)).data); } catch (e) { setError(await errorDetail(e)); }
  }, [electionId]);

  useEffect(() => {
    setData(null);
    setDigest('');
    setPage(1);
    load();
    getElections().then((r) => setElections(r.data || [])).catch(() => {});
  }, [load]);

  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(await errorDetail(e)); } finally { setBusy(false); } };
  const pv = () => run(async () => saveBlob((await downloadProcesVerbal(electionId)).data, `proces-verbal-election-${electionId}.pdf`));
  const csv = () => run(async () => saveBlob((await downloadElectionAuditCsv(electionId)).data, `journal-audit-election-${electionId}.csv`));
  const integrity = () => run(async () => setDigest((await getElectionIntegrity(electionId)).data.digest));

  return (
    <div className="container manage-page">
      <header className="election-hero">
        <div className="election-hero__row">
          <button onClick={() => navigate('/institution/journal')} className="election-hero__back">← Toutes les élections</button>
          <div className="election-hero__group">
            <h1 className="election-hero__title">Journal d'audit</h1>
            <div className="election-hero__meta">
              {data && <span className="election-hero__stat"><span>Votes</span><strong>{data.votes_recorded}</strong></span>}
            </div>
          </div>
        </div>
        <div className="candidates-election-switch">
          <label htmlFor="journal-election-select">Changer d'élection</label>
          <select
            id="journal-election-select"
            className="dash-select"
            value={electionId}
            onChange={(e) => navigate(`/institution/election/${e.target.value}/journal`)}
          >
            {elections.map((el) => <option key={el.id} value={el.id}>{el.title}</option>)}
          </select>
        </div>
        <p className="election-hero__desc">Traçabilité des opérations · le journal n'enregistre jamais le choix des électeurs.</p>
        <div className="election-hero__actions">
          <LoadingButton className="hero-action btn-primary" loading={busy} onClick={load}>Actualiser</LoadingButton>
          <LoadingButton className="hero-action btn-secondary" loading={busy} onClick={csv}>Exporter (CSV)</LoadingButton>
          <LoadingButton className="hero-action btn-secondary" loading={busy} onClick={integrity}>Empreinte d'intégrité</LoadingButton>
          <LoadingButton className="hero-action btn-primary" loading={busy} onClick={pv}>Procès-verbal (PDF)</LoadingButton>
        </div>
      </header>

      {error && <Alert type="error">{error}</Alert>}

      {digest && (
        <div className="card manage-card" style={{ marginBottom: 16 }}>
          <h2 className="manage-card-title">Empreinte actuelle (SHA-256)</h2>
          <code style={{ wordBreak: 'break-all', fontSize: 12 }}>{digest}</code>
          <p className="manage-card-desc">Comparez-la à celle du procès-verbal : si elles diffèrent, les bulletins ont changé depuis son édition.</p>
        </div>
      )}

      <section className="card manage-card">
        <h2 className="manage-card-title">Opérations enregistrées</h2>
        {!data ? <LoadingBlock message="Chargement du journal…" /> : data.events.length === 0 ? (
          <p className="manage-card-desc">Aucune opération enregistrée.</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Date</th><th>Opération</th><th>Acteur</th><th>Précision</th></tr></thead>
              <tbody>
                {data.events.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((e) => (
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
        {data && data.events.length > PAGE_SIZE && (
          <div className="audit-pager">
            <button className="btn-secondary btn-small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Précédent</button>
            <span>Page {page} / {Math.ceil(data.events.length / PAGE_SIZE)}</span>
            <button className="btn-secondary btn-small" disabled={page >= Math.ceil(data.events.length / PAGE_SIZE)} onClick={() => setPage((p) => p + 1)}>Suivant →</button>
          </div>
        )}
      </section>
    </div>
  );
}
