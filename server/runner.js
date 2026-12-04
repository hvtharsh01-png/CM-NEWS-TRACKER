// The jobs: discover portals, run the tracking, share the results, and the built-in schedule.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./store');
const { Fetcher, PortalError, limitedView, discover, collect, crawlWindow, publicHost, anyReachable } = require('./crawl');
const { compile, bestMatch, empty, relevant } = require('./match');
const { takePhotos, launchState } = require('./browser');
const { buildExcel, sendMail, shareReady } = require('./report');
const { cleanup } = require('./cleanup');
const keepAwake = require('./keepAwake');
const { DATA, readJson, writeJson, ist, pool, sleep } = require('./util');

// Portals that could not be read for a reason that may pass (network, a slow site): tried again.
const RETRY_KINDS = new Set(['connection', 'dead', 'crawl_error']);

// ---- log (data/logs/tracker.log, kept under ~2 MB)
function log(msg) {
  const file = path.join(DATA, 'logs', 'tracker.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { if (fs.statSync(file).size > 2e6) fs.renameSync(file, file + '.1'); } catch { /* first line */ }
  const line = `${ist().iso.replace('T', ' ').slice(0, 19)} ${msg}`;
  fs.appendFileSync(file, line + '\n');
  if (!process.env.TRACKER_QUIET) console.log(line);
}

// ---- one job at a time; the web page polls this
// phase: preparing | waiting (no internet) | discovering | crawling | retrying | photos | report
const job = { running: false, kind: '', date: '', phase: '', phaseAt: 0, done: 0, total: 0, line: '', log: [], error: '', startedAt: '', finishedAt: '', live: { checked: 0, readable: 0, unreachable: 0 } };
async function exclusive(kind, fn) {
  if (job.running) throw new Error('Another run is in progress. Wait for it to finish.');
  Object.assign(job, { running: true, kind, date: '', phase: 'preparing', phaseAt: Date.now(), done: 0, total: 0, line: 'Starting', log: [], error: '', startedAt: new Date().toISOString(), finishedAt: '', live: { checked: 0, readable: 0, unreachable: 0 } });
  // phaseAt: when the current step began, so the page can estimate the time left even if it was opened mid-run
  const progress = (done, total, line, phase) => { Object.assign(job, { done, total, line }); if (phase && phase !== job.phase) { job.phase = phase; job.phaseAt = Date.now(); } job.log = [...job.log, line].slice(-200); };
  try { return await fn(progress); } catch (e) { job.error = e.message; log(`${kind} FAILED: ${e.stack || e.message}`); throw e; } finally { job.running = false; job.phase = ''; job.finishedAt = new Date().toISOString(); }
}

// ---- is the network up? Waits (up to crawl.offlineWaitMinutes) instead of marking every portal as failed.
async function waitForNetwork(cfg, portals, progress) {
  const news = portals.filter((p) => p.type === 'news');
  const known = news.filter((p) => Object.keys(p.endpoints || {}).length);
  const pool_ = known.length >= 3 ? known : news;
  const step = Math.max(1, Math.floor(pool_.length / 8));
  const sample = pool_.filter((_, i) => i % step === 0).slice(0, 8).map((p) => (/^https?:\/\//.test(p.domain) ? p.domain : `https://${p.domain}/`));
  const probes = [...sample, 'https://www.google.com/generate_204'];
  const until = Date.now() + (cfg.crawl.offlineWaitMinutes || 0) * 60e3;
  for (;;) {
    if (await anyReachable(probes, cfg)) return;
    if (Date.now() >= until) throw Object.assign(new Error('There is no internet connection from this server: none of the test addresses answered. The check will be tried again in ten minutes.'), { code: 'OFFLINE' });
    progress(0, 0, 'No internet connection from this server. Waiting and trying again every 30 seconds', 'waiting');
    await sleep(30000);
  }
}

// ---- discovery: new portals; failed ones every run (cheap: a dead site fails at once); the rest again after crawl.rediscoverDays
async function discoverPortals(cfg, f, { refresh = false, ids = null, progress = () => {} } = {}) {
  const now = Date.now();
  const stale = (p) => {
    if (refresh || !p.discoveredAt) return true;
    if ((p.dv || 0) < cfg.crawl.discoveryVersion) return true; // discovery learned something new (menus, site search): look at every portal again
    if (Object.keys(p.endpoints || {}).length) return now - new Date(p.discoveredAt) > cfg.crawl.rediscoverDays * 864e5;
    return p.errorKind === 'no_source' ? now - new Date(p.discoveredAt) > 864e5 : true; // could not connect: try again now
  };
  const todo = store.getPortals().filter((p) => p.active && p.type === 'news' && (!ids || ids.has(p.id)) && stale(p));
  let n = 0;
  const found = await pool(todo, cfg.crawl.concurrency, async (p) => {
    const d = await discover(f, p.domain, cfg);
    progress(++n, todo.length, `Discovering ${p.domain}: ${Object.keys(d.endpoints).join(', ') || d.error}`, 'discovering');
    return { id: p.id, ...d };
  });
  const list = store.getPortals(); // re-read: the list may have been edited on the web page meanwhile
  for (const d of found) {
    const p = d && list.find((x) => x.id === d.id);
    if (p) Object.assign(p, { base: d.base || '', endpoints: d.endpoints || {}, error: d.error || '', errorKind: d.kind || '', discoveredAt: new Date().toISOString(), dv: cfg.crawl.discoveryVersion });
  }
  if (found.length) store.savePortals(list);
  return { portals: todo.length, readable: found.filter((d) => d && d.endpoints && Object.keys(d.endpoints).length).length };
}

// ---- the run
// only: 'failed' runs just the portals that could not be reached in the last run of the day.
// The PC is kept awake for the length of a check (see keepAwake.js).
async function runTracking(cfg, date, opts = {}) {
  const awake = cfg.keepAwake === false ? null : keepAwake.start();
  try { return await runChecks(cfg, date, opts); } finally { if (awake) awake.stop(); }
}
async function runChecks(cfg, date, { limit = null, kind = 'manual', only = null, progress = () => {} } = {}) {
  const started = Date.now();
  job.date = date; // the day being checked (the page may be showing another day)
  const news = store.getNews(date);
  if (!news.items.length) throw new Error('No news has been added for this day. Add it under News to track.');
  const compiled = news.items.map(compile);
  const { since, until } = crawlWindow(compiled.map((n) => n.issued), cfg);
  const prev = store.getResults(date);

  let onlyIds = null;
  if (only === 'failed') {
    if (!prev) throw new Error('There are no results for this day yet. Run the full check first.');
    if (prev.news.map((n) => n.code).sort().join() !== compiled.map((n) => n.code).sort().join()) throw new Error('The news list changed after the last run. Run the full check instead.');
    onlyIds = new Set(prev.rows.filter((r) => RETRY_KINDS.has(r.kind) || (r.kind === undefined && r.results && Object.values(r.results).every((m) => m.status === 'not_checked') && r.type !== 'app')).map((r) => r.portalId));
    if (!onlyIds.size) throw new Error('No portal is waiting for a retry.');
  }
  const pick = (list) => { let act = list.filter((p) => p.active); if (onlyIds) act = act.filter((p) => onlyIds.has(p.id)); return limit ? act.slice(0, limit) : act; };
  const hash = store.newsHash(news.items);
  const cache = readJson(store.P.seen(date), {});
  const seen = new Set(cache.hash === hash ? cache.urls : []);
  const phases = {};
  let f = new Fetcher(cfg);
  let rows;
  const live = job.live = { checked: 0, readable: 0, unreachable: 0 };

  // One portal: collect its articles and match every news item. Never throws.
  const checkPortal = async (p, fetcher, conf = cfg) => {
    const t = Date.now();
    const row = { portalId: p.id, portal: p.domain, name: p.name || '', type: p.type, method: '', error: '', kind: '', warning: '', seconds: 0, results: {} };
    const skip = (why, k) => { row.error = why; row.kind = k; for (const nw of compiled) row.results[nw.code] = empty(nw, 'not_checked'); };
    if (p.type === 'app') skip('This is an app without article pages. Check it manually.', 'app');
    else if (!Object.keys(p.endpoints || {}).length) skip(p.error || 'The portal could not be read.', p.errorKind || 'no_source');
    else {
      try {
        const c = await collect(fetcher, p, since, until, conf, seen, compiled);
        row.method = Object.entries(c.stats).map(([k, v]) => `${k}: ${v}`).join('; ');
        row.warning = [c.warning, limitedView(p.endpoints)].filter(Boolean).join(' ');
        for (const nw of compiled) row.results[nw.code] = bestMatch(nw, c.articles, cfg);
        const byUrl = new Map(c.articles.map((a) => [a.url, a]));
        // A page read from a sitemap can turn out (once opened) to be dated outside the window; it is then no longer in c.articles. Treat it as irrelevant, never crash.
        for (const u of c.read) { const a = byUrl.get(u); if (!a || !relevant(compiled, a)) seen.add(u); }
      } catch (e) {
        if (e instanceof PortalError) skip(e.message, e.kind); else skip(`Crawl failed: ${e.message}`, 'crawl_error');
      }
    }
    row.seconds = Math.round((Date.now() - t) / 100) / 10;
    return row;
  };
  const tally = (row) => { live.checked++; if (row.kind === 'app' || row.kind === 'no_source') return; if (RETRY_KINDS.has(row.kind)) live.unreachable++; else live.readable++; };

  try {
    progress(0, 0, 'Checking the internet connection', 'preparing');
    await waitForNetwork(cfg, pick(store.getPortals()), progress);

    let t = Date.now();
    await discoverPortals(cfg, f, { ids: new Set(pick(store.getPortals()).map((p) => p.id)), progress });
    phases.discover = Math.round((Date.now() - t) / 1000);

    t = Date.now();
    const portals = pick(store.getPortals());
    let n = 0;
    rows = await pool(portals, cfg.crawl.concurrency, async (p) => {
      const row = await checkPortal(p, f);
      tally(row);
      progress(++n, portals.length, `Checked ${p.domain}`, 'crawling');
      return row;
    });
    rows = rows.filter((r) => r && r.portalId);

    // Portals that could not be reached are tried again once, after a pause, with fresh connections.
    for (let pass = 1; pass <= cfg.crawl.retryPasses; pass++) {
      const redo = rows.filter((r) => RETRY_KINDS.has(r.kind));
      if (!redo.length) break;
      progress(0, redo.length, `${redo.length} portals could not be reached. Trying them again`, 'retrying');
      await sleep(cfg.crawl.retryDelayMs);
      await f.close();
      // The second try is quick: a site that is down should not hold the run, and a site that was only slow gets a calmer second chance.
      const retryCfg = { ...cfg, crawl: { ...cfg.crawl, portalBudgetMs: 30000, discoverBudgetMs: 20000, timeoutMs: 10000 } };
      f = new Fetcher(retryCfg);
      await discoverPortals(retryCfg, f, { ids: new Set(redo.map((r) => r.portalId)), progress });
      let m = 0;
      const again = await pool(redo, cfg.crawl.concurrency, async (r) => {
        const p = store.getPortals().find((x) => x.id === r.portalId);
        const row = p ? await checkPortal(p, f, retryCfg) : r;
        progress(++m, redo.length, `Tried again: ${r.portal}`, 'retrying');
        return row;
      });
      const byId = new Map(again.filter((x) => x && x.portalId).map((x) => [x.portalId, x]));
      rows = rows.map((r) => byId.get(r.portalId) || r);
      live.unreachable = rows.filter((r) => RETRY_KINDS.has(r.kind)).length;
      live.readable = rows.filter((r) => !RETRY_KINDS.has(r.kind) && r.kind !== 'app' && r.kind !== 'no_source').length;
    }
    phases.crawl = Math.round((Date.now() - t) / 1000);
  } finally { await f.close(); }

  if (onlyIds) { // merge the retried portals into the earlier results
    const byId = new Map(rows.map((r) => [r.portalId, r]));
    rows = prev.rows.map((r) => byId.get(r.portalId) || r);
  }

  // Photos are taken after the results are saved, so the page shows the results at once. An article photographed
  // in an earlier run today is not re-shot.
  const old = new Map();
  for (const r of (prev && prev.rows) || []) for (const [code, m] of Object.entries(r.results)) if (m.url && (m.photos || []).length) old.set(`${code}|${r.portalId}|${m.url}`, m.photos);
  const jobs = [];
  for (const row of rows) {
    for (const nw of compiled) {
      const m = row.results[nw.code];
      if (!m.url || !['published', 'not_sure'].includes(m.status)) continue;
      if ((m.photos || []).length) continue; // kept from the earlier run (merge mode)
      if (!/^https?:\/\//.test(m.url) || !(await publicHost(new URL(m.url).hostname, cfg))) continue;
      const had = old.get(`${nw.code}|${row.portalId}|${m.url}`);
      if (had && had.every((x) => fs.existsSync(path.join(store.P.proofDir(date), x)))) { m.photos = had; continue; }
      const slug = row.portal.toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
      jobs.push({ key: `${nw.code}_${String(row.portalId).padStart(3, '0')}_${slug}`, url: m.url, m, needles: nw.facts.filter((x) => m.factsFound.includes(x.label)).flatMap((x) => x.aliases) });
    }
  }

  const results = {
    date, generatedAt: new Date().toISOString(), window: { since: since.toISOString(), until: until.toISOString() },
    news: news.items.map((i) => ({ code: i.code, title: i.title, headline: i.headline, url: i.url, issuedAt: i.issuedAt, facts: i.facts.map((x) => ({ label: x.label, must: x.must })) })),
    rows,
    runs: [...((prev && prev.runs) || []), { at: new Date().toISOString(), kind: onlyIds ? `${kind} (retry)` : kind, portals: rows.length, seconds: Math.round((Date.now() - started) / 1000), phases }].slice(-20),
    shared: (prev && prev.shared) || null, shareError: '',
  };
  store.applyReviews(results, store.getReviews(date));
  store.saveResults(date, results);
  writeJson(store.P.seen(date), { hash, urls: [...seen] });

  if (jobs.length && cfg.photos.enabled) {
    const t = Date.now();
    progress(0, jobs.length, `Results are saved. Taking photos of ${jobs.length} articles`, 'photos');
    try {
      const { shots, errors } = await takePhotos(jobs, store.P.proofDir(date), cfg, (d, tot) => progress(d, tot, `Photos: ${d} of ${tot}`, 'photos'));
      for (const j of jobs) j.m.photos = shots[j.key] || [];
      if (errors.length) { results.runs.at(-1).photoFailures = errors.length; log(`Photos: ${errors.length} of ${jobs.length} could not be taken. First reason: ${errors[0]}`); }
    } catch (e) { log(`Photos failed: ${e.message}`); }
    phases.photos = Math.round((Date.now() - t) / 1000);
    results.runs.at(-1).seconds = Math.round((Date.now() - started) / 1000);
    store.applyReviews(results, store.getReviews(date));
    store.saveResults(date, results);
  }
  progress(rows.length, rows.length, 'Writing the Excel report', 'report');
  await buildExcel(results);
  await buildExcel(results, { photos: false });
  if (launchState.sandbox === false) log('WARNING: the browser ran without its sandbox. Run the tracker under a normal Windows account, not SYSTEM or an administrator.');
  const slow = [...rows].sort((a, b) => b.seconds - a.seconds).slice(0, 5).map((r) => `${r.portal} ${r.seconds}s`).join(', ');
  const unreachable = rows.filter((r) => RETRY_KINDS.has(r.kind)).length;
  log(`${kind} run for ${date}: ${rows.length} portals in ${results.runs.at(-1).seconds}s (discover ${phases.discover || 0}s, crawl ${phases.crawl || 0}s, photos ${phases.photos || 0}s); ${unreachable} unreachable; slowest: ${slow}; ` + news.items.map((i) => `${i.code} published on ${rows.filter((r) => r.results[i.code].status === 'published').length}`).join(', '));
  return results;
}

// ---- sharing
const baseUrl = (cfg) => `http://${os.hostname()}:${cfg.port}/`;
async function share(cfg, date) {
  const results = store.applyReviews(store.getResults(date) || (() => { throw new Error('There are no results for this day yet.'); })(), store.getReviews(date));
  await buildExcel(results); // include the operator's latest decisions
  await buildExcel(results, { photos: false }); // the small one is what is attached to the e-mail
  try {
    results.shared = await sendMail(store.getSettings(), results, baseUrl(cfg));
    results.shareError = '';
    log(`Results for ${date} e-mailed to ${results.shared.to.join(', ')}`);
  } catch (e) { results.shareError = e.message; store.saveResults(date, results); log(`Sharing FAILED: ${e.message}`); throw e; }
  store.saveResults(date, results);
  return results.shared;
}

// ---- schedule (India time). A ticker calls tick() every 30 seconds.
const effectiveSchedule = (cfg) => store.getSettings().schedule || cfg.schedule;
async function tick(cfg, now = new Date()) {
  const s = effectiveSchedule(cfg);
  const t = ist(now);
  const st = readJson(store.P.schedule(), {});
  st.lastTick = t.iso;
  if (st.cleanedOn !== t.date) { // once a day: delete old photos, reports and caches
    st.cleanedOn = t.date;
    try { const c = cleanup(cfg, now); if (c.removed) log(`Cleanup: removed ${c.removed} old items (${Math.round(c.bytes / 1048576)} MB)`); } catch (e) { log(`Cleanup failed: ${e.message}`); }
  }
  writeJson(store.P.schedule(), st);
  if (job.running || !store.getNews(t.date).items.length) return null; // nothing to track yet: the slot stays due
  if (st.retryAfter && now.getTime() < st.retryAfter) return null;       // no internet earlier: wait before trying again
  const due = [...s.runTimes].sort().filter((x) => x <= t.hm).pop();
  let kind = null;
  if (s.finalTime && t.hm >= s.finalTime && st.finalDone !== t.date) kind = 'final';
  else if (due && st.slotDone !== `${t.date} ${due}` && st.finalDone !== t.date) kind = 'scheduled';
  if (!kind) return null;
  // mark first, so a failing run is not retried every 30 seconds
  const before = { finalDone: st.finalDone, slotDone: st.slotDone };
  if (kind === 'final') st.finalDone = t.date;
  if (due) st.slotDone = `${t.date} ${due}`;
  st.lastRun = t.iso;
  writeJson(store.P.schedule(), st);
  try {
    await exclusive(kind, (progress) => runTracking(cfg, t.date, { kind, progress }));
    const sh = store.getSettings().share;
    if (sh.enabled && shareReady(store.getSettings()) && (kind === 'final' || sh.when === 'every')) await share(cfg, t.date).catch(() => {});
  } catch (e) {
    if (e && e.code === 'OFFLINE') { // nothing was checked: give the slot back and try again in ten minutes
      Object.assign(st, before, { retryAfter: now.getTime() + 10 * 60e3 });
      writeJson(store.P.schedule(), st);
    }
  }
  return kind;
}

function scheduleInfo(cfg, now = new Date()) {
  const s = effectiveSchedule(cfg);
  const st = readJson(store.P.schedule(), {});
  const t = ist(now);
  const all = [...s.runTimes, s.finalTime].filter(Boolean).sort();
  return { runTimes: s.runTimes, finalTime: s.finalTime, lastRun: st.lastRun || '', next: all.find((x) => x > t.hm) || `${all[0]} tomorrow`, finalDoneToday: st.finalDone === t.date, retryAfter: st.retryAfter && st.retryAfter > now.getTime() ? new Date(st.retryAfter).toISOString() : '' };
}

module.exports = { job, exclusive, discoverPortals, runTracking, share, tick, scheduleInfo, log, baseUrl, RETRY_KINDS };
