import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/FormComponents';
import { errorDetail, getPublicElection, publicLogin, publicRegister, publicVerifyRegistration } from '../services/api';
import { LoadingButton, LoadingBlock } from '../components/Loading';

/** Charge les informations publiques d'un vote à partir du lien /e/<slug>. */
function usePublicElection(slug) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    getPublicElection(slug)
      .then((res) => setInfo(res.data))
      .catch((err) => setError(err.response?.status === 404 ? "Ce lien de vote n'existe pas ou n'est plus valide." : "Impossible de charger ce vote pour le moment."));
  }, [slug]);
  return { info, error };
}

const INPUT_PROPS = { email: { type: 'email', autoComplete: 'email', inputMode: 'email' }, phone: { type: 'tel', autoComplete: 'tel', inputMode: 'tel' }, number: { type: 'text', inputMode: 'decimal' }, date: { type: 'date' }, text: { type: 'text' } };

function DynamicField({ field, value, onChange }) {
  const id = `f-${field.key}`;
  return (
    <div className="form-group">
      <label htmlFor={id}>{field.label}{field.required ? '' : ' (facultatif)'}</label>
      {field.type === 'select' ? (
        <select id={id} value={value || ''} onChange={(e) => onChange(e.target.value)} required={field.required}>
          <option value="">— Choisir —</option>
          {(field.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input id={id} value={value || ''} onChange={(e) => onChange(e.target.value)} required={field.required}
          autoComplete={field.key === 'identifier' ? 'off' : INPUT_PROPS[field.type]?.autoComplete || (field.key === 'name' ? 'name' : 'off')}
          autoCapitalize={field.key === 'identifier' ? 'characters' : undefined} spellCheck={false} {...INPUT_PROPS[field.type]} />
      )}
    </div>
  );
}

function Header({ info }) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <p className="muted" style={{ margin: 0, fontSize: 14 }}>{info.institution}</p>
      <h1 style={{ fontSize: '1.6rem', margin: '4px 0 8px' }}>{info.title}</h1>
      {info.description && <p style={{ margin: 0 }}>{info.description}</p>}
    </div>
  );
}

