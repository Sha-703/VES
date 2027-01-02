import React from 'react';
import { Link } from 'react-router-dom';
import logo from '../../assets/logo-white.svg';

/** Coquille légère aux couleurs du nouveau design pour les pages publiques / électeurs. */
export default function PublicShell({ children }) {
  return (
    <div className="public-shell">
      <header className="public-topbar">
        <Link to="/" className="public-topbar__brand">
          <img src={logo} alt="VES" />
          <strong>VES — Vote Électronique Sûr</strong>
        </Link>
        <Link to="/contact" className="public-topbar__contact">Contact</Link>
      </header>
      <main className="public-main">{children}</main>
      <footer className="public-footer">
        <span>© {new Date().getFullYear()} · VES — Vote Électronique Sûr</span>
        <Link to="/contact">Besoin d'aide ? Contact</Link>
      </footer>
    </div>
  );
}
