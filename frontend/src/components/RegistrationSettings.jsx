import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Alert } from './FormComponents';
import {
  decideRegistrations, downloadRegistrationsCsv, errorDetail, getRegistrationConfig, getRegistrations,
  saveBlob, saveRegistrationConfig,
} from '../services/api';

const MODES = [
  { value: 'closed', title: 'Liste fermée', text: 'Importée seulement' },
  { value: 'hybrid', title: 'Liste + lien', text: 'L’électeur complète son profil' },
  { value: 'open', title: 'Inscription libre', text: 'Code personnel à chaque inscrit' },
];
const TYPES = { text: 'Texte', email: 'Email', phone: 'Téléphone', number: 'Nombre', date: 'Date', select: 'Liste de choix' };
const PRESETS = [
  { key: 'name', label: 'Nom complet', type: 'text' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone', label: 'Téléphone', type: 'phone' },
];
const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
const slugKey = (label) => `x_${label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'champ'}`;

/** Organisateur : mode d'inscription, formulaire, lien à partager, validation des inscrits. */
export default function RegistrationSettings({ election }) {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [showInscrits, setShowInscrits] = useState(false);
  const [qr, setQr] = useState('');
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState('pending');
  const [selected, setSelected] = useState([]);

  const link = useMemo(() => (cfg?.slug ? `${window.location.origin}${window.location.pathname}#/e/${cfg.slug}` : ''), [cfg]);

  const load = useCallback(async () => {
    try {
      const data = (await getRegistrationConfig(election.id)).data;
      setCfg(data);
      setForm((f) => f || {
        registration_mode: data.registration_mode, registration_fields: data.registration_fields,
        registration_start: toLocalInput(data.registration_start), registration_end: toLocalInput(data.registration_end),
        registration_max: data.registration_max ?? '', registration_auto_approve: data.registration_auto_approve, registration_info: data.registration_info || '',
      });
    } catch (e) { setError(await errorDetail(e)); }
  }, [election.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (link) QRCode.toDataURL(link, { width: 240, margin: 1 }).then(setQr).catch(() => setQr('')); }, [link]);

  const loadRows = useCallback(async () => {
    if (!cfg || cfg.registration_mode !== 'open') return;
    try { setRows((await getRegistrations(election.id, { status: filter })).data.results); setSelected([]); } catch (e) { /* silencieux */ }
  }, [cfg, election.id, filter]);
  useEffect(() => { loadRows(); }, [loadRows]);

  if (!form) return error ? <Alert type="error">{error}</Alert> : null;
  const frozen = cfg.locked || cfg.counts.approved + cfg.counts.pending + cfg.counts.rejected > 0;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setField = (i, patch) => {
    const fields = form.registration_fields;
    // la clé interne d'un champ personnalisé suit son libellé (tant que le formulaire n'est pas figé)
    if (patch.label !== undefined && fields[i].key.startsWith('x_') && !frozen) {
      let key = slugKey(patch.label);
      while (fields.some((f, j) => j !== i && f.key === key)) key += '_2';
      patch = { ...patch, key };
    }
    set({ registration_fields: fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  };
  const addField = (preset) => {
    const base = preset || { key: '', label: 'Nouveau champ', type: 'text' };
    const used = form.registration_fields.map((f) => f.key);
    let key = base.key || slugKey(base.label);
    while (used.includes(key)) key += '_2';
    set({ registration_fields: [...form.registration_fields, { ...base, key, required: false, login: false }] });
  };

  const save = async () => {
    setBusy(true); setError(''); setMsg('');
    try {
      const payload = {
        registration_mode: form.registration_mode,
        registration_fields: form.registration_fields.map((f) => (f.type === 'select' && typeof f.options === 'string' ? { ...f, options: f.options.split(',') } : f)),
        registration_start: fromLocalInput(form.registration_start), registration_end: fromLocalInput(form.registration_end),
        registration_max: form.registration_max === '' ? null : Number(form.registration_max),
        registration_auto_approve: form.registration_auto_approve, registration_info: form.registration_info,
      };
      const res = (await saveRegistrationConfig(election.id, payload)).data;
      setCfg(res); setMsg('Réglages enregistrés.');
    } catch (e) { setError(await errorDetail(e, 'Enregistrement impossible.')); }
    finally { setBusy(false); }
  };

  const decide = async (decision) => {
    if (!selected.length) return;
    try { await decideRegistrations(election.id, selected, decision); await load(); await loadRows(); }
    catch (e) { setError(await errorDetail(e)); }
  };

  const poster = () => {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<html><head><title>Affiche</title><style>body{font-family:sans-serif;text-align:center;padding:40px}h1{font-size:34px}img{width:320px}p{font-size:20px;word-break:break-all}</style></head><body><h1>${election.title.replace(/</g, '&lt;')}</h1><p>Scannez pour vous inscrire ou voter</p><img src="${qr}" alt="QR code"/><p>${link}</p></body></html>`);
    w.document.close(); w.focus(); w.print();
  };

  return (
    <>
    <section className="card manage-card" aria-labelledby="reg-title">
      <h2 id="reg-title" className="manage-card-title">Inscription des électeurs</h2>
      <p className="manage-card-desc" style={{ color: '#6b7280' }}>Choisissez comment les électeurs entrent dans la liste.</p>
      {error && <Alert type="error">{error}</Alert>}
      {msg && <Alert type="success">{msg}</Alert>}

      <fieldset className="vote-fieldset" disabled={frozen} style={{ marginBottom: 12 }}>
        <legend style={{ fontSize: '0.95rem', fontWeight: 700, marginBottom: 8 }}>Mode d'inscription</legend>
        <div className="reg-mode-row">
          {MODES.map((m) => (
            <label key={m.value} className={`reg-mode-chip${form.registration_mode === m.value ? ' is-selected' : ''}`} title={m.text}>
              <input type="radio" name="reg-mode" value={m.value} checked={form.registration_mode === m.value} onChange={() => set({ registration_mode: m.value })} />
              <span>{m.title}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {frozen && <p className="muted" style={{ fontSize: 13 }}>🔒 Le mode et le formulaire ne changent plus (vote ouvert ou inscriptions déjà reçues). Dates, maximum et texte restent modifiables.</p>}

      {form.registration_mode !== 'closed' && (
        <button type="button" className="btn-secondary btn-small manage-toggle" onClick={() => setShowForm((v) => !v)} aria-expanded={showForm}>
          {showForm ? 'Masquer le formulaire' : 'Configurer le formulaire'}
        </button>
      )}
      {form.registration_mode !== 'closed' && showForm && (
        <>
          <h3 style={{ marginBottom: 6 }}>Formulaire d'inscription</h3>
          <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Cochez « Connexion » pour les informations que l'électeur devra saisir pour voter. L'identifiant est toujours demandé.</p>
          <div className="table-scroll" style={{ marginBottom: 8 }}>
            <table>
              <thead><tr><th>Libellé</th><th>Type</th><th>Obligatoire</th><th>Connexion</th><th /></tr></thead>
              <tbody>
                {form.registration_fields.map((f, i) => (
                  <tr key={i}>
                    <td><input aria-label={`Libellé du champ ${i}`} value={f.label} disabled={frozen} onChange={(e) => setField(i, { label: e.target.value })} />
                      {f.type === 'select' && <input aria-label="Choix séparés par des virgules" placeholder="Choix, séparés par des virgules" disabled={frozen} value={Array.isArray(f.options) ? f.options.join(', ') : (f.options || '')} onChange={(e) => setField(i, { options: e.target.value })} style={{ marginTop: 4 }} />}
                    </td>
                    <td><select aria-label="Type" value={f.type} disabled={frozen || f.key === 'identifier'} onChange={(e) => setField(i, { type: e.target.value })}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                    <td style={{ textAlign: 'center' }}><input type="checkbox" aria-label="Obligatoire" checked={f.required} disabled={frozen || f.key === 'identifier'} onChange={(e) => setField(i, { required: e.target.checked })} style={{ width: 22, height: 22 }} /></td>
                    <td style={{ textAlign: 'center' }}><input type="checkbox" aria-label="Sert à la connexion" checked={f.login} disabled={frozen || f.key === 'identifier' || f.type === 'select'} onChange={(e) => setField(i, { login: e.target.checked })} style={{ width: 22, height: 22 }} /></td>
                    <td>{f.key !== 'identifier' && !frozen && <button className="btn-secondary btn-small" aria-label={`Retirer ${f.label}`} onClick={() => set({ registration_fields: form.registration_fields.filter((_, j) => j !== i) })}>✕</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!frozen && (
            <div className="btn-row" style={{ marginBottom: 12 }}>
              {PRESETS.filter((p) => !form.registration_fields.some((f) => f.key === p.key)).map((p) => <button key={p.key} className="btn-secondary btn-small" onClick={() => addField(p)}>+ {p.label}</button>)}
              <button className="btn-secondary btn-small" onClick={() => addField(null)}>+ Champ personnalisé</button>
            </div>
          )}

          <div className="form-split" style={{ marginBottom: 8 }}>
            <div>
              <div className="form-group"><label htmlFor="reg-start">Début des inscriptions</label><input id="reg-start" type="datetime-local" value={form.registration_start} onChange={(e) => set({ registration_start: e.target.value })} /></div>
              <div className="form-group"><label htmlFor="reg-end">Fin des inscriptions</label><input id="reg-end" type="datetime-local" value={form.registration_end} onChange={(e) => set({ registration_end: e.target.value })} /></div>
              <div className="form-group"><label htmlFor="reg-max">Nombre maximum d'inscrits (facultatif)</label><input id="reg-max" type="number" min="1" value={form.registration_max} onChange={(e) => set({ registration_max: e.target.value })} /></div>
            </div>
            <div>
              {form.registration_mode === 'open' && (
                <label style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, cursor: 'pointer' }}>
                  <input type="checkbox" checked={form.registration_auto_approve} onChange={(e) => set({ registration_auto_approve: e.target.checked })} style={{ width: 22, height: 22, flex: 'none' }} />
                  <span>Valider automatiquement les inscriptions</span>
                </label>
              )}
              <div className="form-group"><label htmlFor="reg-info">Message affiché sur la page du vote (facultatif)</label><textarea id="reg-info" rows={4} value={form.registration_info} onChange={(e) => set({ registration_info: e.target.value })} /></div>
            </div>
          </div>
        </>
      )}
      <button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Enregistrement…' : 'Enregistrer les réglages'}</button>

      {cfg.registration_mode === 'open' && (
        <button type="button" className="btn-secondary btn-small manage-toggle" onClick={() => setShowInscrits((v) => !v)} aria-expanded={showInscrits}>
          {showInscrits ? 'Masquer les inscrits' : 'Voir les inscrits'}
        </button>
      )}
      {cfg.registration_mode === 'open' && showInscrits && (
        <>
          <h3 style={{ marginBottom: 6 }}>Inscrits</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            {cfg.counts.approved} accepté(s) · {cfg.counts.pending} en attente · {cfg.counts.rejected} refusé(s)
          </p>
          <div className="toolbar">
            <div className="btn-row">
              {['pending', 'approved', 'rejected'].map((s) => (
                <button key={s} className={filter === s ? 'btn-primary btn-small' : 'btn-secondary btn-small'} onClick={() => setFilter(s)}>
                  {{ pending: 'À valider', approved: 'Acceptés', rejected: 'Refusés' }[s]}
                </button>
              ))}
            </div>
            <div className="btn-row">
              <button className="btn-secondary btn-small" onClick={async () => saveBlob((await downloadRegistrationsCsv(election.id)).data, `inscrits-election-${election.id}.csv`)}>Exporter (CSV)</button>
            </div>
          </div>
          {rows.length === 0 ? <p>Aucune inscription dans cette catégorie.</p> : (
            <>
              <div className="table-scroll">
                <table>
                  <thead><tr><th><input type="checkbox" aria-label="Tout sélectionner" checked={selected.length === rows.length} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} style={{ width: 20, height: 20 }} /></th><th>Identifiant</th><th>Nom</th><th>Contact</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td><input type="checkbox" aria-label={`Sélectionner ${r.identifier}`} checked={selected.includes(r.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id)))} style={{ width: 20, height: 20 }} /></td>
                        <td>{r.identifier}</td><td>{r.name}</td><td>{r.email || r.phone || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="btn-row" style={{ marginTop: 10 }}>
                <button className="btn-primary btn-small" disabled={!selected.length} onClick={() => decide('approve')}>Accepter la sélection</button>
                <button className="btn-danger btn-small" disabled={!selected.length} onClick={() => decide('reject')}>Refuser la sélection</button>
              </div>
            </>
          )}
        </>
      )}
    </section>

    </>
  );
}

/** Carte indépendante : lien du vote, QR code et affiche imprimable. */
export function VoteLinkCard({ election }) {
  const [qr, setQr] = useState('');
  const [msg, setMsg] = useState('');
  const link = `${window.location.origin}${window.location.pathname}#/e/${election.slug}`;

  useEffect(() => {
    if (election.slug) QRCode.toDataURL(link, { width: 240, margin: 1 }).then(setQr).catch(() => {});
  }, [election.slug, link]);

  const poster = () => {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<html><head><title>Affiche</title><style>body{font-family:sans-serif;text-align:center;padding:40px}h1{font-size:34px}img{width:320px}p{font-size:20px;word-break:break-all}</style></head><body><h1>${election.title.replace(/</g, '&lt;')}</h1><p>Scannez pour vous inscrire ou voter</p><img src="${qr}" alt="QR code"/><p>${link}</p></body></html>`);
    w.document.close(); w.focus(); w.print();
  };

  return (
    <section className="card manage-card share-card" aria-labelledby="share-title">
      <div className="share-card__head">
        <h2 id="share-title" className="manage-card-title">Lien du vote</h2>
        <button className="btn-primary btn-small" onClick={() => navigator.clipboard?.writeText(link).then(() => setMsg('Lien copié.'))}>Copier</button>
      </div>
      <div className="share-card__body">
        {qr && <img src={qr} alt="QR code du lien de vote" width={108} height={108} />}
        <code className="share-card__link">{link}</code>
      </div>
      <button className="btn-secondary btn-small share-card__poster" onClick={poster}>Imprimer l'affiche (QR)</button>
    </section>
  );
}
