import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '../components/FormComponents';
import { API_HOST } from '../services/api';
import { errorDetail, stationBundle, stationCancel, stationCast, stationCheckin, stationLogin, stationMe, stationSearch, stationSync } from '../services/api';
import {
  addBallot, addCheckin, allItems, cryptoAvailable, loadBundle, locallyCheckedIn, pendingCounts, removeItems, saveBundle, searchRoll, warmOfflineCache,
} from '../services/offlineStation';
import { LoadingButton } from '../components/Loading';

const photoUrl = (p) => (!p ? null : p.startsWith('http') || p.startsWith('blob:') ? p : `${API_HOST}${p}`);
const STATE_LABEL = { ok: 'Peut voter', waiting: 'Pointé — en cours', voted: 'A déjà voté' };
const REASONS = { deja_vote: 'a déjà voté ailleurs', hors_liste: "n'est pas sur la liste", hors_periode: 'hors de la période de vote', invalide: 'donnée invalide', illisible: 'illisible', excedent: 'en excès' };

// État de l'élection à partir des données téléchargées (utilisé hors ligne, avec l'horloge de l'appareil)
const windowOpen = (e) => { const now = Date.now(); return (!e.start || now >= new Date(e.start)) && (!e.end || now < new Date(e.end)); };

/** Poste de vote assisté : l'agent pointe l'électeur, puis l'électeur vote seul sur l'écran. */
export default function StationPage() {
  const [authed, setAuthed] = useState(Boolean(localStorage.getItem('station_token')));
  const [key, setKey] = useState('');
  const [me, setMe] = useState(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [assisted, setAssisted] = useState(false);
  const [kiosk, setKiosk] = useState(null);       // { checkinId } quand l'électeur vote
  const [choice, setChoice] = useState(undefined); // undefined = pas de choix ; null = vote blanc/nul ; objet = candidat
  const [thanks, setThanks] = useState(false);
  const searchRef = useRef(null);
  // ---- mode hors ligne
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [forceOffline, setForceOffline] = useState(false);
  const [bundle, setBundle] = useState(null);
  const [pending, setPending] = useState({ checkins: 0, ballots: 0 });
  const [localDone, setLocalDone] = useState(new Set());
  const [syncing, setSyncing] = useState(false);
  const [report, setReport] = useState(null);
  const offlineMode = forceOffline || !online;
  const hasPending = pending.checkins + pending.ballots > 0;

  const refreshLocal = useCallback(async () => {
    try { setPending(await pendingCounts()); setLocalDone(await locallyCheckedIn()); } catch (e) { /* stockage indisponible */ }
  }, []);
  useEffect(() => { refreshLocal(); loadBundle().then(setBundle).catch(() => {}); }, [refreshLocal]);
  useEffect(() => {
    const up = () => setOnline(true); const down = () => setOnline(false);
    window.addEventListener('online', up); window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  // met en cache les fichiers de l'application dès que le poste est ouvert avec internet (rechargement possible hors ligne)
  useEffect(() => { if (authed && online) warmOfflineCache(); }, [authed, online]);

  const loadMe = useCallback(async () => {
    try { setMe((await stationMe()).data); setError(''); }
    catch (e) {
      if (e.response?.status === 401) { setAuthed(false); return; }
      const local = await loadBundle().catch(() => null);
      if (local && !e.response) { setMe({ station: local.station, election: local.election, candidates: local.candidates, waiting: 0, votes: 0 }); setError(''); }
      else setError(await errorDetail(e));
    }
  }, []);
  useEffect(() => { if (authed) loadMe(); }, [authed, loadMe]);
  // hors ligne : on s'appuie sur les données téléchargées
  useEffect(() => {
    if (authed && offlineMode && bundle) setMe((m) => ({ ...(m || {}), station: bundle.station, election: { ...bundle.election, voting_open: windowOpen(bundle.election) }, candidates: bundle.candidates, waiting: 0, votes: pending.checkins }));
  }, [authed, offlineMode, bundle, pending.checkins]);

  // recherche d'électeur avec un léger délai
  useEffect(() => {
    if (!authed || kiosk) return undefined;
    if (query.trim().length < 2) { setResults([]); return undefined; }
    if (offlineMode) { setResults(bundle ? searchRoll(bundle, query, localDone) : []); return undefined; }
    const t = setTimeout(async () => {
      try { setResults((await stationSearch(query.trim())).data.results); } catch (e) { setError(await errorDetail(e)); }
    }, 300);
    return () => clearTimeout(t);
  }, [query, authed, kiosk, offlineMode, bundle, localDone]);

  const login = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = (await stationLogin(key)).data;
      localStorage.setItem('station_token', res.token);
      setAuthed(true); setKey('');
    } catch (err) { setError(await errorDetail(err, 'Connexion impossible.')); }
    finally { setBusy(false); }
  };
  const prepare = async () => {
    setBusy(true); setError(''); setInfo('');
    try {
      const data = (await stationBundle()).data;
      await saveBundle({ ...data, round: data.round || data.election?.round || 1 }); setBundle({ ...data, round: data.round || data.election?.round || 1 });
      await warmOfflineCache();
      setInfo(`Mode hors ligne prêt : ${data.roll.length} électeur(s) et ${data.candidates.length} candidat(s) téléchargés.`);
    } catch (err) { setError(await errorDetail(err, 'Préparation impossible (connexion requise).')); }
    finally { setBusy(false); }
  };

  const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
  const syncNow = useCallback(async () => {
    setSyncing(true); setError(''); setInfo('');
    try {
      const rejected = []; let accepted = 0; let excess = 0; let unreadable = 0;
      // 1) tous les pointages d'abord, 2) puis les bulletins (le serveur limite les bulletins aux pointages acceptés)
      const checkins = (await allItems('checkins')).sort((a, b) => a.at.localeCompare(b.at));
      for (const part of chunk(checkins, 500)) {
        const res = (await stationSync({ checkins: part, ballots: [] })).data;
        accepted += res.checkins.accepted.length;
        res.checkins.rejected.forEach((r) => rejected.push(r));
        await removeItems('checkins', part.map((c) => c.uid));
      }
      const ballots = (await allItems('ballots')).sort((a, b) => a.r - b.r); // ordre aléatoire : aucun lien avec les pointages
      for (const part of chunk(ballots, 500)) {
        const res = (await stationSync({ checkins: [], ballots: part.map(({ uid, ct, hour, round }) => ({ uid, ct, hour, round })) })).data;
        res.ballots.rejected.forEach((r) => { if (r.reason === 'excedent') excess += 1; else unreadable += 1; });
        await removeItems('ballots', part.map((b) => b.uid));
      }
      setReport({ accepted, rejected, excess, unreadable, at: new Date() });
      await refreshLocal(); await loadMe();
    } catch (err) {
      if (err.response?.status === 401) { setAuthed(false); setError('Session expirée : reconnectez-vous avec la clé du poste, puis synchronisez. Les votes enregistrés sont conservés sur cet appareil.'); }
      else setError(await errorDetail(err, 'Synchronisation impossible. Les votes restent sur cet appareil.'));
    } finally { setSyncing(false); }
  }, [loadMe, refreshLocal]);
  // synchronisation automatique au retour d'internet
  useEffect(() => { if (online && authed && hasPending && !syncing && !kiosk) syncNow(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [online]);

  const logout = () => { localStorage.removeItem('station_token'); setAuthed(false); setMe(null); setResults([]); setQuery(''); };

  const startVote = async (voter) => {
    setBusy(true); setError(''); setInfo('');
    if (offlineMode) {
      try {
        if (!bundle || !cryptoAvailable()) throw new Error('prep');
        const item = await addCheckin(voter.id, assisted, bundle.round || 1);
        await refreshLocal();
        setChoice(undefined); setKiosk({ offline: true, uid: item.uid });
      } catch (err) {
        setError(err.message === 'prep' ? "Mode hors ligne indisponible : préparez-le d'abord avec internet (et ouvrez le site en https)." : "Pointage impossible sur cet appareil.");
      } finally { setBusy(false); }
      return;
    }
    try {
      const checkinId = voter.checkin_id || (await stationCheckin(voter.id, assisted)).data.checkin_id;
      setChoice(undefined); setKiosk({ checkinId });
    } catch (err) { setError(await errorDetail(err, 'Pointage impossible.')); }
    finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true); setError('');
    try {
      if (kiosk.offline) await addBallot(bundle.public_key, choice ? choice.id : null, bundle.round || 1);
      else await stationCast(kiosk.checkinId, choice ? choice.id : null);
      setThanks(true);
      setTimeout(() => { setThanks(false); setKiosk(null); setChoice(undefined); setQuery(''); setResults([]); setAssisted(false); setInfo(offlineMode ? 'Vote enregistré sur cet appareil (chiffré). Il sera envoyé à la prochaine synchronisation.' : 'Vote enregistré.'); refreshLocal(); if (!offlineMode) loadMe(); searchRef.current?.focus(); }, 4000);
    } catch (err) {
      setError(await errorDetail(err, "Le vote n'a pas pu être enregistré."));
      if (err.response?.status === 409) { setKiosk(null); setChoice(undefined); loadMe(); }
    } finally { setBusy(false); }
  };
  const cancelCheckin = async () => {
    if (kiosk.offline) { await removeItems('checkins', [kiosk.uid]); await refreshLocal(); }
    else { try { await stationCancel(kiosk.checkinId); } catch (e) { /* déjà annulé */ } }
    setKiosk(null); setChoice(undefined); setInfo('Pointage annulé.');
  };

  if (!authed) {
    return (
      <div className="container station-page">
        <form className="card manage-card station-login" onSubmit={login}>
          <h1 className="manage-card-title" style={{ fontSize: 18 }}>Poste de vote</h1>
          <p className="manage-card-desc">Saisissez la clé du poste fournie par l'organisateur.</p>
          {error && <Alert type="error">{error}</Alert>}
          <label className="candidate-form__field" htmlFor="station-key">
            <span>Clé du poste</span>
            <input id="station-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="XXXX-XXXX-XX" autoComplete="off" autoCapitalize="characters" spellCheck={false} required />
          </label>
          <LoadingButton type="submit" className="btn-primary" loading={busy} loadingText="Connexion…">Ouvrir le poste</LoadingButton>
          {hasPending && <p className="manage-card-desc">{pending.checkins} vote(s) enregistré(s) hors ligne attendent d'être envoyés : connectez-vous pour les synchroniser.</p>}
          {!online && <p className="manage-card-desc">Pas de connexion : la clé ne peut pas être vérifiée.</p>}
        </form>
      </div>
    );
  }
  if (!me) return <div role="status" style={{ textAlign: 'center', padding: 40 }}>{error ? <Alert type="error">{error}</Alert> : 'Chargement…'}</div>;

  // ------------------------------------------------------------------ écran de l'électeur (borne)
  if (kiosk) {
    return (
      <div className="kiosk" role="dialog" aria-modal="true" aria-label="Écran de vote">
        {thanks ? (
          <div className="kiosk__center">
            <div style={{ fontSize: '4rem' }} aria-hidden="true">✅</div>
            <h1>Merci, votre vote est enregistré.</h1>
            <p>Rendez l'appareil à l'agent du bureau.</p>
          </div>
        ) : choice === undefined ? (
          <>
            <h1 className="kiosk__title">Choisissez votre candidat</h1>
            {error && <Alert type="error">{error}</Alert>}
            <div className="kiosk__grid">
              {me.candidates.map((c) => (
                <button key={c.id} className="kiosk__candidate" onClick={() => setChoice(c)}>
                  <span className="kiosk__number">{c.number ?? '•'}</span>
                  {photoUrl(c.photo) && <img src={photoUrl(c.photo)} alt="" />}
                  <span className="kiosk__name">{c.name}</span>
                  {c.position && <span className="kiosk__meta">{c.position}</span>}
                </button>
              ))}
              <button className="kiosk__candidate kiosk__blank" onClick={() => setChoice(null)}>
                <span className="kiosk__name">Vote blanc / nul</span>
              </button>
            </div>
            <button className="btn-secondary kiosk__cancel" onClick={cancelCheckin}>Annuler (agent)</button>
          </>
        ) : (
          <div className="kiosk__center">
            <p>Vous votez pour :</p>
            {choice && photoUrl(choice.photo) && (
              <img className="kiosk__confirm-photo" src={photoUrl(choice.photo)} alt="" />
            )}
            <h1 className="kiosk__confirm-title">{choice ? `N° ${choice.number ?? ''} — ${choice.name}` : 'Vote blanc / nul'}</h1>
            <p><strong>Ce choix est définitif.</strong></p>
            {error && <Alert type="error">{error}</Alert>}
            <div className="btn-row" style={{ justifyContent: 'center', width: '100%' }}>
              <button className="btn-secondary kiosk__action" onClick={() => setChoice(undefined)} disabled={busy}>Changer</button>
              <LoadingButton className="btn-success kiosk__action" onClick={confirm} loading={busy} loadingText="Enregistrement…">Confirmer mon vote</LoadingButton>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ------------------------------------------------------------------ bureau de l'agent
  return (
    <div className="container station-page">
      <header className="election-hero">
        <div className="election-hero__row">
          <div className="election-hero__group" style={{ justifyContent: 'flex-start' }}>
            <div>
              <p className="station-hero__eyebrow">{me.election.institution} — {me.station.name}</p>
              <h1 className="election-hero__title">{me.election.title}{me.election.round > 1 ? ' — 2e tour' : ''}</h1>
            </div>
          </div>
          <div className="election-hero__meta">
            <span className="election-hero__stat"><span>{me.election.voting_open ? 'Statut' : 'État'}</span><strong>{me.election.voting_open ? 'Ouvert' : 'Fermé'}</strong></span>
            <span className="election-hero__stat"><span>{offlineMode ? 'Votes hors ligne' : 'Votes au poste'}</span><strong>{me.votes}</strong></span>
            <button type="button" className="election-hero__back" onClick={logout}>Quitter</button>
          </div>
        </div>
      </header>

      <div className="manage-rows">
        <div className="manage-row manage-row--1">
          <section className="card manage-card station-status">
            <div className="manage-card-head">
              <div className="station-status__left">
                <span className={`status-chip ${offlineMode ? 'status-chip--closed' : 'status-chip--open'}`}>
                  <span className="status-chip__dot" aria-hidden="true" />{offlineMode ? 'Mode hors ligne' : 'En ligne'}
                </span>
                {hasPending && <span className="station-status__pending"><strong>{pending.checkins}</strong> vote(s) à synchroniser</span>}
                {bundle && <span className="manage-card-desc">Prêt hors ligne : {bundle.roll.length} électeurs · {new Date(bundle.generated_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span>}
              </div>
              <div className="btn-row">
                <LoadingButton className="btn-secondary btn-small" onClick={prepare} loading={busy} disabled={!online} loadingText="Préparation…">{bundle ? 'Actualiser les données' : 'Préparer le mode hors ligne'}</LoadingButton>
                <LoadingButton className="btn-primary btn-small" onClick={syncNow} loading={syncing} disabled={!online || !hasPending} loadingText="Envoi…">Synchroniser</LoadingButton>
              </div>
            </div>
            <label className="station-offline-toggle">
              <input type="checkbox" checked={forceOffline} onChange={(e) => setForceOffline(e.target.checked)} />
              <span>Travailler hors ligne même si internet est disponible</span>
            </label>
          </section>
        </div>

        {error && <Alert type="error">{error}</Alert>}
        {info && <Alert type="success">{info}</Alert>}
        {report && (
          <Alert type={report.rejected.length || report.excess || report.unreadable ? 'error' : 'success'}>
            <strong>Synchronisation terminée : {report.accepted} vote(s) envoyé(s).</strong>
            {report.rejected.length > 0 && (
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {report.rejected.map((r, i) => {
                  const v = bundle?.roll.find((x) => x.id === Number(r.voter_id));
                  return <li key={i}>{v ? `${v.name || v.identifier} (${v.identifier})` : 'Électeur'} — non retenu : {REASONS[r.reason] || r.reason}</li>;
                })}
              </ul>
            )}
            {(report.excess > 0 || report.unreadable > 0) && <div>{report.excess + report.unreadable} bulletin(s) écarté(s) par le serveur (liés aux pointages non retenus). L'organisateur en est informé dans le journal.</div>}
          </Alert>
        )}

        <div className="manage-row manage-row--1">
          <section className="card manage-card">
            <h2 className="manage-card-title">1. Retrouver l'électeur</h2>
            <label htmlFor="station-search" className="sr-only">Matricule ou nom</label>
            <input id="station-search" className="station-search" ref={searchRef} autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Matricule ou nom (2 lettres minimum)" autoComplete="off" />
            <label className="station-offline-toggle">
              <input type="checkbox" checked={assisted} onChange={(e) => setAssisted(e.target.checked)} />
              <span>L'électeur a besoin d'aide de l'agent (noté, sans le choix)</span>
            </label>
            {query.trim().length >= 2 && results.length === 0 && <p className="manage-card-desc">Aucun électeur trouvé sur la liste.</p>}
            <ul className="station-results">
              {results.map((r) => (
                <li key={r.id}>
                  <div style={{ minWidth: 0 }}>
                    <strong>{r.name || r.identifier}</strong>
                    <div className="manage-card-desc">{r.identifier} · {STATE_LABEL[r.state]}</div>
                  </div>
                  {r.state === 'voted' ? <span className="muted">—</span> : (
                    <button type="button" className="btn-primary btn-small" disabled={busy || !me.election.voting_open || (r.state === 'waiting' && !r.checkin_id)} onClick={() => startVote(r)}>
                      {r.state === 'waiting' ? 'Reprendre' : 'Pointer et faire voter'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <p className="station-note">Vérifiez la pièce d'identité avant de pointer. Après le pointage, tendez l'appareil à l'électeur : l'agent ne regarde pas l'écran.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
