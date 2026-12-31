import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from './FormComponents';
import { createStation, downloadEmargement, errorDetail, getStations, saveBlob, updateStation } from '../services/api';

/** Organisateur : postes de vote assistés (création, clés, suivi, feuilles d'émargement). */
export default function StationsPanel({ election }) {
  const [stations, setStations] = useState([]);
  const [name, setName] = useState('');
  const [newKey, setNewKey] = useState(null); // { name, key } affiché une seule fois
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => { try { setStations((await getStations(election.id)).data.stations); } catch (e) { setError(await errorDetail(e)); } }, [election.id]);
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load(); }, 15000); return () => clearInterval(t); }, [load]);

  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(await errorDetail(e)); } finally { setBusy(false); } };
  const add = (e) => { e.preventDefault(); run(async () => { const res = (await createStation(election.id, name)).data; setNewKey({ name: res.name, key: res.key }); setName(''); await load(); }); };
  const toggle = (s) => run(async () => { await updateStation(election.id, { id: s.id, active: !s.active }); await load(); });
  const reset = (s) => { if (!window.confirm(`Nouvelle clé pour « ${s.name} » ? L'ancienne clé et la session en cours cesseront de fonctionner.`)) return; run(async () => { const res = (await updateStation(election.id, { id: s.id, reset_key: true })).data; setNewKey({ name: s.name, key: res.key }); await load(); }); };
  const sheet = (params, filename) => run(async () => saveBlob((await downloadEmargement(election.id, params)).data, filename));
  const stationUrl = `${window.location.origin}${window.location.pathname}#/station`;
  const totalVotes = stations.reduce((n, s) => n + (s.votes || 0), 0);
  const totalWaiting = stations.reduce((n, s) => n + (s.waiting || 0), 0);

  return (
    <section className="card manage-card" aria-labelledby="stations-title">
      <h2 id="stations-title" className="manage-card-title">Postes de vote assistés</h2>
      <p className="manage-card-desc">Électeurs sans téléphone : l'agent pointe, l'électeur vote seul sur l'écran.</p>

      {error && <Alert type="error">{error}</Alert>}

      {newKey && (
        <div className="station-key-card">
          <div>
            <span className="station-key-card__label">Clé du poste « {newKey.name} » · affichée une seule fois</span>
            <code className="station-key-card__code">{newKey.key}</code>
            <span className="station-key-card__hint">L'agent ouvre {stationUrl} et saisit cette clé.</span>
          </div>
          <div className="btn-row">
            <button type="button" className="btn-primary btn-small" onClick={() => navigator.clipboard?.writeText(newKey.key)}>Copier</button>
            <button type="button" className="btn-secondary btn-small" onClick={() => setNewKey(null)}>Noté</button>
          </div>
        </div>
      )}

      <form className="station-add" onSubmit={add}>
        <input aria-label="Nom du nouveau poste" placeholder="Nom du poste (ex. Bureau 1 — Hall A)" value={name} onChange={(e) => setName(e.target.value)} required />
        <button type="submit" className="btn-primary btn-small" disabled={busy || !name.trim()}>+ Créer</button>
      </form>

      {stations.length > 0 ? (
        <div className="station-summary">
          <span><strong>{stations.length}</strong> poste(s)</span>
          <span><strong>{totalVotes}</strong> vote(s)</span>
          <span><strong>{totalWaiting}</strong> en attente</span>
        </div>
      ) : (
        <p className="manage-card-desc">Aucun poste créé.</p>
      )}

      <div className="station-list">
        {stations.map((s) => (
          <div key={s.id} className={`station-item${s.active ? '' : ' station-item--off'}`}>
            <div className="station-item__head">
              <strong>{s.name}</strong>
              <span className={`status-chip ${s.active ? 'status-chip--open' : 'status-chip--closed'}`}>
                <span className="status-chip__dot" aria-hidden="true" />
                {s.active ? 'Actif' : 'Désactivé'}
              </span>
            </div>
            <div className="station-item__stats">
              <span><strong>{s.votes}</strong> votes</span>
              <span><strong>{s.waiting}</strong> en attente</span>
              <span><strong>{s.assisted}</strong> aidés</span>
            </div>
            <div className="station-item__actions">
              <button type="button" className="btn-secondary btn-small" onClick={() => sheet({ station: s.id }, `emargement-poste-${s.id}.pdf`)}>Émargement</button>
              <button type="button" className="btn-secondary btn-small" onClick={() => toggle(s)}>{s.active ? 'Désactiver' : 'Activer'}</button>
              <button type="button" className="btn-secondary btn-small" onClick={() => reset(s)}>Nouvelle clé</button>
            </div>
          </div>
        ))}
      </div>

      <button type="button" className="btn-secondary btn-small station-roll-btn" onClick={() => sheet({ mode: 'roll' }, `liste-electorale-election-${election.id}.pdf`)}>
        Liste électorale à émarger (PDF)
      </button>
    </section>
  );
}
