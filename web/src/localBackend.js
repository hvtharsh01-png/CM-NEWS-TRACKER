// The tracker's data layer on Vercel. The server there keeps nothing (no disk, no scheduler), so this module does what the local
// server does, inside the browser:
//   - news, results, operator decisions and the portal list are stored in the tracker's Vercel storage when it is set up, shared by
//     every computer, and otherwise in this browser (localDb.js);
//   - "Run check" is driven from here: the portals are sent to the Vercel function in small batches (a few in flight at a time,
//     each batch finishing well inside the function's time limit) and the rows that come back are put together into the day's results;
//   - the Excel report is made by the function from those results and downloaded.
// The page's components do not know the difference: they call api('api/...') and get the same answers as from the local server.
import { serverApi } from './http.js';
import { dbGet, dbSet, dbKeys, storage, gzip, forget } from './localDb.js';

export const NOT_LOCAL = Symbol('handled by the server');
const APP_DOMAINS = ['phonepe.com', 'sharechat.com', 'public.app', 'dailyhunt.in'];
const RETRY = new Set(['connection', 'dead', 'crawl_error']);   // portals that may be read at a second try
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const istDate = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
const chunk = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };

// ---------------------------------------------------------------- the same rules as the local server's store
function normDomain(raw) {
  let s = String(raw || '').trim();
  let name = '';
  const i = s.indexOf('(');
  if (i >= 0) { name = s.slice(i + 1).replace(/\)\s*$/, '').trim(); s = s.slice(0, i); }
  s = s.trim().toLowerCase().replace(/\s+/g, '');
  const plainHttp = s.startsWith('http://');
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/.]+$/, '');
  let domain = s.split('/')[0];
  let flag = '';
  if (domain && !domain.includes('.')) { domain += '.com'; flag = 'Domain ending missing in the list - assumed .com'; }
  if (domain && plainHttp) domain = `http://${domain}`;
  return { domain, name, flag };
}

function validateNews(item) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,30}$/.test(item.code || '')) return 'DPR ID: use 2-31 letters, digits, hyphens or underscores.';
  if (String(item.headline || '').trim().length < 10) return 'Topic/Subject is missing or too short.';
  if (!item.issuedAt || Number.isNaN(new Date(item.issuedAt).getTime())) return 'Release time is missing or not valid.';
  const facts = item.facts || [];
  if (item.anchorsNeeded) { if (facts.length < 2 || !facts.some((f) => f.anchor)) return 'Add at least one keyword (a name or a place).'; }
  else if (facts.length < 3) return 'Add at least 3 key facts.';
  for (const f of facts) if (!String(f.label || '').trim() || !(f.aliases || []).some((a) => String(a).trim())) return 'Every key fact needs a name and at least one wording.';
  if (!item.anchorsNeeded && !facts.some((f) => f.must)) return 'Mark at least one key fact as must-have.';
  return null;
}

// The operator's decision stays with the article it was made on, across later checks.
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

const emptyResult = (item) => ({ status: 'not_checked', matchType: null, url: '', title: '', publishedAt: '', factsFound: [], factsTotal: item.facts.length, headlineHits: 0, headlineMust: false, share: null, similarity: null, photos: [], review: null });
const notChecked = (p, items, error, kind) => ({ portalId: p.id, portal: p.domain, name: p.name || '', type: p.type, method: '', error, kind, warning: '', seconds: 0, results: Object.fromEntries(items.map((n) => [n.code, emptyResult(n)])) });

// ---------------------------------------------------------------- stored data
let operatorName = '';
async function operator() {
  if (!operatorName) { try { operatorName = (await serverApi('api/session')).operator || 'Operator'; } catch { operatorName = 'Operator'; } }
  return operatorName;
}
const LATEST = { fresh: true }; // read before changing: another computer may have changed it

async function getPortals(opts) {
  let list = await dbGet('portals', opts);
  if (!list || !list.length) { list = await serverApi('api/seed'); await dbSet('portals', list); } // the empanelled list, with what is known about each portal
  return list;
}
const getNews = async (date, opts) => (await dbGet(`news:${date}`, opts)) || { date, items: [] };
const getResults = (date, opts) => dbGet(`results:${date}`, opts);
const getReviews = async (date, opts) => (await dbGet(`reviews:${date}`, opts)) || [];

