// The one place that talks to the tracker's server (or, on Vercel, to its function).
import { ApiError } from './errors.js';

export async function serverApi(path, { method = 'GET', body, raw } = {}) {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'X-Tracker': '1', ...(body || raw ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}) },
    body: raw || (body ? JSON.stringify(body) : undefined),
  });
  const data = await r.json().catch(() => ({}));
  // a session that ended (or a restarted server) sends the operator back to the login page
  if (r.status === 401 && !/^api\/(login|session)/.test(path)) window.dispatchEvent(new Event('tracker:signedout'));
  if (!r.ok) throw new ApiError(data.error || `Request failed (${r.status})`, r.status);
  return data;
}
