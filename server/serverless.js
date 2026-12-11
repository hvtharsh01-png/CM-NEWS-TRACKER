// The tracker as a Vercel (serverless) function. There is no scheduler, no disk and no Chrome here, so:
//  - the function has no files of its own. With a Vercel Blob store connected AND a password set (APP_PASSWORD), the news,
//    results and decisions are saved there and shared by every computer (cloudStore.js); otherwise each browser keeps its own
//    copy (IndexedDB);
//  - a check is driven by the page: clicking "Run check" sends the portals in small batches to POST /api/check, each batch
//    finishing well inside the function's time limit, and the page collects the rows into the day's results;
//  - the Excel report is made on request (POST /api/report) and sent back as a download.
// The matching, crawling and report code is exactly the one the local server uses (check.js, crawl.js, match.js, report.js).
'use strict';
const crypto = require('crypto');
const zlib = require('zlib');
const express = require('express');
const ExcelJS = require('exceljs');
const { makeCloudStore, validKey } = require('./cloudStore');
const { loadConfig, merge, normDomain, pool, sleep } = require('./util');
const { validateNews } = require('./store');
const { compile } = require('./match');
const { buildItem } = require('./newsFields');
const { parseNewsExcel } = require('./newsExcel');
const { Fetcher, discover, crawlWindow } = require('./crawl');
const { checkPortal, giveUp } = require('./check');
const { buildExcel } = require('./report');
const { makeSessions } = require('./session');
const SEED = require('../seed/portals.json');

// How the page splits the work. A batch must finish inside the function limit (vercel.json: 60 s), whatever the portals do.
const BATCH = { size: 8, parallel: 5 };       // portals per request; requests in flight at the same time
const PORTAL_HARD_MS = 36000;                 // no portal may hold a batch longer than this: a batch then ends by ~38 s, leaving room inside the 60 s limit
const MAX_NEWS = 40;                          // news items searched in one check
const ENDPOINT_KEYS = ['wp', 'sitemaps', 'rss', 'section', 'categories', 'search'];

function serverlessConfig(override) {
  const cfg = merge(loadConfig(), {
    crawl: { browserFallback: false, wpMaxPages: 3, concurrency: BATCH.size, perPortal: 6, timeoutMs: 8000, portalBudgetMs: 18000, discoverBudgetMs: 9000, maxArticlesPerPortal: 120, maxUnsignalled: 40 },
    photos: { enabled: false },
  });
  return override ? merge(cfg, override) : cfg;
}

const str = (v, n = 300) => String(v == null ? '' : v).slice(0, n);
// A portal sent by the page: only the fields the check uses, with simple shapes.
function cleanPortal(p) {
  const ep = {};
  const src = (p && p.endpoints) || {};
  if (typeof src.wp === 'string') ep.wp = str(src.wp, 400);
  if (typeof src.rss === 'string') ep.rss = str(src.rss, 400);
  if (typeof src.section === 'string') ep.section = str(src.section, 400);
  if (typeof src.search === 'string') ep.search = str(src.search, 400);
  if (Array.isArray(src.sitemaps)) ep.sitemaps = src.sitemaps.slice(0, 3).map((x) => str(x, 400));
  if (Array.isArray(src.categories)) ep.categories = src.categories.slice(0, 2).map((x) => str(x, 400));
  return { id: Number(p.id) || 0, domain: str(p.domain, 200), name: str(p.name, 120), type: p.type === 'app' ? 'app' : 'news', active: p.active !== false, endpoints: ep, base: str(p.base, 300), error: str(p.error, 300), errorKind: str(p.errorKind, 30), dv: Number(p.dv) || 0 };
}

const withDeadline = (promise, ms, onTimeout) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(onTimeout()), ms);
  promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); resolve(onTimeout(e)); });
});