async function upsertPortal(input) {
  const list = await getPortals(LATEST);
  const { domain, name, flag } = normDomain(input.domain);
  if (!domain) throw fail("Enter the portal's web address, for example lalluram.com");
  const clash = list.find((p) => p.domain === domain && p.id !== input.id);
  if (clash) throw fail(`${domain} is already in the list (S.No. ${clash.id}).`);
  let p = list.find((x) => x.id === input.id);
  if (!p) { p = { id: list.reduce((m, x) => Math.max(m, x.id), 0) + 1, endpoints: {}, base: '', discoveredAt: '', error: '', errorKind: '', dv: 0 }; list.push(p); }
  else if (p.domain !== domain) Object.assign(p, { endpoints: {}, base: '', discoveredAt: '', error: '', errorKind: '', dv: 0 }); // address changed: look at it again
  Object.assign(p, { domain, name: String(input.name ?? name ?? p.name ?? '').trim(), flag, type: input.type === 'app' ? 'app' : 'news', active: input.active !== false });
  await dbSet('portals', list);
  return p;
}

async function importPortals(raw) {
  const parsed = await serverApi('api/parse-portals', { method: 'POST', raw }); // the function reads the Excel file
  const old = new Map((await getPortals(LATEST)).map((p) => [p.domain, p]));
  const list = parsed.map((x, i) => { const was = old.get(x.domain); return { id: i + 1, domain: x.domain, name: x.name, flag: x.flag, type: APP_DOMAINS.includes(x.domain) ? 'app' : 'news', active: was ? was.active : true, endpoints: was ? was.endpoints : {}, base: was ? was.base : '', discoveredAt: was ? was.discoveredAt : '', error: was ? was.error : '', errorKind: was ? was.errorKind || '' : '', dv: was ? was.dv || 0 : 0 }; });
  await dbSet('portals', list);
  const keep = new Set(list.map((p) => p.domain));
  return { portals: list.length, added: list.filter((p) => !old.has(p.domain)).length, removed: [...old.keys()].filter((d) => !keep.has(d)).length };
}

const cleanNews = (item) => {
  const err = validateNews(item);
  if (err) throw fail(err);
  return {
    code: item.code, title: (item.title || item.code).trim(), headline: item.headline.trim(), text: (item.text || '').trim(), url: (item.url || '').trim(),
    issuedAt: item.issuedAt, mustRule: item.mustRule === 'all' ? 'all' : 'any',
    facts: item.facts.map((f) => ({ label: f.label.trim(), must: !!f.must, aliases: f.aliases.map((a) => String(a).trim()).filter(Boolean), ...(item.anchorsNeeded ? { anchor: !!f.anchor } : {}) })),
    ...(item.anchorsNeeded ? { anchorsNeeded: Number(item.anchorsNeeded), keywords: (item.keywords || []).map(String), weak: !!item.weak } : {}),
  };
};
// several items of one day in one save (the online storage counts every save)
async function saveNews(date, items) {
  const news = await getNews(date, LATEST);
  for (const item of items.map(cleanNews)) news.items = news.items.filter((x) => x.code !== item.code).concat(item);
  await dbSet(`news:${date}`, news);
  return news;
}
async function deleteNews(date, code) {
  const news = await getNews(date, LATEST);
  news.items = news.items.filter((x) => x.code !== code);
  await dbSet(`news:${date}`, news);
  return news;
}
// the five fields typed on the page: the server turns them into what the check searches for
async function addNews({ fields, replaces, date, item }) {
  if (!fields) return saveNews(date, [item || {}]);
  const built = await serverApi('api/build-news', { method: 'POST', body: fields });
  const saved = await saveNews(fields.date, [built]);
  if (replaces && replaces.code && (replaces.date !== fields.date || replaces.code !== built.code)) await deleteNews(replaces.date, replaces.code);
  return saved;
}
async function importNews(raw) {
  const { items, errors } = await serverApi('api/parse-news', { method: 'POST', raw });
  for (const date of new Set(items.map((x) => x.date))) await saveNews(date, items.filter((x) => x.date === date).map((x) => x.item));
  return { added: items.map((x) => ({ date: x.date, code: x.item.code })), errors };
}

// ---------------------------------------------------------------- the check, driven from here
const job = { running: false, kind: '', date: '', phase: '', phaseAt: 0, done: 0, total: 0, line: '', log: [], error: '', startedAt: '', finishedAt: '', live: { checked: 0, readable: 0, unreachable: 0 } };
const jobView = () => ({ ...job, log: job.log.slice(-12) });
const setPhase = (p) => { if (job.phase !== p) { job.phase = p; job.phaseAt = Date.now(); } };
const say = (line) => { job.line = line; job.log = [...job.log, line].slice(-200); };

