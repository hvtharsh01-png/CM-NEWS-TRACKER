// Where the online version keeps the news, results, decisions and portal list. The server says which (api/info):
//   "cloud"   - the tracker's Vercel Blob store, shared by every computer that signs in (gzipped JSON through api/store);
//   "browser" - this browser's own storage (IndexedDB), when no store or no password is set up. It survives closing the tab and
//               restarting the PC. If the browser forbids IndexedDB (a private window) a copy in memory is used, until the tab closes.
import { serverApi } from './http.js';
import { ApiError } from './errors.js';

export const storage = { cloud: false, needsPassword: false, persistent: true };
const copy = (v) => (v === undefined ? undefined : structuredClone(v));

// ---------------------------------------------------------------- Vercel storage
export const gzip = async (value) => new Uint8Array(await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const gunzip = async (r) => JSON.parse(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text());

async function request(path, { headers, ...options } = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...options, headers: { 'X-Tracker': '1', ...headers } });
  if (r.status === 401) window.dispatchEvent(new Event('tracker:signedout'));
  if (r.ok) return r;
  const e = await r.json().catch(() => ({}));
  throw new ApiError(e.error || (r.status === 413 ? 'This day is too large to save.' : `The storage did not answer (${r.status}).`), r.status);
}

// Short memory of what was read, so one screen does not ask for the same file again and again (Vercel counts every read and
// listing against the monthly allowance). Another computer's change shows within 15 seconds (a new day within 5 minutes).
const values = new Map();
const VALUE_MS = 15000;
const KEYS_MS = 300000;
let keyList = null;
const url = (key) => `api/store?key=${encodeURIComponent(key)}`;

const cloud = {
  async get(key, fresh) {
    const hit = values.get(key);
    if (!fresh && hit && Date.now() - hit.at < VALUE_MS) return copy(hit.value);
    const r = await request(url(key));
    const value = r.status === 204 ? undefined : await gunzip(r); // 204: nothing saved yet
    values.set(key, { at: Date.now(), value });
    return copy(value);
  },
  async set(key, value) {
    await request(url(key), { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: await gzip(value) });
    values.set(key, { at: Date.now(), value: copy(value) });
    if (keyList) keyList.keys.add(key);
  },
  async del(key) {
    await request(url(key), { method: 'DELETE' });
    values.delete(key);
    if (keyList) keyList.keys.delete(key);
  },
  async keys() {
    if (!keyList || Date.now() - keyList.at > KEYS_MS) keyList = { at: Date.now(), keys: new Set(await (await request('api/store-keys')).json()) };
    return [...keyList.keys];
  },
};

// ---------------------------------------------------------------- browser storage (IndexedDB)
const DB = 'cm-news-tracker';
const STORE = 'kv';
const memory = new Map();
let opened = null;
const open = () => {
  if (!opened) {
    opened = new Promise((resolve, reject) => {
      try {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.onblocked = () => reject(new Error('blocked'));
      } catch (e) { reject(e); }
    }).catch(() => { storage.persistent = false; return null; });
  }
  return opened;
};
// one request in one transaction; resolves with its result once the transaction has completed
const tx = (db, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(STORE, mode);
  const r = fn(t.objectStore(STORE));
  t.oncomplete = () => resolve(r.result);
  t.onerror = () => reject(t.error);
});

const browser = {
  async get(key) { const db = await open(); return db ? tx(db, 'readonly', (s) => s.get(key)) : copy(memory.get(key)); },
  async set(key, value) { const db = await open(); if (db) await tx(db, 'readwrite', (s) => s.put(value, key)); else memory.set(key, copy(value)); },
  async del(key) { const db = await open(); if (db) await tx(db, 'readwrite', (s) => s.delete(key)); else memory.delete(key); },
  async keys() { const db = await open(); return db ? (await tx(db, 'readonly', (s) => s.getAllKeys())).map(String) : [...memory.keys()]; },
};

// ---------------------------------------------------------------- the one used
let chosen = null;
const backend = () => {
  // if the server cannot be asked, fail (and ask again next time): guessing would split the data between two places
  if (!chosen) {
    chosen = serverApi('api/info')
      .then((i) => { storage.cloud = i.storage === 'cloud'; storage.needsPassword = !!i.storageNeedsPassword; return storage.cloud ? cloud : browser; })
      .catch((e) => { chosen = null; throw e; });
  }
  return chosen;
};

// fresh: true reads the latest copy (before changing something another computer may have changed)
export const dbGet = async (key, { fresh = false } = {}) => (await backend()).get(key, fresh);
export const dbSet = async (key, value) => (await backend()).set(key, value);
export const dbDel = async (key) => (await backend()).del(key);
export const dbKeys = async (prefix) => (await (await backend()).keys()).filter((k) => k.startsWith(prefix));
export const forget = () => { values.clear(); keyList = null; };
