import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert } from '../components/FormComponents';
import { verifyReceipt } from '../services/api';
import { LoadingButton } from '../components/Loading';

/** Page publique : vérifie qu'une référence d'attestation est authentique (sans identité ni choix). */
export default function VerifyReceipt() {
  const [params] = useSearchParams();
  const [ref, setRef] = useState(params.get('ref') || '');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const check = async (value) => {
    const clean = (value || '').trim();
    if (!clean) return;
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const res = await verifyReceipt(clean);
      setResult(res.data);
    } catch (err) {
      setError('Vérification impossible pour le moment. Réessayez plus tard.');
    } finally {
      setLoading(false);
    }
  };

  // Se relance quand le lien change (ex. second lien ouvert dans le même onglet)
  const refParam = params.get('ref');
  useEffect(() => {
    if (refParam) { setRef(refParam); check(refParam); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refParam]);

  return (
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <form className="card" onSubmit={(e) => { e.preventDefault(); check(ref); }}>
        <h1 style={{ fontSize: '1.5rem', marginTop: 0 }}>Vérifier une attestation</h1>
        <p className="muted">Saisissez la référence indiquée sur l'attestation de participation (elle commence par « VES- »).</p>
        <div className="form-group">
          <label htmlFor="ref">Référence</label>
          <input id="ref" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="VES-12-345-ABCDEF1234" autoComplete="off" spellCheck={false} />
        </div>
        <LoadingButton type="submit" className="btn-primary btn-block" loading={loading} disabled={!ref.trim()} loadingText="Vérification…">Vérifier</LoadingButton>
      </form>
      <div style={{ marginTop: 16 }} aria-live="polite">
        {error && <Alert type="error">{error}</Alert>}
        {result && result.valid && (
          <Alert type="success">
            ✓ <strong>Attestation authentique.</strong> Participation enregistrée{result.round > 1 ? ' (2e tour)' : ''} à l'élection « {result.election_title} »
            ({result.institution}) le {new Date(result.voted_at).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}.
          </Alert>
        )}
        {result && !result.valid && <Alert type="error">✗ Cette référence n'est pas reconnue : attestation invalide ou falsifiée.</Alert>}
      </div>
    </div>
  );
}