// codes: search only these news items (the ones ticked on the page); the day's earlier results for the others are kept
async function startRun({ date, limit, only, codes }) {
  if (job.running) throw fail('Another run is in progress.', 409);
  const all = await getNews(date, LATEST);
  if (!all.items.length) throw fail('No news has been added for this day yet.');
  const prev = await getResults(date, LATEST);
  const wanted = only === 'failed' && prev ? prev.news.map((n) => n.code) : codes;
  if (only === 'failed' && prev && !wanted.every((c) => all.items.some((i) => i.code === c))) throw fail('The news list changed after the last run. Run the full check instead.');
  const news = { ...all, items: wanted ? all.items.filter((i) => wanted.includes(i.code)) : all.items };
  if (!news.items.length) throw fail('Tick at least one news item to search for.');
  if (news.items.length > 40) throw fail('Search for at most 40 news items at a time.');
  let targets = (await getPortals(LATEST)).filter((p) => p.active);
  if (only === 'failed') {
    if (!prev) throw fail('There are no results for this day yet. Run the full check first.');
    const ids = new Set(prev.rows.filter((r) => RETRY.has(r.kind)).map((r) => r.portalId));
    if (!ids.size) throw fail('No portal is waiting for a retry.');
    targets = targets.filter((p) => ids.has(p.id));
  }
  if (limit) targets = targets.slice(0, Number(limit));
  Object.assign(job, { running: true, serverless: true, kind: 'manual', date, phase: 'preparing', phaseAt: Date.now(), done: 0, total: targets.length, line: 'Starting', log: [], error: '', startedAt: new Date().toISOString(), finishedAt: '', live: { checked: 0, readable: 0, unreachable: 0 } });
  runLoop({ date, all, news, prev, targets, only }).catch((e) => { job.error = e.message || String(e); }).finally(() => { job.running = false; job.phase = ''; job.finishedAt = new Date().toISOString(); });
  return { started: true };
}

