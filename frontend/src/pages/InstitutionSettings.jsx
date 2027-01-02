import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getMyInstitution, updateMyInstitution, getCodesStatus, setCodePolicy, generateAccessCodes, getElections, saveBlob, errorDetail } from '../services/api';
import { FormContainer, FormField, Alert } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

const EMPTY_FORM = {
  name: '', email: '', password: '', password_confirm: '',
  default_registration_mode: 'closed',
  default_registration_fields: '[]',
  default_scrutin_type: 'majoritaire_1tour',
  default_majority_threshold: '50',
  default_advance_threshold: '0',
  default_station_count: '0',
  default_bureau_count: '0',
};

export default function InstitutionSettings() {
  const [inst, setInst] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [elections, setElections] = useState([]);
  const [copiedId, setCopiedId] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [codes, setCodes] = useState(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    load();
    loadCodes();
    getElections().then((r) => setElections(r.data || [])).catch(() => {});
  }, []);

  const load = async () => {
    try {
      const res = await getMyInstitution();
      const data = res.data || {};
      setInst(data);
      setForm({
        ...EMPTY_FORM,
        name: data.name || data.institution_name || '',
        email: data.email || '',
        default_registration_mode: data.default_registration_mode || 'closed',
        default_registration_fields: JSON.stringify(data.default_registration_fields || [], null, 2),
        default_scrutin_type: data.default_scrutin_type || 'majoritaire_1tour',
        default_majority_threshold: String(data.default_majority_threshold ?? 50),
        default_advance_threshold: String(data.default_advance_threshold ?? 0),
        default_station_count: String(data.default_station_count ?? 0),
        default_bureau_count: String(data.default_bureau_count ?? 0),
      });
    } catch (e) {
      setError('Impossible de charger les paramètres.');
    }
  };

  const loadCodes = async () => {
    try {
      const res = await getCodesStatus();
      setCodes(res.data);
    } catch (e) {
      // La sécurité reste consultable depuis le tableau de bord.
    }
  };

  const onChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const copyLink = async (election) => {
    const link = `${window.location.origin}/#/e/${election.slug}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedId(election.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch (e) {
      setError('Copie impossible : sélectionnez le lien manuellement.');
    }
  };

  const onSubmit = async (ev) => {
    ev.preventDefault();
    setError('');
    setSuccess('');
    if (form.password && form.password !== form.password_confirm) {
      setError('Les mots de passe ne correspondent pas.');
      return;
    }
    let fields;
    try {
      fields = JSON.parse(form.default_registration_fields);
      if (!Array.isArray(fields)) throw new Error('format');
    } catch (e) {
      setError('Champs d’inscription : JSON invalide (une liste d’objets est attendue).');
      return;
    }

    const payload = {};
    if (form.name !== (inst.name || inst.institution_name || '')) payload.institution_name = form.name;
    if (form.email !== (inst.email || '')) payload.email = form.email;
    if (form.password) payload.password = form.password;
    if (form.default_registration_mode !== (inst.default_registration_mode || 'closed')) payload.default_registration_mode = form.default_registration_mode;
    if (JSON.stringify(fields) !== JSON.stringify(inst.default_registration_fields || [])) payload.default_registration_fields = fields;
    if (form.default_scrutin_type !== (inst.default_scrutin_type || 'majoritaire_1tour')) payload.default_scrutin_type = form.default_scrutin_type;
    if (form.default_majority_threshold !== String(inst.default_majority_threshold ?? 50)) payload.default_majority_threshold = form.default_majority_threshold;
    if (form.default_advance_threshold !== String(inst.default_advance_threshold ?? 0)) payload.default_advance_threshold = form.default_advance_threshold;
    if (form.default_station_count !== String(inst.default_station_count ?? 0)) payload.default_station_count = form.default_station_count;
    if (form.default_bureau_count !== String(inst.default_bureau_count ?? 0)) payload.default_bureau_count = form.default_bureau_count;

    if (Object.keys(payload).length === 0) {
      setSuccess('Aucune modification détectée.');
      return;
    }
    setLoading(true);
    try {
      await updateMyInstitution(payload);
      setSuccess('Paramètres mis à jour.');
      await load();
    } catch (err) {
      const d = err.response?.data;
      if (d) {
        if (typeof d === 'string') setError(d);
        else if (d.detail) setError(d.detail);
        else {
          const parts = [];
          for (const k of Object.keys(d)) parts.push(`${k}: ${Array.isArray(d[k]) ? d[k].join(', ') : d[k]}`);
          setError(parts.join(' • '));
        }
      } else setError('Erreur lors de la mise à jour.');
    } finally {
      setLoading(false);
    }
  };

  const generateCodes = async (regenerate) => {
    if (regenerate && !window.confirm('Régénérer TOUS les codes ? Les codes déjà distribués cesseront de fonctionner.')) return;
    setCodeBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await generateAccessCodes(regenerate);
      saveBlob(res.data, 'codes-acces-electeurs.csv');
      setSuccess("Fichier CSV téléchargé. Les codes ne sont affichés qu'une seule fois : conservez-le en lieu sûr et distribuez chaque code à son électeur.");
      await loadCodes();
    } catch (err) {
      setError(await errorDetail(err, 'Génération impossible.'));
    } finally {
      setCodeBusy(false);
    }
  };

  const toggleCode = async (e) => {
    setCodeBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await setCodePolicy(e.target.checked);
      setCodes((s) => ({ ...s, require_code: res.data.require_code }));
      setSuccess(res.data.require_code ? "Code d'accès exigé pour le vote." : "Code d'accès non exigé.");
    } catch (err) {
      setError(err.response?.data?.detail || 'Modification impossible.');
    } finally {
      setCodeBusy(false);
    }
  };

  return (
    <div className="container settings-page">
      <header className="settings-hero">
        <div className="settings-hero__row">
          <button className="btn-secondary btn-small" onClick={() => navigate(-1)}>← Retour</button>
          <div className="settings-hero__title">
            <h1>Paramètres</h1>
            <span className="settings-head__badge">ID · {inst?.id ?? '—'}</span>
          </div>
        </div>
        <p>Liens de vote, sécurité et valeurs par défaut des nouvelles élections.</p>
      </header>

      {error && <Alert type="error">{error}</Alert>}
      {success && <Alert type="success">{success}</Alert>}

      <div className="manage-rows">
        <div className="manage-row manage-row--3">
          <section className="card manage-card" aria-labelledby="links-title">
            <h2 id="links-title" className="manage-card-title">Liens d'inscription</h2>
            <p className="manage-card-desc">Un lien par élection, prêt à copier.</p>
            {elections.length === 0 ? (
              <p className="manage-card-desc">Aucune élection. Créez-en une pour obtenir son lien.</p>
            ) : (
              <div className="settings-link-list">
                {elections.map((el) => {
                  const link = el.slug ? `${window.location.origin}/#/e/${el.slug}` : '';
                  return (
                    <div className="settings-link" key={el.id}>
                      <div>
                        <strong>{el.title}</strong>
                        <code>{link || 'Lien non disponible'}</code>
                      </div>
                      <button className="btn-secondary btn-small" disabled={!link} onClick={() => copyLink(el)}>
                        {copiedId === el.id ? 'Copié ✓' : 'Copier'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card manage-card" aria-labelledby="sec-title">
            <h2 id="sec-title" className="manage-card-title">Sécurité du vote</h2>
            <p className="manage-card-desc">Un code personnel remis à chaque électeur.</p>
            {codes ? (
              <>
                <div className="settings-stat">
                  <strong>{codes.with_code}</strong>
                  <span>/ {codes.eligible_total} codes générés</span>
                </div>
                <label className="codes-card__toggle">
                  <span className="codes-card__switch" aria-hidden="true">
                    <input type="checkbox" checked={codes.require_code} onChange={toggleCode} disabled={codeBusy} />
                    <span className="codes-card__track" />
                  </span>
                  <span>Exiger le code à la connexion</span>
                </label>
                <div className="settings-code-actions">
                  <button
                    className="btn-primary btn-small"
                    onClick={() => generateCodes(false)}
                    disabled={codeBusy || codes.with_code >= codes.eligible_total}
                  >
                    {codes.with_code >= codes.eligible_total ? 'Tous les codes sont générés' : `Générer ${codes.eligible_total - codes.with_code} code(s)`}
                  </button>
                  <button
                    className="btn-secondary btn-small"
                    onClick={() => generateCodes(true)}
                    disabled={codeBusy || !codes.eligible_total}
                  >
                    Régénérer tous
                  </button>
                </div>
              </>
            ) : <LoadingBlock message="Chargement…" />}
          </section>

          <section className="card manage-card" aria-labelledby="quick-title">
            <h2 id="quick-title" className="manage-card-title">Accès rapides</h2>
            <p className="manage-card-desc">Raccourcis vers la gestion électorale.</p>
            <div className="settings-shortcuts">
              <button className="btn-secondary btn-small" onClick={() => navigate('/institution/election/new')}>+ Créer une élection</button>
              <button className="btn-secondary btn-small" onClick={() => navigate('/institution/imports')}>Historique des imports</button>
            </div>
          </section>
        </div>

        <div className="manage-row manage-row--2">
          <section className="card manage-card" aria-labelledby="identity-title">
            <h2 id="identity-title" className="manage-card-title">Identité de l'institution</h2>
            <p className="manage-card-desc">Nom affiché, contact et accès à l'espace institution.</p>
            {inst ? (
              <FormContainer onSubmit={onSubmit} submitText="Enregistrer" loading={loading}>
                <FormField label="Nom de l'institution" name="name" value={form.name} onChange={onChange} required />
                <FormField label="Adresse e-mail" name="email" value={form.email} onChange={onChange} type="email" />
                <FormField label="Nouveau mot de passe" name="password" value={form.password} onChange={onChange} type="password" helpText="Laisser vide pour conserver l'ancien mot de passe." />
                <FormField label="Confirmer le mot de passe" name="password_confirm" value={form.password_confirm} onChange={onChange} type="password" />
              </FormContainer>
            ) : <LoadingBlock message="Chargement…" />}
          </section>

          <section className="card manage-card" aria-labelledby="defaults-title">
            <h2 id="defaults-title" className="manage-card-title">Valeurs par défaut des nouvelles élections</h2>
            <p className="manage-card-desc">Appliquées à la création ; modifiables ensuite par élection.</p>
            {inst ? (
              <FormContainer onSubmit={onSubmit} submitText="Enregistrer" loading={loading}>
                <h4 className="settings-group">Scrutin</h4>
                <label className="dash-field" htmlFor="default_scrutin_type">Type de scrutin</label>
                <select id="default_scrutin_type" name="default_scrutin_type" className="dash-select" value={form.default_scrutin_type} onChange={onChange}>
                  <option value="majoritaire_1tour">Majoritaire — 1 tour</option>
                  <option value="majoritaire_2tours">Majoritaire — 2 tours</option>
                </select>
                <div className="settings-inline">
                  <div>
                    <label className="dash-field" htmlFor="default_majority_threshold">Seuil de majorité (%)</label>
                    <input id="default_majority_threshold" name="default_majority_threshold" type="number" min="0" max="100" step="0.01" value={form.default_majority_threshold} onChange={onChange} />
                  </div>
                  <div>
                    <label className="dash-field" htmlFor="default_advance_threshold">Seuil d'avance (%)</label>
                    <input id="default_advance_threshold" name="default_advance_threshold" type="number" min="0" max="100" step="0.01" value={form.default_advance_threshold} onChange={onChange} />
                  </div>
                </div>

                <h4 className="settings-group">Postes et bureaux</h4>
                <div className="settings-inline">
                  <div>
                    <label className="dash-field" htmlFor="default_station_count">Postes de vote assistés</label>
                    <input id="default_station_count" name="default_station_count" type="number" min="0" max="100" value={form.default_station_count} onChange={onChange} />
                  </div>
                  <div>
                    <label className="dash-field" htmlFor="default_bureau_count">Bureaux papier</label>
                    <input id="default_bureau_count" name="default_bureau_count" type="number" min="0" max="200" value={form.default_bureau_count} onChange={onChange} />
                  </div>
                </div>
                <small className="muted">Les clés générées sont affichées une seule fois à la création de l'élection.</small>
              </FormContainer>
            ) : <LoadingBlock message="Chargement…" />}
          </section>
        </div>
      </div>
    </div>
  );
}