function createServerlessApp(options = {}) {
  const cfg = serverlessConfig(options.cfg);
  // APP_PASSWORD (a Vercel environment variable): when set, signing in needs it.
  const password = String(options.password ?? process.env.APP_PASSWORD ?? '');
  const requirePassword = !!password;
  // The key that signs the sign-in cookie. With a password it must not be guessable from this (public) code, or anyone could make
  // their own cookie and skip the password. Changing the password signs everybody out.
  const base = options.secret || process.env.SESSION_SECRET || '';
  const secret = requirePassword ? crypto.scryptSync(password, `cm-news-tracker|${base}`, 32).toString('hex') : base || 'cm-news-tracker-open-sign-in';
  const { makeToken, readToken, cookies } = makeSessions(secret, 30);
  // Shared storage needs both a Blob store (Vercel sets BLOB_STORE_ID or BLOB_READ_WRITE_TOKEN when one is connected) and a
  // password: without a password anyone with the link could read and change the department's results.
  const blobConnected = !!(options.blob || process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
  const cloud = blobConnected && requirePassword ? makeCloudStore(options.blob || require('@vercel/blob')) : null;
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); next(); });
  app.use((req, res, next) => { req.operator = readToken(cookies(req).cmt); next(); });
  // Changes are accepted only from the tracker's own page (other websites cannot send this header).
  app.use((req, res, next) => (['GET', 'HEAD'].includes(req.method) || req.get('X-Tracker') === '1' ? next() : res.status(403).json({ error: 'Request refused.' })));

  const wrap = (fn) => async (req, res) => {
    try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { if (!res.headersSent) res.status(e.status || 400).json({ error: e.message }); }
  };
  const fail = (status, message) => Object.assign(new Error(message), { status });

  app.get('/api/info', wrap(() => ({ mode: 'serverless', batch: BATCH, portals: SEED.length, storage: cloud ? 'cloud' : 'browser', storageNeedsPassword: blobConnected && !requirePassword })));
  app.get('/api/session', wrap((req) => ({ signedIn: !!req.operator, operator: req.operator || '', requirePassword })));
  // Wrong passwords are slowed down, and ten in a row from one address lock it out for ten minutes (per running instance).
  const fails = new Map();
  const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
  app.post('/api/login', express.json({ limit: '10kb' }), wrap(async (req, res) => {
    const b = req.body || {};
    if (requirePassword) {
      const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0];
      const f = fails.get(ip);
      if (f && f.until > Date.now()) throw fail(429, 'Too many wrong passwords. Try again in ten minutes.');
      if (!crypto.timingSafeEqual(digest(b.password || ''), digest(password))) {
        const n = ((f && f.count) || 0) + 1;
        fails.set(ip, n >= 10 ? { count: 0, until: Date.now() + 600000 } : { count: n, until: 0 });
        await sleep(options.wrongPasswordDelayMs ?? 800);
        throw fail(401, 'The password is not correct.');
      }
      fails.delete(ip);
    }
    const operator = str(b.name).replace(/\s+/g, ' ').trim().slice(0, 60) || 'Operator';
    res.cookie('cmt', makeToken(operator), { httpOnly: true, sameSite: 'strict', secure: !!process.env.VERCEL, path: '/', maxAge: 30 * 864e5 });
    return { signedIn: true, operator, requirePassword };
  }));
  app.post('/api/logout', wrap((req, res) => { res.clearCookie('cmt', { path: '/' }); return { signedIn: false }; }));

  app.use('/api', (req, res, next) => (req.operator ? next() : res.status(401).json({ error: 'Please sign in.' })));

  // The empanelled list, with what was found about each portal's feeds, so the first check needs no discovery.
  app.get('/api/seed', wrap(() => SEED));

  // Shared storage (see cloudStore.js). The page sends and receives gzipped JSON; a Vercel request may be at most 4.5 MB.
  const keyed = (fn) => wrap(async (req, res) => {
    if (!cloud) throw fail(404, 'Shared storage is not set up: connect a Vercel Blob store and set APP_PASSWORD.');
    if (!validKey(req.query.key)) throw fail(400, 'That cannot be stored.');
    try { return await fn(String(req.query.key), req, res); } catch (e) { if (e.status) throw e; console.error('storage:', e); throw fail(502, `The Vercel storage did not answer: ${e.message}`); }
  });
  app.get('/api/store', keyed(async (key, req, res) => {
    const bytes = await cloud.get(key);
    if (!bytes) { res.status(204).end(); return; } // nothing saved yet: a normal answer, not an error
    res.set('Content-Type', 'application/octet-stream').send(bytes);
  }));
  app.put('/api/store', express.raw({ type: '*/*', limit: '4mb' }), keyed(async (key, req) => {
    if (!Buffer.isBuffer(req.body) || req.body[0] !== 0x1f || req.body[1] !== 0x8b) throw fail(400, 'Send gzipped data.');
    await cloud.set(key, req.body);
    return { saved: true };
  }));
  app.delete('/api/store', keyed(async (key) => { await cloud.del(key); return { deleted: true }; }));
  app.get('/api/store-keys', wrap(async () => {
    if (!cloud) throw fail(404, 'Shared storage is not set up.');
    return cloud.keys();
  }));

  // News: the five fields typed on the page, or an Excel sheet of them, turned into items the check can search for.
  // The page saves what comes back.
  app.post('/api/build-news', express.json({ limit: '50kb' }), wrap((req) => buildItem(req.body || {})));
  app.post('/api/parse-news', express.raw({ type: '*/*', limit: '4mb' }), wrap((req) => parseNewsExcel(req.body)));

  // One batch of portals: find how each can be read (if not known yet), read it, match every news item.
  app.post('/api/check', express.json({ limit: '1mb' }), wrap(async (req) => {
    const t0 = Date.now();
    const { news, portals } = req.body || {};
    if (!Array.isArray(news) || !news.length || news.length > MAX_NEWS) throw fail(400, `Search for between 1 and ${MAX_NEWS} news items at a time.`);
    for (const item of news) { const err = validateNews(item || {}); if (err) throw fail(400, err); }
    if (!Array.isArray(portals) || !portals.length || portals.length > BATCH.size * 2) throw fail(400, `Send between 1 and ${BATCH.size * 2} portals per request.`);
    const list = portals.map(cleanPortal).filter((p) => p.domain);
    const compiled = news.map((n) => compile({ code: str(n.code, 40), title: str(n.title, 200), headline: str(n.headline, 600), text: str(n.text, 20000), url: str(n.url, 500), issuedAt: n.issuedAt, mustRule: n.mustRule === 'all' ? 'all' : 'any', anchorsNeeded: Number(n.anchorsNeeded) || 0, weak: !!n.weak, keywords: Array.isArray(n.keywords) ? n.keywords.slice(0, 20).map((k) => str(k, 200)) : [], facts: n.facts.map((f) => ({ label: str(f.label, 120), must: !!f.must, anchor: !!f.anchor, aliases: f.aliases.map((a) => str(a, 200)).slice(0, 40) })) }));
    const { since, until } = crawlWindow(compiled.map((n) => n.issued), cfg);
    const fetcher = new Fetcher(cfg);
    let results;
    try {
      results = await pool(list, cfg.crawl.concurrency, async (p) => {
        const one = async () => {
          if (p.type !== 'app' && ((p.dv || 0) < cfg.crawl.discoveryVersion || !Object.keys(p.endpoints).length)) {
            const d = await discover(fetcher, p.domain, cfg);
            Object.assign(p, { base: d.base || '', endpoints: d.endpoints || {}, error: d.error || '', errorKind: d.kind || '', dv: cfg.crawl.discoveryVersion });
          }
          return checkPortal(p, fetcher, { compiled, since, until, cfg, seen: null });
        };
        const row = await withDeadline(one(), PORTAL_HARD_MS, () => giveUp(p, compiled, 'The check ran out of time on this portal. Try it again with Retry unreachable.', 'connection'));
        return { row, portal: { id: p.id, endpoints: p.endpoints, base: p.base, error: p.error, errorKind: p.errorKind, dv: p.dv } };
      });
    } finally { await fetcher.close(); }
    const ok = results.filter((r) => r && r.row);
    return { rows: ok.map((r) => r.row), portals: ok.map((r) => r.portal), window: { since: since.toISOString(), until: until.toISOString() }, seconds: Math.round((Date.now() - t0) / 100) / 10 };
  }));

  // The Excel report, built from the day's results (which the page holds) and sent back as a download.
  // The page may send them gzipped (as application/octet-stream), which keeps a large day inside Vercel's request limit.
  app.post('/api/report', express.raw({ type: 'application/octet-stream', limit: '4mb' }), express.json({ limit: '4mb' }), wrap(async (req, res) => {
    let body = req.body || {};
    if (Buffer.isBuffer(body)) { try { body = JSON.parse(zlib.gunzipSync(body, { maxOutputLength: 40e6 }).toString('utf8')); } catch { throw fail(400, 'The results could not be read.'); } }
    const results = body.results;
    if (!results || !/^\d{4}-\d\d-\d\d$/.test(results.date || '') || !Array.isArray(results.rows) || !Array.isArray(results.news) || results.rows.length > 3000 || results.news.length > MAX_NEWS) throw fail(400, 'Send the results of one day.');
    const bytes = await buildExcel({ ...results, runs: results.runs || [], shared: null }, { photos: false, buffer: true });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="CM_news_tracking_${results.date}.xlsx"` });
    res.send(Buffer.from(bytes));
  }));

  // Reads an Excel list of portals (web addresses in column B) and returns them tidied, for the page to merge into its list.
  app.post('/api/parse-portals', express.raw({ type: '*/*', limit: '4mb' }), wrap(async (req) => {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(req.body); } catch { throw fail(400, 'That file could not be read. Upload an Excel file (.xlsx).'); }
    const rows = [];
    wb.worksheets[0].eachRow((row, i) => { if (i > 1) { const v = row.getCell(2).value; rows.push(typeof v === 'object' && v ? (v.text || v.hyperlink || '') : v); } });
    const seen = new Set(); const out = [];
    for (const raw of rows.filter(Boolean)) { const { domain, name, flag } = normDomain(raw); if (domain && !seen.has(domain)) { seen.add(domain); out.push({ domain, name, flag }); } }
    if (!out.length) throw fail(400, 'No web addresses found. Put them in the second column of the first sheet.');
    return out;
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  return app;
}

module.exports = { createServerlessApp, serverlessConfig, BATCH };
