// Everything the app remembers, as plain JSON files in data/ (no database to install).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA, readJson, writeJson, merge, normDomain } = require('./util');

const P = {
  portals: () => path.join(DATA, 'portals.json'),
  news: (date) => path.join(DATA, 'news', `${date}.json`),
  results: (date) => path.join(DATA, 'results', `${date}.json`),
  reviews: (date) => path.join(DATA, 'reviews', `${date}.json`),
  proofDir: (date) => path.join(DATA, 'proof', date),
  report: (date) => path.join(DATA, 'reports', `CM_news_tracking_${date}.xlsx`),             // with photos (download)
  reportLean: (date) => path.join(DATA, 'reports', `CM_news_tracking_${date}_summary.xlsx`), // without photos (small enough to e-mail)
  sessionSecret: () => path.join(DATA, 'session-secret'),
  settings: () => path.join(DATA, 'settings.json'),
  schedule: () => path.join(DATA, 'schedule-state.json'),
  seen: (date) => path.join(DATA, 'cache', `seen-${date}.json`),
};

// ---- portals
const getPortals = () => readJson(P.portals(), []);
const savePortals = (list) => writeJson(P.portals(), list);

function upsertPortal(input) {
  const list = getPortals();
  const { domain, name, flag } = normDomain(input.domain);
  if (!domain) throw new Error('Enter the portal\'s web address, for example lalluram.com');
  const clash = list.find((p) => p.domain === domain && p.id !== input.id);
  if (clash) throw new Error(`${domain} is already in the list (S.No. ${clash.id}).`);
  let p = list.find((x) => x.id === input.id);
  if (!p) {
    p = { id: list.reduce((m, x) => Math.max(m, x.id), 0) + 1, endpoints: {}, base: '', discoveredAt: '', error: '', errorKind: '' };
    list.push(p);
  } else if (p.domain !== domain) {
    Object.assign(p, { endpoints: {}, base: '', discoveredAt: '', error: '', errorKind: '' }); // address changed: discover again
  }
  Object.assign(p, {
    domain, name: (input.name ?? name ?? p.name ?? '').trim(), flag,
    type: input.type === 'app' ? 'app' : 'news', active: input.active !== false,
  });
  savePortals(list);
  return p;
}

function deletePortal(id) {
  const list = getPortals();
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) throw new Error('Portal not found.');
  savePortals(next);
}

// Replace the list from an Excel sheet: column A = S.No., column B = web address (optional name in brackets).
// Portals already known keep what was discovered about them.
function importPortals(rows, appDomains) {
  const old = new Map(getPortals().map((p) => [p.domain, p]));
  const seen = new Set();
  const list = [];
  let n = 0;
  for (const raw of rows) {
    const { domain, name, flag } = normDomain(raw);
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    const was = old.get(domain);
    list.push({
      id: ++n, domain, name, flag, type: appDomains.includes(domain) ? 'app' : 'news', active: was ? was.active : true,
      endpoints: was ? was.endpoints : {}, base: was ? was.base : '', discoveredAt: was ? was.discoveredAt : '', error: was ? was.error : '', errorKind: was ? was.errorKind || '' : '',
    });
  }
  if (!list.length) throw new Error('No web addresses found. Put them in the second column of the first sheet.');
  savePortals(list);
  return { portals: list.length, added: list.filter((p) => !old.has(p.domain)).length, removed: [...old.keys()].filter((d) => !seen.has(d)).length };
}

// ---- news of a day
const getNews = (date) => readJson(P.news(date), { date, items: [] });

function validateNews(item) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,30}$/.test(item.code || '')) return 'DPR ID: use 2-31 letters, digits, hyphens or underscores.';
  if (String(item.headline || '').trim().length < 10) return 'Topic/Subject is missing or too short.';
  if (!item.issuedAt || Number.isNaN(new Date(item.issuedAt).getTime())) return 'Release time is missing or not valid.';
  const facts = item.facts || [];
  if (item.anchorsNeeded) { if (facts.length < 2 || !facts.some((f) => f.anchor)) return 'Add at least one keyword (a name or a place).'; }
  else if (facts.length < 3) return 'Add at least 3 key facts.';
  for (const f of facts) {
    if (!String(f.label || '').trim() || !(f.aliases || []).some((a) => String(a).trim())) return 'Every key fact needs a name and at least one wording.';
  }
  if (!item.anchorsNeeded && !facts.some((f) => f.must)) return 'Mark at least one key fact as must-have.';
  return null;
}

