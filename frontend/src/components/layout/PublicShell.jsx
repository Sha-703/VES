import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import logo from '../../assets/logo-white.svg';

/** Coquille légère aux couleurs du nouveau design pour les pages publiques / électeurs. */
export default function PublicShell({ children }) {
  const [dark, setDark] = useState(() => localStorage.getItem('ves_admin_dark') === '1');
  const { pathname } = useLocation();
  const isKiosk = pathname === '/station' || pathname === '/bureau';

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('ves_admin_dark', dark ? '1' : '0');
  }, [dark]);

  return (
    <div className="public-shell">
      <header className="public-topbar">
        <Link to="/" className="public-topbar__brand">
          <img src={logo} alt="VES" />
          <strong>VES — Vote Électronique Sûr</strong>
        </Link>
        <div className="public-topbar__actions">
          <button type="button" className="ves-theme-toggle" onClick={() => setDark((v) => !v)} aria-label={dark ? 'Activer le mode clair' : 'Activer le mode sombre'} aria-pressed={dark} title={dark ? 'Mode clair' : 'Mode sombre'}>
            {dark ? '☀️' : '🌙'}
          </button>
          {!isKiosk && <Link to="/contact" className="public-topbar__contact">Contact</Link>}
        </div>
      </header>
      <main className="public-main">{children}</main>
      {!isKiosk && (
        <footer className="public-footer">
          <span>© {new Date().getFullYear()} · VES — Vote Électronique Sûr</span>
          <Link to="/contact">Besoin d'aide ? Contact</Link>
        </footer>
      )}
    </div>
  );
}
