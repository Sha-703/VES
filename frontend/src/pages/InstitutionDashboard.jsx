import React, { useState, useEffect, Suspense, lazy } from 'react';
import { getElections, createElection, getMyInstitution, importVoters, importVotersPreview, getVoterSummary } from '../services/api';
import { useNavigate, Link } from 'react-router-dom';
import { FormContainer, FormField, Card, Alert } from '../components/FormComponents';

// Graphiques chargés à part (Chart.js) pour afficher d'abord les cartes
const DashboardCharts = lazy(() => import('../components/DashboardCharts'));
import { LoadingButton, LoadingBlock } from '../components/Loading';

const styles = {
  container: {
    padding: '20px',
    width: '100%',
    maxWidth: '100%',
    margin: '0',
  },
  headerTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    marginBottom: 18,
  },
  metricsRow: {
    display: 'flex',
    gap: 12,
    marginBottom: 18,
    flexWrap: 'wrap',
    alignItems: 'stretch',
    justifyContent: 'space-between',
  },
  metricCard: {
    background: 'linear-gradient(180deg, rgba(255,255,255,0.98), #fff)',
    border: '1px solid #eee',
    padding: 12,
    borderRadius: 8,
    boxShadow: '0 4px 10px rgba(17,24,39,0.03)',
  },
  metricTitle: { fontSize: 12, color: '#6b7280', marginBottom: 4 },
  metricValue: { fontSize: 22, fontWeight: 700, color: '#111827' },
  metricSubtitle: { fontSize: 12, color: '#9ca3af', marginTop: 6 },
  searchInput: { padding: '8px 10px', borderRadius: 8, border: '1px solid #ddd', minWidth: 220 },
  selectInput: { padding: '8px 10px', borderRadius: 8, border: '1px solid #ddd' },
  electionGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 14 },
  electionCard: { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', minHeight: 160, backgroundColor: '#fff', border: '1px solid #e6e6e6', borderRadius: 10, padding: 16, boxShadow: '0 8px 20px rgba(15,23,42,0.04)' },
  electionCardHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  electionTitle: { margin: 0, fontSize: 18, maxWidth: '70%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  electionCardBody: { marginTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  badge: { fontSize: 12, padding: '6px 10px', borderRadius: 999, background: '#eef2ff', color: '#3730a3', fontWeight: 700 },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '18px',
  },
  logoutBtn: {
    backgroundColor: '#dc3545',
    color: 'white',
    padding: '8px 16px',
    border: 'none',
    borderRadius: '4px',
    cursor: 'pointer',
  },
  section: {
    marginBottom: '20px',
  },
  form: {
    backgroundColor: '#f9f9f9',
    padding: '20px',
    borderRadius: '4px',
    marginBottom: '20px',
  },
  formGroup: {
    marginBottom: '15px',
    display: 'flex',
    flexDirection: 'column',
  },
  button: {
    backgroundColor: '#007bff',
    color: 'white',
    padding: '10px 20px',
    border: 'none',
    borderRadius: '4px',
    cursor: 'pointer',
    marginBottom: '15px',
  },
  error: {
    backgroundColor: '#f8d7da',
    color: '#721c24',
    padding: '10px',
    borderRadius: '4px',
    marginBottom: '15px',
  },
  list: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
    gap: '15px',
  },
  card: {
    backgroundColor: '#fff',
    border: '1px solid #ddd',
    borderRadius: '4px',
    padding: '15px',
    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
  },
  link: {
    color: '#007bff',
    textDecoration: 'none',
    fontWeight: 'bold',
  },
};