function saveNewsItem(date, item) {
  const err = validateNews(item);
  if (err) throw new Error(err);
  const news = getNews(date);
  const clean = {
    code: item.code, title: (item.title || item.code).trim(), headline: item.headline.trim(), text: (item.text || '').trim(),
    url: (item.url || '').trim(), issuedAt: item.issuedAt, mustRule: item.mustRule === 'all' ? 'all' : 'any',
    facts: item.facts.map((f) => ({ label: f.label.trim(), must: !!f.must, aliases: f.aliases.map((a) => String(a).trim()).filter(Boolean), ...(item.anchorsNeeded ? { anchor: !!f.anchor } : {}) })),
    ...(item.anchorsNeeded ? { anchorsNeeded: Number(item.anchorsNeeded), keywords: (item.keywords || []).map(String), weak: !!item.weak } : {}),
  };
  news.items = news.items.filter((x) => x.code !== clean.code).concat(clean);
  writeJson(P.news(date), news);
  return news;
}

function deleteNewsItem(date, code) {
  const news = getNews(date);
  news.items = news.items.filter((x) => x.code !== code);
  writeJson(P.news(date), news);
  return news;
}

const newsHash = (items) => crypto.createHash('sha1').update(JSON.stringify(items.map((i) => [i.code, i.issuedAt, i.facts]))).digest('hex').slice(0, 12);

// ---- results and operator reviews
const getResults = (date) => readJson(P.results(date), null);
const saveResults = (date, r) => writeJson(P.results(date), r);
const resultDates = () => {
  try { return fs.readdirSync(path.join(DATA, 'results')).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse(); } catch { return []; }
};
const newsDates = () => {
  try { return fs.readdirSync(path.join(DATA, 'news')).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => f.slice(0, 10)).filter((d) => getNews(d).items.length); } catch { return []; }
};
const getReviews = (date) => readJson(P.reviews(date), []);

// decision: 'approved' | 'rejected' | null (null = undo). One review per news + portal + article.
function saveReview(date, r) {
  const list = getReviews(date).filter((x) => !(x.code === r.code && x.portalId === r.portalId && x.url === r.url));
  if (r.decision) list.push(r);
  writeJson(P.reviews(date), list);
  return list;
}

// The operator's decision stays with the article it was made on, across later automatic runs.
function applyReviews(results, reviews) {
  for (const row of results.rows) {
    for (const [code, m] of Object.entries(row.results)) {
      const base = m.autoStatus || m.status;
      const rv = base === 'not_sure' ? reviews.find((x) => x.code === code && x.portalId === row.portalId && x.url === m.url) : null;
      m.autoStatus = base;
      m.review = rv ? { decision: rv.decision, by: rv.by, at: rv.at, note: rv.note || '' } : null;
      m.status = rv ? (rv.decision === 'approved' ? 'published' : 'not_published') : base;
    }
  }
  return results;
}

// ---- settings changed from the web page (schedule, sharing, password)
const SETTINGS_DEFAULT = {
  passwordHash: '', // salt:scrypt - the password itself is never stored (used only when config.json has auth.requirePassword)
  schedule: null,   // null = use config.json
  retention: null,  // null = use config.json
  share: { enabled: false, when: 'final', to: [], from: '', smtp: { host: '', port: 587, secure: false, user: '', pass: '' } },
};
const hashPassword = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(String(pw), salt, 32).toString('hex')}`;
const verified = new Set(); // digests of credentials already checked against the current hash (scrypt is slow by design)

const getSettings = () => merge(SETTINGS_DEFAULT, readJson(P.settings(), {}));
const saveSettings = (s) => { const { firstRunPassword, ...rest } = s; writeJson(P.settings(), rest); return rest; };
// Password mode only (config.json auth.requirePassword): make a password on first start and return it once.
function ensurePassword() {
  const s = getSettings();
  if (s.passwordHash) return null;
  const pw = crypto.randomBytes(7).toString('base64url');
  s.passwordHash = hashPassword(pw);
  saveSettings(s);
  return pw;
}
function setPassword(pw) { const s = getSettings(); s.passwordHash = hashPassword(pw); saveSettings(s); verified.clear(); }
function checkPassword(pw) {
  const { passwordHash } = getSettings();
  if (!passwordHash) return false;
  const key = crypto.createHash('sha256').update(`${passwordHash}|${pw}`).digest('hex');
  if (verified.has(key)) return true;
  const [salt, want] = passwordHash.split(':');
  const got = crypto.scryptSync(String(pw), salt, 32);
  const ok = got.length === Buffer.from(want, 'hex').length && crypto.timingSafeEqual(got, Buffer.from(want, 'hex'));
  if (ok) verified.add(key);
  return ok;
}

module.exports = {
  P, getPortals, savePortals, upsertPortal, deletePortal, importPortals, getNews, validateNews, saveNewsItem, deleteNewsItem, newsHash,
  getResults, saveResults, resultDates, newsDates, getReviews, saveReview, applyReviews, getSettings, saveSettings, ensurePassword, setPassword, checkPassword,
};
