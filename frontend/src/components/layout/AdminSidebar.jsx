import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import logo from '../../assets/logo-white.svg';

const ITEMS = [
  { key: 'dashboard', label: 'Tableau de bord', icon: '▦', path: '/institution/dashboard' },
  { key: 'elections', label: 'Gérer les élections', icon: '🗳️', anchor: 'admin-elections-table', badge: true },
  { key: 'candidates', label: 'Candidats', icon: '🧾', path: '/institution/candidates' },
  { key: 'results', label: 'Résultats', icon: '📊', path: '/institution/results' },
  { key: 'journal', label: 'Journal & PV', icon: '📜', path: '/institution/journal' },
  { key: 'voterlist', label: 'Liste des électeurs', icon: '👥', path: '/institution/voters' },
  { key: 'imports', label: 'Imports', icon: '📥', path: '/institution/imports' },
  { key: 'settings', label: 'Paramètres', icon: '⚙️', path: '/institution/settings' },
];

export default function AdminSidebar({ institution, elections, open, onClose }) {
  const navigate = useNavigate();
  const location = useLocation();
  const firstId = elections[0]?.id;

  const go = (item) => {
    onClose?.();
    if (item.anchor) {
      // Le dashboard est chargé à la demande : on laisse un marqueur qu'il consomme
      // dès qu'il est monté, pour scroller directement à la carte sans appui supplémentaire.
      sessionStorage.setItem('ves_scroll_target', item.anchor);
      if (location.pathname !== '/institution/dashboard') {
        navigate('/institution/dashboard');
      } else {
        window.dispatchEvent(new CustomEvent('ves-scroll-target'));
      }
      return;
    }
    if (item.dynamic && firstId) {
      navigate(`/institution/election/${firstId}/${item.dynamic}`);
      return;
    }
    if (item.dynamic && !firstId) { navigate('/institution/election/new'); return; }
    if (item.path) navigate(item.path);
  };

  const path = location.pathname;
  const active = path === '/institution/dashboard' ? 'dashboard'
    : path.includes('/election/new') ? 'new'
      : path.includes('/candidates') ? 'candidates'
        : path.includes('/results') ? 'results'
          : path.includes('/journal') ? 'journal'
            : path.includes('/imports') ? 'imports'
      : path.includes('/voters') ? 'voterlist'
              : path.includes('/settings') ? 'settings'
                : path.includes('/election/') ? 'elections' : '';

  return (
    <>
      {open && <div className="admin-sidebar__backdrop" onClick={onClose} />}
      <aside className={`admin-sidebar${open ? ' admin-sidebar--open' : ''}`}>
        <div className="admin-sidebar__brand">
          <img src={logo} alt="VES" />
          <div>
            <strong>VES</strong>
            <span>Vote Électronique Sûr</span>
          </div>
        </div>

        <nav className="admin-sidebar__nav">
          {ITEMS.map((item) => (
            <button key={item.key} type="button" className={`admin-sidebar__item${active === item.key ? ' is-active' : ''}`} onClick={() => go(item)}>
              <span className="admin-sidebar__icon" aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
              {item.badge && elections.length > 0 && <em>{elections.length}</em>}
            </button>
          ))}
        </nav>

      </aside>
    </>
  );
}
