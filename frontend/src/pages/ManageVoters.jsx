import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  getElection, getElections, getVoters, createVoter, updateVoter, deleteVoter,
  saveBlob, errorDetail,
} from '../services/api';
import { Alert, Modal } from '../components/FormComponents';
import { LoadingButton, LoadingBlock } from '../components/Loading';

const PAGE_SIZE = 20;
const EMPTY = { identifier: '', name: '', eligible: true };

/** Liste complète, paginée et éditable des électeurs d'une élection. */
export default function ManageVoters() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [election, setElection] = useState(null);
  const [elections, setElections] = useState([]);
  const [voters, setVoters] = useState([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modal, setModal] = useState(null); // null | 'create' | voter object
  const [form, setForm] = useState(EMPTY);
  const [toDelete, setToDelete] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [e, v] = await Promise.all([getElection(electionId), getVoters(electionId)]);
      setElection(e.data); setVoters(v.data || []);
    } catch (err) { setError(await errorDetail(err, 'Impossible de charger les électeurs.')); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    load();
    getElections().then((r) => setElections(r.data || [])).catch(() => {});
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [electionId]);

  const filtered = useMemo(() => voters.filter((v) => {
    const q = search.trim().toLowerCase();
    return !q || `${v.identifier || ''} ${v.name || ''}`.toLowerCase().includes(q);
  }), [voters, search]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pages);
  const rows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const openCreate = () => { setForm(EMPTY); setModal('create'); setError(''); setSuccess(''); };
  const openEdit = (v) => { setForm({ identifier: v.identifier || '', name: v.name || '', eligible: Boolean(v.eligible) }); setModal(v); setError(''); setSuccess(''); };
  const closeModal = () => { setModal(null); setError(''); };

  const submitForm = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setSuccess('');
    try {
      if (modal === 'create') {
        await createVoter({ ...form, election: electionId });
        setSuccess('Électeur ajouté à cette élection.');
      } else {
        await updateVoter(modal.id, form);
        setSuccess('Électeur mis à jour.');
      }
      setModal(null);
      await load();
    } catch (err) { setError(await errorDetail(err, 'Opération impossible.')); }
    finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setBusy(true); setError(''); setSuccess('');
    try {
      await deleteVoter(toDelete.id);
      setSuccess('Électeur supprimé.');
      setToDelete(null);
      await load();
    } catch (err) { setError(await errorDetail(err, 'Suppression impossible.')); setToDelete(null); }
    finally { setBusy(false); }
  };

  const exportCSV = () => {
    const lines = [['Identifiant', 'Nom', 'Éligible'], ...filtered.map((v) => [v.identifier || '', v.name || '', v.eligible ? 'Oui' : 'Non'])];
    const csv = lines.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `electeurs-election-${electionId}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <LoadingBlock message="Chargement des électeurs…" />;

  return (
    <div className="container manage-page">
      <header className="election-hero">
        <div className="election-hero__row">
          <button type="button" className="election-hero__back" onClick={() => navigate('/institution/voters')}>← Toutes les élections</button>
          <div className="election-hero__group">
            <h1 className="election-hero__title">Électeurs — {election?.title || ''}</h1>
            <div className="election-hero__meta"><span className="election-hero__stat"><span>Inscrits</span><strong>{voters.length}</strong></span></div>
          </div>
        </div>
        <div className="candidates-election-switch">
          <label htmlFor="voters-election-select">Changer d'élection</label>
          <select
            id="voters-election-select"
            className="dash-select"
            value={electionId}
            onChange={(e) => { setPage(1); setSearch(''); navigate(`/institution/election/${e.target.value}/voters`); }}
          >
            {elections.map((el) => <option key={el.id} value={el.id}>{el.title}</option>)}
          </select>
        </div>
      </header>

      {(error || success) && <div className={`ves-toast ${error ? 'ves-toast--error' : 'ves-toast--success'}`} role="status">
        <span>{error || success}</span>
        <button type="button" onClick={() => { setError(''); setSuccess(''); }}>✕</button>
      </div>}

      <section className="card manage-card">
        <div className="manage-card-head">
          <h2 className="manage-card-title">Liste des électeurs</h2>
          <div className="btn-row">
            <input aria-label="Rechercher un électeur" placeholder="Nom ou identifiant…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            <button type="button" className="btn-secondary btn-small" onClick={exportCSV}>Exporter CSV</button>
            <button type="button" className="btn-primary btn-small" onClick={openCreate}>+ Ajouter un électeur</button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="manage-table">
            <thead><tr><th>Identifiant</th><th>Nom</th><th>Éligible</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={4}>Aucun électeur ne correspond à la recherche.</td></tr>
              ) : rows.map((v, i) => (
                <tr key={v.id} className={i % 2 === 0 ? '' : 'is-alt'}>
                  <td>{v.identifier}</td>
                  <td>{v.name || '—'}</td>
                  <td>{v.eligible ? 'Oui' : 'Non'}</td>
                  <td>
                    <div className="btn-row">
                      <button type="button" className="btn-secondary btn-small" onClick={() => openEdit(v)}>Modifier</button>
                      <button type="button" className="btn-danger btn-small" onClick={() => setToDelete(v)}>Supprimer</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="audit-pager">
          <button type="button" className="btn-secondary btn-small" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Précédent</button>
          <span>Page {safePage} / {pages} · {filtered.length} électeur(s)</span>
          <button type="button" className="btn-secondary btn-small" disabled={safePage >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Suivant →</button>
        </div>
      </section>

      {modal && (
        <Modal title={modal === 'create' ? 'Ajouter un électeur' : 'Modifier l’électeur'} open onClose={closeModal}>
          <form className="manage-modal-form" onSubmit={submitForm}>
            <label className="candidate-form__field"><span>Identifiant *</span>
              <input value={form.identifier} onChange={(e) => setForm({ ...form, identifier: e.target.value })} required />
            </label>
            <label className="candidate-form__field"><span>Nom complet</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="station-offline-toggle"><input type="checkbox" checked={form.eligible} onChange={(e) => setForm({ ...form, eligible: e.target.checked })} /> Électeur éligible</label>
            <div className="manage-modal-actions">
              <button type="button" className="btn-secondary" onClick={closeModal}>Annuler</button>
              <LoadingButton type="submit" className="btn-primary" loading={busy} loadingText="Enregistrement…">Enregistrer</LoadingButton>
            </div>
          </form>
        </Modal>
      )}

      {toDelete && (
        <Modal title="Confirmer la suppression" open onClose={() => setToDelete(null)}>
          <p>Supprimer <strong>{toDelete.identifier}</strong> ({toDelete.name || '—'}) de cette élection ?</p>
          <div className="manage-modal-actions">
            <button type="button" className="btn-secondary" onClick={() => setToDelete(null)}>Annuler</button>
            <LoadingButton className="btn-danger" loading={busy} onClick={confirmDelete} loadingText="Suppression…">Supprimer</LoadingButton>
          </div>
        </Modal>
      )}
    </div>
  );
}
