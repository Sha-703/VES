import React from 'react';
import { Link } from 'react-router-dom';
import logo from '../assets/logo-white.svg';
import { API_HOST } from '../services/api';
import { LoadingButton } from './Loading';

export function FormField({ label, type = 'text', name, value, onChange, required = false, rows = null, helpText = '', ...props }) {
  const [visible, setVisible] = React.useState(false);
  const isPassword = type === 'password' && !rows;

  return (
    <div className="form-group">
      <label htmlFor={name}>{label}</label>
      <div className={isPassword ? 'ves-password' : undefined}>
        {rows ? (
          <textarea
            id={name}
            name={name}
            value={value}
            onChange={onChange}
            required={required}
            rows={rows}
            {...props}
          />
        ) : (
          <input
            id={name}
            type={isPassword ? (visible ? 'text' : 'password') : type}
            name={name}
            value={value}
            onChange={onChange}
            required={required}
            {...props}
          />
        )}
        {isPassword && (
          <button
            type="button"
            className="ves-password__toggle"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
            aria-pressed={visible}
            title={visible ? 'Masquer' : 'Afficher'}
          >
            {visible ? '🙈' : '👁'}
          </button>
        )}
      </div>
      {helpText && <small className="muted" style={{ display: 'block', marginTop: 4 }}>{helpText}</small>}
    </div>
  );
}

export function FormContainer({ children, title, onSubmit, submitText = 'Soumettre', loading = false, fullScreen = false }) {
  const content = (
    <div className={fullScreen ? 'auth-form-card' : 'form-container'}>
      {title && <h2 style={{ marginTop: 0 }}>{title}</h2>}
      <form onSubmit={onSubmit}>
        <fieldset disabled={loading} className="ves-form-fields">{children}</fieldset>
        <LoadingButton
          type="submit"
          loading={loading}
          loadingText="Traitement…"
          disabled={loading}
          className="btn-primary"
          style={{ width: '100%', marginTop: fullScreen ? undefined : '20px' }}
        >
          {submitText}
        </LoadingButton>
      </form>
    </div>
  );

  if (fullScreen) {
    return <div className="auth-form-shell">{content}</div>;
  }

  return (
    <div className="flex-center" style={{ padding: '20px' }}>
      {content}
    </div>
  );
}