async function runLoop({ date, all, news, prev, targets, only }) {
  const started = Date.now();
  let batch = { size: 8, parallel: 5 };
  try { batch = (await serverApi('api/info')).batch || batch; } catch { /* the defaults */ }
  const items = news.items;
  const rows = new Map();
  const learned = new Map();
  let window = null;
  for (const p of targets.filter((x) => x.type === 'app')) rows.set(p.id, notChecked(p, items, 'This is an app without article pages. Check it manually.', 'app'));
  const sites = targets.filter((x) => x.type !== 'app');
  const live = () => {
    const all = [...rows.values()];
    job.live = { checked: all.length, unreachable: all.filter((r) => RETRY.has(r.kind)).length, readable: all.filter((r) => !RETRY.has(r.kind) && r.kind !== 'app' && r.kind !== 'no_source').length };
  };
  job.done = rows.size; // apps need no request

  const send = async (list, label, phase) => {
    setPhase(phase);
    const batches = chunk(list, batch.size);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(batch.parallel, batches.length) }, async () => {
      while (next < batches.length) {
        const b = batches[next++];
        say(`${label}: ${b.slice(0, 2).map((p) => p.domain).join(', ')}${b.length > 2 ? ', …' : ''}`);
        let res = null;
        try { res = await serverApi('api/check', { method: 'POST', body: { news: items, portals: b.map((p) => ({ id: p.id, domain: p.domain, name: p.name, type: p.type, active: p.active, endpoints: p.endpoints, base: p.base, error: p.error, errorKind: p.errorKind, dv: p.dv })) } }); } catch (e) { if (e.status === 401) throw e; }
        if (res) { window = res.window; for (const r of res.rows) rows.set(r.portalId, r); for (const q of res.portals) learned.set(q.id, q); }
        else for (const p of b) rows.set(p.id, notChecked(p, items, 'The tracker server did not answer for this group of portals (network, or its time limit).', 'connection'));
        job.done += b.length;
        live();
      }
    }));
  };

  await send(sites, 'Reading', 'crawling');
  // portals that could not be reached are tried once more, after a short pause
  const again = sites.filter((p) => RETRY.has((rows.get(p.id) || {}).kind));
  if (again.length) { Object.assign(job, { done: 0, total: again.length }); setPhase('retrying'); say(`${again.length} portals could not be reached. Trying them again`); await sleep(3000); await send(again, 'Trying again', 'retrying'); }

  setPhase('report'); say('Putting the results together');
  const merged = only === 'failed' && prev ? prev.rows.map((r) => rows.get(r.portalId) || r) : [...rows.values()];
  merged.sort((a, b) => a.portalId - b.portalId);
  const seconds = Math.round((Date.now() - started) / 1000);
  // news not searched this time keep what was found for them earlier today
  const carried = ((prev && prev.news) || []).filter((n) => !items.some((i) => i.code === n.code) && all.items.some((i) => i.code === n.code));
  if (carried.length) {
    const before = new Map(prev.rows.map((r) => [r.portalId, r]));
    for (let i = 0; i < merged.length; i++) {
      const was = before.get(merged[i].portalId);
      merged[i] = { ...merged[i], results: { ...merged[i].results, ...Object.fromEntries(carried.map((n) => [n.code, (was && was.results[n.code]) || emptyResult(n)])) } };
    }
  }
  const listed = all.items.map((i) => (items.includes(i) ? { code: i.code, title: i.title, headline: i.headline, url: i.url, issuedAt: i.issuedAt, facts: i.facts.map((x) => ({ label: x.label, must: x.must })) } : carried.find((n) => n.code === i.code))).filter(Boolean);
  const results = {
    date, generatedAt: new Date().toISOString(), window: window || (prev && prev.window) || { since: '', until: '' },
    news: listed,
    rows: merged,
    runs: [...((prev && prev.runs) || []), { at: new Date().toISOString(), kind: only === 'failed' ? 'manual (retry)' : 'manual', portals: merged.length, seconds, phases: { crawl: seconds } }].slice(-20),
    shared: (prev && prev.shared) || null, shareError: '',
  };
  // saved with a few tries: minutes of checking must not be lost to one failed request
  for (let attempt = 1; ; attempt++) {
    try { await dbSet(`results:${date}`, results); break; } catch (e) {
      if (attempt >= 3 || e.status === 401) throw new Error(`The check finished but the results could not be saved: ${e.message}`);
      await sleep(3000 * attempt);
    }
  }
  // what was learned about each portal's feeds and search box is kept for the next check (if this fails it is simply learned again)
  try {
    const portals = await getPortals(LATEST);
    for (const p of portals) { const q = learned.get(p.id); if (q) Object.assign(p, { endpoints: q.endpoints, base: q.base, error: q.error, errorKind: q.errorKind, dv: q.dv, discoveredAt: new Date().toISOString() }); }
    await dbSet('portals', portals);
  } catch { /* not worth failing the check for */ }
}

// ---------------------------------------------------------------- the pages' questions
async function state(date) {
  const today = istDate();
  const d = date || today;
  const resultDates = (await dbKeys('results:')).map((k) => String(k).slice(8));
  const newsDates = (await dbKeys('news:')).map((k) => String(k).slice(5));
  const results = await getResults(d);
  const reviews = await getReviews(d);
  return {
    mode: 'serverless', serverless: true, storageCloud: storage.cloud, storageNeedsPassword: storage.needsPassword, storagePersistent: storage.persistent, today, date: d,
    dates: [...new Set([today, ...resultDates, ...newsDates])].sort().reverse(), operator: await operator(), news: (await getNews(d)).items,
    results: results ? applyReviews(structuredClone(results), reviews) : null, job: jobView(),
    schedule: { runTimes: [], finalTime: '', lastRun: '', next: 'on demand', finalDoneToday: false, retryAfter: '' },
    settings: { schedule: { runTimes: [], finalTime: '' }, retention: { proofDays: 0, reportDays: 0, resultsDays: 0 }, auth: { requirePassword: false }, share: { enabled: false, when: 'final', to: [], from: '', ready: false, smtp: { host: '', port: 587, secure: false, user: '', pass: '', hasPass: false } } },
  };
}

