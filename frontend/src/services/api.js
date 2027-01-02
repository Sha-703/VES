import axios from 'axios';

// Utilise la variable d'environnement pour l'hôte backend si disponible (Vite).
// Pour le développement local, pointer vers http://127.0.0.1:8000
const API_HOST = import.meta.env.VITE_API_BASE_URL || 'https://ves-mg2a.onrender.com';
const API_BASE = `${API_HOST}/api/`;

// Exporte API_HOST pour que le frontend puisse construire les URLs des médias
export { API_HOST };

// Remarque : `withCredentials` est à false par défaut car l'application utilise l'authentification par token dans l'en-tête `Authorization`. Si vous passez à une authentification par cookie/session, définissez `VITE_API_WITH_CREDENTIALS=true` dans l'environnement et le backend doit activer `CORS_ALLOW_CREDENTIALS`.
const api = axios.create({
  baseURL: API_BASE,
  withCredentials: import.meta.env.VITE_API_WITH_CREDENTIALS === 'true' || false,
  timeout: 30000, // Augmenté à 30s pour les appels lents
});

// ---------------------------------------------------------------------------
// Jetons : /votes/ utilise le token de l'électeur, tout le reste celui de l'institution.
// ---------------------------------------------------------------------------
const isVoterUrl = (url = '') => url.includes('/votes/');
const isStationUrl = (url = '') => url.includes('/station/');
const isBureauUrl = (url = '') => url.includes('/bureau/');
const tokenKeyFor = (url = '') => (isStationUrl(url) ? 'station_token' : isBureauUrl(url) ? 'bureau_token' : isVoterUrl(url) ? 'voter_token' : 'token');

// ---------------------------------------------------------------------------
// Serveur lent (hébergement gratuit Render qui « s'endort ») : après 4 s sans réponse on prévient
// l'utilisateur via un évènement écouté par <ServerStatusBanner />.
// ---------------------------------------------------------------------------
const SLOW_AFTER_MS = 4000;
let slowRequests = 0;
const emit = (name) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(name));
};
const finishTimer = (config) => {
  const meta = config && config.__timing;
  if (!meta) return;
  clearTimeout(meta.timer);
  if (meta.slow) {
    meta.slow = false;
    slowRequests = Math.max(0, slowRequests - 1);
    if (slowRequests === 0) emit('ves:slow-end');
  }
  config.__timing = null;
};

api.interceptors.request.use((config) => {
  const token = localStorage.getItem(tokenKeyFor(config.url));
  // Attache le token uniquement s'il est non vide (évite d'envoyer 'null'/'undefined')
  if (token && token !== 'null' && token !== 'undefined') {
    config.headers.Authorization = `Token ${token}`;
  }
  const meta = { slow: false };
  meta.timer = setTimeout(() => {
    meta.slow = true;
    slowRequests += 1;
    emit('ves:slow');
  }, SLOW_AFTER_MS);
  config.__timing = meta;
  return config;
});

