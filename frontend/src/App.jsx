import React, { Suspense, lazy } from 'react'
import { GoogleOAuthProvider } from '@react-oauth/google';
import { HashRouter as Router, Routes, Route, useLocation } from 'react-router-dom'
import logo from './assets/logo-white.svg'

// Pages d'entrée : chargées tout de suite (accueil et connexions)
import Home from './pages/Home'
import InstitutionLogin from './pages/InstitutionLogin'
import VoterLogin from './pages/VoterLogin'
import ServerStatusBanner from './components/ServerStatusBanner'
import AdminShell from './components/layout/AdminShell'
import PublicShell from './components/layout/PublicShell'

// Autres pages : chargées à la demande (le premier affichage télécharge beaucoup moins de code,
// ce qui compte sur les connexions lentes). La page des résultats embarque aussi Chart.js.
const InstitutionRegister = lazy(() => import('./pages/InstitutionRegister'))
const InstitutionDashboard = lazy(() => import('./pages/InstitutionDashboard'))
const Contact = lazy(() => import('./pages/Contact'))
const ManageElection = lazy(() => import('./pages/ManageElection'))
const AllCandidates = lazy(() => import('./pages/AllCandidates'))
const AllResults = lazy(() => import('./pages/AllResults'))
const AllVoters = lazy(() => import('./pages/AllVoters'))
const AllJournals = lazy(() => import('./pages/AllJournals'))
const ManageCandidates = lazy(() => import('./pages/ManageCandidates'))
const ManageVoters = lazy(() => import('./pages/ManageVoters'))
const ElectionResults = lazy(() => import('./pages/ElectionResults'))
const ElectionAuditPage = lazy(() => import('./pages/ElectionAuditPage'))
const ImportHistory = lazy(() => import('./pages/ImportHistory'))
const CreateElection = lazy(() => import('./pages/CreateElection'))
const InstitutionSettings = lazy(() => import('./pages/InstitutionSettings'))
const VoterElections = lazy(() => import('./pages/VoterElections'))
const VoteElection = lazy(() => import('./pages/VoteElection'))
const VoterReceipt = lazy(() => import('./pages/VoterReceipt'))
const VerifyReceipt = lazy(() => import('./pages/VerifyReceipt'))
const StationPage = lazy(() => import('./pages/StationPage'))
const BureauPage = lazy(() => import('./pages/BureauPage'))
const PublicElectionPage = lazy(() => import('./pages/PublicVote').then((m) => ({ default: m.PublicElectionPage })))
const PublicRegisterPage = lazy(() => import('./pages/PublicVote').then((m) => ({ default: m.PublicRegisterPage })))
const PublicLoginPage = lazy(() => import('./pages/PublicVote').then((m) => ({ default: m.PublicLoginPage })))
const PublicVerifyEmailPage = lazy(() => import('./pages/PublicVote').then((m) => ({ default: m.PublicVerifyEmailPage })))
const VoterEmailVerify = lazy(() => import('./pages/VoterEmailVerify'))
const VoterGoogleVerify = lazy(() => import('./pages/VoterGoogleVerify'))

// L'identifiant client Google est public (il n'est pas secret). Peut être surchargé via VITE_GOOGLE_CLIENT_ID.
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '979207302038-rcoatkmnfapqvdrc746tnum8q3bvd2d2.apps.googleusercontent.com'

// Écrans de connexion : affichés seuls, sans en-tête ni pied de page,
// et dimensionnés sur la hauteur exacte de la fenêtre (aucun défilement vertical).
const AUTH_PATHS = new Set(['/', '/institution/login', '/institution/register', '/voter/login', '/voter/google-verify'])

function PageLoader() {
  return <div role="status" aria-live="polite" style={{ textAlign: 'center', padding: 40 }}>Chargement…</div>
}

function AppRoutes() {
  return (
    <Routes>
      {/* Accueil */}
      <Route path="/" element={<Home />} />

      {/* Routes Institution */}
      <Route path="/institution/register" element={<InstitutionRegister />} />
      <Route path="/institution/login" element={<InstitutionLogin />} />
      <Route path="/contact" element={<Contact />} />
      {/* Page de vérification supprimée : les utilisateurs peuvent se connecter immédiatement après l'inscription */}
      <Route path="/institution/dashboard" element={<InstitutionDashboard />} />
      <Route path="/institution/imports" element={<ImportHistory />} />
      <Route path="/institution/settings" element={<InstitutionSettings />} />
      <Route path="/institution/election/new" element={<CreateElection />} />
      <Route path="/institution/candidates" element={<AllCandidates />} />
      <Route path="/institution/results" element={<AllResults />} />
      <Route path="/institution/voters" element={<AllVoters />} />
      <Route path="/institution/journal" element={<AllJournals />} />
      <Route path="/institution/election/:electionId" element={<ManageElection />} />
      <Route path="/institution/election/:electionId/candidates" element={<ManageCandidates />} />
      <Route path="/institution/election/:electionId/voters" element={<ManageVoters />} />
      <Route path="/institution/election/:electionId/results" element={<ElectionResults />} />
      <Route path="/institution/election/:electionId/journal" element={<ElectionAuditPage />} />

      {/* Voter Routes */}
      <Route path="/voter/login" element={<VoterLogin />} />
      {/* Le script Google n'est chargé que sur cette page (et plus sur tout le site) */}
      <Route path="/voter/google-verify" element={<GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}><VoterGoogleVerify /></GoogleOAuthProvider>} />
      <Route path="/voter/ballots" element={<VoterElections />} />
      <Route path="/voter/vote_election/:electionId" element={<VoteElection />} />
      <Route path="/voter/verify-email" element={<VoterEmailVerify />} />
      <Route path="/voter/receipt/:electionId" element={<VoterReceipt />} />
      <Route path="/verify" element={<VerifyReceipt />} />
      <Route path="/station" element={<StationPage />} />
      <Route path="/bureau" element={<BureauPage />} />
      <Route path="/e/:slug" element={<PublicElectionPage />} />
      <Route path="/e/:slug/register" element={<PublicRegisterPage />} />
      <Route path="/e/:slug/login" element={<PublicLoginPage />} />
      <Route path="/e/:slug/verify-email" element={<PublicVerifyEmailPage />} />
    </Routes>
  )
}

function AppContent() {
  const location = useLocation()

  // Les pages de connexion fournissent elles-mêmes leur cadre en deux colonnes (AuthLayout).
  if (AUTH_PATHS.has(location.pathname)) {
    return (
      <Suspense fallback={<PageLoader />}>
        <AppRoutes />
      </Suspense>
    )
  }

  // Toutes les pages d'administration partagent la même coquille (sidebar + topbar + mode sombre)
  if (location.pathname.startsWith('/institution/')) {
    return (
      <AdminShell>
        <Suspense fallback={<PageLoader />}>
          <AppRoutes />
        </Suspense>
      </AdminShell>
    )
  }

  return (
    <PublicShell>
      <Suspense fallback={<PageLoader />}>
        <AppRoutes />
      </Suspense>
    </PublicShell>
  )

}

export default function App() {
  return (
    <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AppContent />
    </Router>
  )
}
