import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Modal } from './FormComponents';
import {
  createPaperBureau, errorDetail, getPaperBureaus, getPaperProof, resolvePaperBureau, saveBlob, updatePaperBureau,
} from '../services/api';

const LABEL = { open: 'En cours', conflict: 'Divergence', validated: 'Validé' };

/** Organisateur : bureaux de vote papier, double saisie, arbitrage des divergences, justificatifs. */
export default function PaperResultsPanel({ election }) {
  const [bureaus, setBureaus] = useState([]);
  const [name, setName] = useState('');
  const [keys, setKeys] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resolving, setResolving] = useState(null);
  const [form, setForm] = useState({ lines: {}, null_votes: '', signatures: '', pv_number: '', reason: '' });
  const currentRound = election.current_round || 1;
  const [viewRound, setViewRound] = useState(null); // null = tour en cours
  const candidates = (election.candidates || []).filter((c) => c.active !== false);

  const load = useCallback(async () => { try { setBureaus((await getPaperBureaus(election.id, viewRound)).data.bureaus); } catch (e) { setError(await errorDetail(e)); } }, [election.id, viewRound]);
  useEffect(() => { load(); const t = setInterval(() => { if (!document.hidden) load(); }, 15000); return () => clearInterval(t); }, [load]);

  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(await errorDetail(e)); } finally { setBusy(false); } };
  const add = (e) => { e.preventDefault(); run(async () => { const r = (await createPaperBureau(election.id, name)).data; setKeys({ name: r.name, keys: r.keys }); setName(''); await load(); }); };
  const resetKey = (b, slot) => { if (!window.confirm(`Nouvelle clé pour l'opérateur ${slot} de « ${b.name} » ?`)) return; run(async () => { const r = (await updatePaperBureau(election.id, { id: b.id, reset_key: slot })).data; setKeys({ name: b.name, keys: { [slot]: r.key } }); }); };
  const remove = (b) => { if (!window.confirm(`Supprimer le bureau « ${b.name} » ?`)) return; run(async () => { await updatePaperBureau(election.id, { id: b.id, delete: true }); await load(); }); };
  const proof = (entryId) => run(async () => { const res = await getPaperProof(election.id, entryId); saveBlob(res.data, `justificatif-${entryId}`); });

  const openResolve = (b) => {
    const first = b.entries[0]?.data;
    setForm({ lines: first ? Object.fromEntries(Object.entries(first.lines).map(([k, v]) => [k, String(v)])) : {}, null_votes: first ? String(first.null_votes) : '', signatures: first?.signatures ?? '', pv_number: first?.pv_number || '', reason: '' });
    setResolving(b);
  };
  const resolve = (e) => {
    e.preventDefault();
    run(async () => {
      await resolvePaperBureau(election.id, { bureau_id: resolving.id, lines: Object.fromEntries(candidates.map((c) => [c.id, form.lines[c.id] || 0])), null_votes: form.null_votes || 0, signatures: form.signatures === '' ? null : form.signatures, pv_number: form.pv_number, reason: form.reason });
      setResolving(null); await load();
    });
  };

  const validated = bureaus.filter((b) => b.status === 'validated').length;
  return (
    <section className="card" style={{ marginBottom: 18 }} aria-labelledby="paper-title">
      <h2 id="paper-title" style={{ marginTop: 0 }}>Résultats des bureaux papier{currentRound > 1 ? ` — tour ${viewRound || currentRound}` : ''}</h2>
      {currentRound > 1 && (
        <div className="btn-row" style={{ marginBottom: 10 }}>
          {[1, 2].map((n) => <button key={n} className={(viewRound || currentRound) === n ? 'btn-primary btn-small' : 'btn-secondary btn-small'} onClick={() => setViewRound(n === currentRound ? null : n)}>Tour {n}</button>)}
        </div>
      )}
      <p className="muted" style={{ marginTop: 0 }}>
        Pour les votes sur papier : chaque bureau a deux opérateurs qui saisissent <strong>indépendamment</strong> les chiffres du procès-verbal. Le bureau n'est validé que si les deux saisies concordent ;
        les résultats sont marqués « provisoires » tant que tous les bureaux ne sont pas validés.
      </p>
      {error && <Alert type="error">{error}</Alert>}
      {keys && (
        <div className="card receipt" style={{ marginBottom: 12 }}>
          <p style={{ marginTop: 0 }}><strong>Clés de « {keys.name} »</strong> — affichées une seule fois. Donnez une clé différente à chaque opérateur.</p>
          {Object.entries(keys.keys).map(([slot, k]) => (
            <div key={slot} className="receipt__ref" style={{ marginBottom: 8 }}><span className="muted" style={{ fontSize: 13 }}>Opérateur {slot}</span><code style={{ fontSize: '1.4rem', fontWeight: 800 }}>{k}</code></div>
          ))}
          <p style={{ fontSize: 14 }}>Page de saisie : <code style={{ wordBreak: 'break-all' }}>{`${window.location.origin}${window.location.pathname}#/bureau`}</code></p>
          <button className="btn-secondary btn-small" onClick={() => setKeys(null)}>J'ai noté les clés</button>
        </div>
      )}
      <form className="toolbar" onSubmit={add} hidden={viewRound !== null}>
        <div className="toolbar__controls" style={{ justifyContent: 'flex-start' }}>
          <input aria-label="Nom du nouveau bureau" placeholder="Nom du bureau (ex. Bureau 3 — Amphi B)" value={name} onChange={(e) => setName(e.target.value)} required />
          <button className="btn-primary" disabled={busy || !name.trim()}>Ajouter un bureau</button>
        </div>
      </form>
      {bureaus.length > 0 && (
        <>
          <p className="muted" style={{ fontSize: 13 }}>{validated} bureau(x) validé(s) sur {bureaus.length}.</p>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Bureau</th><th>État</th><th>Saisies</th><th /></tr></thead>
              <tbody>
                {bureaus.map((b) => (
                  <tr key={b.id}>
                    <td><strong>{b.name}</strong>{b.ballots !== null && <div className="muted" style={{ fontSize: 12 }}>{b.ballots} bulletins{b.validated_by === 'organizer' ? ' (arbitrage)' : ''}</div>}</td>
                    <td><span className={`status-chip ${b.status === 'validated' ? 'status-chip--open' : 'status-chip--closed'}`}>{LABEL[b.status]}</span>
                      {b.note && <div style={{ fontSize: 12, color: '#b91c1c', maxWidth: 260 }}>{b.note}</div>}</td>
                    <td>{[1, 2].map((slot) => { const e = b.entries.find((x) => x.slot === slot); return <div key={slot} style={{ fontSize: 13 }}>Op. {slot} : {e ? `${e.total} bulletins` : '—'} {e?.has_proof && <button className="btn-secondary btn-small" onClick={() => proof(e.entry_id)}>justificatif</button>}</div>; })}</td>
                    <td><div className="btn-row">
                      {b.status === 'conflict' && <button className="btn-primary btn-small" onClick={() => openResolve(b)}>Arbitrer</button>}
                      <button className="btn-secondary btn-small" onClick={() => resetKey(b, 1)}>Clé op. 1</button>
                      <button className="btn-secondary btn-small" onClick={() => resetKey(b, 2)}>Clé op. 2</button>
                      {b.entries.length === 0 && <button className="btn-danger btn-small" onClick={() => remove(b)}>Supprimer</button>}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Modal title={`Arbitrer « ${resolving?.name || ''} »`} open={Boolean(resolving)} onClose={() => setResolving(null)}>
        {resolving && (
          <form onSubmit={resolve} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={{ margin: 0 }}>Comparez avec le procès-verbal papier puis fixez le résultat. Le motif est obligatoire et figure dans le journal et le PV.</p>
            <table><thead><tr><th>Candidat</th><th>Op. 1</th><th>Op. 2</th><th>Retenu</th></tr></thead><tbody>
              {candidates.map((c) => (
                <tr key={c.id}><td>N° {c.number} {c.name}</td>
                  {[1, 2].map((slot) => <td key={slot}>{resolving.entries.find((e) => e.slot === slot)?.data.lines[c.id] ?? '—'}</td>)}
                  <td><input aria-label={`Voix retenues ${c.name}`} inputMode="numeric" value={form.lines[c.id] ?? ''} onChange={(e) => setForm((s) => ({ ...s, lines: { ...s.lines, [c.id]: e.target.value.replace(/\D/g, '') } }))} style={{ width: 80 }} /></td></tr>
              ))}
              <tr><td>Nuls / blancs</td>{[1, 2].map((slot) => <td key={slot}>{resolving.entries.find((e) => e.slot === slot)?.data.null_votes ?? '—'}</td>)}
                <td><input aria-label="Nuls retenus" inputMode="numeric" value={form.null_votes} onChange={(e) => setForm((s) => ({ ...s, null_votes: e.target.value.replace(/\D/g, '') }))} style={{ width: 80 }} /></td></tr>
            </tbody></table>
            <label htmlFor="resolve-reason">Motif de l'arbitrage (obligatoire)</label>
            <textarea id="resolve-reason" rows={3} required minLength={5} value={form.reason} onChange={(e) => setForm((s) => ({ ...s, reason: e.target.value }))} placeholder="Ex. : PV papier relu devant les deux opérateurs" />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={() => setResolving(null)}>Annuler</button>
              <button type="submit" className="btn-primary" disabled={busy}>Valider ce résultat</button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
