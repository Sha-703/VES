import React from 'react';
import { useNavigate } from 'react-router-dom';

export default function Contact() {
  const navigate = useNavigate();

  return (
    <div className="manage-rows">
      <section className="admin-card manage-card">
        <div className="manage-card-head">
          <h2 className="manage-card-title">Contact</h2>
          <button type="button" className="btn-secondary btn-small" onClick={() => navigate(-1)}>← Retour</button>
        </div>
        <p className="manage-card-desc">Bonjour, je suis <strong>KIBAMBE LONGO Charia</strong>.</p>
        <p className="manage-card-desc">Étudiant en Master de l'enseignement de l'informatique à l'<strong>ISP Mbanza</strong>.</p>
        <div className="contact-grid">
          <div className="results-kpi"><span>Email</span><a href="mailto:shrlongo@gmail.com">shrlongo@gmail.com</a></div>
          <div className="results-kpi">
            <span>WhatsApp</span>
            <a href="https://wa.me/243895499412" target="_blank" rel="noopener noreferrer">💬 +243 895 499 412</a>
          </div>
        </div>
        <p className="manage-card-desc">Si vous souhaitez plus d'informations, vous pouvez revenir en arrière ou retourner au tableau de bord.</p>
        <button type="button" className="btn-primary btn-small" style={{ alignSelf: 'flex-start' }} onClick={() => navigate('/institution/dashboard')}>Aller au tableau de bord</button>
      </section>
    </div>
  );
}
