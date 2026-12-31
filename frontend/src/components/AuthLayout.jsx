import React from 'react';
import logo from '../assets/logo-white.svg';

/**
 * Cadre commun des écrans d'authentification :
 *  - à gauche, le titre sur un fond bleu pleine hauteur ;
 *  - à droite, le formulaire ou la carte d'entrée.
 * Le contenu est dimensionné sur la fenêtre : aucun défilement vertical.
 */
export default function AuthLayout({ children }) {
  return (
    <div className="auth-screen">
      <aside className="auth-aside">
        <div className="auth-brand">
          <img src={logo} alt="VES" className="auth-brand-logo" />
          <h1>VES — Vote Électronique Sûr</h1>
          <p>Plateforme moderne pour organiser et gérer des élections en ligne</p>
        </div>
      </aside>
      <main className="auth-panel">{children}</main>
    </div>
  );
}
