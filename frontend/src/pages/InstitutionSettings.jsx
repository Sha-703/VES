import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getMyInstitution, updateMyInstitution, getCodesStatus, setCodePolicy } from '../services/api';
import { FormContainer, FormField, Alert } from '../components/FormComponents';
import { LoadingBlock } from '../components/Loading';

export default function InstitutionSettings() {
  const [inst, setInst] = useState(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', password_confirm: '' });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [codes, setCodes] = useState(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    load();
    loadCodes();
  }, []);

  const load = async () => {
    try {
      const res = await getMyInstitution();
      const data = res.data || {};
      setInst(data);
      setForm({ name: data.name || data.institution_name || '', email: data.email || '', password: '', password_confirm: '' });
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

  const onSubmit = async (ev) => {
    ev.preventDefault();
    setError('');
    setSuccess('');
    if (form.password && form.password !== form.password_confirm) {
      setError('Les mots de passe ne correspondent pas.');
      return;
    }
    const payload = {};
    if (form.name !== (inst.name || inst.institution_name || '')) payload.institution_name = form.name;
    if (form.email !== (inst.email || '')) payload.email = form.email;
    if (form.password) payload.password = form.password;
    if (Object.keys(payload).length === 0) {
      setSuccess('Aucune modification détectée.');
      return;
    }
    setLoading(true);
    try {
      await updateMyInstitution(payload);
      setSuccess('Paramètres mis à jour.');
      setTimeout(() => navigate('/institution/dashboard'), 900);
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
      <header className="settings-head">
        <div>
          <button className="btn-secondary btn-small" onClick={() => navigate(-1)}>← Retour</button>
          <h1>Paramètres</h1>
          <p>Identité de l'institution et préférences de vote.</p>
        </div>
        <span className="settings-head__badge">ID · {inst?.id ?? '—'}</span>
      </header>

      {error && <Alert type="error">{error}</Alert>}
      {success && <Alert type="success">{success}</Alert>}

      <div className="settings-grid">
        <section className="settings-card">
          <div className="settings-card__head">
            <h2>Identité de l'institution</h2>
            <p>Nom affiché, contact et accès à l'espace institution.</p>
          </div>
          <FormContainer onSubmit={onSubmit} submitText="Enregistrer" loading={loading}>
            <FormField label="Nom de l'institution" name="name" value={form.name} onChange={onChange} required />
            <FormField label="Adresse e-mail" name="email" value={form.email} onChange={onChange} type="email" />
            <FormField label="Nouveau mot de passe" name="password" value={form.password} onChange={onChange} type="password" helpText="Laisser vide pour conserver l'ancien mot de passe." />
            <FormField label="Confirmer le mot de passe" name="password_confirm" value={form.password_confirm} onChange={onChange} type="password" />
          </FormContainer>
        </section>

        <div className="settings-side">
          <section className="settings-card">
            <div className="settings-card__head">
              <h2>Sécurité du vote</h2>
              <p>Un code personnel remis à chaque électeur.</p>
            </div>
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
                <button className="btn-secondary btn-small settings-card__link" onClick={() => navigate('/institution/dashboard')}>Gérer les codes →</button>
              </>
            ) : <LoadingBlock message="Chargement…" />}
          </section>

          <section className="settings-card">
            <div className="settings-card__head">
              <h2>Accès rapides</h2>
              <p>Raccourcis vers la gestion électorale.</p>
            </div>
            <div className="settings-shortcuts">
              <button className="btn-secondary btn-small" onClick={() => navigate('/institution/election/new')}>+ Créer une élection</button>
              <button className="btn-secondary btn-small" onClick={() => navigate('/institution/imports')}>Historique des imports</button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
