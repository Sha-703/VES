import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getElectionResults, getElectionTimeline, advanceToRound2, downloadProcesVerbal, saveBlob, errorDetail } from '../services/api';
import { Bar } from 'react-chartjs-2';
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend } from 'chart.js';
import { Card, Modal, Alert } from '../components/FormComponents';
import { LoadingButton } from '../components/Loading';

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend);

export default function ElectionResults() {
  const { electionId } = useParams();
  const navigate = useNavigate();
  const [results, setResults] = useState([]);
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
    return () => {
      mounted = false;
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [electionId]);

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

  const predictionTitleColor = predictedWinner ? (() => {
    switch (predictedWinner.type) {
      case 'absolute_majority': return '#065f46'; // vert
      case 'second_round': return '#92400e'; // orange
      case 'second_round_leader': return '#0f5132';
      case 'round2_winner': return '#065f46';
      case 'tie': return '#92400e';
      case 'elected': return '#065f46';
      default: return '#6b7280';
    }
  })() : '#6b7280';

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

  return (
    <div style={{ padding: 'clamp(8px, 3vw, 24px)', maxWidth: 1100, margin: '0 auto 60px' }}>
      <div className="page-head" style={{ alignItems: 'center', marginBottom: 12 }}>
        <div className="page-head__main">
          <button className="btn-secondary" onClick={() => navigate(-1)}>← Retour</button>
          <h1 className="page-title">{meta.election_title || 'Résultats de l\'élection'}</h1>
          <div style={{ color: '#666', fontSize: 13 }}>Résultats consolidés de l'élection</div>
          {meta.current_round > 1 && (
            <div className="btn-row" role="tablist" aria-label="Tour affiché" style={{ marginTop: 8 }}>
              {[1, 2].map((n) => {
                const active = (selectedRound ?? meta.current_round) === n;
                return (
                  <button key={n} role="tab" aria-selected={active} className={active ? 'btn-primary btn-small' : 'btn-secondary btn-small'}
                    onClick={() => { setSelectedRound(n === meta.current_round ? null : n); roundRef.current = n === meta.current_round ? null : n; loadResults(true); }}>
                    Tour {n}{n === meta.current_round ? ' (en cours)' : ''}
                  </button>
                );
              })}
            </div>
          )}
          {paperInfo && (
            <div style={{ marginTop: 8 }}>
              <Alert type={paperInfo.provisional ? 'error' : 'success'}>
                {paperInfo.provisional ? 'Résultats provisoires : ' : 'Résultats complets : '}
                {paperInfo.bureaus_validated} bureau(x) papier validé(s) sur {paperInfo.bureaus_total} ({paperInfo.ballots} bulletins papier comptés).
              </Alert>
            </div>
          )}
        </div>
        <div className="btn-row">
          <button className="btn-secondary" onClick={exportCSV}>Exporter CSV</button>
          <button className="btn-primary" onClick={async () => {
            try { saveBlob((await downloadProcesVerbal(electionId)).data, `proces-verbal-election-${electionId}.pdf`); }
            catch (e) { setError(await errorDetail(e, 'Impossible de générer le procès-verbal.')); }
          }}>Procès-verbal (PDF)</button>
        </div>
      </div>

      {/* Predicted/final winner cards are rendered below in the metrics grid to avoid duplication. */}

      {error && <div style={{ marginBottom: 12, color: 'red' }}>{error}</div>}
      {loading && <div style={{ marginBottom: 12 }}>Chargement des résultats…</div>}

      {!loading && !error && (!results || results.length === 0) && (meta.total_votes === 0) && (
        <div style={{ padding: 20, borderRadius: 8, background: '#fff', border: '1px solid #eee', marginBottom: 12 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Aucun résultat disponible</div>
          <div style={{ color: '#666', marginBottom: 12 }}>Aucun vote n'a encore été enregistré pour cette élection.</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-small" onClick={() => loadResults(true)}>Rafraîchir</button>
            <button className="btn-secondary" onClick={() => navigate(`/institution/election/${electionId}`)}>Retour à l'élection</button>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gap: 16 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: 12 }}>
          {predictedWinner && (
            <Card>
              <div>
                <div style={{ color: predictionTitleColor, fontSize: 13 }}>{predictionTitle}</div>
                <div style={{ fontSize: 16, fontWeight: 700, marginTop: 6 }}>
                  {predictedWinner.type === 'absolute_majority' && `${predictedWinner.candidate} — ${predictedWinner.percent}% (majorité absolue)`}
                  {predictedWinner.type === 'top' && `${predictedWinner.candidate} — ${predictedWinner.percent}% (en tête)`}
                  {predictedWinner.type === 'second_round' && `Qualifiés 2e tour: ${predictedWinner.qualified.join(', ')}`}
                  {predictedWinner.type === 'second_round_leader' && `${predictedWinner.candidate} — ${predictedWinner.percent}% (en tête au 2e tour)`}
                  {predictedWinner.type === 'round2_winner' && `${predictedWinner.candidate} — ${predictedWinner.percent}% des bulletins`}
                  {predictedWinner.type === 'tie' && `Égalité entre : ${predictedWinner.candidates.join(', ')} — à départager`}
                  {predictedWinner.type === 'elected' && `${predictedWinner.candidate} — ${predictedWinner.percent}%`}
                  {predictedWinner.type === 'no_majority' && `${predictedWinner.candidate} — ${predictedWinner.percent}% (aucune majorité)`}
                </div>
              </div>
            </Card>
          )}

          {finalWinner && (
            <Card>
              <div>
                <div style={{ color: '#6b7280', fontSize: 13 }}>Décision finale</div>
                <div style={{ fontSize: 16, fontWeight: 700, marginTop: 6 }}>{finalWinner}</div>
              </div>
            </Card>
          )}
          <Card>
            <div>
              <div style={{ color: '#6b7280', fontSize: 13 }}>Total éligibles</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{eligibleCount !== null ? eligibleCount : '—'}</div>
            </div>
          </Card>

          <Card>
            <div>
              <div style={{ color: '#6b7280', fontSize: 13 }}>Ont voté</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{votedCount !== null ? votedCount : (meta.total_votes ?? 0)}</div>
            </div>
          </Card>

          <Card>
            <div>
              <div style={{ color: '#6b7280', fontSize: 13 }}>Abstention</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{(eligibleCount !== null && votedCount !== null) ? (eligibleCount - votedCount) : (eligibleCount !== null ? (eligibleCount - (meta.total_votes || 0)) : '—')}</div>
            </div>
          </Card>

          <Card>
            <div>
              <div style={{ color: '#6b7280', fontSize: 13 }}>Taux de participation</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{meta.participation_rate}%</div>
            </div>
          </Card>

          {/* Votes nuls */}
          <Card>
            <div>
              <div style={{ color: '#6b7280', fontSize: 13 }}>Votes nuls / blancs</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>
                {(() => {
                  const nul = results.find(r => r.candidate_id === null || (r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul')));
                  const nulCount = nul ? (nul.votes || 0) : 0;
                  const total = meta.total_votes || results.reduce((s, r) => s + (r.votes || 0), 0);
                  const pct = total ? ((nulCount / total) * 100).toFixed(1) : '0.0';
                  return `${nulCount} (${pct}%)`;
                })()}
              </div>
            </div>
          </Card>
        </div>

        <div className="split-2">
          <div style={{ background: 'white', padding: 20, borderRadius: 12, boxShadow: 'var(--shadow)' }}>
            <div style={{ height: Math.max(160, results.length * 80) }}>
                <Bar data={data} options={options} />
              </div>
              {timeline && timeline.length > 0 && (
                <div style={{ marginTop: 18, height: 200 }}>
                  <h3 style={{ marginTop: 0, marginBottom: 8 }}>Evolution des votes</h3>
                  <div style={{ height: 140 }}>
                    <Bar data={timelineData} options={timelineOptions} />
                  </div>
                </div>
              )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {electionStatus === 'second_round_required' && qualifiedCandidates && qualifiedCandidates.length > 0 && (
              <div className="card">
                <div style={{ fontWeight: 700, marginBottom: 6 }}>Candidats qualifiés pour le 2e tour</div>
                {qualifiedCandidates.map((q) => (
                  <div key={q.candidate_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0' }}>
                    <div>{q.number ? `N° ${q.number} — ` : ''}{q.candidate_name}</div>
                    <div style={{ color: '#6b7280' }}>{q.percent}%</div>
                  </div>
                ))}
                <p className="muted" style={{ fontSize: 13 }}>
                  Le second tour se déroule dans cette même élection : mêmes électeurs, mêmes liens et postes. Les candidats non qualifiés n'apparaîtront plus ; leurs numéros ne changent pas.
                </p>
                <button className="btn-primary" onClick={() => {
                  setAdvError(''); setForceNeeded(false);
                  setAdvForm({ start: '', end: '', selected: qualifiedCandidates.map((c) => c.candidate_id).filter(Boolean), force: false, reason: '' });
                  setShowCreateModal(true);
                }}>Ouvrir le 2e tour</button>
              </div>
            )}
            {electionStatus === 'second_round_held' && <Alert type="info">Un second tour a eu lieu dans cette élection. Ces chiffres sont ceux du <strong>tour 1</strong> (conservés tels quels).</Alert>}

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
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <Alert type="info">Avant de continuer : le tour 1 doit être fermé, <strong>tous les postes hors ligne synchronisés</strong> et tous les bureaux papier validés. Après l'ouverture, le tour 1 ne peut plus changer.</Alert>
                  {advError && <Alert type="error">{advError}</Alert>}
                  <fieldset className="vote-fieldset">
                    <legend style={{ fontSize: '1rem', fontWeight: 700, marginBottom: 6 }}>Candidats qualifiés (au moins 2)</legend>
                    {results.filter((r) => r.candidate_id).map((r) => (
                      <label key={r.candidate_id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '4px 0', cursor: 'pointer' }}>
                        <input type="checkbox" style={{ width: 22, height: 22, flex: 'none' }} checked={advForm.selected.includes(r.candidate_id)}
                          onChange={(ev) => setAdvForm((f) => ({ ...f, selected: ev.target.checked ? [...f.selected, r.candidate_id] : f.selected.filter((x) => x !== r.candidate_id) }))} />
                        <span>{r.number ? `N° ${r.number} — ` : ''}{r.candidate_name} <span className="muted">({r.votes} voix)</span></span>
                      </label>
                    ))}
                  </fieldset>
                  <label htmlFor="adv-start">Début du 2e tour (vide = maintenant)</label>
                  <input id="adv-start" type="datetime-local" value={advForm.start} onChange={(ev) => setAdvForm({ ...advForm, start: ev.target.value })} />
                  <label htmlFor="adv-end">Fin du 2e tour</label>
                  <input id="adv-end" type="datetime-local" required value={advForm.end} onChange={(ev) => setAdvForm({ ...advForm, end: ev.target.value })} />
                  {forceNeeded && (
                    <>
                      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" style={{ width: 22, height: 22 }} checked={advForm.force} onChange={(ev) => setAdvForm({ ...advForm, force: ev.target.checked })} /> Ouvrir quand même (un candidat a déjà la majorité)</label>
                      {advForm.force && <textarea aria-label="Motif" rows={2} required minLength={5} placeholder="Motif (obligatoire)" value={advForm.reason} onChange={(ev) => setAdvForm({ ...advForm, reason: ev.target.value })} />}
                    </>
                  )}
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <LoadingButton type="submit" className="btn-primary" loading={advBusy} disabled={advForm.selected.length < 2 || !advForm.end} loadingText="Ouverture…">Ouvrir le 2e tour</LoadingButton>
                    <button type="button" className="btn-secondary" onClick={() => setShowCreateModal(false)}>Annuler</button>
                  </div>
                </div>
              </form>
            </Modal>
          )}

          {successMessage && <div style={{ marginTop: 8 }}><Alert type="success">{successMessage}</Alert></div>}

            {(() => {
              const filteredResults = showNullVotes ? results : results.filter(r => !(r.candidate_id === null || (r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul'))));
              const total = meta.total_votes || results.reduce((s, r) => s + (r.votes || 0), 0);
              const totalFiltered = filteredResults.reduce((s, r) => s + (r.votes || 0), 0);
              const leaderVotes = filteredResults.reduce((m, r) => Math.max(m, r.votes || 0), 0);
              const leaderPercent = totalFiltered ? (leaderVotes / totalFiltered) * 100 : 0;

              return (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div style={{ fontSize: 13, color: '#374151', fontWeight: 700 }}>Détails par candidat</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <label style={{ fontSize: 13, color: '#6b7280' }}>
                        <input type="checkbox" checked={showNullVotes} onChange={() => setShowNullVotes(s => !s)} style={{ marginRight: 8 }} />
                        Afficher votes nuls
                      </label>
                    </div>
                  </div>

                  {filteredResults.map((r) => {
                    const isNull = r.candidate_id === null || (r.candidate_name && r.candidate_name.toLowerCase().includes('vote nul'));
                    const percent = total ? (r.votes / total) * 100 : 0;
                    const gap = Math.max(0, leaderPercent - percent);
                    const barWidth = `${total ? Math.round((r.votes / total) * 100) : 0}%`;
                    return (
                      <div key={`${r.candidate_id || 'null'}-${r.candidate_name}`} style={{ padding: 14, borderRadius: 10, background: isNull ? '#fff7f7' : 'white', border: isNull ? '1px solid #ffd6d6' : '1px solid #eee', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <div>
                          <div style={{ fontWeight: 700 }}>{r.number ? `N° ${r.number} — ` : ''}{r.candidate_name}</div>
                          <div style={{ fontSize: 12, color: '#6b7280' }}>
                            {r.votes} votes • {percent.toFixed(1)}%
                            {r.votes === leaderVotes ? (
                              <span style={{ marginLeft: 8, fontWeight: 700, color: '#0f5132' }}>Leader</span>
                            ) : (
                              <span style={{ marginLeft: 8, color: '#6b7280' }}>Écart vs leader: {gap.toFixed(1)} pts</span>
                            )}
                          </div>
                        </div>
                        <div style={{ width: 160 }}>
                          <div style={{ height: 12, background: '#f1f5f9', borderRadius: 999 }}>
                            <div style={{ width: barWidth, height: 12, background: isNull ? '#ff6b6b' : '#3b82f6', borderRadius: 999 }} />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}

          </div>
        </div>
      </div>
    </div>
  );
}
