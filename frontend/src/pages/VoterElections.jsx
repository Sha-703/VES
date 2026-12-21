import React, { useState, useEffect } from 'react';
import { getElections, checkHasVoted } from '../services/api';
import { useNavigate, useLocation } from 'react-router-dom';
import { Alert } from '../components/FormComponents';
import { LoadingButton, LoadingBlock } from '../components/Loading';

// Dates affichées en français quel que soit le réglage du navigateur
const formatDate = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });

export default function VoterElections() {
  const location = useLocation();
  const justVoted = Boolean(location.state?.voted);
  const [ballots, setBallots] = useState([]);
  const [elections, setElections] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [participatingId, setParticipatingId] = useState(null);
  const navigate = useNavigate();
  const voterName = localStorage.getItem('voter_name');

  useEffect(() => {
    const voterId = localStorage.getItem('voter_id');
    if (!voterId) {
      navigate('/voter/login');
      return;
    }
    const institutionId = localStorage.getItem('institution_id');
    loadBallots(institutionId);
  }, []);

  const loadBallots = async (institutionId = null) => {
    setLoading(true);
    try {
      // Endpoints 'ballot' supprimés ; on liste les élections de l'institution et on affiche celles qui sont ouvertes
      const erez = await getElections(institutionId);
      const now = new Date();
      const openElections = (erez.data || []).filter(e => {

        // Préférer le champ `is_open` fourni par le backend quand il est disponible
        if (typeof e.is_open !== 'undefined') return !!e.is_open;

        // Sinon : appliquer les mêmes règles que ElectionSerializer.get_is_open côté serveur
        if (e.start && e.end) {
          const s = new Date(e.start);
          const en = new Date(e.end);
          // la date de fin est exclusive
          return s <= now && now < en;
        }
        if (e.start && !e.end) {
          const s = new Date(e.start);
          return s <= now;
        }
        // end-only or missing start -> treat as closed
        return false;
      });
      setBallots([]);
      setElections(openElections);
    } catch (err) {
      setError('Erreur de chargement');
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('voter_id');
    localStorage.removeItem('voter_token');
    localStorage.removeItem('voter_identifier');
    localStorage.removeItem('voter_name');
    localStorage.removeItem('institution_id');
    navigate('/');
  };

  const handleParticipate = async (election) => {
    const voterId = localStorage.getItem('voter_id');
    if (!voterId) {
      navigate('/voter/login');
      return;
    }

    setParticipatingId(election.id);
    try {
      const res = await checkHasVoted(voterId, election.id);
      if (res && res.data && res.data.voted) {
        setError("Vous avez déjà voté pour cette élection.");
        return;
      }
      // not voted yet — navigate to voting page
      navigate(`/voter/vote_election/${election.id}`);
    } catch (err) {
      // if the backend returns 400/404 or other, show a friendly message
      setError(err?.response?.data?.detail || 'Impossible de vérifier le statut de vote.');
    } finally {
      setParticipatingId(null);
    }
  };

  return (
    <div>
      <div className="header" style={{ padding: '20px 0' }}>
        <div className="container" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, minWidth: '200px' }}>Scrutins disponibles</h1>
          <div style={{ display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 'bold', fontSize: '0.95rem' }}>Connecté : {voterName}</span>
            <button onClick={handleLogout} className="btn-danger" style={{ padding: '8px 16px', fontSize: '0.9rem' }}>
              Déconnexion
            </button>
          </div>
        </div>
      </div>

      <div className="container">
        {justVoted && <Alert type="success">Votre vote a bien été enregistré. Merci de votre participation !</Alert>}
        {error && <Alert type="error">{error}</Alert>}

        {loading ? (
          <LoadingBlock message="Chargement des scrutins…" />
        ) : ballots.length === 0 ? (
          // S'il n'y a pas de scrutins, afficher les élections ouvertes pour permettre le vote au niveau de l'élection
          elections.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', padding: '60px 20px' }}>
              <p style={{ fontSize: '1.1rem' }}>Aucune élection disponible pour le moment</p>
            </div>
          ) : (
            <div className="grid voter-elections-grid">
              {elections.map((election) => (
                <article key={election.id} className="voter-election-card">
                  <div className="voter-election-main">
                    <div className="voter-election-header">
                      <h3 className="voter-election-title">{election.title}</h3>
                      <div className="voter-election-badges">
                        <span className="badge">{(election.candidates || []).length} candidats</span>
                      </div>
                    </div>

                    {election.description && <p className="voter-election-desc">{election.description}</p>}

                    <div className="voter-election-meta">
                      <div>🕒 {formatDate(election.start)} → {formatDate(election.end)}</div>
                    </div>
                  </div>

                  <div className="voter-election-cta">
                    <LoadingButton onClick={() => handleParticipate(election)} className="btn-primary large" loading={participatingId === election.id} loadingText="Vérification…">Participer</LoadingButton>
                  </div>
                </article>
              ))}
            </div>
          )
        ) : (
          <div className="grid voter-elections-grid">
            {ballots.map((ballot) => (
              <article key={ballot.id} className="voter-election-card">
                <div className="voter-election-main">
                  <div className="voter-election-header">
                    <h3 className="voter-election-title">{ballot.title}</h3>
                    <div className="voter-election-badges">
                      <span className="badge">{(ballot.candidates || []).length} candidats</span>
                    </div>
                  </div>

                  {ballot.description && <p className="voter-election-desc">{ballot.description}</p>}

                  <div className="voter-election-meta">
                    <div>🕒 {formatDate(ballot.start)} → {formatDate(ballot.end)}</div>
                  </div>
                </div>

                <div className="voter-election-cta">
                  <LoadingButton onClick={() => handleParticipate(ballot)} className="btn-primary large" loading={participatingId === ballot.id} loadingText="Vérification…">Participer</LoadingButton>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
