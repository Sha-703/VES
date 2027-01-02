import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getElections } from '../services/api';
import { Alert } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

/** Vue d'ensemble des candidats, groupés par élection. */
export default function AllCandidates() {
  const navigate = useNavigate();
  const [elections, setElections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!localStorage.getItem('token')) { navigate('/institution/login'); return; }
    getElections()
      .then((r) => setElections(r.data || []))
      .catch(() => setError('Impossible de charger les élections.'))
      .finally(() => setLoading(false));
  }, [navigate]);

  const totalCandidates = elections.reduce((sum, e) => sum + (e.candidates?.length || 0), 0);

  return (
    <div className="manage-rows">
      <section className="admin-card manage-card">
        <div className="manage-card-head">
          <div>
            <h2 className="manage-card-title">Candidats par élection</h2>
            <p className="manage-card-desc">{elections.length} élection(s) · {totalCandidates} candidat(s) au total</p>
          </div>
          <button type="button" className="btn-primary btn-small" onClick={() => navigate('/institution/election/new')}>+ Créer une élection</button>
        </div>
      </section>

      {error && <Alert type="error">{error}</Alert>}
      {loading && <LoadingBlock message="Chargement des candidats…" />}

      {!loading && elections.length === 0 && (
        <section className="admin-card manage-card">
          <p className="manage-card-desc">Aucune élection pour le moment. Créez une élection pour ajouter des candidats.</p>
        </section>
      )}

      {!loading && elections.map((e) => {
        const list = e.candidates || [];
        return (
          <section className="admin-card manage-card" key={e.id}>
            <div className="manage-card-head">
              <div>
                <h2 className="manage-card-title">{e.title}</h2>
                <p className="manage-card-desc">
                  {e.scrutin_type === 'majoritaire_2tours' ? 'Majoritaire 2 tours' : 'Majoritaire 1 tour'}
                  {' · '}{list.length} candidat(s)
                  {e.locked ? ' · 🔒 verrouillée' : ''}
                </p>
              </div>
              <button type="button" className="btn-secondary btn-small" onClick={() => navigate(`/institution/election/${e.id}/candidates`)}>
                Gérer les candidats →
              </button>
            </div>
            <div className="table-scroll">
              <table className="manage-table">
                <thead><tr><th>N°</th><th>Candidat</th><th>Poste</th></tr></thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id}>
                      <td>{c.number ?? '—'}</td>
                      <td>{c.name}</td>
                      <td>{c.position || '—'}</td>
                    </tr>
                  ))}
                  {list.length === 0 && <tr><td colSpan={3}>Aucun candidat pour cette élection.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
