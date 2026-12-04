// Storage in the browser (IndexedDB), used on Vercel where the server keeps nothing. News, results, decisions and the portal list live
// in this browser on this computer; they survive closing the tab and restarting the PC. If the browser forbids IndexedDB (a private
// window) a copy in memory is used instead, which lasts until the tab closes.
const DB = 'cm-news-tracker';
const STORE = 'kv';
const memory = new Map();
export const storage = { persistent: true };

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
const run = async (mode, fn) => {
  const db = await open();
  if (!db) return fn(null);
  return new Promise((resolve, reject) => { const tx = db.transaction(STORE, mode); const out = fn(tx.objectStore(STORE)); tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined); tx.onerror = () => reject(tx.error); });
};

export async function dbGet(key) {
  const db = await open();
  if (!db) return memory.get(key);
  return new Promise((resolve, reject) => { const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
export async function dbSet(key, value) {
  const db = await open();
  if (!db) { memory.set(key, value); return; }
  await run('readwrite', (s) => s.put(value, key));
}
export async function dbDel(key) {
  const db = await open();
  if (!db) { memory.delete(key); return; }
  await run('readwrite', (s) => s.delete(key));
}
export async function dbKeys(prefix) {
  const db = await open();
  if (!db) return [...memory.keys()].filter((k) => k.startsWith(prefix));
  return new Promise((resolve, reject) => { const r = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys(); r.onsuccess = () => resolve(r.result.filter((k) => String(k).startsWith(prefix))); r.onerror = () => reject(r.error); });
}
