import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getElection, getVoters, deleteElection, updateElection, updateVoter, openElection, closeElection, errorDetail, importVoters, importVotersPreview, downloadProcesVerbal, saveBlob } from '../services/api';
import { Card, Alert, Modal } from '../components/FormComponents';
import ElectionReminders from '../components/ElectionReminders';
import RegistrationSettings, { VoteLinkCard } from '../components/RegistrationSettings';
import StationsPanel from '../components/StationsPanel';
import PaperResultsPanel from '../components/PaperResultsPanel';
import { LoadingButton, LoadingBlock } from '../components/Loading';

const styles = {
  container: { padding: 24, maxWidth: 1100, margin: '16px auto 48px', background: '#fff', borderRadius: 12, boxShadow: '0 6px 20px rgba(15,23,42,0.06)' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 20 },
  headerRight: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', minWidth: 260 },
  metricsGroup: { display: 'flex', gap: 12, marginTop: 10 },
  metricCardSmall: { background: '#f8fafc', padding: '10px 12px', borderRadius: 10, border: '1px solid #eef2f7', textAlign: 'center' },
  backBtn: { padding: '8px 14px', background: '#f3f4f6', color: '#111827', borderRadius: 8, border: 'none', cursor: 'pointer' },
  tabs: { display: 'flex', gap: 8, marginBottom: 18 },
  tab: { padding: '8px 14px', borderRadius: 8, background: '#eee', border: 'none', cursor: 'pointer', color: '#333' },
  tabActive: { background: 'linear-gradient(90deg,#007bff,#0056b3)', color: 'white' },
  section: { marginTop: 20 },
  form: { backgroundColor: '#f9f9f9', padding: '20px', borderRadius: '4px', marginBottom: '20px' },
  formGroup: { marginBottom: '15px', display: 'flex', flexDirection: 'column' },
  button: { backgroundColor: '#28a745', color: 'white', padding: '10px 20px', border: 'none', borderRadius: '4px', cursor: 'pointer' },
  error: { backgroundColor: '#f8d7da', color: '#721c24', padding: '10px', borderRadius: '4px', marginBottom: '15px' },
  list: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '15px' },
  card: { backgroundColor: '#fff', border: '1px solid #ddd', borderRadius: '4px', padding: '15px', boxShadow: '0 2px 4px rgba(0,0,0,0.1)' },
  smallForm: { display: 'flex', gap: '5px', marginTop: '10px' },
  smallButton: { backgroundColor: '#007bff', color: 'white', padding: '5px 10px', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' },
  statusBadge: { padding: '6px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 8 },
  tableHeader: { background: '#f3f4f6', textAlign: 'left', borderBottom: '1px solid #e6e6e6' },
  tableRow: { transition: 'background .15s ease' },
};

export default function ManageElection() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [election, setElection] = useState(null);
  const [ballots, setBallots] = useState([]);
  const [voters, setVoters] = useState([]);
  const [activeTab, setActiveTab] = useState('voters');
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
  const pollRef = useRef(null);
  const [voterSearch, setVoterSearch] = useState('');
  const [voterLimit, setVoterLimit] = useState(25);
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState({ title: '', description: '' });
  const [editModalOpen, setEditModalOpen] = useState(false);
  
  const [openOverflowId, setOpenOverflowId] = useState(null);
  const [openActionsId, setOpenActionsId] = useState(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [openLoading, setOpenLoading] = useState(false);
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendForm, setExtendForm] = useState({ end: '', reason: '' });
  const [extendLoading, setExtendLoading] = useState(false);
  const [updateLoading, setUpdateLoading] = useState(false);
  const [extendError, setExtendError] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [importLoading, setImportLoading] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [previewResult, setPreviewResult] = useState(null);

  

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/');
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Chargement initial + actualisation toutes les 5 secondes pour mettre à jour les données
  const loadData = useCallback(async (initial = false) => {
    try {
      const res = await getElection(electionId);
      setElection(res.data);
      setBallots(res.data.ballots || []);
      // formulaire et liste d'électeurs : chargés une seule fois (sinon l'actualisation écrasait la saisie
      // en cours et rechargeait toute la liste d'électeurs toutes les 5 secondes)
      if (initial) {
        setEditForm({ title: res.data.title, description: res.data.description });
        const vot = await getVoters();
        setVoters(vot.data || []);
      }
      setError('');
      setLastUpdated(new Date());
    } catch (err) {
      console.error('loadData error', err);
      setError('Impossible de charger cette élection pour le moment.');
    }
  }, [electionId]);

  // Chargement initial + sondage toutes les 5 secondes pour actualiser les données
  useEffect(() => {
    loadData(true);
    if (pollRef.current) clearInterval(pollRef.current);
    // actualisation toutes les 10 s, uniquement quand l'onglet est visible
    pollRef.current = setInterval(() => {
      if (!document.hidden) loadData(false);
    }, 10000);

    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [loadData]);

  const handleDeleteElection = () => {
    setDeleteModalOpen(true);
    setError('');
    setSuccessMessage('');
  };

  const confirmDeleteElection = async () => {
    setDeleteLoading(true);
    setError('');
    try {
      await deleteElection(electionId);
      setSuccessMessage('Élection supprimée.');
      // petit délai puis navigation
      setTimeout(() => navigate('/institution/dashboard'), 700);
    } catch (err) {
      setError(await errorDetail(err, 'Impossible de supprimer l\'élection.'));
    } finally {
      setDeleteLoading(false);
      setDeleteModalOpen(false);
    }
  };

  const handleUpdateElection = async (e) => {
    e.preventDefault();
    setError('');
    setUpdateLoading(true);
    try {
      await updateElection(electionId, { title: editForm.title, description: editForm.description });
      setEditModalOpen(false);
      setSuccessMessage('Élection mise à jour.');
      await loadData();
    } catch (err) {
      setError(await errorDetail(err, 'Impossible de mettre à jour l\'élection.'));
    } finally {
      setUpdateLoading(false);
    }
  };

  const downloadPV = async () => {
    try {
      saveBlob((await downloadProcesVerbal(electionId)).data, `proces-verbal-election-${electionId}.pdf`);
    } catch (err) {
      setError(await errorDetail(err, 'Impossible de télécharger le procès-verbal.'));
    }
  };

  const handleFileChange = (e) => {
    setImportResult(null);
    setPreviewResult(null);
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    if (file) {
      importVotersPreview(localStorage.getItem('institution_id'), file, electionId)
        .then((resp) => setPreviewResult(resp.data))
        .catch((err) => setError(err.response?.data?.detail || 'Impossible d\'analyser le fichier.'));
    }
  };

  const handleImportSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile) { setError('Veuillez sélectionner un fichier CSV ou XLSX.'); return; }
    setImportLoading(true);
    setError('');
    try {
      const resp = await importVoters(localStorage.getItem('institution_id'), selectedFile, electionId);
      setImportResult(resp.data);
      await loadData();
    } catch (err) {
      setError(err.response?.data?.detail || 'Erreur lors de l\'import.');
    } finally {
      setImportLoading(false);
      setSelectedFile(null);
    }
  };

  // Format attendu par <input type="datetime-local"> (heure locale)
  const toLocalInput = (iso) => {
    const d = new Date(iso);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  };

  const openExtend = () => {
    setExtendError('');
    setExtendForm({ end: election?.end ? toLocalInput(election.end) : '', reason: '' });
    setExtendOpen(true);
  };

  const handleExtend = async (e) => {
    e.preventDefault();
    setExtendError('');
    if (!extendForm.end) { setExtendError('Choisissez la nouvelle date de clôture.'); return; }
    setExtendLoading(true);
    try {
      await updateElection(electionId, { end: new Date(extendForm.end).toISOString(), extension_reason: extendForm.reason });
      setExtendOpen(false);
      setSuccessMessage('Clôture prolongée. Le motif a été enregistré dans le journal d\'audit.');
      await loadData(false);
    } catch (err) {
      setExtendError(await errorDetail(err, 'Prolongation impossible.'));
    } finally {
      setExtendLoading(false);
    }
  };

  const exportVotersCSV = () => {
    const header = ['id', 'identifier', 'name', 'eligible'];
    const rows = voters.map(v => [v.id, `"${v.identifier}"`, `"${(v.name || '')}"`, v.eligible ? '1' : '0']);
    const csv = [header, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `election-${electionId}-voters.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleEligibility = async (voter) => {
    setError('');
    try {
      await updateVoter(voter.id, { eligible: !voter.eligible });
      // mise à jour rapide de l'état local
      setVoters((prev) => prev.map(p => p.id === voter.id ? { ...p, eligible: !p.eligible } : p));
      setSuccessMessage('Éligibilité mise à jour.');
      setTimeout(() => setSuccessMessage(''), 2000);
    } catch (err) {
      setError(err.response?.data?.detail || 'Impossible de mettre à jour le votant.');
    }
  };

  

  

  

  if (!election) {
    if (error) {
      return (
        <div style={{ padding: 40, maxWidth: 900, margin: '0 auto', textAlign: 'center' }}>
          <h2>Problème de chargement</h2>
          <p style={{ color: '#666' }}>{error}</p>
          <div style={{ marginTop: 20 }}>
            <button onClick={() => loadData()} className="btn-primary" style={{ marginRight: 8 }}>Réessayer</button>
            <button onClick={() => navigate('/institution/dashboard')} className="btn-secondary">Retour</button>
          </div>
        </div>
      );
    }
    return <LoadingBlock message="Chargement de l'élection…" />;
  }

  const filteredVoters = voters.filter(v => !voterSearch || `${v.name} ${v.identifier}`.toLowerCase().includes(voterSearch.toLowerCase()));

  return (
    <div className="page-wrap manage-page">
      <div className="election-hero">
        <div className="election-hero__row">
          <button onClick={() => navigate('/institution/dashboard')} className="election-hero__back">← Retour</button>
          <div className="election-hero__group">
            <h1 className="election-hero__title">{election.title}</h1>
            <div className="election-hero__stats">
              <div className="election-hero__stat"><span>Total votants</span><strong>{voters.length}</strong></div>
              <div className="election-hero__stat"><span>Ont voté</span><strong>{election.voted_voters_count ?? 0}</strong></div>
            </div>
            <div className="election-hero__meta">
              <span className="status-chip" style={styles.statusBadge}>
                <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
                  <circle cx="4" cy="4" r="4" fill={(election?.is_open || (ballots && ballots.some(b => b.status === 'open'))) ? '#10b981' : '#9ca3af'} />
                </svg>
                {election?.is_open || (ballots && ballots.some(b => b.status === 'open')) ? 'Ouverte' : 'Fermée'}
              </span>
              {election.current_round > 1 && <span className="status-chip status-chip--open">2e tour</span>}
              {lastUpdated && <span className="election-hero__updated">Maj {lastUpdated.toLocaleTimeString()}</span>}
            </div>
          </div>
        </div>
        {election.description && <p className="election-hero__desc">{election.description}</p>}
        <div className="election-hero__actions">
            { /* Open/Close election button */ }
            {election?.is_open || (ballots && ballots.some(b => b.status === 'open')) ? (
              <LoadingButton className="hero-action btn-danger" loading={openLoading} onClick={async () => {
                setOpenLoading(true);
                try {
                  const resp = await closeElection(electionId);
                  console.log('closeElection resp', resp);
                  setSuccessMessage(resp.data?.status ? `Élection ${resp.data.status}` : 'Élection fermée.');
                  // le backend peut renvoyer closed_ballots (héritage) ou closed (ids d'élection)
                  const closedIds = resp.data?.closed_ballots || resp.data?.closed || [];
                  // marquer l'élection comme fermée localement (pour que l'UI réagisse immédiatement)
                  const nowIso = new Date().toISOString();
                  setElection(prev => ({ ...prev, is_open: false, end: nowIso }));
                  // normaliser les ids en chaînes et vérifier présence
                  const closedStr = (closedIds || []).map(id => String(id));
                  if (closedStr.length > 0) {
                    if (closedStr.includes(String(electionId))) {
                      setElection(prev => ({ ...prev, is_open: false, end: nowIso }));
                    }
                    // mettre à jour les scrutins si présents
                    setBallots(prev => prev.map(b => ({ ...b, status: 'closed' })));
                  }
                  // récupérer l'état à jour de l'élection depuis le serveur et mettre à jour l'état local
                  try {
                    const fresh = await getElection(electionId);
                    setElection(fresh.data);
                    setBallots(fresh.data.ballots || []);
                  } catch (e) {
                    // retour au mécanisme de sondage
                    // continuer ; nous forcerons un rechargement complet ci-dessous
                  }
                  // forcer un rechargement complet depuis le serveur pour refléter l'état exact
                  await loadData();
                } catch (err) {
                  console.error('closeElection error', err);
                  setError(err.response ? JSON.stringify(err.response.data) : (err.message || "Impossible de fermer l'élection."));
                } finally {
                  setOpenLoading(false);
                }
              }}>Fermer</LoadingButton>
            ) : (
              <LoadingButton className="hero-action btn-success" loading={openLoading} onClick={async () => {
                setOpenLoading(true);
                try {
                  // ouvrir immédiatement pour rendre les scrutins disponibles maintenant
                  const resp = await openElection(electionId, { open_immediately: true });
                  console.log('openElection resp', resp);
                  setSuccessMessage(resp.data?.status ? `Élection ${resp.data.status}` : 'Élection ouverte.');
                  // le backend peut renvoyer opened_ballots (ids de scrutins hérités) ou opened (ids d'élection)
                  const openedIds = resp.data?.opened_ballots || resp.data?.opened || [];
                  // marquer l'élection comme ouverte localement pour mise à jour instantanée de l'UI
                  const nowIso = new Date().toISOString();
                  setElection(prev => ({ ...prev, is_open: true, start: nowIso, end: null }));
                  // normaliser les ids et mettre à jour les scrutins reçus
                  const openedStr = (openedIds || []).map(id => String(id));
                  if (openedStr.length > 0) {
                    if (openedStr.includes(String(electionId))) {
                      setElection(prev => ({ ...prev, is_open: true, start: nowIso, end: null }));
                    }
                    // mettre à jour les scrutins renvoyés par le serveur (si utilisés)
                    setBallots(prev => prev.map(b => (openedStr.includes(String(b.id)) ? { ...b, status: 'open' } : b)));
                  } else {
                    // Aucun id ouvert renvoyé — conserver le comportement mais ne pas supposer l'existence de scrutins
                    setError(`Aucun scrutin n'a été ouvert (vérifiez qu'il existe des scrutins avec des fenêtres ou utilisez 'open_immediately'). Ballots count: ${ballots.length}`);
                  }
                  // récupérer l'état à jour de l'élection depuis le serveur et mettre à jour l'état local
                  try {
                    const fresh = await getElection(electionId);
                    setElection(fresh.data);
                    setBallots(fresh.data.ballots || []);
                  } catch (e) {
                    // ignorer — nous rechargerons ci-dessous
                  }
                  // forcer un rechargement complet depuis le serveur pour refléter l'état exact
                  await loadData();
                } catch (err) {
                  console.error('openElection error', err);
                  setError(err.response ? JSON.stringify(err.response.data) : (err.message || "Impossible d'ouvrir l'élection."));
                } finally {
                  setOpenLoading(false);
                }
              }}>Ouvrir</LoadingButton>
            )}

            {/* show operation feedback */}
            {successMessage && <div style={{ marginTop: 8 }}><Alert type="success">{successMessage}</Alert></div>}
            {error && <div style={{ marginTop: 8 }}><Alert type="error">{error}</Alert></div>}
            <button className="hero-action btn-primary" onClick={() => navigate(`/institution/election/${electionId}/results`)}>Voir résultats</button>
            <button className="hero-action btn-secondary" onClick={() => navigate(`/institution/election/${electionId}/candidates`)}>Gérer candidats</button>
            <button className="hero-action btn-secondary" onClick={() => setEditModalOpen(true)}>Modifier</button>
            {election.end && <button className="hero-action btn-secondary" onClick={openExtend}>Prolonger la clôture</button>}
            {/* action destructrice : en dernier et à l'écart pour éviter un appui par erreur */}
            <button className="hero-action btn-secondary" onClick={downloadPV}>Procès-verbal (PDF)</button>
            <button className="hero-action btn-secondary" onClick={() => navigate(`/institution/election/${electionId}/journal`)}>Voir le journal</button>
            <button className="hero-action btn-danger" onClick={handleDeleteElection}>Supprimer l'élection</button>


            <Modal title="Modifier l'élection" open={editModalOpen} onClose={() => setEditModalOpen(false)}>
              <form onSubmit={handleUpdateElection} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input value={editForm.title} onChange={(e) => setEditForm((s) => ({ ...s, title: e.target.value }))} placeholder="Titre" required />
                <input value={editForm.description} onChange={(e) => setEditForm((s) => ({ ...s, description: e.target.value }))} placeholder="Description" />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn-secondary" onClick={() => setEditModalOpen(false)}>Annuler</button>
                  <LoadingButton type="submit" className="btn-success" loading={updateLoading} loadingText="Enregistrement…">Enregistrer</LoadingButton>
                </div>
              </form>
            </Modal>

            <Modal title="Prolonger la clôture" open={extendOpen} onClose={() => setExtendOpen(false)}>
              <form onSubmit={handleExtend} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <p style={{ margin: 0 }}>Une prolongation est exceptionnelle : elle est justifiée et enregistrée dans le journal d'audit.</p>
                {extendError && <Alert type="error">{extendError}</Alert>}
                <label htmlFor="extend-end">Nouvelle date et heure de clôture</label>
                <input id="extend-end" type="datetime-local" value={extendForm.end} min={election?.end ? toLocalInput(election.end) : undefined} onChange={(e) => setExtendForm((s) => ({ ...s, end: e.target.value }))} required />
                <label htmlFor="extend-reason">Motif (obligatoire)</label>
                <textarea id="extend-reason" rows={3} value={extendForm.reason} onChange={(e) => setExtendForm((s) => ({ ...s, reason: e.target.value }))} placeholder="Ex. : coupure internet sur le campus ce matin" required minLength={5} />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                  <button type="button" className="btn-secondary" onClick={() => setExtendOpen(false)}>Annuler</button>
                  <LoadingButton type="submit" className="btn-primary" loading={extendLoading} loadingText="Enregistrement…">Prolonger</LoadingButton>
                </div>
              </form>
            </Modal>

            <Modal title="Confirmer la suppression" open={deleteModalOpen} onClose={() => setDeleteModalOpen(false)}>
              <p>Voulez-vous supprimer cette élection ? Cette action supprimera les scrutins et candidats associés.</p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button className="hero-action btn-secondary" onClick={() => setDeleteModalOpen(false)}>Annuler</button>
                <LoadingButton className="hero-action btn-danger" onClick={confirmDeleteElection} loading={deleteLoading} loadingText="Suppression…">Supprimer</LoadingButton>
              </div>
            </Modal>
        </div>
      </div>

      {election.locked && (
        <Alert type="info">
          🔒 <strong>Élection verrouillée.</strong> Elle est ouverte ou a déjà reçu des votes : le type de scrutin, les seuils, la date de début
          et les candidats ne peuvent plus changer. Seules la prolongation de la clôture (avec motif) et la fermeture restent possibles.
        </Alert>
      )}

      <div className="manage-rows">
        <div className="manage-row manage-row--2">
          <StationsPanel election={election} />
          <section className="card manage-card">
            <div className="manage-card-head">
              <div>
                <h2 className="manage-card-title">Importer des électeurs</h2>
                <p className="manage-card-desc">CSV / Excel — prévisualisation après sélection.</p>
              </div>
              <button className="btn-secondary btn-small" onClick={() => navigate('/institution/imports')}>Historique</button>
            </div>
            <input
              className="dash-file"
              key={selectedFile ? selectedFile.name : 'file-input'}
              type="file"
              accept=".csv, .xlsx, .xls"
              onChange={handleFileChange}
            />
            {(importLoading || importResult || previewResult) && (
              <div className="dash-import-feedback">
                {importLoading && <span className="dash-import-feedback__spin" role="status">Traitement du fichier…</span>}
                {importResult && <span className="dash-import-feedback__ok">{(importResult.created || 0)} créés • {(importResult.updated || 0)} mis à jour</span>}
                {previewResult && <span className="dash-import-feedback__preview">{previewResult.total_rows} lignes • {previewResult.eligible} valides • {previewResult.invalid} invalides</span>}
              </div>
            )}
            <div className="dash-tool-card__actions">
              <LoadingButton type="button" className="btn-primary" onClick={(e) => { e.preventDefault(); handleImportSubmit(e); }} loading={importLoading} disabled={!selectedFile} loadingText="Import…">Importer</LoadingButton>
              <button type="button" className="btn-secondary" onClick={() => setSelectedFile(null)} disabled={!selectedFile}>Annuler</button>
            </div>
          </section>
        </div>

        <div className="manage-row manage-row--2">
          <VoteLinkCard election={election} />
          <PaperResultsPanel election={election} />
        </div>

        <div className="manage-row manage-row--1">
          <RegistrationSettings election={election} />
        </div>

        <div className="manage-row manage-row--1">
          <ElectionReminders election={election} />
        </div>
      </div>

      {activeTab === 'voters' && (
        <section className="card manage-card manage-voters">
          <div className="toolbar">
            <h2 className="manage-card-title">Votants — {voters.length}</h2>
            <div className="toolbar__controls">
                <input aria-label="Rechercher un votant" placeholder="Rechercher par nom ou identifiant…" value={voterSearch} onChange={(e) => { setVoterSearch(e.target.value); setVoterLimit(25); }} />
                <button className="btn-secondary" onClick={() => exportVotersCSV()} >Exporter CSV</button>
              </div>
          </div>

          <div className="table-scroll">
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid #f1f1f1' }}>
                  <th style={{ padding: 10 }}>Identifiant</th>
                  <th style={{ padding: 10 }}>Nom</th>
                  <th style={{ padding: 10 }}>Éligible</th>
                </tr>
              </thead>
              <tbody>
                {filteredVoters.slice(0, voterLimit).map((v, i) => (
                  <tr key={v.id} style={{ borderBottom: '1px solid #fafafa', background: i % 2 === 0 ? '#fff' : '#fbfbfb', ...styles.tableRow }}>
                    <td style={{ padding: 10 }}>{v.identifier}</td>
                    <td style={{ padding: 10 }}>{v.name || '—'}</td>
                    <td style={{ padding: 10 }}>{v.eligible ? 'Oui' : 'Non'}</td>
                    
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredVoters.length > voterLimit && (
            <div style={{ textAlign: 'center', marginTop: 12 }}>
              <button className="btn-secondary" onClick={() => setVoterLimit((n) => n + 25)}>
                Afficher plus ({filteredVoters.length - voterLimit} restants)
              </button>
            </div>
          )}
          {filteredVoters.length === 0 && <p style={{ textAlign: 'center', color: '#6b7280' }}>Aucun votant ne correspond à la recherche.</p>}
        </section>
      )}
    </div>
  );
}