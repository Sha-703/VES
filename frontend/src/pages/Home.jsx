import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import AuthLayout from '../components/AuthLayout';

export default function Home() {
  const navigate = useNavigate();
  // L'espace institution est masqué par défaut :
  //  - ordinateur : Ctrl + Espace l'affiche ou le masque, Échap le masque ;
  //  - téléphone / tablette : 5 appuis rapides (en 2 s) sur le titre « VES ».
  const [showInstitution, setShowInstitution] = useState(false);
  const tapsRef = useRef([]);

  const onTitleTap = () => {
    const now = Date.now();
    tapsRef.current = [...tapsRef.current.filter((t) => now - t < 2000), now];
    if (tapsRef.current.length >= 5) {
      tapsRef.current = [];
      setShowInstitution((v) => !v);
    }
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.ctrlKey && !e.altKey && !e.metaKey && (e.code === 'Space' || e.key === ' ')) {
        e.preventDefault();
        setShowInstitution((v) => !v);
      } else if (e.key === 'Escape') {
        setShowInstitution(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <AuthLayout onTitleTap={onTitleTap}>
      {showInstitution ? (
        <div className="card auth-card" role="region" aria-label="Espace institution">
          <h2>Pour les Institutions</h2>
          <p>Créez vos élections, gérez les candidats et suivez les résultats en temps réel</p>
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button onClick={() => navigate('/institution/login')} className="btn-primary">
              Se connecter
            </button>
            <button onClick={() => navigate('/institution/register')} className="btn-secondary">
              S'inscrire
            </button>
          </div>
        </div>
      ) : (
        <div className="card auth-card">
          <h2>Pour les Électeurs</h2>
          <p>Votez facilement et en toute sécurité pour vos scrutins</p>
          <div>
            <button onClick={() => navigate('/voter/login')} className="btn-primary">
              Voter maintenant
            </button>
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
