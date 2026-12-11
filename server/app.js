// Web server: the React page (web/dist) and the API it talks to.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const ExcelJS = require('exceljs');
const store = require('./store');
const runner = require('./runner');
const cleanup = require('./cleanup');
const { makeSessions } = require('./session');
const history = require('./history');
const { buildItem } = require('./newsFields');
const { parseNewsExcel } = require('./newsExcel');
const { buildExcel, sendTest, shareReady } = require('./report');
const { ROOT, ist } = require('./util');

const DATE = /^\d{4}-\d\d-\d\d$/;
const APP_DOMAINS = ['phonepe.com', 'sharechat.com', 'public.app', 'dailyhunt.in'];
const COOKIE = 'cmt';
const SESSION_DAYS = 30;

function createApp(cfg) {
  const app = express();
  app.disable('x-powered-by');
  const requirePassword = !!(cfg.auth && cfg.auth.requirePassword);
  const secure = !!(cfg.tls && ((cfg.tls.cert && cfg.tls.key) || cfg.tls.pfx));

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    });
    next();
  });

  // ---- sessions: a signed cookie that carries the operator's name. By default signing in needs no password:
  // the login page has a "Sign in" button and the name typed there is recorded with every decision.
  const secret = (() => {
    const file = store.P.sessionSecret();
    try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* first start */ }
    const s = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, s);
    return s;
  })();
  const { makeToken, readToken, cookies } = makeSessions(secret, SESSION_DAYS);

  app.use((req, res, next) => { req.operator = readToken(cookies(req)[COOKIE]); next(); });
  // Changes are accepted only from the tracker's own page (other websites cannot send this header).
  app.use((req, res, next) => (['GET', 'HEAD'].includes(req.method) || req.get('X-Tracker') === '1' ? next() : res.status(403).json({ error: 'Request refused.' })));
  app.use(express.json({ limit: '2mb' }));

  const wrap = (fn) => async (req, res) => {
    try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { if (!res.headersSent) res.status(e.status || 400).json({ error: e.message }); }
  };
  const httpError = (status, message) => Object.assign(new Error(message), { status });

  // Only in password mode (config.json auth.requirePassword): ten wrong passwords lock that computer out for ten minutes.
  const fails = new Map();
  app.get('/api/session', wrap((req) => ({ signedIn: !!req.operator, operator: req.operator || '', requirePassword })));
  app.post('/api/login', wrap((req, res) => {
    const b = req.body || {};
    const ip = req.socket.remoteAddress || '';
    if (requirePassword) {
      const f = fails.get(ip);
      if (f && f.until > Date.now()) throw httpError(429, 'Too many wrong passwords. Try again in ten minutes.');
      if (!store.checkPassword(String(b.password || ''))) {
        const n = ((f && f.count) || 0) + 1;
        fails.set(ip, n >= 10 ? { count: 0, until: Date.now() + 600000 } : { count: n, until: 0 });
        throw httpError(401, 'The password is not correct.');
      }
      fails.delete(ip);
    }
    const operator = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Operator';
    res.cookie(COOKIE, makeToken(operator), { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge: SESSION_DAYS * 864e5 });
    return { signedIn: true, operator, requirePassword };
  }));
  app.post('/api/logout', wrap((req, res) => { res.clearCookie(COOKIE, { path: '/' }); return { signedIn: false }; }));

  // Everything below needs a signed-in operator. The page itself (HTML, scripts, styles) is public so it can show the login form.
  app.use(['/api', '/proof', '/report'], (req, res, next) => (req.operator ? next() : res.status(401).json({ error: 'Please sign in.' })));

  const date = (v) => { if (!DATE.test(v || '')) { const e = new Error('The date must look like 2026-12-02.'); e.status = 400; throw e; } return v; };
  const publicSettings = () => {
    const s = store.getSettings();
    return {
      schedule: s.schedule || cfg.schedule,
      retention: { ...cfg.retention, ...(s.retention || {}) },
      auth: { requirePassword },
      share: { ...s.share, smtp: { ...s.share.smtp, pass: '', hasPass: !!s.share.smtp.pass }, ready: shareReady(s) },
    };
  };
  const jobView = () => ({ ...runner.job, log: runner.job.log.slice(-12) });

  app.get('/api/state', wrap((req) => {
    const today = ist().date;
    const dates = [...new Set([today, ...store.resultDates(), ...store.newsDates()])].sort().reverse();
    const d = req.query.date ? date(req.query.date) : today; // always today unless a day is asked for: news is entered, and checks run, for the day on screen
    const results = store.getResults(d);
    return {
      mode: 'live', today, date: d, dates, operator: req.operator,
      news: store.getNews(d).items,
      results: results ? store.applyReviews(results, store.getReviews(d)) : null,
      job: jobView(),
      schedule: runner.scheduleInfo(cfg), settings: publicSettings(),
    };
  }));

  // ---- previous days: counts, and the checks that were run on each
  app.get('/api/history', wrap(() => history.list()));

  // ---- news to track
  // fields = { date, topic, link, keywords, dprId } from the page; replaces = the item being edited, if its date or ID changed
  app.post('/api/news', wrap((req) => {
    const { fields, replaces } = req.body || {};
    if (!fields) return store.saveNewsItem(date(req.body.date), req.body.item || {});
    const saved = store.saveNewsItem(date(fields.date), buildItem(fields));
    if (replaces && replaces.code && (replaces.date !== fields.date || replaces.code !== buildItem(fields).code)) store.deleteNewsItem(date(replaces.date), String(replaces.code));
    return saved;
  }));
  // an Excel sheet with the columns Date, Topic/Subject, Link, Keywords, DPR ID
  app.post('/api/news/import', express.raw({ type: '*/*', limit: '5mb' }), wrap(async (req) => {
    const { items, errors } = await parseNewsExcel(req.body);
    for (const x of items) store.saveNewsItem(x.date, x.item);
    return { added: items.map((x) => ({ date: x.date, code: x.item.code })), errors };
  }));
  app.delete('/api/news/:date/:code', wrap((req) => store.deleteNewsItem(date(req.params.date), req.params.code)));

  // ---- portal list
  app.get('/api/portals', wrap(() => store.getPortals()));
  app.post('/api/portals', wrap((req) => store.upsertPortal(req.body || {})));
  app.delete('/api/portals/:id', wrap((req) => { store.deletePortal(Number(req.params.id)); return { deleted: true }; }));
  app.post('/api/portals/import', express.raw({ type: '*/*', limit: '10mb' }), wrap(async (req) => {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(req.body); } catch { throw new Error('That file could not be read. Upload an Excel file (.xlsx).'); }
    const rows = [];
    wb.worksheets[0].eachRow((row, i) => { if (i > 1) { const v = row.getCell(2).value; rows.push(typeof v === 'object' && v ? (v.text || v.hyperlink || '') : v); } });
    return store.importPortals(rows.filter(Boolean), APP_DOMAINS);
  }));

  // ---- operator review of a "not sure" result
  app.post('/api/review', wrap((req) => {
    const b = req.body || {};
    if (!['approved', 'rejected', null].includes(b.decision)) throw new Error('Decision must be approved, rejected or null.');
    store.saveReview(date(b.date), { code: String(b.code), portalId: Number(b.portalId), url: String(b.url), decision: b.decision, note: String(b.note || '').slice(0, 300), by: req.operator, at: new Date().toISOString() });
    return { saved: true };
  }));

  // ---- run now (only: 'failed' = just the portals that could not be reached last time)
  app.post('/api/run', wrap((req) => {
    const d = date(req.body.date);
    if (!store.getNews(d).items.length) throw new Error('No news has been added for this day yet.');
    if (runner.job.running) { const e = new Error('Another run is in progress.'); e.status = 409; throw e; }
    const limit = Number(req.body.limit) || null;
    const only = req.body.only === 'failed' ? 'failed' : null;
    const codes = Array.isArray(req.body.codes) ? req.body.codes.map(String) : null;
    if (codes && !store.getNews(d).items.some((i) => codes.includes(i.code))) throw new Error('Tick at least one news item to search for.');
    if (only) {
      const prev = store.getResults(d);
      if (!prev || !prev.rows.some((r) => runner.RETRY_KINDS.has(r.kind))) throw new Error('No portal is waiting for a retry.');
    }
    runner.exclusive('manual', (progress) => runner.runTracking(cfg, d, { limit, only, codes, kind: 'manual', progress })).catch(() => {});
    return { started: true };
  }));
  app.get('/api/job', wrap(() => jobView()));

  // ---- schedule, sharing, storage
  app.put('/api/settings', wrap((req) => {
    const s = store.getSettings();
    const b = req.body || {};
    if (b.schedule) {
      const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
      const times = (b.schedule.runTimes || []).map((x) => String(x).trim()).filter(Boolean);
      if (!times.length || !times.every((x) => hm.test(x)) || !hm.test(b.schedule.finalTime || '')) throw new Error('Write times as HH:MM in 24-hour form, for example 13:00.');
      s.schedule = { runTimes: [...new Set(times)].sort(), finalTime: b.schedule.finalTime };
    }
    if (b.retention) {
      const out = {};
      for (const k of ['proofDays', 'reportDays', 'resultsDays']) {
        const n = Number(b.retention[k]);
        if (!Number.isInteger(n) || n < 0 || n > 3650) throw new Error('Days to keep must be a whole number from 0 (keep for ever) to 3650.');
        out[k] = n;
      }
      s.retention = { ...(s.retention || {}), ...out };
    }
    if (b.share) {
      const to = (b.share.to || []).map((x) => String(x).trim()).filter(Boolean);
      if (!to.every((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) throw new Error('One of the e-mail addresses is not valid.');
      const smtp = b.share.smtp || {};
      s.share = {
        enabled: !!b.share.enabled, when: b.share.when === 'every' ? 'every' : 'final', to, from: String(b.share.from || '').trim(),
        smtp: { host: String(smtp.host || '').trim(), port: Number(smtp.port) || 587, secure: !!smtp.secure, user: String(smtp.user || '').trim(), pass: smtp.pass ? String(smtp.pass) : s.share.smtp.pass, allowSelfSigned: !!smtp.allowSelfSigned },
      };
    }
    if (b.password) {
      if (!requirePassword) throw new Error('Password sign-in is switched off. Set "auth": { "requirePassword": true } in config.json to use one.');
      if (String(b.password).length < 8) throw new Error('Use a password of at least 8 characters.');
    }
    store.saveSettings(s);
    if (b.password) store.setPassword(String(b.password));
    return publicSettings();
  }));
  app.post('/api/share', wrap(async (req) => ({ shared: await runner.share(cfg, date(req.body.date)) })));
  app.post('/api/share/test', wrap(async () => sendTest(store.getSettings())));
  app.get('/api/storage', wrap(() => cleanup.usage(cfg)));
  app.post('/api/cleanup', wrap(() => ({ ...cleanup.cleanup(cfg), usage: cleanup.usage(cfg) })));

  // ---- files
  app.get('/proof/:date/:file', (req, res) => {
    if (!DATE.test(req.params.date) || !/^[\w.\-]+\.jpg$/.test(req.params.file)) return res.status(400).end();
    res.sendFile(path.join(store.P.proofDir(req.params.date), req.params.file), (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });
  app.get('/report/:date', wrap(async (req, res) => {
    const d = date(req.params.date);
    const results = store.getResults(d);
    if (!results) { const e = new Error('No results for this day.'); e.status = 404; throw e; }
    // rebuilt so it carries the latest reviews; ?photos=0 gives the small version (overview, summary, details) that is also e-mailed
    res.download(await buildExcel(store.applyReviews(results, store.getReviews(d)), { photos: req.query.photos !== '0' }));
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  const dist = path.join(ROOT, 'web', 'dist');
  app.use(express.static(dist));
  app.get('*', (req, res) => (fs.existsSync(path.join(dist, 'index.html')) ? res.sendFile(path.join(dist, 'index.html')) : res.status(500).send('web/dist is missing.')));
  return app;
}

module.exports = { createApp };
