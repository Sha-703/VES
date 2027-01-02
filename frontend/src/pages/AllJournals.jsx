import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getElections, getElectionAudit, downloadProcesVerbal, saveBlob, errorDetail } from '../services/api';
import { Alert } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

const fmtDate = (ts) => new Date(ts).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Vue d'ensemble du journal d'audit et des PV, groupés par élection. */
export default function AllJournals() {
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    if (!localStorage.getItem('token')) { navigate('/institution/login'); return; }
    let cancelled = false;
    (async () => {
      try {
        const elections = (await getElections()).data || [];
        const data = await Promise.all(elections.map(async (election) => {
          try {
            const res = await getElectionAudit(election.id);
            return { election, audit: res.data || null };
          } catch (err) {
            return { election, audit: null };
          }
        }));
        if (!cancelled) setRows(data);
      } catch (err) {
        if (!cancelled) setError('Impossible de charger les journaux.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [navigate]);

  const downloadPV = async (election) => {
    setBusyId(election.id);
    setError('');
    try {
      const res = await downloadProcesVerbal(election.id);
      saveBlob(res.data, `proces-verbal-election-${election.id}.pdf`);
    } catch (err) {
      setError(await errorDetail(err, 'Téléchargement du PV impossible.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="manage-rows">
      <section className="admin-card manage-card">
        <div className="manage-card-head">
          <div>
            <h2 className="manage-card-title">Journal & PV par élection</h2>
            <p className="manage-card-desc">{rows.length} élection(s) · traçabilité et procès-verbaux</p>
          </div>
          <button type="button" className="btn-primary btn-small" onClick={() => navigate('/institution/election/new')}>+ Créer une élection</button>
        </div>
      </section>

      {error && <Alert type="error">{error}</Alert>}
      {loading && <LoadingBlock message="Chargement des journaux…" />}

      {!loading && rows.length === 0 && (
        <section className="admin-card manage-card">
          <p className="manage-card-desc">Aucune élection pour le moment.</p>
        </section>
      )}

      {!loading && rows.map(({ election, audit }) => {
        const events = audit?.events || [];
        return (
          <section className="admin-card manage-card" key={election.id}>
            <div className="manage-card-head">
              <div>
                <h2 className="manage-card-title">{election.title}</h2>
                <p className="manage-card-desc">
                  {events.length} opération(s) · {audit?.votes_recorded ?? 0} vote(s) enregistré(s)
                </p>
              </div>
              <div className="btn-row">
                <button type="button" className="btn-secondary btn-small" disabled={busyId === election.id} onClick={() => downloadPV(election)}>
                  PV (PDF)
                </button>
                <button type="button" className="btn-secondary btn-small" onClick={() => navigate(`/institution/election/${election.id}/journal`)}>
                  Voir le journal →
                </button>
              </div>
            </div>
            <div className="table-scroll">
              <table className="manage-table">
                <thead><tr><th>Date</th><th>Opération</th><th>Acteur</th></tr></thead>
                <tbody>
                  {events.slice(-5).reverse().map((e) => (
                    <tr key={e.id}>
                      <td>{fmtDate(e.timestamp)}</td>
                      <td>{e.label}</td>
                      <td>{e.actor || '—'}</td>
                    </tr>
                  ))}
                  {events.length === 0 && <tr><td colSpan={3}>Aucune opération enregistrée.</td></tr>}
                </tbody>
              </table>
            </div>
            {events.length > 5 && (
              <button type="button" className="admin-link" onClick={() => navigate(`/institution/election/${election.id}/journal`)}>
                Voir les {events.length - 5} autres opérations →
              </button>
            )}
            {audit === null && <p className="manage-card-desc">Journal indisponible pour cette élection.</p>}
          </section>
        );
      })}
    </div>
  );
}
