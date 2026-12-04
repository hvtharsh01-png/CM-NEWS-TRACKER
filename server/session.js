// Sign-in sessions as a signed cookie: the cookie carries the operator's name and an end date, signed with a secret, so it cannot be
// forged or changed. Used by the local server (secret kept in data/session-secret) and by the Vercel function (secret from the
// SESSION_SECRET setting). Nothing is stored on the server.
'use strict';
const crypto = require('crypto');

function makeSessions(secret, days = 30) {
  const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
  const makeToken = (name) => { const body = Buffer.from(JSON.stringify({ n: name, e: Date.now() + days * 864e5 })).toString('base64url'); return `${body}.${sign(body)}`; };
  const readToken = (tok) => {
    const [body, sig] = String(tok || '').split('.');
    if (!body || !sig) return null;
    const good = sign(body);
    if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
    try { const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return o.e > Date.now() && o.n ? String(o.n) : null; } catch { return null; }
  };
  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim()).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
  return { makeToken, readToken, cookies, days };
}

module.exports = { makeSessions };