export function Alert({ type = 'info', children }) {
  const alertClass = type === 'success' ? 'alert-success' : type === 'error' ? 'alert-error' : 'alert-info';
  // role="alert" : les lecteurs d'écran annoncent le message dès qu'il apparaît
  return <div className={`alert ${alertClass}`} role={type === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function Card({ children, title }) {
  return (
    <div className="card">
      {title && <h3>{title}</h3>}
      {children}
    </div>
  );
}

export function Footer() {
  return (
    <footer className="app-footer" style={{ background: 'linear-gradient(135deg, var(--primary), var(--primary-dark))', color: 'white', padding: '9px 20px' }}>
      <div style={{ maxWidth: 1200, margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <img src={logo} alt="VES" style={{ width: 24, height: 24, borderRadius: 5 }} />
          <div>
            <strong style={{ fontSize: 13 }}>VES — Vote Électronique Sûr</strong>
            <div style={{ fontSize: 11, opacity: 0.9 }}>© {new Date().getFullYear()} - Projet interne</div>
          </div>
        </div>
        <div style={{ fontSize: 11, opacity: 0.9 }}>
          Besoin d'aide ? <Link to="/contact" style={{ color: 'white', textDecoration: 'underline' }}>Contact</Link>
        </div>
      </div>
    </footer>
  );
}

export function CandidateCard({ candidate, onEdit, onDelete, isLoading, readOnly = false }) {
  return (
    <div className="candidate-card" style={{ display: 'flex', gap: 12, alignItems: 'center', padding: 12, borderRadius: 8, border: '1px solid var(--muted)', background: 'var(--card-bg)', opacity: isLoading ? 0.6 : 1, pointerEvents: isLoading ? 'none' : 'auto' }}>
      {candidate.photo ? (
        <img src={candidate.photo.startsWith('http') || candidate.photo.startsWith('blob:') ? candidate.photo : `${API_HOST}${candidate.photo}`} alt="" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8 }} />
      ) : (
        <div style={{ width: 64, height: 64, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'rgba(0,0,0,0.05)' }}>📷</div>
      )}
      <div style={{ flex: 1 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontWeight: 700 }}>{candidate.number ? `N° ${candidate.number} — ` : ''}{candidate.name}</div>
            {candidate.position && <div style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>{candidate.position}</div>}
          </div>
          {!readOnly && <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-secondary" onClick={() => onEdit(candidate)} aria-label={`Modifier ${candidate.name}`} style={{ padding: '6px 8px', minWidth: 44 }} disabled={isLoading}>✏️</button>
            <button className="btn-danger" onClick={() => onDelete(candidate)} aria-label={`Supprimer ${candidate.name}`} style={{ padding: '6px 8px', minWidth: 44 }} disabled={isLoading}>🗑️</button>
          </div>}
        </div>
        {candidate.bio && <div style={{ marginTop: 8, color: 'var(--muted)', fontSize: '0.9rem' }}>{candidate.bio}</div>}
      </div>
    </div>
  );
}

export function CandidateForm({ initial = {}, onSubmit, onCancel, submitText = 'Enregistrer', isLoading = false }) {
  const [form, setForm] = React.useState({ name: initial.name || '', position: initial.position || '', bio: initial.bio || '', photo: null });
  const [preview, setPreview] = React.useState(initial.photo || null);
  const fileInputRef = React.useRef(null);
  const previewUrlRef = React.useRef(null);

  React.useEffect(() => {
    setForm({ name: initial.name || '', position: initial.position || '', bio: initial.bio || '', photo: null });
    setPreview(initial.photo || null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [initial]);

  // Nettoyer les blob URLs pour éviter les fuites mémoire
  React.useEffect(() => {
    return () => {
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const handleFile = (e) => {
    const file = e.target.files?.[0] || null;
    if (!file) return;

    // Vérifier la taille du fichier (5 MB max)
    const MAX_SIZE = 5 * 1024 * 1024; // 5 MB
    if (file.size > MAX_SIZE) {
      alert(`❌ La photo est trop volumineuse (${(file.size / 1024 / 1024).toFixed(1)} MB).\nTaille maximale : 5 MB`);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      return;
    }

    // Vérifier le type MIME
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      alert('❌ Format non supporté.\nFormats acceptés : JPEG, PNG, WebP, GIF');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      return;
    }

    setForm((s) => ({ ...s, photo: file }));
    if (file) {
      // Révoquer l'ancienne URL blob si elle existe
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      const newPreviewUrl = URL.createObjectURL(file);
      previewUrlRef.current = newPreviewUrl;
      setPreview(newPreviewUrl);
    }
  };

  const resetForm = () => {
    setForm({ name: '', position: '', bio: '', photo: null });
    setPreview(null);
    // Réinitialiser le champ file directement
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    // Révoquer l'URL blob
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (isLoading) return; // Ne pas soumettre si déjà en cours
        // Prend en charge les handlers asynchrones : attend la complétion puis réinitialise le formulaire
        const r = onSubmit(form);
        if (r && typeof r.then === 'function') {
          r.then(() => {
            resetForm();
          }).catch(() => {
            // Ignorer, le parent affiche les erreurs
          });
        } else {
          // Handler synchrone : réinitialiser immédiatement
          resetForm();
        }
      }}
      className="candidate-form"
    >
      <div className="candidate-form__row">
        <label className="candidate-form__field">
          <span>Nom complet *</span>
          <input placeholder="Nom du candidat" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required disabled={isLoading} />
        </label>
        <label className="candidate-form__field">
          <span>Poste</span>
          <input placeholder="Ex. : Président" value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} disabled={isLoading} />
        </label>
      </div>
      <label className="candidate-form__field">
        <span>Brève description</span>
        <textarea placeholder="Quelques mots sur le candidat…" rows={3} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} disabled={isLoading} />
      </label>
      <label className="candidate-form__field">
        <span>Photo</span>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/jpg,image/png,image/webp,image/gif"
          onChange={handleFile}
          disabled={isLoading}
          title="JPEG, PNG, WebP, GIF · 5 Mo max"
        />
      </label>
      <div className="candidate-form__foot">
        {preview ? (
          <img className="candidate-form__preview" src={preview.startsWith('http') || preview.startsWith('blob:') ? preview : `${API_HOST}${preview}`} alt="aperçu" />
        ) : <span className="candidate-form__hint">JPEG, PNG, WebP, GIF · 5 Mo max</span>}
        <div className="candidate-form__actions">
          <LoadingButton type="submit" className="btn-primary btn-small" loading={isLoading} loadingText="En cours…">{submitText}</LoadingButton>
          <button type="button" className="btn-secondary btn-small" onClick={onCancel} disabled={isLoading}>Annuler</button>
        </div>
      </div>
    </form>
  );
}

export function Modal({ title, children, onClose, open = false, initialFocusRef = null }) {
  const overlayRef = React.useRef(null);
  const containerRef = React.useRef(null);
  // `onClose` est souvent une fonction recréée à chaque rendu : on la garde dans une ref pour que la
  // configuration de la modale (focus, clavier) ne se refasse PAS à chaque frappe dans un champ.
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  const FOCUSABLE = 'button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';

  React.useEffect(() => {
    if (!open) return undefined;

    // Désactiver le scroll de la page pendant que la modale est ouverte
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const previouslyFocused = document.activeElement;

    // Focus initial : élément demandé, sinon premier champ de saisie, sinon premier bouton
    const focusTarget = initialFocusRef?.current
      || containerRef.current?.querySelector('input, textarea, select')
      || containerRef.current?.querySelector(FOCUSABLE);
    if (focusTarget) focusTarget.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') onCloseRef.current?.();
      // Piège le focus dans la modale
      if (e.key === 'Tab' && containerRef.current) {
        const focusable = containerRef.current.querySelectorAll(FOCUSABLE);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = originalOverflow;
      // rend le focus à l'élément qui a ouvert la modale
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') previouslyFocused.focus();
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  return (
    <div className="modal-root" ref={overlayRef} aria-hidden={!open}>
      <div className="modal-overlay" onClick={onClose} />
      <div className="modal-window" role="dialog" aria-modal="true" aria-label={title} ref={containerRef}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <button onClick={onClose} className="btn-secondary" aria-label="Fermer la fenêtre">✕</button>
        </div>
        <div>{children}</div>
      </div>
    </div>
  );
}

export function Pagination({ total = 0, page = 1, pageSize = 10, onPage, disabled = false }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const items = [];
  for (let i = 1; i <= pages; i++) items.push(i);
  return (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 12 }}>
      <button className="btn-secondary" disabled={page === 1 || disabled} onClick={() => onPage(page - 1)}>◀</button>
      {items.map((p) => (
        <button key={p} className={`btn-small ${p === page ? 'btn-primary' : ''}`} onClick={() => onPage(p)} style={{ minWidth: 38 }} disabled={disabled}>{p}</button>
      ))}
      <button className="btn-secondary" disabled={page === pages || disabled} onClick={() => onPage(page + 1)}>▶</button>
    </div>
  );
}
