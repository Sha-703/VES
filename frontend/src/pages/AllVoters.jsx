import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getElections, getVoters } from '../services/api';
import { Alert } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

/** Vue d'ensemble des électeurs, groupés par élection. */
export default function AllVoters() {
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
            const res = await getVoters(election.id);
            return { election, voters: res.data || [] };
          } catch (err) {
            return { election, voters: null };
          }
        }));
        if (!cancelled) setRows(data);
      } catch (err) {
        if (!cancelled) setError('Impossible de charger les électeurs.');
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
            <h2 className="manage-card-title">Électeurs par élection</h2>
            <p className="manage-card-desc">{rows.length} élection(s) · listes électorales isolées par scrutin</p>
          </div>
          <button type="button" className="btn-primary btn-small" onClick={() => navigate('/institution/election/new')}>+ Créer une élection</button>
        </div>
      </section>

      {error && <Alert type="error">{error}</Alert>}
      {loading && <LoadingBlock message="Chargement des électeurs…" />}

      {!loading && rows.length === 0 && (
        <section className="admin-card manage-card">
          <p className="manage-card-desc">Aucune élection pour le moment.</p>
        </section>
      )}

      {!loading && rows.map(({ election, voters }) => {
        const list = voters || [];
        return (
          <section className="admin-card manage-card" key={election.id}>
            <div className="manage-card-head">
              <div>
                <h2 className="manage-card-title">{election.title}</h2>
                <p className="manage-card-desc">
                  {election.scrutin_type === 'majoritaire_2tours' ? 'Majoritaire 2 tours' : 'Majoritaire 1 tour'}
                  {' · '}{list.length} électeur(s)
                </p>
              </div>
              <button type="button" className="btn-secondary btn-small" onClick={() => navigate(`/institution/election/${election.id}/voters`)}>
                Voir toute la liste →
              </button>
            </div>
            <div className="table-scroll">
              <table className="manage-table">
                <thead><tr><th>Identifiant</th><th>Nom</th><th>Éligible</th></tr></thead>
                <tbody>
                  {list.slice(0, 5).map((v) => (
                    <tr key={v.id}>
                      <td>{v.identifier}</td>
                      <td>{v.name || '—'}</td>
                      <td>{v.eligible ? 'Oui' : 'Non'}</td>
                    </tr>
                  ))}
                  {list.length === 0 && <tr><td colSpan={3}>Aucun électeur pour cette élection.</td></tr>}
                </tbody>
              </table>
            </div>
            {list.length > 5 && (
              <button type="button" className="admin-link" onClick={() => navigate(`/institution/election/${election.id}/voters`)}>
                Afficher les {list.length - 5} autres électeurs →
              </button>
            )}
            {voters === null && <p className="manage-card-desc">Liste indisponible pour cette élection.</p>}
          </section>
        );
      })}
    </div>
  );
}