async function history() {
  const dates = new Set([...(await dbKeys('results:')).map((k) => String(k).slice(8)), ...(await dbKeys('news:')).map((k) => String(k).slice(5))]);
  return Promise.all([...dates].sort().reverse().map(async (date) => {
    const items = (await getNews(date)).items;
    const res = await getResults(date);
    if (!res) return { date, results: false, newsCount: items.length, codes: items.map((n) => n.code), news: [], runs: [], shared: null, portals: 0, unreachable: 0, generatedAt: '' };
    applyReviews(res, await getReviews(date));
    return {
      date, results: true, newsCount: res.news.length, codes: res.news.map((n) => n.code), generatedAt: res.generatedAt, portals: res.rows.length,
      unreachable: res.rows.filter((r) => RETRY.has(r.kind)).length, shared: null, runs: (res.runs || []).slice().reverse(),
      news: res.news.map((n) => { const c = { published: 0, not_sure: 0, not_published: 0, not_checked: 0 }; for (const r of res.rows) { const m = r.results[n.code]; if (m) c[m.status]++; } return { code: n.code, title: n.title, ...c, checked: res.rows.length - c.not_checked }; }),
    };
  }));
}

// What the report needs from each result (the rest would only make the request larger than Vercel allows).
const forReport = (results) => ({ ...results, rows: results.rows.map((r) => ({ portalId: r.portalId, portal: r.portal, name: r.name, type: r.type, method: r.method, error: r.error, kind: r.kind, warning: r.warning, seconds: r.seconds, results: Object.fromEntries(Object.entries(r.results).map(([c, m]) => [c, { status: m.status, matchType: m.matchType, url: m.url, title: m.title, publishedAt: m.publishedAt, factsFound: m.factsFound, factsTotal: m.factsTotal, review: m.review || null, photos: [] }])) })) });

export async function downloadReport(date) {
  const results = await getResults(date);
  if (!results) throw new Error('No results for this day.');
  const body = await gzip({ results: forReport(applyReviews(structuredClone(results), await getReviews(date))) }); // compressed: Vercel limits the size of a request
  const r = await fetch('api/report', { method: 'POST', credentials: 'same-origin', headers: { 'X-Tracker': '1', 'Content-Type': 'application/octet-stream' }, body });
  if (r.status === 401) window.dispatchEvent(new Event('tracker:signedout'));
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || (r.status === 413 ? 'The results are too large for one report. Check fewer portals at a time.' : 'The report could not be made.')); }
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url; a.download = `CM_news_tracking_${date}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const NOT_ONLINE = 'This is not available in the online (Vercel) version: there is no schedule, no e-mail and no stored photos there.';

export async function localApi(path, { method = 'GET', body, raw } = {}) {
  const [p, qs] = path.split('?');
  const query = new URLSearchParams(qs || '');
  if (/^api\/(session|login|logout|seed|info)$/.test(p)) { if (/login|logout/.test(p)) { operatorName = ''; forget(); } return NOT_LOCAL; }
  if (p === 'api/state') return state(query.get('date'));
  if (p === 'api/job') return jobView();
  if (p === 'api/history') return history();
  if (p === 'api/run' && method === 'POST') return startRun(body || {});
  if (p === 'api/portals' && method === 'GET') return getPortals();
  if (p === 'api/portals' && method === 'POST') return upsertPortal(body || {});
  if (p === 'api/portals/import') return importPortals(raw);
  const del = /^api\/portals\/(\d+)$/.exec(p);
  if (del && method === 'DELETE') { const list = await getPortals(LATEST); const next = list.filter((x) => x.id !== Number(del[1])); if (next.length === list.length) throw fail('Portal not found.'); await dbSet('portals', next); return { deleted: true }; }
  if (p === 'api/news' && method === 'POST') return addNews(body || {});
  if (p === 'api/news/import') return importNews(raw);
  const delNews = /^api\/news\/(\d{4}-\d\d-\d\d)\/(.+)$/.exec(p);
  if (delNews && method === 'DELETE') return deleteNews(delNews[1], decodeURIComponent(delNews[2]));
  if (p === 'api/review' && method === 'POST') {
    const b = body || {};
    if (!['approved', 'rejected', null].includes(b.decision)) throw fail('Decision must be approved, rejected or null.');
    const list = (await getReviews(b.date, LATEST)).filter((x) => !(x.code === b.code && x.portalId === b.portalId && x.url === b.url));
    if (b.decision) list.push({ code: String(b.code), portalId: Number(b.portalId), url: String(b.url), decision: b.decision, note: String(b.note || '').slice(0, 300), by: await operator(), at: new Date().toISOString() });
    await dbSet(`reviews:${b.date}`, list);
    return { saved: true };
  }
  if (/^api\/(settings|share|storage|cleanup)/.test(p)) throw fail(NOT_ONLINE);
  return NOT_LOCAL;
}
