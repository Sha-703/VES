import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Bar, Doughnut } from 'react-chartjs-2';
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, BarElement, ArcElement, Filler, Tooltip, Legend } from 'chart.js';
import {
  getElections, getMyInstitution, importVoters, importVotersPreview,
  getVoterSummary, getElectionAudit,
} from '../services/api';
import { Alert } from '../components/FormComponents';
import { LoadingButton, LoadingBlock } from '../components/Loading';
import { useAdminSearch } from '../components/layout/AdminShell';
import AdminStatCard from '../components/layout/AdminStatCard';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, ArcElement, Filler, Tooltip, Legend);

const STATUS = {
  open: { label: 'En cours', cls: 'admin-badge--green' },
  upcoming: { label: 'À venir', cls: 'admin-badge--amber' },
  closed: { label: 'Clôturée', cls: 'admin-badge--grey' },
};

function electionState(e) {
  if (e.is_open) return 'open';
  if (e.start && new Date(e.start) > new Date()) return 'upcoming';
  return 'closed';
}

export default function InstitutionDashboard() {
  const [institution, setInstitution] = useState(null);
  const [elections, setElections] = useState([]);
  const [filterType, setFilterType] = useState('');
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedElectionId, setSelectedElectionId] = useState('');
  const [importLoading, setImportLoading] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [previewResult, setPreviewResult] = useState(null);
  const [voterSummary, setVoterSummary] = useState(null);
  const [auditEvents, setAuditEvents] = useState([]);
  const navigate = useNavigate();
  const { search: searchQuery } = useAdminSearch();

  const loadData = async () => {
    try {
      const inst = await getMyInstitution();
      setInstitution(inst.data);
      const elecs = await getElections();
      setElections(elecs.data || []);
      try {
        const vs = await getVoterSummary();
        const summary = vs.data || {};
        if ((summary.eligible_voters === 0 || summary.eligible_voters === undefined) && summary.last_import?.detail?.total_rows !== undefined) {
          summary.eligible_voters = summary.last_import.detail.total_rows;
        }
        setVoterSummary(summary);
      } catch (e) { /* résumé facultatif */ }
    } catch (err) {
      if (err.response?.status === 401) {
        localStorage.removeItem('token');
        navigate('/institution/login');
      } else setError('Erreur de chargement');
    }
  };

  useEffect(() => {
    if (!localStorage.getItem('token')) { navigate('/institution/login'); return; }
    loadData();
    const interval = setInterval(() => loadData(), 30000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Défilement direct vers une carte demandée depuis la sidebar (ex. « Gérer les élections »)
  useEffect(() => {
    const scrollToTarget = () => {
      const id = sessionStorage.getItem('ves_scroll_target');
      if (!id) return;
      const el = document.getElementById(id);
      if (!el) return;
      sessionStorage.removeItem('ves_scroll_target');
      // Défilement immédiat du panneau scrollable, en décalant sous la topbar fixe
      // pour que le titre de la carte ne soit jamais masqué.
      const container = document.querySelector('.admin-shell__main');
      const topbar = document.querySelector('.admin-topbar');
      const offset = (topbar?.getBoundingClientRect().height || 60) + 16;
      if (container) {
        const top = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - offset;
        container.scrollTop = Math.max(0, top);
      } else {
        el.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
      el.classList.remove('admin-highlight');
      void el.offsetWidth;
      el.classList.add('admin-highlight');
      setTimeout(() => el.classList.remove('admin-highlight'), 3000);
    };
    const t = setTimeout(scrollToTarget, 80);
    window.addEventListener('ves-scroll-target', scrollToTarget);
    return () => { clearTimeout(t); window.removeEventListener('ves-scroll-target', scrollToTarget); };
  }, []);

  useEffect(() => {
    if (!elections.length) { setAuditEvents([]); return; }
    let cancelled = false;
    getElectionAudit(elections[0].id)
      .then((r) => { if (!cancelled) setAuditEvents((r.data?.events || []).slice(-5).reverse()); })
      .catch(() => { if (!cancelled) setAuditEvents([]); });
    return () => { cancelled = true; };
  }, [elections]);

  const handleFileChange = (e) => {
    setImportResult(null); setPreviewResult(null);
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    if (file) {
      importVotersPreview(institution.id, file, selectedElectionId)
        .then((resp) => setPreviewResult(resp.data))
        .catch((err) => { setPreviewResult(null); setError(err.response?.data?.detail || "Impossible d'analyser le fichier."); });
    }
  };

  const handleImportSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile) { setError('Veuillez sélectionner un fichier CSV ou XLSX.'); return; }
    setImportLoading(true); setError('');
    try {
      const resp = await importVoters(institution.id, selectedFile, selectedElectionId);
      setImportResult(resp.data);
      try { setVoterSummary((await getVoterSummary()).data); } catch (e) { loadData(); }
    } catch (err) {
      setError(err.response?.data?.detail || "Erreur lors de l'import.");
    } finally {
      setImportLoading(false);
      setSelectedFile(null);
    }
  };

  if (!institution) return <LoadingBlock message="Chargement du tableau de bord…" />;

  const eligible = Number(voterSummary?.eligible_voters) || 0;
  const openCount = elections.filter((e) => electionState(e) === 'open').length;
  const totalVotes = elections.reduce((s, e) => s + (e.voted_voters_count || 0), 0);
  const totalCandidates = elections.reduce((s, e) => s + (e.candidates?.length || 0), 0);
  const participation = eligible ? Math.round((totalVotes / eligible) * 100) : 0;
  const filtered = elections.filter((e) => {
    const q = !searchQuery || e.title.toLowerCase().includes(searchQuery.toLowerCase());
    const t = !filterType || e.scrutin_type === filterType;
    return q && t;
  });

  const barData = {
    labels: elections.map((e) => (e.title.length > 20 ? e.title.slice(0, 19) + '…' : e.title)),
    datasets: [
      { label: 'Ont voté', data: elections.map((e) => e.voted_voters_count || 0), backgroundColor: '#0B4FE0', borderRadius: 6, barThickness: 26 },
      { label: 'Pas encore voté', data: elections.map((e) => Math.max((e.eligible_voters || 0) - (e.voted_voters_count || 0), 0)), backgroundColor: '#E2E8F0', borderRadius: 6, barThickness: 26 },
    ],
  };
  const barOptions = {
    indexAxis: 'y',
    responsive: true, maintainAspectRatio: false,
    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } },
    scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true } },
  };
  const counts = elections.reduce((acc, e) => { const k = electionState(e); acc[k]++; return acc; }, { open: 0, upcoming: 0, closed: 0 });
  const donutData = {
    labels: ['En cours', 'À venir', 'Clôturées'],
    datasets: [{ data: [counts.open, counts.upcoming, counts.closed], backgroundColor: ['#16A34A', '#F97316', '#CBD5E1'], borderWidth: 0 }],
  };
  const donutOptions = { responsive: true, maintainAspectRatio: false, cutout: '72%', plugins: { legend: { display: false } } };

  const spark = elections.map((e) => e.voted_voters_count || 0);
  const sparkline = spark.length >= 3 ? spark : [2, 5, 4, 8, 7, 11, 10];

  return (
    <>
      <div id="admin-stats">
          {error && <Alert type="error">{error}</Alert>}

          <section className="admin-stats-grid">
            <AdminStatCard title="Élections actives" value={elections.length} badge={`${openCount} ouverte(s)`} hint="Élections et brouillons" icon="🗳️" tone="blue" spark={sparkline} />
            <AdminStatCard title="Électeurs inscrits" value={eligible.toLocaleString('fr-FR')} hint="Dans la base électorale" icon="👥" tone="violet" spark={[3, 5, 6, 8, 9, 11, 12]} />
            <AdminStatCard title="Candidats" value={totalCandidates.toLocaleString('fr-FR')} hint="Toutes élections confondues" icon="🧾" tone="green" spark={[2, 3, 3, 5, 5, 6, 7]} />
            <AdminStatCard title="Taux de participation" value={`${participation}%`} badge={`${totalVotes} vote(s)`} hint={`sur ${eligible} éligibles`} icon="📊" tone="orange" spark={[1, 3, 5, 7, 8, 10, 12]} />
          </section>

          <section className="admin-grid-charts">
            <article className="admin-card admin-card--wide">
              <div className="admin-card__head">
                <div>
                  <h2>Participation par élection</h2>
                  <p>Votants enregistrés par élection — en temps réel</p>
                </div>
                <span className="admin-pill">{totalVotes} / {eligible} votants</span>
              </div>
              <div className="admin-chart-box">{elections.length ? <Bar data={barData} options={barOptions} /> : <p className="admin-empty">Aucune élection pour le moment.</p>}</div>
            </article>

            <article className="admin-card">
              <div className="admin-card__head">
                <div><h2>Répartition des élections</h2><p>Par statut</p></div>
                <span className="admin-pill">{elections.length}</span>
              </div>
              <div className="admin-donut-wrap">
                <div className="admin-chart-box admin-chart-box--donut"><Doughnut data={donutData} options={donutOptions} /></div>
                <div className="admin-donut-center"><strong>{participation}%</strong><span>participation</span></div>
                <ul className="admin-donut-legend">
                  <li><i style={{ background: '#16A34A' }} /> En cours <strong>{counts.open}</strong></li>
                  <li><i style={{ background: '#F97316' }} /> À venir <strong>{counts.upcoming}</strong></li>
                  <li><i style={{ background: '#CBD5E1' }} /> Clôturées <strong>{counts.closed}</strong></li>
                </ul>
                <div className="admin-donut-foot">{totalVotes} votants sur {eligible} éligibles</div>
              </div>
            </article>
          </section>

          <section className="admin-card admin-table-card" id="admin-elections-table">
            <div className="admin-card__head">
              <div><h2>Prochains scrutins & élections</h2><p>Échéances et état d'avancement</p></div>
              <div className="btn-row">
                <select aria-label="Filtrer par type" value={filterType} onChange={(e) => setFilterType(e.target.value)}>
                  <option value="">Tous les types</option>
                  <option value="majoritaire_1tour">Majoritaire — 1 tour</option>
                  <option value="majoritaire_2tours">Majoritaire — 2 tours</option>
                </select>
                <label className="admin-import-btn">
                  Importer des électeurs
                  <input type="file" accept=".csv, .xlsx, .xls" hidden onChange={handleFileChange} key={selectedFile ? selectedFile.name : 'file'} />
                </label>
              </div>
            </div>
            {(selectedFile || importLoading || importResult || previewResult) && (
              <div className="admin-import-bar">
                {selectedFile && <span>📄 {selectedFile.name}</span>}
                {previewResult && <span>{previewResult.total_rows} lignes · {previewResult.eligible} valides · {previewResult.invalid} invalides</span>}
                {importResult && <span>✅ {importResult.created || 0} créés · {importResult.updated || 0} mis à jour</span>}
                <select aria-label="Importer dans l'élection" value={selectedElectionId} onChange={(e) => setSelectedElectionId(e.target.value)}>
                  <option value="">Niveau institution</option>
                  {elections.map((el) => <option key={el.id} value={el.id}>{el.title}</option>)}
                </select>
                <LoadingButton className="btn-primary btn-small" onClick={(e) => { e.preventDefault(); handleImportSubmit(e); }} loading={importLoading} disabled={!selectedFile} loadingText="Import…">Importer</LoadingButton>
              </div>
            )}
            <div className="table-scroll">
              <table className="admin-table">
                <thead><tr><th>Élection</th><th>Type</th><th>Électeurs</th><th>Votants</th><th>Clôture</th><th>Statut</th><th /></tr></thead>
                <tbody>
                  {filtered.map((e) => (
                    <tr key={e.id}>
                      <td><strong>{e.title}</strong></td>
                      <td>{e.scrutin_type === 'majoritaire_2tours' ? '2 tours' : '1 tour'}</td>
                      <td>{(e.eligible_voters ?? 0).toLocaleString('fr-FR')}</td>
                      <td>{(e.voted_voters_count || 0).toLocaleString('fr-FR')}</td>
                      <td>{e.end ? new Date(e.end).toLocaleDateString('fr-FR') : '—'}</td>
                      <td><span className={`admin-badge ${STATUS[electionState(e)].cls}`}>{STATUS[electionState(e)].label}</span></td>
                      <td><Link className="admin-link" to={`/institution/election/${e.id}`}>Gérer →</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="admin-grid-mid" id="admin-elections">
            <article className="admin-card admin-card--wide">
              <div className="admin-card__head">
                <div><h2>Élections en cours</h2><p>Suivi et accès rapide aux résultats</p></div>
              </div>
              <div className="admin-election-list">
                {filtered.length === 0 ? <p className="admin-empty">Aucune élection à afficher.</p> : filtered.map((e) => {
                  const st = electionState(e);
                  const voted = e.voted_voters_count || 0;
                  const elecEligible = e.eligible_voters ?? 0;
                  const pct = elecEligible ? Math.min(100, Math.round((voted / elecEligible) * 100)) : 0;
                  return (
                    <div className="admin-election-row" key={e.id}>
                      <div className="admin-election-row__main">
                        <strong>{e.title}</strong>
                        <span>{e.scrutin_type === 'majoritaire_2tours' ? 'Majoritaire 2 tours' : 'Majoritaire 1 tour'} · {e.candidates?.length || 0} candidats</span>
                        <div className="admin-progress"><div style={{ width: `${pct}%` }} /></div>
                      </div>
                      <div className="admin-election-row__side">
                        <span className={`admin-badge ${STATUS[st].cls}`}>{STATUS[st].label}</span>
                        <strong>{voted.toLocaleString('fr-FR')} votants</strong>
                        <button type="button" className="admin-link" onClick={() => navigate(`/institution/election/${e.id}/results`)}>Voir résultats →</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>

            <article className="admin-card" id="admin-bureaux">
              <div className="admin-card__head">
                <div><h2>Bureaux & postes</h2><p>Gérés par élection</p></div>
              </div>
              <div className="admin-quick-list">
                <button type="button" onClick={() => elections[0] && navigate(`/institution/election/${elections[0].id}`)} disabled={!elections.length}>
                  📍 Postes de vote assistés <span>Configurer →</span>
                </button>
                <button type="button" onClick={() => elections[0] && navigate(`/institution/election/${elections[0].id}`)} disabled={!elections.length}>
                  🗳️ Bureaux papier <span>Double saisie →</span>
                </button>
                <button type="button" onClick={() => navigate('/institution/imports')}>
                  📥 Historique des imports <span>Voir →</span>
                </button>
              </div>
            </article>

            <article className="admin-card">
              <div className="admin-card__head">
                <div><h2>Activité récente</h2><p>Dernières opérations enregistrées</p></div>
              </div>
              <ul className="admin-activity">
                {auditEvents.length === 0 ? <li className="admin-empty">Aucune activité enregistrée.</li> : auditEvents.map((ev) => (
                  <li key={ev.id}>
                    <span className="admin-activity__dot" />
                    <div><strong>{ev.label}</strong><span>{ev.actor || 'Système'} · {new Date(ev.timestamp).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span></div>
                  </li>
                ))}
              </ul>
              {elections[0] && <button type="button" className="admin-link" onClick={() => navigate(`/institution/election/${elections[0].id}/journal`)}>Voir le journal complet →</button>}
            </article>
          </section>
      </div>
    </>
  );
}
