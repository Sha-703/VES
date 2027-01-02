import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getElection, getElections, addCandidate, updateCandidate, deleteCandidate, errorDetail } from '../services/api';
import { CandidateCard, CandidateForm, Alert, Modal, Pagination } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

export default function ManageCandidates() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [election, setElection] = useState(null);
  const [elections, setElections] = useState([]);
  const [error, setError] = useState('');
  const [editingCandidate, setEditingCandidate] = useState(null);
  const [filters, setFilters] = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [candidateToDelete, setCandidateToDelete] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const PAGE_SIZE = 5;
  const confirmRef = React.useRef(null);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return navigate('/institution/login');
    setElection(null);
    setEditingCandidate(null);
    setError('');
    loadElection();
    getElections().then((r) => setElections(r.data || [])).catch(() => {});
  }, [electionId, navigate]);

  const loadElection = async () => {
    try {
      const res = await getElection(electionId);
      setElection(res.data);
    } catch (err) {
      setError('Erreur de chargement');
    }
  };

  const handleAdd = async (form) => {
    setIsLoading(true);
    setLoadingMessage('Ajout du candidat…');
    setError('');
    try {
      const resp = await addCandidate(electionId, form.name, form.bio, form.position, form.photo);
      if (resp.data && election) {
        setElection((prev) => ({ ...prev, candidates: [...(prev.candidates || []), resp.data] }));
      } else {
        await loadElection();
      }
      setLoadingMessage('Candidat ajouté.');
    } catch (err) {
      setError(await errorDetail(err, "Erreur lors de l'ajout du candidat"));
      setLoadingMessage('');
    } finally {
      setIsLoading(false);
    }
  };

  const handleUpdate = async (form) => {
    setIsLoading(true);
    setLoadingMessage('Mise à jour…');
    setError('');
    try {
      const resp = await updateCandidate(editingCandidate.id, {
        name: form.name, bio: form.bio, position: form.position, photo: form.photo,
      });
      if (resp.data && election) {
        setElection((prev) => ({
          ...prev,
          candidates: prev.candidates.map((c) => (c.id === resp.data.id ? resp.data : c)),
        }));
      } else {
        await loadElection();
      }
      setEditingCandidate(null);
      setLoadingMessage('Candidat mis à jour.');
    } catch (err) {
      setError(await errorDetail(err, 'Erreur lors de la mise à jour'));
      setLoadingMessage('');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = (candidate) => {
    setCandidateToDelete(candidate);
    setConfirmOpen(true);
  };

  const confirmDelete = async () => {
    if (!candidateToDelete) return;
    setIsLoading(true);
    setLoadingMessage('Suppression…');
    setError('');
    try {
      await deleteCandidate(candidateToDelete.id);
      setConfirmOpen(false);
      if (election) {
        setElection((prev) => ({
          ...prev,
          candidates: prev.candidates.filter((c) => c.id !== candidateToDelete.id),
        }));
      } else {
        await loadElection();
      }
      setCandidateToDelete(null);
      setLoadingMessage('Candidat supprimé.');
    } catch (err) {
      setError(await errorDetail(err, 'Erreur lors de la suppression'));
      setConfirmOpen(false);
      setCandidateToDelete(null);
      setLoadingMessage('');
    } finally {
      setIsLoading(false);
    }
  };

  if (!election) return <LoadingBlock message="Chargement des candidats…" />;

  const electionCandidates = election.candidates || [];
  const listSearch = (filters.search || '').toLowerCase().trim();
  const listPage = filters.page || 1;
  const filtered = electionCandidates.filter((c) =>
    !listSearch || `${c.name} ${c.position || ''} ${c.bio || ''}`.toLowerCase().includes(listSearch)
  );
  const total = filtered.length;
  const start = (listPage - 1) * PAGE_SIZE;
  const paged = filtered.slice(start, start + PAGE_SIZE);

  return (
    <div className="container manage-page">
      <header className="election-hero">
        <div className="election-hero__row">
          <button onClick={() => navigate('/institution/candidates')} className="election-hero__back">← Toutes les élections</button>
          <div className="election-hero__group">
            <h1 className="election-hero__title">Candidats — {election.title}</h1>
            <div className="election-hero__stats">
              <div className="election-hero__stat"><span>Candidats</span><strong>{electionCandidates.length}</strong></div>
            </div>
          </div>
        </div>
        <div className="candidates-election-switch">
          <label htmlFor="candidates-election-select">Changer d'élection</label>
          <select
            id="candidates-election-select"
            className="dash-select"
            value={electionId}
            onChange={(e) => navigate(`/institution/election/${e.target.value}/candidates`)}
          >
            {elections.map((el) => <option key={el.id} value={el.id}>{el.title}</option>)}
          </select>
        </div>
        {election.description && <p className="election-hero__desc">{election.description}</p>}
      </header>

      {election.locked && (
        <Alert type="info">🔒 <strong>Élection verrouillée.</strong> La liste des candidats ne peut plus être modifiée.</Alert>
      )}
      {error && <Alert type="error">{error}</Alert>}
      {loadingMessage && <Alert type="success">{loadingMessage}</Alert>}

      <div className="manage-row manage-row--2">
        <section className="card manage-card">
          <h2 className="manage-card-title">{editingCandidate ? 'Modifier le candidat' : 'Ajouter un candidat'}</h2>
          <p className="manage-card-desc">Nom, poste, description et photo (5 Mo max).</p>
          {election.locked ? (
            <p className="manage-card-desc">Liste figée une fois le vote ouvert.</p>
          ) : editingCandidate ? (
            <CandidateForm
              initial={{ name: editingCandidate.name, position: editingCandidate.position || '', bio: editingCandidate.bio || '', photo: editingCandidate.photo || null }}
              onSubmit={handleUpdate}
              onCancel={() => setEditingCandidate(null)}
              submitText="Mettre à jour"
              isLoading={isLoading}
            />
          ) : (
            <CandidateForm
              initial={{}}
              onSubmit={handleAdd}
              onCancel={() => setFilters({})}
              submitText="Ajouter"
              isLoading={isLoading}
            />
          )}
        </section>

        <section className="card manage-card">
          <div className="manage-card-head">
            <h2 className="manage-card-title">Liste des candidats</h2>
            <span className="muted" style={{ fontSize: 12 }}>{total} résultat(s)</span>
          </div>
          <input
            aria-label="Rechercher un candidat"
            placeholder="Rechercher par nom ou poste…"
            value={filters.search || ''}
            onChange={(e) => setFilters((s) => ({ ...(s || {}), search: e.target.value, page: 1 }))}
            disabled={isLoading}
          />
          <div className="candidate-list">
            {paged.length === 0 ? (
              <p className="manage-card-desc">Aucun candidat</p>
            ) : (
              <>
                {paged.map((c) => (
                  <CandidateCard key={c.id} candidate={c} onEdit={() => setEditingCandidate(c)} onDelete={() => handleDelete(c)} isLoading={isLoading} readOnly={Boolean(election.locked)} />
                ))}
                <Pagination total={total} page={listPage} pageSize={PAGE_SIZE} onPage={(p) => setFilters((s) => ({ ...(s || {}), page: p }))} disabled={isLoading} />
              </>
            )}
          </div>
        </section>
      </div>

      <Modal title="Confirmer la suppression" open={confirmOpen} onClose={() => setConfirmOpen(false)} initialFocusRef={confirmRef}>
        <p>Voulez-vous supprimer <strong>{candidateToDelete?.name}</strong> ? Cette action est irréversible.</p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button className="btn-secondary" onClick={() => setConfirmOpen(false)}>Annuler</button>
          <button ref={confirmRef} className="btn-danger" onClick={confirmDelete}>Supprimer</button>
        </div>
      </Modal>
    </div>
  );
}
