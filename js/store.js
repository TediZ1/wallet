// Encrypted storage. Everything is kept on this device, encrypted (PBKDF2 + AES-GCM) with a
// key made from your PIN, or, while the PIN is switched off, from a random key on the device.

// Each copy of the app (live, test) keeps its own database. The first copy at /wallet/ or at the
// site root keeps the original name, so nothing already saved moves.
const APP_PATH = new URL('../', import.meta.url).pathname;
const DB_NAME = APP_PATH === '/' || APP_PATH === '/wallet/' ? 'wallet-brain' : 'wallet-brain' + APP_PATH;
const STORE = 'kv';
const KEY = 'vault';
const ITER = 310000;

const enc = new TextEncoder();
const dec = new TextDecoder();

let dbPromise = null;
function openDb() {
  // One connection for the whole session instead of opening the database on every save.
  return (dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  }));
}

async function idb(mode, fn, retry = true) {
  const db = await openDb();
  let tx;
  try {
    tx = db.transaction(STORE, mode);
  } catch (e) {
    // iPhones can drop the database connection while the app is in the background. Reconnect once.
    dbPromise = null;
    if (retry) return idb(mode, fn, false);
    throw e;
  }
  return new Promise((resolve, reject) => {
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const get = (k) => idb('readonly', (s) => s.get(k));
const put = (k, v) => idb('readwrite', (s) => s.put(v, k));
const del = (k) => idb('readwrite', (s) => s.delete(k));

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(pin, salt, iter = ITER) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptWith(key, salt, iter, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return { v: 1, salt: b64(salt), iv: b64(iv), iter, data: b64(data) };
}

async function decryptVault(vault, pin) {
  const salt = unb64(vault.salt);
  const key = await deriveKey(pin, salt, vault.iter);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.iv) }, key, unb64(vault.data));
  return { key, salt, iter: vault.iter, state: JSON.parse(dec.decode(plain)) };
}

let session = null; // { key, salt, iter }
let saveTimer = null;
let pending = null;

export async function hasVault() {
  try {
    return !!(await get(KEY));
  } catch {
    return false;
  }
}

export async function create(pin, state) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(pin, salt);
  session = { key, salt, iter: ITER };
  await put(KEY, await encryptWith(key, salt, ITER, state));
}

export async function unlock(pin) {
  const vault = await get(KEY);
  if (!vault) throw new Error('No data');
  const { key, salt, iter, state } = await decryptVault(vault, pin); // throws on wrong PIN
  session = { key, salt, iter };
  return state;
}

// Opening without a PIN. The data is still encrypted on the phone, but with a random key
// kept next to it, so the app can open it by itself. Turning the PIN back on later
// just means encrypting again with a chosen PIN (changePin) and deleting this key.
const AUTO = 'autokey';

export async function hasAutoKey() {
  try { return !!(await get(AUTO)); } catch { return false; }
}

export async function createNoPin(state) {
  const secret = b64(crypto.getRandomValues(new Uint8Array(32)));
  // Key first: if the phone dies between the two writes, the old vault and PIN still work.
  await put(AUTO, secret);
  await create(secret, state);
}

export async function unlockNoPin() {
  const secret = await get(AUTO);
  if (!secret) throw new Error('No key');
  return unlock(secret);
}

// After someone with an old PIN opens the app one last time, switch them to no PIN.
export async function removePin(state) {
  await flush();
  await createNoPin(state);
}

// Which lock the app uses: 'pin' or 'pattern'. Not secret (it only says which screen to show).
export async function getLockKind() {
  try { return (await get('lockkind')) || 'pin'; } catch { return 'pin'; }
}
export async function setLockKind(kind) {
  await put('lockkind', kind);
}

export function lock() {
  session = null;
}

export function save(state) {
  if (!session) return;
  pending = state;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
}

export async function flush() {
  clearTimeout(saveTimer);
  if (!session || !pending) return;
  const s = pending;
  pending = null;
  await put(KEY, await encryptWith(session.key, session.salt, session.iter, s));
}

export async function changePin(state, newPin) {
  await flush();
  await create(newPin, state);
  await del(AUTO).catch(() => {});
}

export async function wipe() {
  session = null;
  pending = null;
  await del(KEY);
  await del('digest').catch(() => {});
  await del('guard').catch(() => {});
  await del(AUTO).catch(() => {});
  await del('lockkind').catch(() => {});
}

// With a PIN, backups are the same encrypted format, so a backup file is safe to keep anywhere.
// Without a PIN there is nothing to lock the file with, so the backup holds the data as is.
export async function exportBackup(state) {
  await flush();
  const base = { app: 'wallet-brain', exported: new Date().toISOString() };
  if (await hasAutoKey()) return { ...base, state };
  return { ...base, vault: await get(KEY) };
}

export function parseBackup(file) {
  const json = JSON.parse(file);
  if (json.app !== 'wallet-brain' || !(json.vault || json.state)) throw new Error('This is not a Wallet backup file.');
  return json;
}

export async function readBackup(file, pin) {
  const json = parseBackup(file);
  if (json.state) return json.state;
  const { state } = await decryptVault(json.vault, pin);
  return state;
}

// Reminder schedule for phone notifications. Only stored when you switch notifications on.
// It holds reminder names and dates (no amounts, no accounts) so the phone can notify you
// while the app is locked.
export async function putDigest(list, lang = 'en') {
  try {
    if (list) await put('digest', { list, lang, saved: Date.now() });
    else await del('digest');
  } catch {}
}

// Wrong-PIN counter. Kept outside the vault so reloading the app doesn't reset the wait
// after too many wrong tries.
export async function getGuard() {
  try { return (await get('guard')) || { failed: 0, waitUntil: 0 }; } catch { return { failed: 0, waitUntil: 0 }; }
}
export async function setGuard(g) {
  try { await put('guard', g); } catch {}
}
