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
  const totalVotes = stations.reduce((n, s) => n + s.votes, 0);

  return (
    <section className="card" style={{ marginBottom: 18 }} aria-labelledby="stations-title">
      <h2 id="stations-title" style={{ marginTop: 0 }}>Postes de vote assistés</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Pour les électeurs sans téléphone : une tablette ou un téléphone posé au bureau de vote. L'agent pointe l'électeur (remplace la signature papier),
        puis l'électeur vote seul sur l'écran. Les candidats portent le même numéro que sur le bulletin papier.
      </p>
      {error && <Alert type="error">{error}</Alert>}
      {newKey && (
        <div className="card receipt" style={{ marginBottom: 12 }}>
          <div className="receipt__ref">
            <span className="muted" style={{ fontSize: 13 }}>Clé du poste « {newKey.name} » — affichée une seule fois</span>
            <code style={{ fontSize: '1.5rem', fontWeight: 800, letterSpacing: 1 }}>{newKey.key}</code>
          </div>
          <p style={{ fontSize: 14 }}>L'agent ouvre <code style={{ wordBreak: 'break-all' }}>{stationUrl}</code> sur l'appareil du bureau et saisit cette clé.</p>
          <div className="btn-row">
            <button className="btn-secondary btn-small" onClick={() => navigator.clipboard?.writeText(newKey.key)}>Copier la clé</button>
            <button className="btn-secondary btn-small" onClick={() => setNewKey(null)}>J'ai noté la clé</button>
          </div>
        </div>
      )}
      <form className="toolbar" onSubmit={add}>
        <div className="toolbar__controls" style={{ justifyContent: 'flex-start' }}>
          <input aria-label="Nom du nouveau poste" placeholder="Nom du poste (ex. Bureau 1 — Hall A)" value={name} onChange={(e) => setName(e.target.value)} required />
          <button className="btn-primary" disabled={busy || !name.trim()}>Créer un poste</button>
        </div>
      </form>
      {stations.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Poste</th><th>Votes</th><th>Pointés en attente</th><th>Aidés</th><th /></tr></thead>
            <tbody>
              {stations.map((s) => (
                <tr key={s.id} style={{ opacity: s.active ? 1 : 0.55 }}>
                  <td><strong>{s.name}</strong>{!s.active && <div className="muted" style={{ fontSize: 12 }}>désactivé</div>}</td>
                  <td>{s.votes}</td><td>{s.waiting}</td><td>{s.assisted}</td>
                  <td>
                    <div className="btn-row">
                      <button className="btn-secondary btn-small" onClick={() => sheet({ station: s.id }, `emargement-poste-${s.id}.pdf`)}>Émargement (PDF)</button>
                      <button className="btn-secondary btn-small" onClick={() => toggle(s)}>{s.active ? 'Désactiver' : 'Activer'}</button>
                      <button className="btn-secondary btn-small" onClick={() => reset(s)}>Nouvelle clé</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="btn-row" style={{ marginTop: 12 }}>
        <button className="btn-secondary btn-small" onClick={() => sheet({ mode: 'roll' }, `liste-electorale-election-${election.id}.pdf`)}>Liste électorale à émarger (PDF, pour le papier)</button>
        {stations.length > 0 && <span className="muted" style={{ alignSelf: 'center', fontSize: 13 }}>{totalVotes} vote(s) au total sur les postes</span>}
      </div>
    </section>
  );
}
