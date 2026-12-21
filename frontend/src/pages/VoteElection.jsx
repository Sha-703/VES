import React, { useState, useEffect, useCallback, useRef } from 'react';
import { getElection, castVote, API_HOST } from '../services/api';
import { useParams, useNavigate } from 'react-router-dom';
import { Alert, Modal } from '../components/FormComponents';
import { LoadingButton } from '../components/Loading';

export default function VoteElection() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [election, setElection] = useState(null);
  const [selectedCandidate, setSelectedCandidate] = useState(undefined);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingElection, setLoadingElection] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirmButtonRef = useRef(null);

  const voterId = localStorage.getItem('voter_id');
  const voterToken = localStorage.getItem('voter_token');
  const voterName = localStorage.getItem('voter_name');

  useEffect(() => {
    if (!voterId || voterId === 'undefined' || voterId === 'null' || !voterToken) {
      setError("Session expirée ou identifiant électeur manquant. Veuillez vous reconnecter.");
      setTimeout(() => navigate('/voter/login'), 2000);
      return;
    }
    loadElection();
  }, []);

  // ...existing code...

  const loadElection = async () => {
    setLoadingElection(true);
    setError('');
    try {
      const res = await getElection(electionId, voterId);
      if (res.data?.voter_has_voted) {
        setError('Désolé, vous avez déjà voté pour cette élection');
        setElection(res.data);
        setLoadingElection(false);
        return;
      }
      setElection(res.data);
    } catch (err) {
      if (err?.response?.status === 404) {
          setError("Cette élection est fermée, n'est pas encore ouverte, ou vous n'y avez pas accès. Veuillez vérifier les dates d'ouverture ou contacter l'institution.");
      } else {
        setError("Erreur de chargement de l'élection. Vérifiez votre connexion ou réessayez plus tard.");
      }
    } finally {
      setLoadingElection(false);
    }
  };

  // Libellé du choix affiché dans la fenêtre de confirmation
  const selectedLabel = selectedCandidate === 'NULL'
    ? 'Vote nul'
    : (() => { const c = election?.candidates?.find((x) => x.id === selectedCandidate); return c ? `${c.number ? `N° ${c.number} — ` : ''}${c.name}` : ''; })();

  const closeConfirm = useCallback(() => { if (!loading) setConfirmOpen(false); }, [loading]);

  const askConfirmation = () => {
    if (selectedCandidate === undefined) {
      setError('Veuillez sélectionner un candidat ou choisir "Vote nul"');
      return;
    }
    setError('');
    setConfirmOpen(true);
  };

  const handleVote = async () => {
    setLoading(true);
    setError('');
    try {
      // For election-level voting, ballot_id is null and we pass election_id
      const candidateToSend = selectedCandidate === 'NULL' ? null : selectedCandidate;
      await castVote(null, candidateToSend, voterId, parseInt(electionId, 10));
      setSuccess('Votre vote a été enregistré avec succès!');
      // la liste des scrutins affiche le message de confirmation
      navigate(`/voter/receipt/${election.id}`, { state: { justVoted: true } });
    } catch (err) {
      // on referme la fenêtre pour que le message d'erreur soit visible
      setConfirmOpen(false);
      const status = err.response?.status;
      if (status === 409) {
        setError('Vous avez déjà voté pour cette élection : votre vote a bien été pris en compte une première fois.');
      } else if (status === 401) {
        setError('Votre session a expiré. Veuillez vous reconnecter.');
      } else {
        setError(err.response?.data?.detail || 'Erreur lors du vote. Veuillez réessayer.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (loadingElection) {
    return <div style={{ textAlign: 'center', padding: '40px' }}>Chargement de l'élection...</div>;
  }
  if (error && !election) {
    return (
      <div style={{ textAlign: 'center', padding: '40px' }}>
        <div style={{ color: 'red', marginBottom: 16 }}>{error}</div>
        <button onClick={() => navigate('/voter/ballots')} className="btn-primary">Retour à la liste</button>
      </div>
    );
  }
  if (!election) {
    return <div style={{ textAlign: 'center', padding: '40px' }}>Aucune donnée d'élection trouvée.</div>;
  }

  return (
    <div className="container" style={{ maxWidth: '800px', marginTop: '40px', marginBottom: '40px' }}>
      <button onClick={() => navigate('/voter/ballots')} className="btn-secondary" style={{ marginBottom: '20px' }}>
        ← Retour
      </button>

      <div className="card">
        <h1>{election.title}</h1>
        <p>{election.description}</p>
        <p style={{ marginTop: '20px', fontSize: '0.9rem', color: '#666' }}><strong>Connecté : </strong>{voterName}</p>
      </div>

      {error && <Alert type="error">{error}</Alert>}
      {success && <Alert type="success">{success}</Alert>}

      {election.current_round > 1 && (
        <div style={{ marginTop: 16 }}><Alert type="info"><strong>Second tour.</strong> Seuls les candidats qualifiés sont proposés. Même si vous avez voté au premier tour, vous pouvez voter à nouveau.</Alert></div>
      )}
      <div className="card" style={{ marginTop: '30px' }}>
        {/* Un seul groupe de boutons radio : navigable au clavier (flèches), annoncé correctement par les lecteurs d'écran */}
        <fieldset className="vote-fieldset">
          <legend>🗳️ Sélectionnez votre candidat</legend>
          <div className="vote-options">
            {election.candidates?.map((candidate) => (
              <label
                key={candidate.id}
                className={`vote-option${selectedCandidate === candidate.id ? ' is-selected' : ''}`}
              >
                {candidate.photo && (
                  <img
                    src={candidate.photo.startsWith('http') || candidate.photo.startsWith('blob:') ? candidate.photo : `${API_HOST}${candidate.photo}`}
                    alt=""
                    loading="lazy"
                  />
                )}
                <span className="vote-option__body">
                  <span className="vote-option__name">{candidate.number ? `N° ${candidate.number} — ` : ''}{candidate.name}</span>
                  {candidate.position && <span className="vote-option__meta">{candidate.position}</span>}
                  {candidate.bio && <span className="vote-option__meta">{candidate.bio}</span>}
                </span>
                <input
                  type="radio"
                  name="candidate"
                  value={candidate.id}
                  checked={selectedCandidate === candidate.id}
                  onChange={() => setSelectedCandidate(candidate.id)}
                />
              </label>
            ))}
            <label className={`vote-option${selectedCandidate === 'NULL' ? ' is-selected' : ''}`}>
              <span className="vote-option__body">
                <span className="vote-option__name">Vote nul</span>
                <span className="vote-option__meta">Pour exprimer un vote blanc ou nul, choisissez cette option.</span>
              </span>
              <input
                type="radio"
                name="candidate"
                value="NULL"
                checked={selectedCandidate === 'NULL'}
                onChange={() => setSelectedCandidate('NULL')}
              />
            </label>
          </div>
        </fieldset>
      </div>

      <LoadingButton
        onClick={askConfirmation}
        disabled={!selectedCandidate}
        loading={loading}
        loadingText="Envoi…"
        className="btn-success"
        style={{ width: '100%', marginTop: '30px', padding: '16px', fontSize: '1.1rem', fontWeight: 'bold' }}
      >
        ✓ Valider mon choix
      </LoadingButton>

      <Modal title="Confirmer votre vote" open={confirmOpen} onClose={closeConfirm} initialFocusRef={confirmButtonRef}>
        <p style={{ color: 'var(--dark)', marginBottom: 8 }}>Vous allez voter pour :</p>
        <p style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--dark)', marginBottom: 12 }}>{selectedLabel}</p>
        <p style={{ marginBottom: 20 }}>
          <strong>Attention :</strong> ce choix est définitif. Une fois validé, vous ne pourrez plus le modifier.
        </p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button className="btn-secondary" onClick={closeConfirm} disabled={loading} style={{ flex: '1 1 160px' }}>
            Modifier mon choix
          </button>
          <LoadingButton ref={confirmButtonRef} className="btn-success" onClick={handleVote} loading={loading} loadingText="Enregistrement…" style={{ flex: '1 1 160px' }}>
            Valider définitivement
          </LoadingButton>
        </div>
      </Modal>
    </div>
  );
}
