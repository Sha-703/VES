/**
 * Mode hors ligne du poste de vote.
 *
 * - Les données (liste électorale, candidats, clé publique) sont téléchargées une fois, avant la coupure.
 * - Les POINTAGES et les BULLETINS sont rangés dans deux files totalement séparées, sans aucun lien entre eux.
 * - Chaque bulletin est CHIFFRÉ sur l'appareil (RSA-OAEP) avec la clé publique de l'élection : l'appareil ne contient
 *   jamais « qui a voté pour qui », même s'il est perdu ou volé. Seul le serveur peut le déchiffrer à la synchronisation.
 */
const DB_NAME = 'ves-station';
const STORES = { kv: 'key', checkins: 'uid', ballots: 'uid' };

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      Object.entries(STORES).forEach(([name, keyPath]) => { if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath }); });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = fn(tx.objectStore(store));
    tx.oncomplete = () => { db.close(); resolve(result && 'result' in result ? result.result : undefined); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export const kvGet = (key) => run('kv', 'readonly', (s) => s.get(key)).then((row) => (row ? row.value : null));
export const kvSet = (key, value) => run('kv', 'readwrite', (s) => { s.put({ key, value }); });
export const putItem = (store, item) => run(store, 'readwrite', (s) => { s.put(item); });
export const allItems = (store) => run(store, 'readonly', (s) => s.getAll()).then((rows) => rows || []);
export const removeItems = (store, uids) => run(store, 'readwrite', (s) => { uids.forEach((u) => s.delete(u)); });
export const countItems = (store) => run(store, 'readonly', (s) => s.count()).then((n) => n || 0);

// ------------------------------------------------------------------------------------------------ chiffrement
const b64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const fromPem = (pem) => Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0)).buffer;

export const cryptoAvailable = () => typeof crypto !== 'undefined' && !!crypto.subtle && !!crypto.randomUUID;

/** Chiffre le choix (id du candidat, ou null pour blanc/nul) avec la clé publique de l'élection. */
export async function encryptChoice(publicKeyPem, candidateId) {
  const key = await crypto.subtle.importKey('spki', fromPem(publicKeyPem), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const nonce = [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const data = new TextEncoder().encode(JSON.stringify({ c: candidateId, n: nonce }));
  return b64(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, data));
}

// ------------------------------------------------------------------------------------------------ données locales
export const saveBundle = (bundle) => kvSet('bundle', bundle);
export const loadBundle = () => kvGet('bundle');

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Recherche locale dans la liste électorale téléchargée. `locallyDone` = ids déjà pointés sur cet appareil. */
export function searchRoll(bundle, query, locallyDone) {
  const q = norm(query.trim());
  if (q.length < 2) return [];
  return bundle.roll
    .filter((v) => norm(v.identifier).includes(q) || norm(v.name).includes(q))
    .slice(0, 20)
    .map((v) => ({ id: v.id, identifier: v.identifier, name: v.name, state: v.voted || locallyDone.has(v.id) ? 'voted' : 'ok', checkin_id: null }));
}

export async function pendingCounts() {
  const [checkins, ballots] = await Promise.all([countItems('checkins'), countItems('ballots')]);
  return { checkins, ballots };
}

export async function locallyCheckedIn() {
  return new Set((await allItems('checkins')).map((c) => c.voter_id));
}

/** Enregistre un pointage hors ligne (file n°1). */
export async function addCheckin(voterId, assisted, round = 1) {
  const item = { uid: crypto.randomUUID(), voter_id: voterId, assisted: !!assisted, at: new Date().toISOString(), round };
  await putItem('checkins', item);
  return item;
}

/** Enregistre un bulletin chiffré (file n°2, sans référence à l'électeur). `r` mélange l'ordre d'envoi. */
export async function addBallot(publicKeyPem, candidateId, round = 1) {
  const hour = new Date(); hour.setMinutes(0, 0, 0);
  const item = { uid: crypto.randomUUID(), ct: await encryptChoice(publicKeyPem, candidateId), hour: hour.toISOString(), round, r: Math.random() };
  await putItem('ballots', item);
  return item;
}

/** Précharge dans le cache du navigateur les fichiers de l'application, pour pouvoir recharger la page sans internet. */
export async function warmOfflineCache() {
  if (!('serviceWorker' in navigator) || typeof performance === 'undefined') return false;
  try {
    await navigator.serviceWorker.ready;
    const urls = new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.startsWith(location.origin)));
    urls.add(new URL('./', document.baseURI).href);
    await Promise.all([...urls].map((u) => fetch(u).catch(() => null)));
    return true;
  } catch (e) { return false; }
}
