import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '../components/FormComponents';
import { API_HOST } from '../services/api';
import { errorDetail, stationCancel, stationCast, stationCheckin, stationLogin, stationMe, stationSearch } from '../services/api';

const photoUrl = (p) => (!p ? null : p.startsWith('http') || p.startsWith('blob:') ? p : `${API_HOST}${p}`);
const STATE_LABEL = { ok: 'Peut voter', waiting: 'Pointé — en cours', voted: 'A déjà voté' };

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

  const loadMe = useCallback(async () => {
    try { setMe((await stationMe()).data); setError(''); }
    catch (e) { if (e.response?.status === 401) setAuthed(false); else setError(await errorDetail(e)); }
  }, []);
  useEffect(() => { if (authed) loadMe(); }, [authed, loadMe]);

  // recherche d'électeur avec un léger délai
  useEffect(() => {
    if (!authed || kiosk) return undefined;
    if (query.trim().length < 2) { setResults([]); return undefined; }
    const t = setTimeout(async () => {
      try { setResults((await stationSearch(query.trim())).data.results); } catch (e) { setError(await errorDetail(e)); }
    }, 300);
    return () => clearTimeout(t);
  }, [query, authed, kiosk]);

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
  const logout = () => { localStorage.removeItem('station_token'); setAuthed(false); setMe(null); setResults([]); setQuery(''); };

  const startVote = async (voter) => {
    setBusy(true); setError(''); setInfo('');
    try {
      const checkinId = voter.checkin_id || (await stationCheckin(voter.id, assisted)).data.checkin_id;
      setChoice(undefined); setKiosk({ checkinId });
    } catch (err) { setError(await errorDetail(err, 'Pointage impossible.')); }
    finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true); setError('');
    try {
      await stationCast(kiosk.checkinId, choice ? choice.id : null);
      setThanks(true);
      setTimeout(() => { setThanks(false); setKiosk(null); setChoice(undefined); setQuery(''); setResults([]); setAssisted(false); setInfo('Vote enregistré.'); loadMe(); searchRef.current?.focus(); }, 4000);
    } catch (err) {
      setError(await errorDetail(err, "Le vote n'a pas pu être enregistré."));
      if (err.response?.status === 409) { setKiosk(null); setChoice(undefined); loadMe(); }
    } finally { setBusy(false); }
  };
  const cancelCheckin = async () => {
    try { await stationCancel(kiosk.checkinId); } catch (e) { /* déjà annulé */ }
    setKiosk(null); setChoice(undefined); setInfo('Pointage annulé.');
  };

  if (!authed) {
    return (
      <form className="card" onSubmit={login} style={{ maxWidth: 440, margin: '0 auto' }}>
        <h1 style={{ fontSize: '1.5rem', marginTop: 0 }}>Poste de vote</h1>
        <p className="muted">Saisissez la clé du poste fournie par l'organisateur.</p>
        {error && <Alert type="error">{error}</Alert>}
        <div className="form-group">
          <label htmlFor="station-key">Clé du poste</label>
          <input id="station-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="XXXX-XXXX-XX" autoComplete="off" autoCapitalize="characters" spellCheck={false} required />
        </div>
        <button className="btn-primary btn-block" disabled={busy}>{busy ? 'Connexion…' : 'Ouvrir le poste'}</button>
      </form>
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
            <h1 style={{ fontSize: '2.4rem' }}>{choice ? `N° ${choice.number ?? ''} — ${choice.name}` : 'Vote blanc / nul'}</h1>
            <p><strong>Ce choix est définitif.</strong></p>
            {error && <Alert type="error">{error}</Alert>}
            <div className="btn-row" style={{ justifyContent: 'center', width: '100%' }}>
              <button className="btn-secondary kiosk__action" onClick={() => setChoice(undefined)} disabled={busy}>Changer</button>
              <button className="btn-success kiosk__action" onClick={confirm} disabled={busy}>{busy ? 'Enregistrement…' : 'Confirmer mon vote'}</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ------------------------------------------------------------------ bureau de l'agent
  return (
    <div style={{ maxWidth: 720, margin: '0 auto' }}>
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>{me.election.institution} — {me.station.name}</p>
            <h1 style={{ fontSize: '1.3rem', margin: '2px 0' }}>{me.election.title}</h1>
            <span className={`status-chip ${me.election.voting_open ? 'status-chip--open' : 'status-chip--closed'}`}>
              <span className="status-chip__dot" aria-hidden="true" />{me.election.voting_open ? 'Vote ouvert' : 'Vote fermé'}
            </span>
          </div>
          <div style={{ textAlign: 'right' }}>
            <strong style={{ fontSize: '1.6rem' }}>{me.votes}</strong><div className="muted" style={{ fontSize: 13 }}>votes à ce poste</div>
            <button className="btn-secondary btn-small" onClick={logout} style={{ marginTop: 6 }}>Quitter</button>
          </div>
        </div>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {info && <Alert type="success">{info}</Alert>}
      <div className="card">
        <h2 style={{ marginTop: 0 }}>1. Retrouver l'électeur</h2>
        <label htmlFor="station-search" className="sr-only">Matricule ou nom</label>
        <input id="station-search" ref={searchRef} autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Matricule ou nom (2 lettres minimum)" autoComplete="off" />
        <label style={{ display: 'flex', gap: 10, alignItems: 'center', margin: '10px 0', cursor: 'pointer' }}>
          <input type="checkbox" checked={assisted} onChange={(e) => setAssisted(e.target.checked)} style={{ width: 22, height: 22, flex: 'none' }} />
          <span>L'électeur a besoin d'aide de l'agent (noté, sans le choix)</span>
        </label>
        {query.trim().length >= 2 && results.length === 0 && <p className="muted">Aucun électeur trouvé sur la liste.</p>}
        <ul className="station-results">
          {results.map((r) => (
            <li key={r.id}>
              <div style={{ minWidth: 0 }}>
                <strong>{r.name || r.identifier}</strong>
                <div className="muted" style={{ fontSize: 13 }}>{r.identifier} · {STATE_LABEL[r.state]}</div>
              </div>
              {r.state === 'voted' ? <span className="muted">—</span> : (
                <button className="btn-primary" disabled={busy || !me.election.voting_open || (r.state === 'waiting' && !r.checkin_id)} onClick={() => startVote(r)}>
                  {r.state === 'waiting' ? 'Reprendre' : 'Pointer et faire voter'}
                </button>
              )}
            </li>
          ))}
        </ul>
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>Vérifiez la pièce d'identité avant de pointer. Après le pointage, tendez l'appareil à l'électeur : l'agent ne regarde pas l'écran.</p>
      </div>
    </div>
  );
}