/** Page d'accueil du lien : inscription et/ou vote. */
export function PublicElectionPage() {
  const { slug } = useParams();
  const { info, error } = usePublicElection(slug);
  if (error) return <div style={{ maxWidth: 560, margin: '0 auto' }}><Alert type="error">{error}</Alert></div>;
  if (!info) return <LoadingBlock message="Chargement…" />;
  const canRegister = info.registration_state === 'open';
  const fmt = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  return (
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <Header info={info} />
      {info.registration_info && <div className="card" style={{ marginBottom: 16, whiteSpace: 'pre-wrap' }}>{info.registration_info}</div>}
      {info.registration_mode !== 'closed' && !canRegister && <Alert type="info">{info.registration_message}</Alert>}
      <div className="card">
        {info.start && <p style={{ marginTop: 0 }}><strong>Vote :</strong> du {fmt(info.start)}{info.end ? ` au ${fmt(info.end)}` : ''}.</p>}
        <div className="btn-row">
          {canRegister && <Link className="button btn-primary" to={`/e/${slug}/register`}>S'inscrire</Link>}
          <Link className={`button ${canRegister ? 'btn-secondary' : 'btn-primary'}`} to={`/e/${slug}/login`}>Voter</Link>
        </div>
        {canRegister && info.registration_end && <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>Inscriptions jusqu'au {fmt(info.registration_end)}.</p>}
      </div>
    </div>
  );
}

/** Formulaire d'inscription : les champs sont ceux choisis par l'organisateur. */
export function PublicRegisterPage() {
  const { slug } = useParams();
  const { info, error: loadError } = usePublicElection(slug);
  const [values, setValues] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(null);

  if (loadError) return <div style={{ maxWidth: 560, margin: '0 auto' }}><Alert type="error">{loadError}</Alert></div>;
  if (!info) return <LoadingBlock message="Chargement…" />;

  const submit = async (e) => {
    e.preventDefault();
    setError(''); setLoading(true);
    try {
      // Jeton anonyme par élection : simple frein contre les inscriptions multiples
      // successives depuis le même appareil (aucune donnée matérielle, jamais liée au bulletin).
      const key = `ves_device_${slug}`;
      let deviceId = localStorage.getItem(key);
      if (!deviceId) {
        deviceId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        localStorage.setItem(key, deviceId);
      }
      const res = await publicRegister(slug, values, deviceId);
      setDone(res.data);
    } catch (err) { setError(await errorDetail(err, "Inscription impossible.")); }
    finally { setLoading(false); }
  };

  if (done) {
    return (
      <div style={{ maxWidth: 560, margin: '0 auto' }}>
        <Header info={info} />
        <Alert type={done.status === 'pending' ? 'info' : 'success'}><strong>{done.message}</strong></Alert>
        {done.access_code && (
          <div className="card receipt">
            <div className="receipt__ref">
              <span className="muted" style={{ fontSize: 13 }}>Votre code d'accès personnel</span>
              <code style={{ fontSize: '1.6rem', fontWeight: 800, letterSpacing: 2 }}>{done.access_code}</code>
            </div>
            <p className="muted" style={{ fontSize: 13 }}>Il ne sera plus affiché. Notez-le ou faites une capture d'écran : il vous sera demandé pour voter.</p>
            <div className="btn-row no-print">
              <button className="btn-secondary" onClick={() => navigator.clipboard?.writeText(done.access_code)}>Copier le code</button>
              <button className="btn-secondary" onClick={() => window.print()}>Imprimer</button>
            </div>
          </div>
        )}
        <p className="no-print" style={{ marginTop: 16 }}><Link to={`/e/${slug}`}>← Retour à la page du vote</Link></p>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <Header info={info} />
      {info.registration_state !== 'open' ? <Alert type="info">{info.registration_message}</Alert> : (
        <form className="card" onSubmit={submit}>
          <h2 style={{ marginTop: 0 }}>Inscription</h2>
          {error && <Alert type="error">{error}</Alert>}
          {info.fields.map((f) => <DynamicField key={f.key} field={f} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />)}
          <LoadingButton type="submit" className="btn-primary btn-block" loading={loading} loadingText="Envoi…">M'inscrire</LoadingButton>
        </form>
      )}
    </div>
  );
}

/** Connexion pour voter : seuls les champs de connexion choisis par l'organisateur sont demandés. */
export function PublicLoginPage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { info, error: loadError } = usePublicElection(slug);
  const [values, setValues] = useState({});
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  if (loadError) return <div style={{ maxWidth: 560, margin: '0 auto' }}><Alert type="error">{loadError}</Alert></div>;
  if (!info) return <LoadingBlock message="Chargement…" />;

  const loginFields = info.fields.filter((f) => info.login_fields.includes(f.key));
  const submit = async (e) => {
    e.preventDefault();
    setError(''); setLoading(true);
    try {
      const res = (await publicLogin(slug, values, code.trim() || null)).data;
      localStorage.setItem('voter_id', res.voter_id);
      localStorage.setItem('voter_token', res.token);
      localStorage.setItem('voter_identifier', res.identifier);
      localStorage.setItem('institution_id', res.institution_id);
      if (res.name) localStorage.setItem('voter_name', res.name);
      navigate(`/voter/vote_election/${res.election_id}`);
    } catch (err) { setError(await errorDetail(err, 'Connexion impossible.')); }
    finally { setLoading(false); }
  };

  return (
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <Header info={info} />
      <form className="card" onSubmit={submit}>
        <h2 style={{ marginTop: 0 }}>Se connecter pour voter</h2>
        {error && <Alert type="error">{error}</Alert>}
        {loginFields.map((f) => <DynamicField key={f.key} field={{ ...f, required: true }} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />)}
        {info.needs_access_code && (
          <div className="form-group">
            <label htmlFor="access-code">Code d'accès personnel</label>
            <input id="access-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} required placeholder="XXXX-XXXX" />
          </div>
        )}
        <LoadingButton type="submit" className="btn-primary btn-block" loading={loading} loadingText="Connexion…">Continuer</LoadingButton>
        {info.registration_state === 'open' && <p style={{ marginBottom: 0, marginTop: 14 }}>Pas encore inscrit ? <Link to={`/e/${slug}/register`}>S'inscrire</Link></p>}
      </form>
    </div>
  );
}

/** Page de confirmation d'inscription par lien, ouverte depuis l'email de validation. */
export function PublicVerifyEmailPage() {
  const { slug } = useParams();
  const [search] = useSearchParams();
  const [state, setState] = useState('loading');
  const [message, setMessage] = useState('');
  const token = search.get('token') || '';

  useEffect(() => {
    if (!token) { setState('error'); setMessage('Lien de confirmation incomplet.'); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await publicVerifyRegistration(slug, token);
        if (!cancelled) { setState('ok'); setMessage(res.data?.message || 'Adresse email confirmée.'); }
      } catch (err) {
        if (!cancelled) { setState('error'); setMessage(await errorDetail(err, 'Lien invalide ou déjà utilisé.')); }
      }
    })();
    return () => { cancelled = true; };
  }, [slug, token]);

  return (
    <div className="container" style={{ maxWidth: 560, margin: '40px auto' }}>
      <section className="card" style={{ textAlign: 'center' }}>
        <h2 style={{ marginTop: 0 }}>Confirmation de l'inscription</h2>
        {state === 'loading' && <LoadingBlock message="Vérification du lien…" />}
        {state === 'ok' && <Alert type="success">{message}</Alert>}
        {state === 'error' && <Alert type="error">{message}</Alert>}
        <Link className="button btn-primary" to={`/e/${slug}/login`}>Aller à la connexion</Link>
      </section>
    </div>
  );
}
