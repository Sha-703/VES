import React, { useState } from 'react';
import { voterLogin, consumeSessionExpired } from '../services/api';
import { useNavigate } from 'react-router-dom';
import { FormField, FormContainer, Alert } from '../components/FormComponents';
import AuthLayout from '../components/AuthLayout';

export default function VoterLogin() {
  const [form, setForm] = useState({ identifier: '', institution_id: '', email: '', access_code: '' });
  const [error, setError] = useState(() => (consumeSessionExpired('voter') ? 'Votre session a expiré. Veuillez vous reconnecter pour voter.' : ''));
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };


  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await voterLogin(form.identifier, form.institution_id, null, form.email, form.access_code.trim() || null);
      // gardé le temps de l'étape suivante (vérification Google) puis effacé
      if (form.access_code.trim()) sessionStorage.setItem('voter_access_code', form.access_code.trim());
      else sessionStorage.removeItem('voter_access_code');
      localStorage.setItem('voter_id', res.data.voter_id);
      localStorage.setItem('voter_token', res.data.token); // Token d'API de l'électeur (obligatoire pour voter)
      localStorage.setItem('voter_identifier', form.identifier); // Stocke le matricule réel
      localStorage.setItem('voter_email', form.email); // Stocke l'email
      if (res.data.name) localStorage.setItem('voter_name', res.data.name);
      localStorage.setItem('institution_id', form.institution_id);
      // Rediriger vers la vérification Google
      navigate('/voter/google-verify');
    } catch (err) {
      const msg = err.response?.data?.detail;
      if (!err.response) {
        setError('Impossible de joindre le serveur. Vérifiez votre connexion internet puis réessayez.');
      } else if (msg && (msg.toLowerCase().includes('invalid credentials') || msg.toLowerCase().includes('identifiants invalides'))) {
        setError('Identifiants incorrects. Veuillez vérifier votre matricule et le numéro de l’établissement.');
      } else {
        setError(msg || 'Matricule invalide ou institution incorrecte');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout>
    <FormContainer title="Connexion Électeur" onSubmit={handleSubmit} submitText="Se connecter" loading={loading} fullScreen>
      {error && <Alert type="error">{error}</Alert>}
      <FormField
        label="Numéro établissement"
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        name="institution_id"
        value={form.institution_id}
        onChange={handleChange}
        required
      />
      <FormField
        label="Matricule étudiant"
        autoComplete="off"
        autoCapitalize="characters"
        name="identifier"
        value={form.identifier}
        onChange={handleChange}
        required
      />
      <FormField
        label="Email"
        autoComplete="email"
        name="email"
        type="email"
        value={form.email}
        onChange={handleChange}
        required
      />
      <FormField
        label="Code d'accès (si votre établissement vous en a remis un)"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        name="access_code"
        value={form.access_code}
        onChange={handleChange}
      />
    </FormContainer>
    </AuthLayout>
  );
}
