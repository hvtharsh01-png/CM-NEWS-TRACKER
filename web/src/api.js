// Talks to the tracker's server. In a read-only copy (mode "static") it loads state.json instead.
import { serverApi } from './http.js';
import { localApi, NOT_LOCAL, downloadReport } from './localBackend.js';
export const MODE = document.querySelector('meta[name="tracker-mode"]').content;
export const READ_ONLY = MODE === 'static';

export { ApiError } from './errors.js';
// "Vercel mode" is chosen when the page is built (vite build --mode serverless): there the server keeps nothing, so the browser
// holds the data and drives the check (localBackend.js).
export const SERVERLESS = import.meta.env.MODE === 'serverless';

export async function api(path, opts = {}) {
  if (SERVERLESS) { const local = await localApi(path, opts); if (local !== NOT_LOCAL) return local; }
  return serverApi(path, opts);
}
export { downloadReport };

export async function loadState(date) {
  if (READ_ONLY) return (await fetch('state.json')).json();
  return api('api/state' + (date ? `?date=${date}` : ''));
}

export const STATUS = {
  published: { k: 'ok', label: 'Published' },
  not_sure: { k: 'warn', label: 'Not sure' },
  not_published: { k: 'bad', label: 'Not published' },
  not_checked: { k: 'idle', label: 'Not checked' },
};
export const ORDER = Object.keys(STATUS);

// Why a portal could not be checked. retry = a new attempt may succeed (network, a slow site).
export const KINDS = {
  connection: { label: 'Unreachable', hint: 'No connection to the portal, or it blocks this server', retry: true },
  crawl_error: { label: 'Error', hint: 'The portal returned something the tracker could not read', retry: true },
  dead: { label: 'Domain not found', hint: 'The web address does not exist. Correct it in the Portals list', retry: true },
  no_source: { label: 'Manual check', hint: 'The site opens but has no feed or readable headlines (it may need JavaScript)', retry: false },
  app: { label: 'App', hint: 'An app has no article pages', retry: false },
};
export const isRetry = (kind) => !!(KINDS[kind] && KINDS[kind].retry);

export const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
};
export const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
export const photoUrl = (date, name) => (READ_ONLY ? `proof/${encodeURIComponent(name)}` : `proof/${date}/${encodeURIComponent(name)}`);
export const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const duration = (sec) => { sec = Math.max(0, Math.round(sec)); return sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec} s`; };
export const megabytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`);
