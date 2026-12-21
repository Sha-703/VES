import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from './FormComponents';
import { errorDetail, generateAccessCodes, getCodesStatus, saveBlob, setCodePolicy } from '../services/api';

/** Codes d'accès individuels : le matricule seul n'est pas secret, le code l'est. */
export default function AccessCodesCard() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setStatus((await getCodesStatus()).data); } catch (e) { setError(await errorDetail(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const generate = async (regenerate) => {
    if (regenerate && !window.confirm("Régénérer TOUS les codes ? Les codes déjà distribués cesseront de fonctionner.")) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await generateAccessCodes(regenerate);
      saveBlob(res.data, 'codes-acces-electeurs.csv');
      setMessage("Fichier téléchargé. Les codes ne sont affichés qu'une seule fois : conservez-le en lieu sûr et distribuez chaque code à son électeur.");
      await load();
    } catch (e) { setError(await errorDetail(e, 'Génération impossible.')); }
    finally { setBusy(false); }
  };

  const toggle = async (e) => {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await setCodePolicy(e.target.checked);
      setStatus((s) => ({ ...s, require_code: res.data.require_code }));
      setMessage(res.data.require_code ? "Le code d'accès est maintenant exigé pour se connecter." : "Le code d'accès n'est plus exigé.");
    } catch (err) { setError(await errorDetail(err, 'Modification impossible.')); }
    finally { setBusy(false); }
  };

  if (!status) return error ? <Alert type="error">{error}</Alert> : null;
  const missing = status.eligible_total - status.with_code;

  return (
    <section className="card" style={{ marginBottom: 18 }} aria-labelledby="codes-title">
      <h2 id="codes-title" style={{ marginTop: 0 }}>Codes d'accès des électeurs</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Un matricule n'est pas un secret : n'importe quel camarade peut le connaître. Avec un code personnel remis à chaque électeur,
        seul lui peut voter. Après 5 essais ratés, le compte est bloqué 15 minutes.
      </p>
      {error && <Alert type="error">{error}</Alert>}
      {message && <Alert type="success">{message}</Alert>}
      <p><strong>{status.with_code}</strong> électeur(s) sur <strong>{status.eligible_total}</strong> ont un code.</p>
      <div className="btn-row">
        <button className="btn-primary" onClick={() => generate(false)} disabled={busy || missing === 0}>
          {missing === 0 ? 'Tous les codes sont générés' : `Générer ${missing} code(s) manquant(s) (CSV)`}
        </button>
        <button className="btn-secondary" onClick={() => generate(true)} disabled={busy || status.eligible_total === 0}>Régénérer tous les codes</button>
      </div>
      <label style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 16, cursor: 'pointer' }}>
        <input type="checkbox" checked={status.require_code} onChange={toggle} disabled={busy} style={{ width: 22, height: 22, flex: "none" }} />
        <span><strong>Exiger le code d'accès</strong> pour se connecter au vote</span>
      </label>
      {!status.require_code && status.with_code === 0 && (
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>Étapes : 1) générer les codes, 2) les distribuer, 3) cocher l'exigence.</p>
      )}
    </section>
  );
}