// ---------------------------------------------------------------------------
// Session expirée : on mémorise la raison pour l'afficher sur la page de connexion.
// ---------------------------------------------------------------------------
const SESSION_FLAG = 'ves_session_expired';
export const consumeSessionExpired = (kind) => {
  try {
    const flag = sessionStorage.getItem(SESSION_FLAG);
    if (flag === kind) {
      sessionStorage.removeItem(SESSION_FLAG);
      return true;
    }
  } catch (e) { /* stockage indisponible */ }
  return false;
};
const markSessionExpired = (kind) => {
  try { sessionStorage.setItem(SESSION_FLAG, kind); } catch (e) { /* ignoré */ }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_RETRIES = 2;

api.interceptors.response.use(
  (response) => {
    finishTimer(response.config);
    return response;
  },
  async (error) => {
    const config = error.config;
    finishTimer(config);

    // Relance automatique des LECTURES (GET) uniquement : serveur qui se réveille (502/503/504, timeout, coupure réseau).
    // Jamais les POST (un vote ne doit pas être renvoyé deux fois par le client).
    const isGet = config && (config.method || 'get').toLowerCase() === 'get';
    const transient = !error.response || [502, 503, 504].includes(error.response.status);
    if (isGet && transient && (config.__retries || 0) < MAX_RETRIES) {
      config.__retries = (config.__retries || 0) + 1;
      await sleep(1500 * config.__retries);
      return api(config);
    }

    if (error.response && error.response.status === 401) {
      const requestUrl = config?.url || '';
      // connexions et inscriptions (institution, électeur, lien public d'un vote) : un 401 y signifie « identifiants incorrects », pas « session expirée »
      const isAuthFlow = requestUrl.includes('/login/') || requestUrl.includes('/register/') || requestUrl.includes('/verify_email/');

      if (isBureauUrl(requestUrl)) {
        localStorage.removeItem('bureau_token');
        if (typeof window !== 'undefined') window.location.hash = '#/bureau';
        return Promise.reject(error);
      }

      if (isStationUrl(requestUrl)) {
        // Session du poste expirée : on revient à l'écran de saisie de la clé
        localStorage.removeItem('station_token');
        if (typeof window !== 'undefined') window.location.hash = '#/station';
        return Promise.reject(error);
      }

      if (isVoterUrl(requestUrl)) {
        // Session électeur expirée ou invalide : on nettoie et on renvoie vers la connexion électeur
        localStorage.removeItem('voter_token');
        localStorage.removeItem('voter_id');
        markSessionExpired('voter');
        if (typeof window !== 'undefined') window.location.hash = '#/voter/login';
        return Promise.reject(error);
      }

      if (!isAuthFlow) {
        // Session institution expirée : on nettoie et on renvoie vers la connexion institution
        localStorage.removeItem('token');
        markSessionExpired('institution');
        if (typeof window !== 'undefined' && window.location.hash !== '#/institution/login') {
          window.location.hash = '#/institution/login';
        }
      }
    }
    return Promise.reject(error);
  }
);

// Authentification Institution
export const institutionRegister = (username, email, password, institution_name, institution_description = '') =>
  api.post('/auth/institution/register/', {
    username,
    email,
    password,
    institution_name,
    institution_description,
  });

export const institutionLogin = (institution_name, password) =>
  api.post('/auth/institution/login/', { institution_name, password });

// Authentification Votant
// Ajout du token Google et de l'email pour la vérification OAuth
export const voterLogin = (identifier, institution_id, google_token = null, email = null, access_code = null) => {
  const data = { identifier, institution_id };
  if (google_token) data.google_token = google_token;
  if (email) data.email = email;
  if (access_code) data.access_code = access_code;
  return api.post('/auth/voter/login/', data);
};

// Endpoints Institution
export const getMyInstitution = () =>
  api.get('/institutions/my_institution/');

export const updateMyInstitution = (data) =>
  api.patch('/institutions/my_institution/', data);

// Élections
export const createElection = (title, description, scrutin_type, majority_threshold = null, advance_threshold = null, start = null, end = null, open_immediately = false) => {
  const payload = { title, description, scrutin_type };
  if (majority_threshold !== null && majority_threshold !== undefined) payload.majority_threshold = majority_threshold;
  if (advance_threshold !== null && advance_threshold !== undefined) payload.advance_threshold = advance_threshold;
  if (start !== null && start !== undefined) payload.start = start;
  if (end !== null && end !== undefined) payload.end = end;
  // Permet au client de demander explicitement l'ouverture de l'élection à la création (booléen)
  if (open_immediately) payload.open_immediately = true;
  return api.post('/elections/', payload);
};

export const getElections = (institutionId = null) =>
  api.get('/elections/', { params: institutionId ? { institution: institutionId } : {} });

export const getElection = (id) => {
  const institutionId = localStorage.getItem('institution_id');
  const params = institutionId ? { institution: institutionId } : {};
  return api.get(`/elections/${id}/`, { params });
};

export const getElectionResults = (id, round = null) =>
  api.get(`/elections/${id}/results/`, { params: round ? { round } : {} });

export const getElectionTimeline = (id, { unit = 'minute', start = null, end = null, round = null } = {}) => {
  const params = {};
  if (round) params.round = round;
  if (unit) params.unit = unit;
  if (start) params.start = start;
  if (end) params.end = end;
  return api.get(`/elections/${id}/timeline/`, { params });
};

// Ouvre le second tour DANS LA MÊME élection : { start?, end, qualified_candidate_ids, force?, reason? }
export const advanceToRound2 = (electionId, data = {}) => api.post(`/elections/${electionId}/advance_to_round2/`, data);

export const finalizeWinner = (electionId, candidateId) =>
  api.post(`/elections/${electionId}/finalize_winner/`, { candidate_id: candidateId });

export const openElection = (electionId, data = {}) => api.post(`/elections/${electionId}/open_election/`, data);
export const closeElection = (electionId, data = {}) => api.post(`/elections/${electionId}/close_election/`, data);

export const deleteElection = (id) => api.delete(`/elections/${id}/`);
export const updateElection = (id, data) => api.patch(`/elections/${id}/`, data);

// Helpers pour les bulletins (compatibilité héritée) : redirige les opérations de bulletin vers les endpoints d'élection
// L'application utilise désormais les élections comme unité de vote. Ces wrappers permettent à l'ancien code frontend de fonctionner en déléguant vers les endpoints d'élection.
export const createBallot = (election, title, description, start, end) => {
  // Hérité : création d'un bulletin pour une élection -> met à jour la fenêtre/round de l'élection
  // On appelle advance_to_round2 quand c'est approprié, sinon on patch l'élection.
  if (!election) return Promise.reject(new Error('election id required'));
  return api.post(`/elections/${election}/advance_to_round2/`, { start, end, title, open_immediately: false });
};

export const getBallots = (institutionId = null) =>
  // Redirige vers la liste des élections pour l'institution
  api.get('/elections/', { params: institutionId ? { institution: institutionId } : {} });

export const getBallot = (id, voterId = null) =>
  // Considère l'id du bulletin comme l'id de l'élection dans le modèle migré
  api.get(`/elections/${id}/`, { params: voterId ? { voter_id: voterId } : {} });

export const openBallot = (id) =>
  // Ouvre l'élection
  api.post(`/elections/${id}/open_election/`);

export const closeBallot = (id) =>
  // Ferme l'élection
  api.post(`/elections/${id}/close_election/`);

export const getBallotResults = (id) =>
  // Redirige vers les résultats de l'élection
  api.get(`/elections/${id}/results/`);

export const updateBallot = (id, data) =>
  // Redirige vers la mise à jour de l'élection
  api.patch(`/elections/${id}/`, data);

export const deleteBallot = (id) =>
  // Redirige vers la suppression de l'élection
  api.delete(`/elections/${id}/`);

// Candidats
export const addCandidate = (election, name, bio, position, photo = null) => {
  const form = new FormData();
  form.append('election', election);
  form.append('name', name);
  form.append('bio', bio || '');
  form.append('position', position || '');
  if (photo) form.append('photo', photo);
  return api.post('/candidates/', form, { headers: { 'Content-Type': 'multipart/form-data' } });
};

export const getCandidates = () =>
  api.get('/candidates/');

export const updateCandidate = (id, { election, name, bio, position, photo } = {}) => {
  // Envoie multipart/form-data s'il y a un fichier, sinon envoie un patch JSON
  const form = new FormData();
  if (election !== undefined) form.append('election', election);
  if (name !== undefined) form.append('name', name);
  if (bio !== undefined) form.append('bio', bio || '');
  if (position !== undefined) form.append('position', position || '');
  if (photo) form.append('photo', photo);
  // Patch avec form fonctionne pour les mises à jour multipart
  return api.patch(`/candidates/${id}/`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
};

export const deleteCandidate = (id) => api.delete(`/candidates/${id}/`);

// Électeurs
export const addVoter = (identifier, name, eligible = true) =>
  api.post('/voters/', { identifier, name, eligible });

export const getVoters = (electionId = null) =>
  api.get('/voters/', { params: electionId ? { election: electionId } : {} });

export const createVoter = (data) => api.post('/voters/', data);

export const updateVoter = (id, data) =>
  api.patch(`/voters/${id}/`, data);

export const deleteVoter = (id) =>
  api.delete(`/voters/${id}/`);

// Importation des électeurs (CSV / XLSX) pour une institution
export const importVoters = (institutionId, file, electionId = null) => {
  const form = new FormData();
  form.append('file', file);
  if (electionId !== null && electionId !== undefined && electionId !== '') {
    form.append('election', electionId);
  }
  // Laisse axios définir automatiquement le Content-Type (incluant le boundary).
  return api.post(`/institutions/${institutionId}/import_voters/`, form);
};

export const importVotersPreview = (institutionId, file, electionId = null) => {
  const form = new FormData();
  form.append('file', file);
  if (electionId !== null && electionId !== undefined && electionId !== '') {
    form.append('election', electionId);
  }
  // Passe le paramètre preview pour que le backend analyse sans persister
  return api.post(`/institutions/${institutionId}/import_voters/?preview=true`, form);
};

// Obtenir un résumé simple des électeurs pour l'institution authentifiée
export const getVoterSummary = () => api.get('/institutions/voters_summary/');

// Gestion des fichiers d'import
// REMARQUE : Django APPEND_SLASH est activé ; utilisez le slash final pour les endpoints POST qui l'attendent.
export const getImportFiles = (institutionId) => api.get(`/institutions/${institutionId}/imports/`);
export const deleteImportFile = (institutionId, fileId) => api.post(`/institutions/${institutionId}/imports/delete/`, { file_id: fileId });
export const forceDeleteImportFile = (institutionId, fileId) => api.post(`/institutions/${institutionId}/imports/force_delete/`, { file_id: fileId });

// Votes
// L'électeur est identifié par son token (en-tête Authorization), jamais par un paramètre :
// `voter_id` est conservé dans la signature pour compatibilité mais n'est plus envoyé.
export const castVote = (ballot_id, candidate_id, voter_id, election_id = null) => {
  const payload = { ballot_id, candidate_id };
  // Inclure election_id si fourni (supporte le vote au niveau de l'élection)
  if (election_id !== null && election_id !== undefined) payload.election_id = election_id;
  return api.post('/votes/cast_vote/', payload);
};

// Vérifie si un électeur a déjà voté dans une élection
export const checkHasVoted = (voter_id, election_id) =>
  api.get('/votes/has_voted/', { params: { election_id } });

// ---------------------------------------------------------------------------
// Attestation de vote (électeur)
// ---------------------------------------------------------------------------
export const getVoteReceipt = (election_id) => api.get('/votes/receipt/', { params: { election_id } });
export const verifyReceipt = (ref) => api.get('/receipts/verify/', { params: { ref } });

// ---------------------------------------------------------------------------
// Codes d'accès des électeurs (institution)
// ---------------------------------------------------------------------------
export const getCodesStatus = () => api.get('/voters/codes_status/');
export const generateAccessCodes = (regenerate = false) => api.post('/voters/generate_codes/', { regenerate }, { responseType: 'blob' });
export const setCodePolicy = (require_code) => api.post('/voters/set_code_policy/', { require_code });

// ---------------------------------------------------------------------------
// Procès-verbal, journal d'audit, intégrité, rappels (institution)
// ---------------------------------------------------------------------------
export const downloadProcesVerbal = (id) => api.get(`/elections/${id}/proces_verbal/`, { responseType: 'blob' });
export const getElectionAudit = (id) => api.get(`/elections/${id}/audit/`);
export const downloadElectionAuditCsv = (id) => api.get(`/elections/${id}/audit/`, { params: { export: 'csv' }, responseType: 'blob' });
export const getElectionIntegrity = (id) => api.get(`/elections/${id}/integrity/`);
export const getReminderStatus = (id) => api.get(`/elections/${id}/reminder_status/`);
export const sendReminders = (id) => api.post(`/elections/${id}/send_reminders/`);

// Enregistre un Blob reçu de l'API comme fichier téléchargé
export const saveBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Message d'erreur lisible, y compris quand la réponse d'erreur est un Blob (téléchargements)
export const errorDetail = async (err, fallback = 'Une erreur est survenue.') => {
  const data = err?.response?.data;
  try {
    if (data instanceof Blob) {
      const text = await data.text();
      return JSON.parse(text).detail || fallback;
    }
  } catch (e) { /* réponse non JSON */ }
  if (!err?.response) return 'Impossible de joindre le serveur. Vérifiez votre connexion.';
  if (data && typeof data === 'object') {
    if (data.detail) return data.detail;
    const first = Object.values(data)[0];
    if (first) return Array.isArray(first) ? first[0] : String(first);
  }
  return fallback;
};

// ---------------------------------------------------------------------------
// Poste de vote assisté
export const stationLogin = (key) => api.post('/station/login/', { key });
export const stationMe = () => api.get('/station/me/');
export const stationSearch = (q) => api.get('/station/voters/', { params: { q } });
export const stationCheckin = (voter_id, assisted = false) => api.post('/station/checkin/', { voter_id, assisted });
export const stationCancel = (checkin_id) => api.post('/station/cancel/', { checkin_id });
export const stationCast = (checkin_id, candidate_id) => api.post('/station/cast/', { checkin_id, candidate_id });
export const stationBundle = () => api.get('/station/bundle/');
export const stationSync = (data) => api.post('/station/sync/', data);

// Bureau de vote papier : saisie des résultats (opérateur)
export const bureauLogin = (key) => api.post('/bureau/login/', { key });
export const bureauMe = () => api.get('/bureau/me/');
export const bureauSubmit = (form) => api.post('/bureau/entry/', form);

// Suivi des bureaux papier (organisateur)
export const getPaperBureaus = (id, round = null) => api.get(`/elections/${id}/paper_bureaus/`, { params: round ? { round } : {} });
export const createPaperBureau = (id, name) => api.post(`/elections/${id}/paper_bureaus/`, { name });
export const updatePaperBureau = (id, data) => api.post(`/elections/${id}/paper_bureaus_update/`, data);
export const resolvePaperBureau = (id, data) => api.post(`/elections/${id}/paper_resolve/`, data);
export const getPaperProof = (id, entry) => api.get(`/elections/${id}/paper_proof/`, { params: { entry }, responseType: 'blob' });

// Gestion des postes (organisateur)
export const getStations = (id) => api.get(`/elections/${id}/stations/`);
export const createStation = (id, name) => api.post(`/elections/${id}/stations/`, { name });
export const updateStation = (id, data) => api.post(`/elections/${id}/stations_update/`, data);
export const downloadEmargement = (id, params) => api.get(`/elections/${id}/emargement_pdf/`, { params, responseType: 'blob' });

// Lien public d'un vote : informations, inscription, connexion
// ---------------------------------------------------------------------------
export const getPublicElection = (slug) => api.get(`/e/${slug}/`);
export const publicRegister = (slug, fields, device_id = null) => api.post(`/e/${slug}/register/`, { fields, device_id });
export const publicVerifyRegistration = (slug, token) => api.get(`/e/${slug}/verify-email/`, { params: { token } });
export const publicLogin = (slug, fields, access_code = null) => api.post(`/e/${slug}/login/`, { fields, access_code });

// Réglages d'inscription et validation des inscrits (organisateur)
export const getRegistrationConfig = (id) => api.get(`/elections/${id}/registration/`);
export const saveRegistrationConfig = (id, data) => api.post(`/elections/${id}/registration/`, data);
export const getRegistrations = (id, params = {}) => api.get(`/elections/${id}/registrations/`, { params });
export const decideRegistrations = (id, ids, decision) => api.post(`/elections/${id}/registrations_decide/`, { ids, decision });
export const downloadRegistrationsCsv = (id) => api.get(`/elections/${id}/registrations_export/`, { responseType: 'blob' });

export default api;
export { API_BASE };
