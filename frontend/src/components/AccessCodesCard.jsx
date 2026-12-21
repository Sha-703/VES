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
    <section className="codes-card" aria-labelledby="codes-title">
      <div className="codes-card__head">
        <span className="codes-card__icon" aria-hidden="true">🔐</span>
        <div style={{ minWidth: 0 }}>
          <h3 id="codes-title">Codes d'accès</h3>
          <p className="codes-card__sub">Matricule public, code personnel · 5 essais = 15 min de blocage.</p>
        </div>
      </div>

      <div className="codes-card__stat">
        <strong>{status.with_code}</strong>
        <span>/ {status.eligible_total} codes générés</span>
      </div>

      {error && <Alert type="error">{error}</Alert>}
      {message && <Alert type="success">{message}</Alert>}

      <div className="codes-card__actions">
        <button className="btn-primary btn-small" onClick={() => generate(false)} disabled={busy || missing === 0}>
          {missing === 0 ? 'Codes complets' : `Générer ${missing} code(s)`}
        </button>
        <button className="btn-secondary btn-small" onClick={() => generate(true)} disabled={busy || status.eligible_total === 0}>Régénérer</button>
      </div>

      <label className="codes-card__toggle">
        <span className="codes-card__switch" aria-hidden="true">
          <input type="checkbox" checked={status.require_code} onChange={toggle} disabled={busy} />
          <span className="codes-card__track" />
        </span>
        <span>Exiger le code à la connexion</span>
      </label>
    </section>
  );
}
