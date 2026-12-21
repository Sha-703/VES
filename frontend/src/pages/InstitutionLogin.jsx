import React, { useState } from 'react';
import { institutionLogin, consumeSessionExpired } from '../services/api';
import { useNavigate, Link } from 'react-router-dom';
import { FormField, FormContainer, Alert } from '../components/FormComponents';
import AuthLayout from '../components/AuthLayout';

export default function InstitutionLogin() {
  const [form, setForm] = useState({ institution_name: '', password: '' });
  // Si l'utilisateur arrive ici parce que sa session a expiré, on l'explique clairement
  const [error, setError] = useState(() => (consumeSessionExpired('institution') ? 'Votre session a expiré. Veuillez vous reconnecter.' : ''));
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  // Pas de vérification : les utilisateurs peuvent se connecter immédiatement après l'inscription.

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    // Vérification supprimée : connexion autorisée immédiatement
    setLoading(true);
    setError('');
    try {
      const res = await institutionLogin(form.institution_name, form.password);
      localStorage.setItem('token', res.data.token);
      localStorage.setItem('institution_id', res.data.institution.id);
      navigate('/institution/dashboard');
    } catch (err) {
      // Affiche un message d'erreur en français si les identifiants sont invalides
      const msg = err.response?.data?.detail;
      if (err.response?.status === 429) {
        setError('Trop de tentatives de connexion. Patientez une minute avant de réessayer.');
      } else if (!err.response) {
        setError('Impossible de joindre le serveur. Vérifiez votre connexion internet puis réessayez.');
      } else if (msg && (msg.toLowerCase().includes('invalid credentials') || msg.toLowerCase().includes('identifiants invalides'))) {
        setError('Identifiants incorrects. Veuillez vérifier le nom de l’institution et le mot de passe.');
      } else {
        setError(msg || 'Identifiants invalides');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout>
    <FormContainer title="Connexion Institution" onSubmit={handleSubmit} submitText="Se connecter" loading={loading} fullScreen>
      {error && <Alert type="error">{error}</Alert>}
      {/* Vérification supprimée */}
      <FormField
        label="Nom de l'institution"
        name="institution_name"
        value={form.institution_name}
        onChange={handleChange}
        required
      />
      <FormField
        label="Mot de passe"
        type="password"
        name="password"
        value={form.password}
        onChange={handleChange}
        required
      />
      <div style={{ textAlign: 'center', marginTop: '20px' }}>
        <p>Pas encore inscrit ? <Link to="/institution/register">Créer un compte</Link></p>
      </div>
    </FormContainer>
    </AuthLayout>
  );
}
