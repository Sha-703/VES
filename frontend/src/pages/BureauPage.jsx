import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from '../components/FormComponents';
import { bureauLogin, bureauMe, bureauSubmit, errorDetail } from '../services/api';
import { LoadingButton } from '../components/Loading';

const STATUS = {
  open: { cls: 'status-chip--closed', label: 'En cours de saisie' },
  conflict: { cls: 'status-chip--closed', label: 'Divergence à vérifier' },
  validated: { cls: 'status-chip--open', label: 'Validé' },
};

/** Opérateur d'un bureau papier : saisit les chiffres du procès-verbal. Deux opérateurs saisissent indépendamment. */
export default function BureauPage() {
  const [authed, setAuthed] = useState(Boolean(localStorage.getItem('bureau_token')));
  const [key, setKey] = useState('');
  const [me, setMe] = useState(null);
  const [lines, setLines] = useState({});
  const [nul, setNul] = useState('');
  const [signatures, setSignatures] = useState('');
  const [pv, setPv] = useState('');
  const [proof, setProof] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);

  const fill = (data) => {
    const my = data.my_entry;
    setLines(my ? Object.fromEntries(Object.entries(my.lines).map(([k, v]) => [k, String(v)])) : {});
    setNul(my ? String(my.null_votes) : '');
    setSignatures(my && my.signatures !== null ? String(my.signatures) : '');
    setPv(my ? my.pv_number : '');
  };
  const load = useCallback(async () => {
    try { const d = (await bureauMe()).data; setMe(d); fill(d); setError(''); }
    catch (e) { if (e.response?.status === 401) setAuthed(false); else setError(await errorDetail(e)); }
  }, []);
  useEffect(() => { if (authed) load(); }, [authed, load]);

  const login = async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try { const res = (await bureauLogin(key)).data; localStorage.setItem('bureau_token', res.token); setKey(''); setAuthed(true); }
    catch (err) { setError(await errorDetail(err, 'Connexion impossible.')); }
    finally { setBusy(false); }
  };
  const logout = () => { localStorage.removeItem('bureau_token'); setAuthed(false); setMe(null); };

  const total = me ? me.candidates.reduce((n, c) => n + (parseInt(lines[c.id], 10) || 0), 0) + (parseInt(nul, 10) || 0) : 0;

  const submit = async () => {
    setBusy(true); setError(''); setMsg('');
    const form = new FormData();
    form.append('lines', JSON.stringify(Object.fromEntries(me.candidates.map((c) => [c.id, lines[c.id] === '' || lines[c.id] === undefined ? 0 : lines[c.id]]))));
    form.append('null_votes', nul === '' ? 0 : nul);
    if (signatures !== '') form.append('signatures', signatures);
    form.append('pv_number', pv);
    if (proof) form.append('proof', proof);
    try {
      const d = (await bureauSubmit(form)).data;
      setMe(d); fill(d); setProof(null); setReview(false);
      setMsg(d.bureau.status === 'validated' ? '✓ Les deux saisies concordent : le bureau est validé.' : d.bureau.status === 'conflict' ? 'Les deux saisies ne concordent pas. Revérifiez avec le procès-verbal papier.' : "Saisie enregistrée. En attente de la saisie du deuxième opérateur.");
    } catch (err) { setError(await errorDetail(err, 'Enregistrement impossible.')); setReview(false); }
    finally { setBusy(false); }
  };

  if (!authed) {
    return (
      <form className="card" onSubmit={login} style={{ maxWidth: 440, margin: '0 auto' }}>
        <h1 style={{ fontSize: '1.5rem', marginTop: 0 }}>Saisie des résultats du bureau</h1>
        <p className="muted">Saisissez la clé qui vous a été remise par l'organisateur.</p>
        {error && <Alert type="error">{error}</Alert>}
        <div className="form-group"><label htmlFor="bureau-key">Clé de saisie</label>
          <input id="bureau-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="XXXX-XXXX-XX" autoComplete="off" autoCapitalize="characters" spellCheck={false} required /></div>
        <LoadingButton type="submit" className="btn-primary btn-block" loading={busy} loadingText="Connexion…">Continuer</LoadingButton>
      </form>
    );
  }
  if (!me) return <div role="status" style={{ textAlign: 'center', padding: 40 }}>{error ? <Alert type="error">{error}</Alert> : 'Chargement…'}</div>;

  const st = STATUS[me.bureau.status];
  const locked = me.bureau.status === 'validated';
  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <div className="card" style={{ marginBottom: 12 }}>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{me.election.institution} — {me.election.title}</p>
        <h1 style={{ fontSize: '1.4rem', margin: '2px 0 6px' }}>{me.bureau.name}</h1>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <span className={`status-chip ${st.cls}`}><span className="status-chip__dot" aria-hidden="true" />{st.label}</span>
          <span className="muted" style={{ fontSize: 13 }}>{me.operator.name}</span>
        </div>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {msg && <Alert type={me.bureau.status === 'conflict' ? 'error' : 'success'}>{msg}</Alert>}
      {me.bureau.status === 'conflict' && me.bureau.note && <Alert type="error">{me.bureau.note}. Relisez le procès-verbal papier et corrigez votre saisie si besoin.</Alert>}
      {locked ? <Alert type="success">Ce bureau est validé. Pour toute correction, contactez l'organisateur.</Alert> : (
        <form className="card" onSubmit={(e) => { e.preventDefault(); setReview(true); }}>
          <h2 style={{ marginTop: 0 }}>Voix par candidat</h2>
          <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Recopiez exactement les chiffres du procès-verbal papier. Votre saisie est indépendante de celle de l'autre opérateur.</p>
          {me.candidates.map((c) => (
            <div className="paper-row" key={c.id}>
              <label htmlFor={`c-${c.id}`}><span className="paper-row__num">{c.number ?? '•'}</span> {c.name}</label>
              <input id={`c-${c.id}`} inputMode="numeric" pattern="[0-9]*" value={lines[c.id] ?? ''} onChange={(e) => setLines((s) => ({ ...s, [c.id]: e.target.value.replace(/\D/g, '') }))} placeholder="0" />
            </div>
          ))}
          <div className="paper-row"><label htmlFor="nul">Votes nuls / blancs</label><input id="nul" inputMode="numeric" pattern="[0-9]*" value={nul} onChange={(e) => setNul(e.target.value.replace(/\D/g, ''))} placeholder="0" /></div>
          <p style={{ fontWeight: 700 }}>Total des bulletins : {total}</p>
          <div className="form-group"><label htmlFor="sig">Signatures d'émargement (facultatif)</label><input id="sig" inputMode="numeric" pattern="[0-9]*" value={signatures} onChange={(e) => setSignatures(e.target.value.replace(/\D/g, ''))} /></div>
          <div className="form-group"><label htmlFor="pv">Numéro du procès-verbal (facultatif)</label><input id="pv" value={pv} onChange={(e) => setPv(e.target.value)} maxLength={60} /></div>
          <div className="form-group"><label htmlFor="proof">Photo du procès-verbal signé (facultatif)</label>
            <input id="proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" onChange={(e) => setProof(e.target.files?.[0] || null)} />
            {me.my_entry?.has_proof && !proof && <span className="muted" style={{ fontSize: 13 }}>Un justificatif est déjà joint.</span>}</div>
          <button type="submit" className="btn-primary btn-block">Vérifier ma saisie</button>
        </form>
      )}
      {review && (
        <div className="kiosk" role="dialog" aria-modal="true" aria-label="Confirmation de la saisie" style={{ justifyContent: 'center' }}>
          <div className="kiosk__center">
            <h1 style={{ fontSize: '1.6rem' }}>Relisez avant d'envoyer</h1>
            <table style={{ maxWidth: 420 }}>
              <tbody>
                {me.candidates.map((c) => <tr key={c.id}><td>N° {c.number} — {c.name}</td><td style={{ textAlign: 'right' }}><strong>{lines[c.id] || 0}</strong></td></tr>)}
                <tr><td>Votes nuls / blancs</td><td style={{ textAlign: 'right' }}><strong>{nul || 0}</strong></td></tr>
                <tr><td><strong>Total</strong></td><td style={{ textAlign: 'right' }}><strong>{total}</strong></td></tr>
              </tbody>
            </table>
            <div className="btn-row" style={{ justifyContent: 'center', width: '100%' }}>
              <button className="btn-secondary kiosk__action" onClick={() => setReview(false)} disabled={busy}>Corriger</button>
              <LoadingButton className="btn-success kiosk__action" onClick={submit} loading={busy} loadingText="Envoi…">Envoyer ma saisie</LoadingButton>
            </div>
          </div>
        </div>
      )}
      <p style={{ textAlign: 'center', marginTop: 16 }}><button className="btn-secondary btn-small" onClick={logout}>Quitter</button></p>
    </div>
  );
}
