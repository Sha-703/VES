import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getElectionResults, getElectionTimeline, getElections, advanceToRound2, downloadProcesVerbal, saveBlob, errorDetail } from '../services/api';
import { Bar } from 'react-chartjs-2';
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend } from 'chart.js';
import { Modal, Alert } from '../components/FormComponents';
import { LoadingButton, LoadingBlock } from '../components/Loading';

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend);

export default function ElectionResults() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [results, setResults] = useState([]);
  const [elections, setElections] = useState([]);
  const [meta, setMeta] = useState({ total_votes: 0, participation_rate: 0, election_title: '' });
  const [electionStatus, setElectionStatus] = useState(null);
  const [qualifiedCandidates, setQualifiedCandidates] = useState([]);
  const [predictedWinner, setPredictedWinner] = useState(null);
  const [finalWinner, setFinalWinner] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [timeline, setTimeline] = useState([]);
  const [eligibleCount, setEligibleCount] = useState(null);
  const [paperInfo, setPaperInfo] = useState(null);
  const [votedCount, setVotedCount] = useState(null);
  const [showNullVotes, setShowNullVotes] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  // Tour affiché : null = tour en cours ; le second tour s'ouvre dans la MÊME élection
  const [selectedRound, setSelectedRound] = useState(null);
  const roundRef = React.useRef(null);
  roundRef.current = selectedRound;
  const [advForm, setAdvForm] = useState({ start: '', end: '', selected: [], force: false, reason: '' });
  const [advError, setAdvError] = useState('');
  const [advBusy, setAdvBusy] = useState(false);
  const [forceNeeded, setForceNeeded] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');

  useEffect(() => {
    // Chargement initial, puis actualisation toutes les 10 s tant que l'onglet est visible
    let mounted = true;
    loadResults(true);
    const iv = setInterval(() => {
      if (mounted && !document.hidden) loadResults(false);
    }, 10000);
    const onVisible = () => { if (mounted && !document.hidden) loadResults(false); };
    document.addEventListener('visibilitychange', onVisible);
    getElections().then((r) => { if (mounted) setElections(r.data || []); }).catch(() => {});
    return () => {
      mounted = false;
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [electionId]);

  useEffect(() => {
    if (!successMessage && !error) return undefined;
    const t = setTimeout(() => { setSuccessMessage(''); setError(''); }, 4500);
    return () => clearTimeout(t);
  }, [successMessage, error]);

  const loadingRef = React.useRef(false);

  const loadResults = async (initial = false) => {
    if (!electionId) {
      setError('Aucune élection sélectionnée.');
      return;
    }
    // évite les requêtes qui se chevauchent si le serveur est lent
    if (loadingRef.current) return;
    loadingRef.current = true;
    // le bandeau « Chargement » n'apparaît qu'au premier chargement (pas à chaque actualisation)
    if (initial) setLoading(true);
    try {
      const res = await getElectionResults(electionId, roundRef.current);
        if (res.data.candidates) {
          // trier les candidats par nombre de voix décroissant, garder 'Vote nul' en fin
          const raw = res.data.candidates || [];
          const nul = raw.filter(r => r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul'));
          const others = raw.filter(r => !(r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul'))).sort((a, b) => (b.votes || 0) - (a.votes || 0));
          const sorted = [...others, ...nul];

          // calculer total_votes (préférer la valeur fournie par le backend)
          const totalVotes = res.data.total_votes || sorted.reduce((s, it) => s + (it.votes || 0), 0);

          // joindre un champ pourcentage numérique (1 décimale) à chaque candidat pour un affichage homogène
          const withPercents = sorted.map((it) => {
            const percent = totalVotes ? ((it.votes || 0) / totalVotes) * 100 : 0;
            return { ...it, percent: Number(percent.toFixed(1)) };
          });

          // normaliser le formatage des pourcentages des candidats qualifiés
          const qualified = (res.data.qualified_candidates || []).map((q) => ({
            ...q,
            percent: q.percent !== undefined ? Number(Number(q.percent).toFixed(1)) : (totalVotes ? Number(((q.votes || 0) / totalVotes * 100).toFixed(1)) : 0)
          }));

          setResults(withPercents);
          setMeta({ total_votes: totalVotes, participation_rate: res.data.participation_rate || 0, election_title: res.data.election_title || '', current_round: res.data.current_round || 1, round: res.data.round || 1 });
          setElectionStatus(res.data.status || null);
          setQualifiedCandidates(qualified);

          // calculer le gagnant prédit selon le type de scrutin et les seuils
          const scrutin = res.data.scrutin_type || res.data.scrutin || null;
          const majorityThreshold = (res.data.majority_threshold !== undefined && res.data.majority_threshold !== null) ? Number(res.data.majority_threshold) : 50;
          const currentRound = res.data.current_round || 1;

          // participation fournie par l'API (une seule requête, plus de chargement de toute la liste d'électeurs)
          setPaperInfo(res.data.paper && res.data.paper.bureaus_total ? { ...res.data.paper, provisional: res.data.provisional } : null);
          setEligibleCount(res.data.eligible_voters ?? null);
          setVotedCount(res.data.voted_voters ?? null);

          // trouver le leader
          const leader = withPercents.length ? withPercents[0] : null;

          let predicted = null;
          if (res.data.finalized_winner) {
            // le backend a fourni un gagnant finalisé (peut être id ou objet)
            const fw = res.data.finalized_winner;
            const name = fw.name || fw.candidate_name || fw.full_name || (typeof fw === 'string' ? fw : null);
            predicted = null;
            setFinalWinner(name || fw);
          } else {
            setFinalWinner(null);
            if (scrutin === 'majoritaire_1tour') {
              // Afficher le candidat en tête (plus de voix), même s'il n'a pas la majorité absolue.
              if (leader) {
                predicted = { type: 'top', candidate: leader.candidate_name, votes: leader.votes, percent: leader.percent };
              }
            } else if (scrutin === 'majoritaire_2tours') {
              // Le statut est calculé par le serveur pour le tour affiché
              const st = res.data.status;
              const w = res.data.winner;
              if (st === 'second_round_result' && w) {
                predicted = { type: 'round2_winner', candidate: w.candidate_name, percent: w.percent };
              } else if (st === 'tie') {
                predicted = { type: 'tie', candidates: (res.data.tied_candidates || []).map((c) => c.candidate_name) };
              } else if (st === 'first_round_elected' && w) {
                predicted = { type: 'absolute_majority', candidate: w.candidate_name, votes: w.votes, percent: w.percent };
              } else if (st === 'second_round_required' || st === 'second_round_held') {
                predicted = { type: 'second_round', qualified: qualified.map((q) => q.candidate_name || q.name || q.full_name) };
              } else if (leader) {
                predicted = { type: 'top', candidate: leader.candidate_name, votes: leader.votes, percent: leader.percent };
              }
            } else {
              // repli : candidat en tête
              if (leader) predicted = { type: 'top', candidate: leader.candidate_name, percent: leader.percent };
            }
            setPredictedWinner(predicted);
          }

          // évolution de la participation (nombre de votants par minute)
          try {
            const tl = await getElectionTimeline(electionId, { unit: 'minute', round: roundRef.current });
            setTimeline((tl.data && tl.data.timeline) || []);
          } catch (e) {
            setTimeline([]);
          }
        } else {
          setResults([]);
        }
        setError('');
    } catch (err) {
      console.error('loadResults', err);
      if (err?.response?.status === 403) {
        setError("Seule l'institution organisatrice peut consulter ces résultats.");
      } else if (initial) {
        setError('Impossible de charger les résultats');
      }
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  const data = {
    labels: results.map(r => (r.number ? `N° ${r.number} — ${r.candidate_name}` : r.candidate_name)),
    datasets: [
      {
        label: 'Votes',
        data: results.map(r => r.votes),
        backgroundColor: results.map(r => (r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul') ? 'rgba(255,99,132,0.9)' : 'rgba(59,130,246,0.9)'))
      }
    ]
  };

  const timelineData = {
    labels: timeline.map(t => new Date(t.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })),
    datasets: [{
      label: 'Votes totaux',
      data: timeline.map(t => t.total),
      fill: false,
      borderColor: 'rgba(59,130,246,0.9)'
    }]
  };

  const timelineOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { x: { display: true, ticks: { maxTicksLimit: 6, maxRotation: 0 } }, y: { beginAtZero: true, ticks: { precision: 0 } } }
  };

  // Déterminer un titre et une couleur pour la carte de prédiction selon le type
  const predictionTitle = predictedWinner ? (() => {
    switch (predictedWinner.type) {
      case 'absolute_majority': return 'Majorité absolue';
      case 'top': return 'En tête';
      case 'second_round': return 'Qualifiés 2e tour';
      case 'second_round_leader': return 'En tête (2e tour)';
      case 'round2_winner': return 'Résultat du 2e tour';
      case 'tie': return 'Égalité';
      case 'elected': return 'Élu';
      case 'no_majority': return 'En tête';
      default: return 'Prédiction';
    }
  })() : 'Prédiction';

  const options = {
    indexAxis: 'y',
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      title: { display: false }
    },
    scales: {
      x: { beginAtZero: true }
    }
  };

  const exportCSV = () => {
    const header = ['candidate_id', 'candidate_name', 'votes', 'percent', 'is_null'];
    const rows = results.map(r => [r.candidate_id !== undefined ? r.candidate_id : '', `"${(r.candidate_name || '').replace(/"/g, '""')}"`, r.votes || 0, (r.percent !== undefined ? r.percent : ''), (r.candidate_id === null || (r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul')) ) ? '1' : '0']);
    const csv = [header, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `election-${electionId}-results.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isNullRow = (r) => r.candidate_id === null || (r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul'));
  const filteredResults = showNullVotes ? results : results.filter((r) => !isNullRow(r));
  const total = meta.total_votes || results.reduce((s, r) => s + (r.votes || 0), 0);
  const totalFiltered = filteredResults.reduce((s, r) => s + (r.votes || 0), 0);
  const leaderVotes = filteredResults.reduce((m, r) => Math.max(m, r.votes || 0), 0);
  const leaderPercent = totalFiltered ? (leaderVotes / totalFiltered) * 100 : 0;
  const nullCount = results.filter(isNullRow).reduce((s, r) => s + (r.votes || 0), 0);
  const nullPct = total ? ((nullCount / total) * 100).toFixed(1) : '0.0';
  const abstention = eligibleCount !== null && votedCount !== null
    ? Math.max(0, eligibleCount - votedCount)
    : (eligibleCount !== null ? Math.max(0, eligibleCount - (meta.total_votes || 0)) : '—');

  const predictionText = predictedWinner ? (() => {
    switch (predictedWinner.type) {
      case 'absolute_majority': return `${predictedWinner.candidate} — ${predictedWinner.percent}% (majorité absolue)`;
      case 'top': return `${predictedWinner.candidate} — ${predictedWinner.percent}% (en tête)`;
      case 'second_round': return `Qualifiés : ${predictedWinner.qualified.join(', ')}`;
      case 'second_round_leader': return `${predictedWinner.candidate} — ${predictedWinner.percent}% (en tête au 2e tour)`;
      case 'round2_winner': return `${predictedWinner.candidate} — ${predictedWinner.percent}% des bulletins`;
      case 'tie': return `Égalité : ${predictedWinner.candidates.join(', ')}`;
      case 'elected': return `${predictedWinner.candidate} — ${predictedWinner.percent}%`;
      case 'no_majority': return `${predictedWinner.candidate} — ${predictedWinner.percent}%`;
      default: return '—';
    }
  })() : null;

  const decision = finalWinner || predictionText;

  return (
    <div className="container results-page">
      <header className="election-hero">
        <div className="election-hero__row">
          <button onClick={() => navigate('/institution/results')} className="election-hero__back">← Toutes les élections</button>
          <div className="election-hero__group">
            <h1 className="election-hero__title">{meta.election_title || 'Résultats de l\'élection'}</h1>
            <div className="election-hero__meta">
              <span className="election-hero__stat"><span>Tour</span><strong>{meta.round || 1}</strong></span>
              <span className="election-hero__stat"><span>Participation</span><strong>{meta.participation_rate}%</strong></span>
            </div>
          </div>
        </div>
        <div className="candidates-election-switch">
          <label htmlFor="results-election-select">Changer d'élection</label>
          <select
            id="results-election-select"
            className="dash-select"
            value={electionId}
            onChange={(e) => navigate(`/institution/election/${e.target.value}/results`)}
          >
            {elections.map((el) => <option key={el.id} value={el.id}>{el.title}</option>)}
          </select>
        </div>
        <p className="election-hero__desc">
          {meta.current_round > 1 ? 'Résultats par tour de l’élection' : 'Résultats consolidés de l’élection'}
          {paperInfo && (paperInfo.provisional ? ' · Résultats provisoires (bureaux papier en cours)' : ' · Résultats complets')}
        </p>
        <div className="election-hero__actions">
          {meta.current_round > 1 && (
            <div className="btn-row" role="tablist" aria-label="Tour affiché">
              {[1, 2].map((n) => {
                const active = (selectedRound ?? meta.current_round) === n;
                return (
                  <button key={n} role="tab" aria-selected={active}
                    className={`hero-action ${active ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => { setSelectedRound(n === meta.current_round ? null : n); roundRef.current = n === meta.current_round ? null : n; loadResults(true); }}>
                    Tour {n}{n === meta.current_round ? ' (en cours)' : ''}
                  </button>
                );
              })}
            </div>
          )}
          <button className="hero-action btn-secondary" onClick={() => loadResults(true)}>Rafraîchir</button>
          <button className="hero-action btn-secondary" onClick={exportCSV}>Exporter CSV</button>
          <button className="hero-action btn-primary" onClick={async () => {
            try { saveBlob((await downloadProcesVerbal(electionId)).data, `proces-verbal-election-${electionId}.pdf`); }
            catch (e) { setError(await errorDetail(e, 'Impossible de générer le procès-verbal.')); }
          }}>Procès-verbal (PDF)</button>
          <button className="hero-action btn-secondary" onClick={() => window.print()}>Imprimer</button>
        </div>
      </header>

      {(successMessage || error) && (
        <div className={`ves-toast ${error ? 'ves-toast--error' : 'ves-toast--success'}`} role="status" aria-live="polite">
          <span>{error || successMessage}</span>
          <button type="button" aria-label="Fermer" onClick={() => { setSuccessMessage(''); setError(''); }}>✕</button>
        </div>
      )}

      {loading && !results.length && <LoadingBlock message="Chargement des résultats…" />}

      {!loading && !error && (!results || results.length === 0) && (meta.total_votes === 0) && (
        <section className="card manage-card">
          <h2 className="manage-card-title">Aucun résultat disponible</h2>
          <p className="manage-card-desc">Aucun vote n'a encore été enregistré pour cette élection.</p>
          <div className="btn-row">
            <button className="btn-primary btn-small" onClick={() => loadResults(true)}>Rafraîchir</button>
            <button className="btn-secondary btn-small" onClick={() => navigate(`/institution/election/${electionId}`)}>Retour à l'élection</button>
          </div>
        </section>
      )}

      <div className="manage-rows">
        <div className="manage-row manage-row--1">
          <section className="card manage-card results-kpis">
            <div className="results-decision">
              <span>{finalWinner ? 'Décision finale' : predictionTitle}</span>
              <strong>{decision || 'En attente de votes'}</strong>
            </div>
            <div className="results-kpis__grid">
              <div className="results-kpi"><span>Éligibles</span><strong>{eligibleCount !== null ? eligibleCount : '—'}</strong></div>
              <div className="results-kpi"><span>Ont voté</span><strong>{votedCount !== null ? votedCount : (meta.total_votes ?? 0)}</strong></div>
              <div className="results-kpi"><span>Participation</span><strong>{meta.participation_rate}%</strong></div>
              <div className="results-kpi"><span>Abstention</span><strong>{abstention}</strong></div>
              <div className="results-kpi"><span>Votes nuls / blancs</span><strong>{nullCount} ({nullPct}%)</strong></div>
            </div>
          </section>
        </div>

        {(paperInfo || electionStatus === 'second_round_held') && (
          <div className="manage-row manage-row--1">
            {paperInfo && (
              <Alert type={paperInfo.provisional ? 'error' : 'success'}>
                {paperInfo.provisional ? 'Résultats provisoires : ' : 'Résultats complets : '}
                {paperInfo.bureaus_validated} bureau(x) papier validé(s) sur {paperInfo.bureaus_total} ({paperInfo.ballots} bulletins papier comptés).
              </Alert>
            )}
            {electionStatus === 'second_round_held' && (
              <Alert type="info">Un second tour a eu lieu dans cette élection. Ces chiffres sont ceux du <strong>tour 1</strong> (conservés tels quels).</Alert>
            )}
          </div>
        )}

        <div className="manage-row manage-row--2">
          <section className="card manage-card">
            <h2 className="manage-card-title">Voix par candidat</h2>
            <div className="chart-box"><Bar data={data} options={options} role="img" aria-label="Voix par candidat" /></div>
          </section>
          <section className="card manage-card">
            <h2 className="manage-card-title">Évolution des votes</h2>
            {timeline && timeline.length > 0 ? (
              <div className="chart-box"><Bar data={timelineData} options={timelineOptions} role="img" aria-label="Évolution des votes dans le temps" /></div>
            ) : <p className="manage-card-desc">Aucun vote enregistré pour le moment.</p>}
          </section>
        </div>

        {electionStatus === 'second_round_required' && qualifiedCandidates && qualifiedCandidates.length > 0 && (
          <div className="manage-row manage-row--1">
            <section className="card manage-card results-qualified">
              <div className="manage-card-head">
                <div>
                  <h2 className="manage-card-title">Candidats qualifiés pour le 2e tour</h2>
                  <p className="manage-card-desc">Mêmes électeurs et mêmes liens ; les numéros ne changent pas.</p>
                </div>
                <button className="btn-primary btn-small" onClick={() => {
                  setAdvError(''); setForceNeeded(false);
                  setAdvForm({ start: '', end: '', selected: qualifiedCandidates.map((c) => c.candidate_id).filter(Boolean), force: false, reason: '' });
                  setShowCreateModal(true);
                }}>Ouvrir le 2e tour</button>
              </div>
              <div className="results-qualified__list">
                {qualifiedCandidates.map((q) => (
                  <div key={q.candidate_id} className="results-qualified__item">
                    <span>{q.number ? `N° ${q.number} — ` : ''}{q.candidate_name}</span>
                    <strong>{q.percent}%</strong>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        <div className="manage-row manage-row--1">
          <section className="card manage-card">
            <div className="manage-card-head">
              <h2 className="manage-card-title">Détails par candidat</h2>
              <label className="results-toggle"><input type="checkbox" checked={showNullVotes} onChange={() => setShowNullVotes((s) => !s)} /> Afficher votes nuls</label>
            </div>
            <div className="results-list">
              {filteredResults.length === 0 ? <p className="manage-card-desc">Aucun résultat.</p> : filteredResults.map((r, i) => {
                const isNull = isNullRow(r);
                const percent = total ? (r.votes / total) * 100 : 0;
                const gap = Math.max(0, leaderPercent - percent);
                const isLeader = !isNull && r.votes === leaderVotes && leaderVotes > 0;
                return (
                  <div key={`${r.candidate_id || 'null'}-${r.candidate_name}`} className={`results-row${isNull ? ' results-row--null' : ''}`}>
                    <span className="results-row__rank">{isNull ? '—' : i + 1}</span>
                    <div className="results-row__main">
                      <div className="results-row__head">
                        <strong>{r.number ? `N° ${r.number} — ` : ''}{r.candidate_name}</strong>
                        {isLeader && <span className="status-chip status-chip--open">En tête</span>}
                      </div>
                      <div className="results-row__track"><div className="results-row__fill" style={{ width: `${total ? Math.round((r.votes / total) * 100) : 0}%` }} /></div>
                      <div className="results-row__meta">
                        {r.votes} votes · {percent.toFixed(1)}%
                        {!isNull && !isLeader && leaderVotes > 0 && <span> · Écart : {gap.toFixed(1)} pts</span>}
                      </div>
                    </div>
                    <strong className="results-row__pct">{percent.toFixed(1)}%</strong>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>

      {showCreateModal && (
        <Modal title="Ouvrir le 2e tour" open={showCreateModal} onClose={() => setShowCreateModal(false)}>
          <form onSubmit={async (e) => {
            e.preventDefault();
            setAdvError(''); setAdvBusy(true);
            try {
              const payload = { end: new Date(advForm.end).toISOString(), qualified_candidate_ids: advForm.selected, force: advForm.force, reason: advForm.reason };
              if (advForm.start) payload.start = new Date(advForm.start).toISOString();
              await advanceToRound2(electionId, payload);
              setShowCreateModal(false);
              setSelectedRound(null); roundRef.current = null;
              setSuccessMessage('Le second tour est ouvert dans cette élection. Les électeurs peuvent voter à nouveau.');
              await loadResults(true);
            } catch (err) {
              if (err.response?.data?.first_round_elected) setForceNeeded(true);
              setAdvError(await errorDetail(err, "Impossible d'ouvrir le second tour."));
            } finally { setAdvBusy(false); }
          }}>
            <div className="manage-modal-form">
              <Alert type="info">Avant de continuer : le tour 1 doit être fermé, <strong>tous les postes hors ligne synchronisés</strong> et tous les bureaux papier validés. Après l'ouverture, le tour 1 ne peut plus changer.</Alert>
              {advError && <Alert type="error">{advError}</Alert>}
              <fieldset className="vote-fieldset">
                <legend className="reg-config-label">Candidats qualifiés (au moins 2)</legend>
                {results.filter((r) => r.candidate_id).map((r) => (
                  <label key={r.candidate_id} className="results-check">
                    <input type="checkbox" checked={advForm.selected.includes(r.candidate_id)}
                      onChange={(ev) => setAdvForm((f) => ({ ...f, selected: ev.target.checked ? [...f.selected, r.candidate_id] : f.selected.filter((x) => x !== r.candidate_id) }))} />
                    <span>{r.number ? `N° ${r.number} — ` : ''}{r.candidate_name} <span className="muted">({r.votes} voix)</span></span>
                  </label>
                ))}
              </fieldset>
              <label className="dash-field" htmlFor="adv-start">Début du 2e tour (vide = maintenant)</label>
              <input id="adv-start" type="datetime-local" value={advForm.start} onChange={(ev) => setAdvForm({ ...advForm, start: ev.target.value })} />
              <label className="dash-field" htmlFor="adv-end">Fin du 2e tour</label>
              <input id="adv-end" type="datetime-local" required value={advForm.end} onChange={(ev) => setAdvForm({ ...advForm, end: ev.target.value })} />
              {forceNeeded && (
                <>
                  <label className="results-check"><input type="checkbox" checked={advForm.force} onChange={(ev) => setAdvForm({ ...advForm, force: ev.target.checked })} /> Ouvrir quand même (un candidat a déjà la majorité)</label>
                  {advForm.force && <textarea aria-label="Motif" rows={2} required minLength={5} placeholder="Motif (obligatoire)" value={advForm.reason} onChange={(ev) => setAdvForm({ ...advForm, reason: ev.target.value })} />}
                </>
              )}
              <div className="manage-modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setShowCreateModal(false)}>Annuler</button>
                <LoadingButton type="submit" className="btn-primary" loading={advBusy} disabled={advForm.selected.length < 2 || !advForm.end} loadingText="Ouverture…">Ouvrir le 2e tour</LoadingButton>
              </div>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
