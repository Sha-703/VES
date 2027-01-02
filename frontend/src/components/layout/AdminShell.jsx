import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getElections, getMyInstitution } from '../../services/api';
import AdminSidebar from './AdminSidebar';
import AdminTopbar from './AdminTopbar';

const AdminContext = createContext({ search: '', setSearch: () => {} });
export const useAdminSearch = () => useContext(AdminContext);

const PAGE_TITLES = {
  '/institution/dashboard': ['Tableau de bord', "Voici l'état d'avancement de vos élections"],
  '/institution/candidates': ['Candidats', 'Liste des candidats par élection'],
  '/institution/results': ['Résultats', 'Participation et dépouillement par élection'],
  '/institution/voters': ['Liste des électeurs', 'Électeurs par élection'],
  '/institution/journal': ['Journal & PV', 'Traçabilité et procès-verbaux par élection'],
  '/institution/election/new': ['Nouvelle élection', 'Créer un scrutin pour votre institution'],
  '/institution/imports': ['Historique des imports', 'Fichiers d’électeurs importés'],
  '/institution/settings': ['Paramètres', 'Liens de vote, sécurité et valeurs par défaut'],
  '/contact': ['Contact', 'Coordonnées et assistance'],
};

function pageMeta(pathname) {
  if (PAGE_TITLES[pathname]) return PAGE_TITLES[pathname];
  if (pathname.includes('/voters')) return ['Liste des électeurs', 'Électeurs de l’élection'];
  if (pathname.includes('/candidates')) return ['Candidats', 'Gestion des candidats de l’élection'];
  if (pathname.includes('/results')) return ['Résultats', 'Participation et dépouillement'];
  if (pathname.includes('/journal')) return ['Journal d’audit', 'Traçabilité et procès-verbal'];
  return ['Gestion de l’élection', 'Espace institution'];
}

/** Coquille commune à toutes les pages d'administration (/institution/*). */
export default function AdminShell({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [institution, setInstitution] = useState(null);
  const [elections, setElections] = useState([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('ves_admin_dark') === '1');
  const [search, setSearch] = useState('');
  const searchRef = useRef(null);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('ves_admin_dark', dark ? '1' : '0');
    return () => { delete document.documentElement.dataset.theme; };
  }, [dark]);

  useEffect(() => {
    if (!localStorage.getItem('token')) return;
    getMyInstitution().then((r) => setInstitution(r.data)).catch(() => {});
    getElections().then((r) => setElections(r.data || [])).catch(() => {});
  }, [location.pathname]);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('institution_id');
    navigate('/');
  };

  const onDashboard = location.pathname === '/institution/dashboard';
  const [title, subtitle] = pageMeta(location.pathname);

  return (
    <AdminContext.Provider value={{ search, setSearch }}>
      <div className="admin-shell">
        <AdminSidebar institution={institution} elections={elections} open={menuOpen} onClose={() => setMenuOpen(false)} />
        <div className="admin-shell__main">
          <AdminTopbar
            greeting={onDashboard ? `Bonjour, ${institution?.name || ''}` : title}
            subtitle={subtitle}
            search={search}
            onSearch={setSearch}
            showSearch={onDashboard}
            onNewElection={() => navigate('/institution/election/new')}
            onMenu={() => setMenuOpen(true)}
            dark={dark}
            onToggleDark={() => setDark((v) => !v)}
            searchRef={searchRef}
            institution={institution}
            onLogout={handleLogout}
          />
          <main className="admin-content">{children}</main>
        </div>
      </div>
    </AdminContext.Provider>
  );
}
