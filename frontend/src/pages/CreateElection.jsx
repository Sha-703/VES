import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { createElection, getMyInstitution } from '../services/api';
import { Alert } from '../components/FormComponents';
import { LoadingButton } from '../components/Loading';

export default function CreateElection() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ title: '', description: '', scrutin_type: 'majoritaire_1tour', start: '', end: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [generated, setGenerated] = useState(null);

  useEffect(() => {
    getMyInstitution().then((r) => {
      const d = r.data || {};
      if (d.default_scrutin_type) setForm((f) => ({ ...f, scrutin_type: d.default_scrutin_type }));
    }).catch(() => {});
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setSuccess('');
    try {
      // Préparer start/end : les valeurs datetime-local sont en heure locale sans fuseau horaire.
      // Convertir en chaînes ISO (avec fuseau horaire) si fourni, sinon envoyer null.
      const startIso = form.start ? new Date(form.start).toISOString() : null;
      const endIso = form.end ? new Date(form.end).toISOString() : null;

      const resp = await createElection(
        form.title,
        form.description,
        form.scrutin_type,
        null, // majority_threshold n'est plus demandé
        null, // advance_threshold n'est plus demandé
        startIso,
        endIso,
        false
      );
      const created = resp.data || {};
      setGenerated({
        id: created.id,
        stations: created.generated_station_keys || [],
        bureaus: created.generated_bureau_keys || [],
      });
      setSuccess('Élection créée avec succès.');
    } catch (err) {
      setError(err.response?.data?.detail || 'Impossible de créer l\'élection.');
    } finally {
      setLoading(false);
    }
  };

  const containerStyle = { maxWidth: 920, margin: '24px auto', padding: 'clamp(4px, 2vw, 18px)' };
  const cardStyle = { background: 'var(--card-bg)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 18, boxShadow: '0 8px 22px rgba(15,23,42,0.06)' };
  const headerStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 };
  const titleStyle = { margin: 0, fontSize: 22 };
  const subtitleStyle = { color: '#6b7280', marginTop: 6, fontSize: 13 };

  return (
    <div style={containerStyle}>
      <div style={cardStyle}>
        <div style={headerStyle}>
          <div>
            <button onClick={() => navigate('/institution/dashboard')} className="btn-secondary" style={{ marginBottom: 6 }}>← Retour</button>
            <h1 style={titleStyle}>Créer une nouvelle élection</h1>
            <div style={subtitleStyle}>Créez une élection et ajoutez-y des scrutins et candidats ensuite.</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 12, color: '#9ca3af' }}>Conseil</div>
            <div style={{ fontSize: 13, color: '#374151', fontWeight: 600 }}>Remplissez les informations de base</div>
          </div>
        </div>

        {error && <Alert type="error">{error}</Alert>}
        {success && <Alert type="success">{success}</Alert>}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="form-split">
            <div>
              <label style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>Titre</label>
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Ex. Élection du conseil 2025" required style={{ width: '100%', padding: 12, borderRadius: 8, border: '1px solid #ddd' }} />

              <div style={{ marginTop: 12 }}>
                <label style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>Description</label>
                <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Brève description (optionnelle)" rows={6} style={{ width: '100%', padding: 12, borderRadius: 8, border: '1px solid #ddd' }} />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>Type de scrutin</label>
              <select value={form.scrutin_type} onChange={(e) => setForm({ ...form, scrutin_type: e.target.value })} style={{ width: '100%', padding: 12, borderRadius: 8, border: '1px solid #ddd' }}>
                <option value="majoritaire_1tour">Scrutin majoritaire — 1 tour</option>
                <option value="majoritaire_2tours">Scrutin majoritaire — 2 tours</option>
              </select>

              {/* Les seuils ne sont plus affichés */}

              <div style={{ marginTop: 12 }}>
                <label style={{ display: 'block', marginBottom: 8, fontSize: 13 }}>Date début (élection)</label>
                <input type="datetime-local" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #ddd' }} />

                <label style={{ display: 'block', marginTop: 10, marginBottom: 8, fontSize: 13 }}>Date fin (élection)</label>
                <input type="datetime-local" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #ddd' }} />
              </div>

              <div style={{ marginTop: 18 }}>
                <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 8 }}>Actions</div>
                <div className="btn-row">
                  <LoadingButton type="submit" className="btn-primary" loading={loading} loadingText="Création…" style={{ padding: '10px 14px', fontSize: 14 }}>Créer l'élection</LoadingButton>
                  <button type="button" className="btn-secondary" onClick={() => navigate('/institution/dashboard')} style={{ padding: '10px 14px', fontSize: 14 }}>Annuler</button>
                </div>
                {/* Elections are created closed by default. Use the Manage Election page to open them. */}
              </div>
            </div>
          </div>
        </form>

        {generated && (generated.stations.length > 0 || generated.bureaus.length > 0) && (
          <div className="keys-generated">
            <h3>Clés générées — à conserver maintenant</h3>
            <p className="muted">Ces clés ne seront plus affichées. Distribuez-les aux agents concernés.</p>
            {generated.stations.map((s) => (
              <div className="keys-generated__row" key={s.name}>
                <span>{s.name}</span><code>{s.key}</code>
                <button type="button" className="btn-secondary btn-small" onClick={() => navigator.clipboard?.writeText(s.key)}>Copier</button>
              </div>
            ))}
            {generated.bureaus.map((b) => (
              <div className="keys-generated__row" key={b.name}>
                <span>{b.name}</span>
                <code>Opérateur 1 : {b.keys['1']} · Opérateur 2 : {b.keys['2']}</code>
                <button type="button" className="btn-secondary btn-small" onClick={() => navigator.clipboard?.writeText(`Opérateur 1 : ${b.keys['1']}\nOpérateur 2 : ${b.keys['2']}`)}>Copier</button>
              </div>
            ))}
            <button type="button" className="btn-primary" onClick={() => navigate(`/institution/election/${generated.id}`)}>Continuer vers l'élection</button>
          </div>
        )}
      </div>
    </div>
  );
}
