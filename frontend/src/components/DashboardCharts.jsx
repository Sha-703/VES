import React, { useEffect, useMemo, useState } from 'react';
import { Bar, Doughnut, Line } from 'react-chartjs-2';
import {
  Chart as ChartJS, CategoryScale, LinearScale, BarElement, ArcElement, PointElement, LineElement,
  Filler, Title, Tooltip, Legend,
} from 'chart.js';
import { getElectionTimeline } from '../services/api';

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, PointElement, LineElement, Filler, Title, Tooltip, Legend);

// Couleurs (contraste suffisant sur fond blanc ; l'information n'est jamais portée par la couleur seule : légendes + libellés)
const BLUE = '#0069d9';
const GREY = '#cbd5e1';
const GREEN = '#218838';
const AMBER = '#d97706';
const SLATE = '#64748b';

const MAX_ELECTIONS_SHOWN = 8;
const shorten = (txt = '', n = 22) => (txt.length > n ? `${txt.slice(0, n - 1)}…` : txt);

// Découpe un libellé en 2 lignes max (Chart.js accepte un tableau de lignes) pour éviter les titres tronqués
export function wrapLabel(txt = '', width = 18) {
  const words = String(txt).split(/\s+/);
  const lines = [];
  let cur = '';
  words.forEach((w) => {
    if ((cur + ' ' + w).trim().length > width && cur) { lines.push(cur); cur = w; } else { cur = (cur + ' ' + w).trim(); }
  });
  if (cur) lines.push(cur);
  if (lines.length > 2) return [lines[0], `${lines.slice(1).join(' ').slice(0, width - 1)}…`];
  return lines;
}

// Statut d'une élection : ouverte / à venir / terminée
export function electionStatus(e, now = new Date()) {
  if (e.is_open) return 'open';
  if (e.start && new Date(e.start) > now) return 'upcoming';
  return 'closed';
}

// Cumule les votes dans le temps ; regroupe par heure si l'élection dure longtemps
export function buildCumulative(timeline) {
  const points = (timeline || [])
    .filter((t) => t && t.timestamp)
    .map((t) => ({ date: new Date(t.timestamp), total: t.total || 0 }))
    .sort((a, b) => a.date - b.date);
  if (!points.length) return { labels: [], values: [] };
  const spanHours = (points[points.length - 1].date - points[0].date) / 36e5;
  const byHour = spanHours > 6;
  const buckets = new Map();
  points.forEach((p) => {
    const d = new Date(p.date);
    if (byHour) d.setMinutes(0, 0, 0);
    const key = d.getTime();
    buckets.set(key, (buckets.get(key) || 0) + p.total);
  });
  let running = 0;
  const labels = [];
  const values = [];
  [...buckets.entries()].sort((a, b) => a[0] - b[0]).forEach(([ts, n]) => {
    running += n;
    const d = new Date(ts);
    labels.push(
      spanHours > 24
        ? d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    );
    values.push(running);
  });
  return { labels, values };
}

