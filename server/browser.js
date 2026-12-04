// Headless Chrome / Edge. Two jobs: photos (screenshots) of matched articles, and reading portals
// that refuse plain requests. Uses a browser already installed on the server; nothing is downloaded.
'use strict';
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { pool } = require('./util');

// The browser opens hundreds of outside websites, so it runs inside Chrome's own sandbox.
// Only if the sandbox cannot start (for example under a root / SYSTEM account) is it started without one,
// and that is reported by the health check.
const launchState = { sandbox: null };
async function launch(cfg) {
  const opts = { headless: true };
  if (cfg.crawl.proxy) opts.proxy = { server: cfg.crawl.proxy };
  let last;
  for (const chromiumSandbox of [true, false]) {
    for (const channel of [...cfg.browser.channels, undefined]) { // undefined = Playwright's own Chromium, if installed
      try { const b = await chromium.launch({ ...opts, channel, chromiumSandbox }); launchState.sandbox = chromiumSandbox; return b; } catch (e) { last = e; }
    }
  }
  throw new Error(`No browser could be started. Install Google Chrome or Microsoft Edge on the server. (${String(last && last.message).split('\n')[0]})`);
}

// Reads a portal the way a visitor's browser does: open the home page once, then fetch the
// portal's own feeds and pages from inside that page.
class BrowserReader {
  constructor(cfg) { this.cfg = cfg; this.pages = new Map(); this.queues = new Map(); this.failed = false; this.launching = null; }

  // Reads of one portal go one at a time (they share one page); different portals are read in parallel.
  fetch(url) {
    let origin;
    try { origin = new URL(url).origin; } catch { return Promise.resolve(null); }
    const run = (this.queues.get(origin) || Promise.resolve()).then(() => this._fetch(url, origin)).catch(() => null);
    this.queues.set(origin, run);
    return run;
  }

  async _start() {
    if (!this.launching) {
      this.launching = (async () => {
        this.browser = await launch(this.cfg);
        this.ctx = await this.browser.newContext({ locale: 'hi-IN', viewport: { width: 1366, height: 768 } });
      })();
    }
    await this.launching;
  }

  async _fetch(url, origin) {
    if (this.failed) return null;
    try { await this._start(); } catch { this.failed = true; return null; }
    let page = this.pages.get(origin);
    try {
      if (!page) {
        const limit = this.cfg.crawl.browserPages || 12;
        if (this.pages.size >= limit) { const [k, old] = this.pages.entries().next().value; this.pages.delete(k); await old.close().catch(() => {}); }
        page = await this.ctx.newPage();
        await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(1500); // lets a bot-check page finish and set its cookies
        this.pages.set(origin, page);
      }
      return await page.evaluate(async (u) => {
        const res = await fetch(u, { credentials: 'include' });
        return { status: res.status, url: res.url, type: res.headers.get('content-type') || '', text: await res.text() };
      }, url);
    } catch {
      this.pages.delete(origin);
      if (page) await page.close().catch(() => {});
      return null;
    }
  }

  async close() {
    await Promise.all([...this.queues.values()].map((q) => q.catch(() => {})));
    if (this.browser) await this.browser.close().catch(() => {});
    this.browser = null; this.launching = null; this.pages.clear(); this.queues.clear();
  }
}

// Hide pop-ups and floating ads, but keep the portal's own top bar (it identifies the site in the photo).
const HIDE_OVERLAYS = () => {
  for (const el of document.querySelectorAll('body *')) {
    if (getComputedStyle(el).position !== 'fixed' || !el.offsetHeight) continue;
    const r = el.getBoundingClientRect();
    if (r.top > 90 || r.height > innerHeight * 0.3) el.style.visibility = 'hidden';
  }
};
const FIND_PASSAGE = (needles) => {
  const els = [...document.querySelectorAll('article p, article h2, article h3, main p, main h2, main h3, p')];
  const hit = els.find((e) => needles.some((n) => e.innerText && e.innerText.includes(n)));
  if (!hit) return false;
  window.scrollTo(0, hit.getBoundingClientRect().top + window.scrollY - 120);
  return true;
};

// jobs: [{ key, url, needles: [wording, ...] }]  ->  { shots: { key: [file names] }, errors: [message, ...] }
// Several articles are photographed at the same time; onProgress(done, total) is called after each one.
// A failed photo never stops the run, but it is counted and its reason returned (never swallowed), and a browser
// that crashed part-way is started again.
async function takePhotos(jobs, dir, cfg, onProgress = () => {}) {
  const shots = {};
  const errors = [];
  if (!jobs.length) return { shots, errors };
  fs.mkdirSync(dir, { recursive: true });
  const p = cfg.photos || {};
  const shot = { type: 'jpeg', quality: p.quality || 70 };
  const open = async () => {
    const br = await launch(cfg);
    const cx = await br.newContext({ locale: 'hi-IN', viewport: { width: cfg.browser.width, height: cfg.browser.height } });
    await cx.route('**/*', (route) => (route.request().resourceType() === 'media' ? route.abort() : route.continue())); // no video: it only slows the page
    return { br, cx };
  };
  let cur = await open();
  let restarting = null;
  const ensure = async () => { // one restart at a time, however many photos notice the crash together
    if (cur.br.isConnected()) return cur;
    if (!restarting) restarting = open().then((n) => { cur = n; restarting = null; return n; }, (e) => { restarting = null; throw e; });
    return restarting;
  };
  let done = 0;
  await pool(jobs, p.concurrency || 4, async (job) => {
    shots[job.key] = [];
    let page;
    try {
      const { cx } = await ensure();
      page = await cx.newPage();
      for (let attempt = 1; ; attempt++) { // the network was suspended or changed for a moment (a PC waking up): one more try
        try { await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 30000 }); break; } catch (e) {
          if (attempt >= 2 || !/ERR_NETWORK_IO_SUSPENDED|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED/.test(String(e && e.message))) throw e;
          await page.waitForTimeout(3000);
        }
      }
      await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(p.settleMs || 1200);
      await page.evaluate(HIDE_OVERLAYS);
      const h1 = page.locator('h1').first();
      if (await h1.count()) { await h1.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {}); await page.evaluate(() => window.scrollBy(0, -60)); }
      const f1 = `${job.key}_headline.jpg`;
      await page.screenshot({ path: path.join(dir, f1), ...shot });
      shots[job.key].push(f1);
      if (await page.evaluate(FIND_PASSAGE, job.needles || [])) {
        const f2 = `${job.key}_passage.jpg`;
        await page.screenshot({ path: path.join(dir, f2), ...shot });
        shots[job.key].push(f2);
      }
    } catch (e) { errors.push(String((e && e.message) || e).split(String.fromCharCode(10))[0].slice(0, 160)); } finally { if (page) await page.close().catch(() => {}); onProgress(++done, jobs.length); }
  });
  await cur.br.close().catch(() => {});
  return { shots, errors };
}

module.exports = { launch, launchState, BrowserReader, takePhotos };
