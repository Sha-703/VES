import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getElections, getElectionResults } from '../services/api';
import { Alert } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

const STATUS_LABELS = {
  no_votes: 'Aucun vote',
  single_round_result: '1er tour terminé',
  first_round_elected: 'Élu au 1er tour',
  second_round_required: '2e tour nécessaire',
  second_round_held: '2e tour terminé',
  second_round_result: 'Élu au 2e tour',
  tie: 'Égalité',
};

/** Vue d'ensemble des résultats, groupés par élection. */
export default function AllResults() {
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!localStorage.getItem('token')) { navigate('/institution/login'); return; }
    let cancelled = false;
    (async () => {
      try {
        const elections = (await getElections()).data || [];
        const data = await Promise.all(elections.map(async (election) => {
          try {
            const res = await getElectionResults(election.id);
            return { election, results: res.data || {} };
          } catch (err) {
            return { election, results: null };
          }
        }));
        if (!cancelled) setRows(data);
      } catch (err) {
        if (!cancelled) setError('Impossible de charger les résultats.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [navigate]);

  return (
    <div className="manage-rows">
      <section className="admin-card manage-card">
        <div className="manage-card-head">
          <div>
            <h2 className="manage-card-title">Résultats par élection</h2>
            <p className="manage-card-desc">{rows.length} élection(s) · participation et classement de chaque scrutin</p>
          </div>
          <button type="button" className="btn-primary btn-small" onClick={() => navigate('/institution/election/new')}>+ Créer une élection</button>
        </div>
      </section>

      {error && <Alert type="error">{error}</Alert>}
      {loading && <LoadingBlock message="Chargement des résultats…" />}

      {!loading && rows.length === 0 && (
        <section className="admin-card manage-card">
          <p className="manage-card-desc">Aucune élection pour le moment.</p>
        </section>
      )}

      {!loading && rows.map(({ election, results }) => {
        const r = results || {};
        const candidates = (r.candidates || []).filter((c) => c.candidate_id !== null).slice(0, 5);
        const winner = r.winner?.candidate_name || r.finalized_winner?.name
          || (typeof r.finalized_winner === 'string' ? r.finalized_winner : null);
        return (
          <section className="admin-card manage-card" key={election.id}>
            <div className="overview-card-head">
              <div className="overview-card-head__text">
                <div className="overview-card-head__title-row">
                  <h2 className="manage-card-title">{election.title}</h2>
                  {r.status && <span className={`overview-badge overview-badge--${r.status}`}>{STATUS_LABELS[r.status] || r.status}</span>}
                </div>
                <p className="manage-card-desc">
                  {election.scrutin_type === 'majoritaire_2tours' ? 'Majoritaire 2 tours' : 'Majoritaire 1 tour'}
                  {' · Tour '}{r.round || 1}
                </p>
              </div>
              <button type="button" className="btn-secondary btn-small" onClick={() => navigate(`/institution/election/${election.id}/results`)}>
                Voir les résultats →
              </button>
            </div>
            <div className="overview-kpis">
              <div className="overview-kpi overview-kpi--blue">
                <span className="overview-kpi__icon" aria-hidden="true">📈</span>
                <div><span className="overview-kpi__label">Participation</span><strong className="overview-kpi__value">{r.participation_rate ?? 0}%</strong></div>
              </div>
              <div className="overview-kpi overview-kpi--green">
                <span className="overview-kpi__icon" aria-hidden="true">🗳️</span>
                <div><span className="overview-kpi__label">Votants</span><strong className="overview-kpi__value">{r.voted_voters ?? r.total_votes ?? 0}</strong></div>
              </div>
              <div className="overview-kpi overview-kpi--violet">
                <span className="overview-kpi__icon" aria-hidden="true">👥</span>
                <div><span className="overview-kpi__label">Électeurs</span><strong className="overview-kpi__value">{r.eligible_voters ?? 0}</strong></div>
              </div>
              <div className="overview-kpi overview-kpi--gold">
                <span className="overview-kpi__icon" aria-hidden="true">🏆</span>
                <div>
                  <span className="overview-kpi__label">En tête / Élu</span>
                  <strong className="overview-kpi__value overview-kpi__value--name">{winner || '—'}</strong>
                </div>
              </div>
            </div>
            {candidates.length > 0 && (
              <div className="table-scroll">
                <table className="manage-table">
                  <thead><tr><th>N°</th><th>Candidat</th><th>Voix</th><th>%</th></tr></thead>
                  <tbody>
                    {candidates.map((c) => (
                      <tr key={c.candidate_id}>
                        <td>{c.number ?? '—'}</td>
                        <td>{c.candidate_name}</td>
                        <td>{c.votes ?? 0}</td>
                        <td>{c.percent ?? 0}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!results && <p className="manage-card-desc">Résultats indisponibles pour cette élection.</p>}
          </section>
        );
      })}
    </div>
  );
}