function ChartCard({ title, summary, children, extra }) {
  const id = `chart-${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
  return (
    <figure className="card chart-card" aria-labelledby={id} style={{ margin: 0 }}>
      <div className="flex-between" style={{ marginBottom: 8 }}>
        <figcaption id={id} style={{ fontWeight: 700, color: 'var(--dark)' }}>{title}</figcaption>
        {extra}
      </div>
      <div className="chart-box">{children}</div>
      {/* Alternative textuelle pour les lecteurs d'écran */}
      <p className="sr-only">{summary}</p>
    </figure>
  );
}

export default function DashboardCharts({ elections = [], eligibleVoters = null, toolbar = null }) {
  const [selectedId, setSelectedId] = useState('');
  const [timeline, setTimeline] = useState([]);

  // Élection sélectionnée par défaut : une élection ouverte, sinon la plus récente
  useEffect(() => {
    if (!elections.length) { setSelectedId(''); return; }
    if (selectedId && elections.some((e) => String(e.id) === String(selectedId))) return;
    const open = elections.find((e) => e.is_open);
    const latest = [...elections].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
    setSelectedId(String((open || latest).id));
  }, [elections, selectedId]);

  const selected = useMemo(() => elections.find((e) => String(e.id) === String(selectedId)) || null, [elections, selectedId]);
  const selectedVoted = selected?.voted_voters_count ?? 0;

  // Évolution de la participation de l'élection choisie (rechargée seulement quand le nombre de votants change)
  useEffect(() => {
    let cancelled = false;
    if (!selectedId) { setTimeline([]); return undefined; }
    getElectionTimeline(selectedId, { unit: 'minute' })
      .then((res) => { if (!cancelled) setTimeline(res.data?.timeline || []); })
      .catch(() => { if (!cancelled) setTimeline([]); });
    return () => { cancelled = true; };
  }, [selectedId, selectedVoted]);

  if (!elections.length) {
    return (
      <div className="card" style={{ textAlign: 'center', marginBottom: 18 }}>
        <p style={{ margin: 0 }}>Créez votre première élection pour voir apparaître ici les graphiques de participation et de résultats.</p>
      </div>
    );
  }

  // --- 1. Participation par élection ---------------------------------------------------------
  const recent = [...elections].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, MAX_ELECTIONS_SHOWN);
  const eligible = Number(eligibleVoters) || 0;
  const votedData = recent.map((e) => e.voted_voters_count ?? 0);
  const remainingData = recent.map((e) => Math.max(eligible - (e.voted_voters_count ?? 0), 0));
  const participationData = {
    labels: recent.map((e) => wrapLabel(e.title)),
    datasets: [
      { label: 'Ont voté', data: votedData, backgroundColor: BLUE, borderRadius: 4 },
      ...(eligible ? [{ label: 'Pas encore voté', data: remainingData, backgroundColor: GREY, borderRadius: 4 }] : []),
    ],
  };
  const participationOptions = {
    indexAxis: 'y',
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { position: 'bottom' },
      tooltip: {
        callbacks: {
          afterBody: (items) => {
            const i = items[0]?.dataIndex ?? 0;
            return eligible ? `Participation : ${((votedData[i] / eligible) * 100).toFixed(1)} %` : '';
          },
        },
      },
    },
    scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true } },
  };
  const participationSummary = recent
    .map((e, i) => `${e.title} : ${votedData[i]} votant(s)${eligible ? ` sur ${eligible} électeurs éligibles` : ''}`)
    .join(' ; ');

  // --- 2. Statut des élections ---------------------------------------------------------------
  const now = new Date();
  const statusCount = { open: 0, upcoming: 0, closed: 0 };
  elections.forEach((e) => { statusCount[electionStatus(e, now)] += 1; });
  const statusData = {
    labels: ['Ouvertes', 'À venir', 'Terminées'],
    datasets: [{ data: [statusCount.open, statusCount.upcoming, statusCount.closed], backgroundColor: [GREEN, AMBER, SLATE], borderWidth: 2 }],
  };
  const statusOptions = { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, cutout: '60%' };
  const statusSummary = `Ouvertes : ${statusCount.open} ; à venir : ${statusCount.upcoming} ; terminées : ${statusCount.closed}.`;

  // --- 3. Voix par candidat (élection choisie) -----------------------------------------------
  const candidates = [...(selected?.candidates || [])].sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0));
  const candidatesData = {
    labels: candidates.map((c) => wrapLabel(c.name)),
    datasets: [{ label: 'Voix', data: candidates.map((c) => c.vote_count || 0), backgroundColor: BLUE, borderRadius: 4 }],
  };
  const candidatesOptions = {
    indexAxis: 'y',
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { x: { beginAtZero: true, ticks: { precision: 0 } } },
  };
  const candidatesSummary = candidates.length
    ? candidates.map((c) => `${c.name} : ${c.vote_count || 0} voix`).join(' ; ')
    : 'Aucun candidat pour cette élection.';

  // --- 4. Participation dans le temps (élection choisie) -------------------------------------
  const cumulative = buildCumulative(timeline);
  const timelineData = {
    labels: cumulative.labels,
    datasets: [{
      label: 'Votes cumulés',
      data: cumulative.values,
      borderColor: BLUE,
      backgroundColor: 'rgba(0,105,217,0.15)',
      fill: true,
      tension: 0.25,
      pointRadius: cumulative.values.length > 40 ? 0 : 3,
    }],
  };
  const timelineOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { ticks: { maxTicksLimit: 8 } } },
  };
  const timelineSummary = cumulative.values.length
    ? `${cumulative.values[cumulative.values.length - 1]} vote(s) enregistré(s) au total, de ${cumulative.labels[0]} à ${cumulative.labels[cumulative.labels.length - 1]}.`
    : 'Aucun vote enregistré pour le moment.';

  const picker = (
    <select
      aria-label="Élection affichée dans les graphiques de résultats"
      value={selectedId}
      onChange={(e) => setSelectedId(e.target.value)}
      style={{ width: 'auto', maxWidth: 220, padding: '6px 8px' }}
    >
      {elections.map((e) => <option key={e.id} value={e.id}>{shorten(e.title, 30)}</option>)}
    </select>
  );

  return (
    <section aria-label="Statistiques" style={{ marginBottom: 18 }}>
      <div className="flex-between" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Statistiques</h2>
        <div className="charts-toolbar">
          {toolbar}
          {elections.length > MAX_ELECTIONS_SHOWN && (
            <span className="muted" style={{ fontSize: 13 }}>Participation : les {MAX_ELECTIONS_SHOWN} élections les plus récentes</span>
          )}
        </div>
      </div>
      <div className="chart-grid">
        <ChartCard title="Participation par élection" summary={participationSummary}>
          <Bar data={participationData} options={participationOptions} role="img" aria-label="Diagramme en barres de la participation par élection" />
        </ChartCard>
        <ChartCard title="Statut des élections" summary={statusSummary}>
          <Doughnut data={statusData} options={statusOptions} role="img" aria-label="Répartition des élections par statut" />
        </ChartCard>
        <ChartCard title="Voix par candidat" summary={candidatesSummary} extra={picker}>
          <Bar data={candidatesData} options={candidatesOptions} role="img" aria-label="Diagramme en barres des voix par candidat" />
        </ChartCard>
        <ChartCard title="Participation dans le temps" summary={timelineSummary}>
          <Line data={timelineData} options={timelineOptions} role="img" aria-label="Courbe des votes cumulés dans le temps" />
        </ChartCard>
      </div>
    </section>
  );
}
