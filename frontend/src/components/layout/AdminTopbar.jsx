import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

export default function AdminTopbar({ greeting, subtitle, search, onSearch, showSearch = true, onNewElection, onMenu, dark, onToggleDark, searchRef, institution, onLogout }) {
  const today = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef?.current?.focus();
      } else if (e.key === 'Escape') setProfileOpen(false);
    };
    const onClick = (e) => {
      if (profileRef.current && !profileRef.current.contains(e.target)) setProfileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onClick); };
  }, [searchRef]);

  return (
    <header className="admin-topbar">
      <div className="admin-topbar__left">
        <button type="button" className="admin-topbar__menu" onClick={onMenu} aria-label="Ouvrir le menu">☰</button>
        <div>
          <h1>{greeting} 👋</h1>
          <p>{subtitle} — {today}</p>
        </div>
      </div>
      <div className="admin-topbar__actions">
        {showSearch && (
          <div className="admin-topbar__search">
            <span aria-hidden="true">⌕</span>
            <input ref={searchRef} aria-label="Rechercher une élection" placeholder="Rechercher une élection, un électeur..." value={search} onChange={(e) => onSearch(e.target.value)} />
            <kbd>⌘K</kbd>
          </div>
        )}
        <button type="button" className="admin-topbar__theme" onClick={onToggleDark} aria-label={dark ? 'Activer le mode clair' : 'Activer le mode sombre'} title={dark ? 'Mode clair' : 'Mode sombre'}>
          {dark ? '☀️' : '🌙'}
        </button>
        <button type="button" className="admin-topbar__new" onClick={onNewElection}>+ Nouvelle élection</button>
        <div className="admin-profile" ref={profileRef}>
          <button type="button" className="admin-topbar__avatar" onClick={() => setProfileOpen((v) => !v)} aria-label="Profil" aria-expanded={profileOpen} title="Profil">
            👤
          </button>
          {profileOpen && (
            <div className="admin-profile__menu">
              <div className="admin-profile__identity">
                <div className="admin-profile__avatar">{(institution?.name || 'V').charAt(0)}</div>
                <div>
                  <strong>{institution?.name || 'Institution'}</strong>
                  <span>Organisateur</span>
                </div>
              </div>
              <button type="button" className="admin-profile__contact" onClick={() => { setProfileOpen(false); navigate('/contact'); }}>
                ✉️ Contact
              </button>
              <button type="button" className="admin-profile__logout" onClick={() => { setProfileOpen(false); onLogout(); }}>
                ⏻ Déconnexion
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