export default function InstitutionDashboard() {
  const [institution, setInstitution] = useState(null);
  const [elections, setElections] = useState([]);
  // suppression de l'état de formulaire en ligne — la création se fait désormais sur une page dédiée
  const [form, setForm] = useState({ title: '', description: '', scrutin_type: 'majoritaire_1tour' });
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedElectionId, setSelectedElectionId] = useState('');
  const [importLoading, setImportLoading] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [previewResult, setPreviewResult] = useState(null);
  const [voterSummary, setVoterSummary] = useState(null);
  const navigate = useNavigate();

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/institution/login');
      return;
    }
    loadData();
  }, []);

  // Actualisation périodique pour que les élections expirées apparaissent rapidement comme fermées.
  useEffect(() => {
    const interval = setInterval(() => {
      try {
        loadData();
      } catch (e) {
        // ignore polling errors
      }
    }, 30000); // 30s
    return () => clearInterval(interval);
  }, []);

  const loadData = async () => {
    try {
      const inst = await getMyInstitution();
      setInstitution(inst.data);
      const elecs = await getElections();
      setElections(elecs.data);
      try {
        const vs = await getVoterSummary();
        // Si eligible_voters est 0 mais que le dernier import signale des lignes, on préfère cette valeur
        // pour que le tableau de bord reflète immédiatement les données importées.
        const summary = vs.data || {};
        if ((summary.eligible_voters === 0 || summary.eligible_voters === undefined) && summary.last_import && summary.last_import.detail && (summary.last_import.detail.total_rows || summary.last_import.detail.total_rows === 0)) {
          summary.eligible_voters = summary.last_import.detail.total_rows;
        }
        setVoterSummary(summary);
      } catch (e) {
        // ignorer les erreurs de résumé
      }
    } catch (err) {
      if (err.response?.status === 401) {
        localStorage.removeItem('token');
        navigate('/institution/login');
      } else {
        setError('Erreur de chargement');
      }
    }
  };

  const handleFileChange = (e) => {
    setImportResult(null);
    setPreviewResult(null);
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    if (file) {
      // Appeler l'endpoint de prévisualisation pour obtenir les comptes
      importVotersPreview(institution.id, file, selectedElectionId).then((resp) => {
        setPreviewResult(resp.data);
      }).catch((err) => {
        // Ne pas bloquer la sélection en cas d'erreur de prévisualisation
        setPreviewResult(null);
        setError(err.response?.data?.detail || 'Impossible d\'analyser le fichier pour prévisualisation.');
      });
    }
  };

  const handleImportSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Veuillez sélectionner un fichier CSV ou XLSX.');
      return;
    }
    setImportLoading(true);
    setError('');
    try {
      const resp = await importVoters(institution.id, selectedFile, selectedElectionId);
      setImportResult(resp.data);
      // Recharger les données pour refléter les nouveaux votants créés : actualiser le résumé et les données complètes
      try {
        const vs = await getVoterSummary();
        setVoterSummary(vs.data);
      } catch (e) {
        // Repli sur rechargement complet
        loadData();
      }
    } catch (err) {
      setError(err.response?.data?.detail || 'Erreur lors de l\'import.');
    } finally {
      setImportLoading(false);
      setSelectedFile(null);
      // Réinitialiser la valeur du champ fichier en effaçant l'élément (géré dans le JSX via la clé)
    }
  };

  const handleCreateElection = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      await createElection(form.title, form.description, form.scrutin_type);
      setForm({ title: '', description: '', scrutin_type: 'majoritaire_1tour' });
      loadData();
    } catch (err) {
      setError('Erreur lors de la création');
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('institution_id');
    navigate('/');
  };

  if (!institution) {
    return <LoadingBlock message="Chargement du tableau de bord…" />;
  }

  // Métriques dérivées
  const totalBallots = elections.reduce((s, e) => s + (e.ballots?.length || 0), 0);
  const totalCandidates = elections.reduce((s, e) => s + (e.candidates?.length || 0), 0);

  const filteredElections = elections.filter((elec) => {
    const matchesSearch = !searchQuery || elec.title.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesType = !filterType || elec.scrutin_type === filterType;
    return matchesSearch && matchesType;
  });

  return (
    <div className="container dash-page">
      <header className="dash-hero">
        <div className="dash-hero__main">
          <div className="dash-hero__toprow">
            <span className="dash-hero__eyebrow">Espace institution</span>
            <div className="dash-hero__meta">
              <span className="dash-hero__id">ID · {institution.id}</span>
              <span className="dash-hero__separator" aria-hidden="true">•</span>
              <span>{elections.length} élection(s) suivie(s)</span>
            </div>
          </div>
          <h1 className="dash-hero__title">{institution.name}</h1>
          {institution.description && <p className="dash-hero__desc">{institution.description}</p>}
        </div>
        <div className="dash-hero__actions">
          <button onClick={() => navigate('/institution/election/new')} className="btn-primary btn-lg">+ Créer une élection</button>
          <button onClick={() => navigate('/institution/settings')} className="dash-hero__ghost" title="Paramètres de l'institution et du vote">Paramètres</button>
          <button onClick={handleLogout} className="dash-hero__ghost">Déconnexion</button>
        </div>

        <div className="dash-hero__metrics">
          <div className="dash-hero-metric"><span>🗳️ Élections</span><strong>{elections.length}</strong></div>
          <div className="dash-hero-metric"><span>🧾 Scrutins</span><strong>{totalBallots}</strong></div>
          <div className="dash-hero-metric"><span>👥 Candidats</span><strong>{totalCandidates}</strong></div>
          <div className="dash-hero-metric"><span>✅ Électeurs éligibles</span><strong>{voterSummary ? voterSummary.eligible_voters : '—'}</strong></div>
          <div className="dash-hero-metric"><span>📥 Dernier import</span><strong>{voterSummary && voterSummary.last_import && voterSummary.last_import.detail ? (voterSummary.last_import.detail.total_rows ?? '—') : '—'}</strong></div>
        </div>
      </header>

      {error && <Alert type="error">{error}</Alert>}

      <section className="dash-section" aria-label="Statistiques">
        <div className="dash-section__head">
          <div>
            <h2 className="dash-section__title">Analyses</h2>
            <p className="dash-section__subtitle">Participation, répartition et résultats</p>
          </div>
        </div>
        <Suspense fallback={<LoadingBlock message="Chargement des graphiques…" />}>
          <DashboardCharts elections={elections} eligibleVoters={voterSummary ? voterSummary.eligible_voters : null} />
        </Suspense>
      </section>

      <section className="dash-section" aria-label="Vos élections">
        <div className="dash-section__head dash-section__head--toolbar">
          <div>
            <h2 className="dash-section__title">Vos élections</h2>
            <p className="dash-section__subtitle">Gérez et suivez chaque scrutin</p>
          </div>
          <div className="toolbar__controls">
            <input aria-label="Rechercher une élection par titre" placeholder="Rechercher par titre…" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
            <select aria-label="Filtrer par type de scrutin" value={filterType} onChange={(e) => setFilterType(e.target.value)}>
              <option value="">Tous types de scrutin</option>
              <option value="majoritaire_1tour">Majoritaire — 1 tour</option>
              <option value="majoritaire_2tours">Majoritaire — 2 tours</option>
            </select>
          </div>
        </div>

        {filteredElections.length === 0 ? (
          <div className="dash-empty">
            <div className="dash-empty__icon" aria-hidden="true">🗳️</div>
            <h3>Aucune élection pour le moment</h3>
            <p>Créez votre première élection pour suivre la participation, les candidats et les résultats ici.</p>
            <button onClick={() => navigate('/institution/election/new')} className="btn-primary">Créer une élection</button>
          </div>
        ) : (
          <div className="dash-election-grid">
            {filteredElections.map((elec, idx) => {
              const isOpen = elec.is_open || (elec.ballots && elec.ballots.some((b) => b.status === 'open'));
              const voted = elec.voted_voters_count ?? 0;
              const eligible = Number(voterSummary?.eligible_voters) || 0;
              const pct = eligible > 0 ? Math.min(100, Math.round((voted / eligible) * 100)) : null;
              return (
                <article key={elec.id} className="dash-election fade-in" style={{ animationDelay: `${idx * 40}ms` }}>
                  <div className="dash-election__top">
                    <span className="dash-election__type">{elec.scrutin_type === 'majoritaire_2tours' ? '2 tours' : '1 tour'}</span>
                    <span className={`status-chip ${isOpen ? 'status-chip--open' : 'status-chip--closed'}`}>
                      <span className="status-chip__dot" aria-hidden="true" />
                      {isOpen ? 'Ouverte' : 'Fermée'}
                    </span>
                  </div>
                  <h3 className="dash-election__title" title={elec.title}>{elec.title}</h3>
                  {elec.description && <p className="dash-election__desc">{elec.description}</p>}
                  {pct !== null && (
                    <div className="dash-election__progress">
                      <div className="dash-election__progress-head"><span>Participation</span><strong>{pct}%</strong></div>
                      <div className="dash-election__track"><div className="dash-election__fill" style={{ width: `${pct}%` }} /></div>
                    </div>
                  )}
                  <div className="dash-election__stats">
                    <div><strong>{voted}</strong><span>votants</span></div>
                    <div><strong>{elec.candidates?.length ?? 0}</strong><span>candidats</span></div>
                    <div><strong>{new Date(elec.created_at).toLocaleDateString('fr-FR')}</strong><span>créée le</span></div>
                  </div>
                  <div className="dash-election__actions">
                    <button onClick={() => navigate(`/institution/election/${elec.id}/results`)} className="btn-secondary btn-small">Voir résultats</button>
                    <Link to={`/institution/election/${elec.id}`} className="button btn-small btn-primary">Gérer</Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

    </div>
  );
}
