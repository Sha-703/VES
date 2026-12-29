import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from './FormComponents';
import { errorDetail, getReminderStatus, sendReminders } from '../services/api';

/** Relance des électeurs qui n'ont pas encore voté (email, ou message à copier pour WhatsApp/SMS). */
export default function ElectionReminders({ election }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setStatus((await getReminderStatus(election.id)).data); } catch (e) { /* silencieux */ }
  }, [election.id]);
  useEffect(() => { load(); }, [load, election.voted_voters_count]);

  const link = `${window.location.origin}${window.location.pathname}#/voter/login`;
  const endTxt = election.end ? ` jusqu'au ${new Date(election.end).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}` : '';
  const text = `Bonjour ! Le vote « ${election.title} » est ouvert${endTxt}. Votez en quelques minutes ici : ${link}`;

  const send = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = (await sendReminders(election.id)).data;
      setMessage(`Rappel envoyé à ${res.queued} électeur(s) par email. ${res.no_email} autre(s) n'ont pas d'email enregistré : utilisez le message à copier.`);
      await load();
    } catch (e) { setError(await errorDetail(e, "Envoi impossible.")); }
    finally { setBusy(false); }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setMessage('Message copié : collez-le dans WhatsApp, SMS ou un groupe.'); }
    catch (e) { setError('Copie impossible : sélectionnez le texte ci-dessous et copiez-le.'); }
  };

  if (!status || !status.is_open) return null;

  return (
    <section className="card manage-card" aria-labelledby="remind-title">
      <h2 id="remind-title" className="manage-card-title">Relancer les non-votants</h2>
      <p className="manage-card-desc" style={{ color: '#6b7280' }}>Rappel par email aux électeurs qui n'ont pas voté.</p>
      <p style={{ marginTop: 0 }}>
        <strong>{status.pending}</strong> électeur(s) n'ont pas encore voté, dont <strong>{status.with_email}</strong> avec un email enregistré
        (renseigné lors de leur connexion).
      </p>
      {error && <Alert type="error">{error}</Alert>}
      {message && <Alert type="success">{message}</Alert>}
      <div className="btn-row">
        <button className="btn-primary" onClick={send} disabled={busy || status.with_email === 0}>Envoyer un rappel par email</button>
        <button className="btn-secondary" onClick={copy}>Copier le message (WhatsApp / SMS)</button>
      </div>
      <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
        {status.last_sent ? `Dernier rappel : ${new Date(status.last_sent).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}. ` : ''}
        Un rappel par heure au maximum.
      </p>
      <pre style={{ whiteSpace: 'pre-wrap', background: '#f6f8fb', padding: 10, borderRadius: 8, marginTop: 10, fontSize: 13 }}>{text}</pre>
    </section>
  );
}
