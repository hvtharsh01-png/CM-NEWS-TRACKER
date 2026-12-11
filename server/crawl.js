// Discovery and crawl.
//
// For each portal we look for, in this order of usefulness:
//   1. WordPress API   -> every post in the time window, with full text
//   2. News sitemaps   -> every URL of the last ~48 h with title and publish time (robots.txt lists them)
//   3. RSS feed        -> latest items, often with full text
//   4. Regional section-> links on the portal's Chhattisgarh page (or, failing that, on its home page)
// Candidate articles without text are then fetched (related-looking ones first, capped per portal).
//
// Resilience: a site that does not answer is skipped quickly (circuit breaker), a portal that could not be
// read at all is reported as "not checked - connection", never as "not published", and is tried again.
'use strict';
const cheerio = require('cheerio');
const { XMLParser } = require('fast-xml-parser');
const undici = require('undici');
const { cleanText, parseDate, pool, sleep, ist, nfc } = require('./util');

const xml = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, trimValues: true,
  isArray: (name) => ['url', 'sitemap', 'item', 'entry'].includes(name),
});
const txt = (v) => nfc((v == null ? '' : typeof v === 'object' ? String(v['#text'] ?? '') : String(v)).trim());
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return String(s); } }; // a malformed %-escape must not fail a whole portal

// kind: 'connection' (could not be reached / blocked) | 'dead' (the domain does not exist) | 'no_source' | 'crawl_error' | 'internal'
class PortalError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }

// The portal list is typed in by operators. Without this check, anyone with access could make the
// server fetch addresses inside the office network. Internal and loopback addresses are refused.
const dns = require('dns').promises;
const net = require('net');
const isPrivate = (ip) => (net.isIPv4(ip)
  ? /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)
  : /^(::1?$|f[cd]|fe[89ab]|::ffff:(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/i.test(ip));
const hostCache = new Map();
async function publicHost(hostname, cfg) {
  if (cfg.crawl.allowPrivateAddresses) return true;
  const h = String(hostname).replace(/^\[|\]$/g, '').toLowerCase();
  if (hostCache.has(h)) return hostCache.get(h);
  let ok;
  if (net.isIP(h)) ok = !isPrivate(h);
  else if (h === 'localhost' || !h.includes('.') || /\.(local|internal|lan|intranet)$/.test(h)) ok = false;
  else {
    try { const found = await dns.lookup(h, { all: true }); ok = found.length > 0 && found.every((x) => !isPrivate(x.address)); } catch { ok = true; } // unresolvable here (e.g. behind a proxy): the request decides
  }
  hostCache.set(h, ok);
  return ok;
}

// 'ok' | 'dead' (the name does not exist) | 'temp' (the resolver did not answer: may be our network)
async function resolveState(hostname, cfg) {
  if (cfg.crawl.proxy || cfg.crawl.allowPrivateAddresses || net.isIP(hostname)) return 'ok'; // behind a proxy the proxy resolves names
  try { await dns.lookup(hostname); return 'ok'; } catch (e) { return e.code === 'ENOTFOUND' ? 'dead' : 'temp'; }
}

// Is the network up at all? True if any of the addresses answers with any HTTP response (even 403).
async function anyReachable(urls, cfg) {
  const dispatcher = cfg.crawl.proxy ? new undici.ProxyAgent(cfg.crawl.proxy) : new undici.Agent({ connect: { timeout: 8000 } });
  try {
    const answers = await Promise.all(urls.map(async (u) => {
      try {
        const r = await undici.fetch(u, { dispatcher, redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': cfg.crawl.userAgent } });
        await r.body?.cancel().catch(() => {});
        return true;
      } catch { return false; }
    }));
    return answers.some(Boolean);
  } finally { await dispatcher.close().catch(() => {}); }
}

// HTTP access for one run. Plain requests first; a portal that refuses them (403 and the like, or a
// bot-check page) is read through the headless browser instead, and remembered for the rest of the run.
class Fetcher {
  constructor(cfg) {
    this.cfg = cfg;
    this.dispatcher = cfg.crawl.proxy ? new undici.ProxyAgent(cfg.crawl.proxy) : new undici.Agent({ connect: { timeout: 10000 }, connections: (cfg.crawl.perPortal || 4) + 2 });
    this.browser = cfg.crawl.browserFallback ? new (require('./browser').BrowserReader)(cfg) : null; // loaded only when used: a serverless function has no Chrome
    this.viaBrowser = new Set();
    this.hosts = new Map(); // host -> { ok, fail, streak, dead }: how each site answered in this run
  }

  state(h) { let s = this.hosts.get(h); if (!s) { s = { ok: 0, fail: 0, streak: 0, dead: false }; this.hosts.set(h, s); } return s; }

  async plain(url) {
    const s = this.state(new URL(url).host);
    if (s.dead) return null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const r = await undici.fetch(url, {
          dispatcher: this.dispatcher, redirect: 'follow', signal: AbortSignal.timeout(this.cfg.crawl.timeoutMs),
          headers: { 'User-Agent': this.cfg.crawl.userAgent, 'Accept-Language': 'hi,en;q=0.8', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        });
        const text = await r.text();
        if ([500, 502, 504].includes(r.status) && attempt === 1) { await sleep(1500); continue; }
        s.ok++; s.streak = 0; // any HTTP answer means the site is alive
        return { status: r.status, url: r.url, type: r.headers.get('content-type') || '', text };
      } catch {
        s.fail++; s.streak++;
        // Circuit breaker: a site that has not answered even once in this run, and fails again and again, is skipped.
        if (s.ok === 0 && s.streak >= this.cfg.crawl.hostFailLimit) { s.dead = true; return null; }
        if (attempt === 1) await sleep(1000);
      }
    }
    return null;
  }

  static refused(r) {
    return [401, 403, 406, 429, 503].includes(r.status)
      || (r.text.length < 20000 && /Just a moment\.\.\.|cf-chl-|Pardon Our Interruption|Incapsula incident|Access Denied/i.test(r.text.slice(0, 5000)));
  }

  // Returns { status: 200, url, type, text } or null.
  async get(url) {
    const h = new URL(url).host;
    if (!(await publicHost(new URL(url).hostname, this.cfg))) return null;
    if (!this.viaBrowser.has(h)) {
      const r = await this.plain(url);
      if (!r) return null;
      if (!(await publicHost(new URL(r.url).hostname, this.cfg))) return null; // redirected to an internal address
      if (!Fetcher.refused(r)) return r.status === 200 ? r : null;
      if (!this.browser) return null;
    }
    const b = this.browser ? await this.browser.fetch(url) : null;
    if (b && b.status === 200 && !Fetcher.refused(b)) { this.viaBrowser.add(h); return b; }
    return null;
  }

  // Waits briefly for requests in flight, then drops every connection (a portal that was given up on must not hold the end of a batch).
  async close() {
    if (this.browser) await this.browser.close();
    await Promise.race([this.dispatcher.close().catch(() => {}), sleep(1200)]);
    try { await this.dispatcher.destroy(); } catch { /* already closed */ }
  }
}

// ---------------------------------------------------------------- discovery (once per portal, refreshed weekly)
// Links on a page that look like article headlines (long link text, same site).
function headlineLinks($, base, min = 20) {
  const seen = new Set();
  const out = [];
  $('a[href]').each((_, a) => {
    const title = nfc($(a).text().replace(/\s+/g, ' ').trim());
    let link;
    try { link = new URL($(a).attr('href'), base).href.split('#')[0]; } catch { return; }
    if (title.length >= min && !seen.has(link) && host(link) === host(base)) { seen.add(link); out.push({ link, title }); }
  });
  return out;
}

// A site's own search box (a form that is sent with GET): returns the address to which a word is appended, or ''.
function findSearch($, base) {
  for (const form of $('form').toArray()) {
    const f = $(form);
    if (/post/i.test(f.attr('method') || '')) continue;
    const input = f.find('input[type="search"], input[name="s"], input[name="q"], input[name="query"], input[name="search"], input[name="keyword"]').filter((_, i) => !/hidden|password|submit|button/.test($(i).attr('type') || '')).first();
    const name = input.attr('name');
    if (!name) continue;
    let action;
    try { action = new URL(f.attr('action') && f.attr('action') !== '#' ? f.attr('action') : '/', base + '/').href; } catch { continue; }
    if (host(action) !== host(base)) continue;
    const hidden = f.find('input[type="hidden"][name]').map((_, i) => `${encodeURIComponent($(i).attr('name'))}=${encodeURIComponent($(i).attr('value') || '')}`).get(); // e.g. post_type=post
    return `${action}${action.includes('?') ? '&' : '?'}${[...hidden, `${encodeURIComponent(name)}=`].join('&')}`;
  }
  return '';
}

// Menu entries that lead to the state's news ("छत्तीसगढ़", "Chhattisgarh", "राज्य"): their pages list far more than the home page does.
function regionMenu($, base, cfg, skip) {
  const rx = new RegExp(nfc(cfg.regionNav), 'i');
  const out = [];
  $('a[href]').each((_, a) => {
    const t = nfc($(a).text().replace(/\s+/g, ' ').trim());
    if (!t || t.length > 30 || !rx.test(t)) return;
    let l;
    try { l = new URL($(a).attr('href'), base).href.split('#')[0]; } catch { return; }
    if (host(l) !== host(base) || l === skip || l.replace(/\/$/, '') === base || out.includes(l)) return;
    out.push(l);
  });
  return out.slice(0, 2);
}

async function discover(f, domain, cfg) {
  const fail = (error, kind) => ({ base: '', endpoints: {}, error, kind });
  const deadline = Date.now() + (cfg.crawl.discoverBudgetMs || 60000);
  const late = () => Date.now() > deadline;
  const explicit = /^https?:\/\//.test(domain);
  const first = explicit ? domain : `https://${domain}`;
  if (!(await publicHost(new URL(first).hostname, cfg))) return fail('This address is inside the office network, so it is not crawled.', 'internal');

  const names = explicit ? [new URL(domain).hostname] : [`www.${domain}`, domain];
  const states = await Promise.all(names.map((n) => resolveState(n, cfg)));
  if (states.every((s) => s === 'dead')) return fail('The domain does not exist. Check the address in the list.', 'dead');

  const tries = explicit ? [domain.replace(/\/$/, '')] : [`https://www.${domain}`, `https://${domain}`];
  let home = null;
  for (const t of tries) { home = await f.get(t + '/'); if (home) break; if (late()) break; }
  if (!home) return fail('The home page did not open (no connection, or the site blocks this server).', 'connection');
  const base = new URL(home.url).origin;
  const ep = {};

  const wp = await f.get(`${base}/wp-json/wp/v2/posts?per_page=1&_fields=link`);
  if (wp && /json/.test(wp.type)) { try { if (Array.isArray(JSON.parse(wp.text))) ep.wp = `${base}/wp-json/wp/v2/posts`; } catch { /* not WordPress */ } }

  const robots = late() ? null : await f.get(`${base}/robots.txt`);
  const listed = robots ? [...robots.text.matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]) : [];
  const newsy = listed.filter((u) => /news|today|latest|daily/i.test(u)).slice(0, 3);
  const candidates = newsy.length ? newsy : [...listed.slice(0, 2), ...['/news-sitemap.xml', '/sitemap-news.xml', '/google-news-sitemap.xml', '/sitemap.xml'].map((s) => base + s)];
  for (const u of candidates) {
    if (late()) break;
    const r = await f.get(u);
    if (r && /<(urlset|sitemapindex)/.test(r.text.slice(0, 3000))) (ep.sitemaps = ep.sitemaps || []).push(u);
    if ((ep.sitemaps || []).length >= 3) break;
  }

  for (const p of ['/feed/', '/rss', '/rss.xml']) {
    if (late()) break;
    const r = await f.get(base + p);
    if (r && /<rss|<feed/.test(r.text.slice(0, 800))) { ep.rss = base + p; break; }
  }

  const region = new RegExp(nfc(cfg.regionUrl), 'i');
  const $ = cheerio.load(home.text);
  const links = [...new Set($('a[href]').map((_, a) => $(a).attr('href')).get().filter((h) => region.test(h))
    .map((h) => { try { return new URL(h, base).href; } catch { return ''; } }).filter((u) => u && host(u) === host(base)))]
    .sort((a, b) => a.length - b.length);
  if (links.length) ep.section = links[0];

  // Plain HTML sites with no feed, sitemap or regional page: read the headlines on the home page itself.
  if (!Object.keys(ep).length && headlineLinks($, base).length >= 12) ep.section = `${base}/`;

  // A portal that cannot list its recent articles itself (no WordPress API, no sitemap) shows only a handful on its home page,
  // and a day later today's story has scrolled off it. Its state-news menu and its own search box reach much further back.
  if (!ep.wp && !ep.sitemaps) {
    const cats = regionMenu($, base, cfg, ep.section);
    if (cats.length) ep.categories = cats;
  }
  // The site's own search finds a story however far back it is, whatever the home page or the feeds show. Every portal gets it.
  const search = findSearch($, base);
  if (search) ep.search = search;

  return Object.keys(ep).length ? { base, endpoints: ep, error: '', kind: '' }
    : { base, endpoints: {}, error: 'The site opens, but no feed, sitemap, API or readable home page was found (it may need JavaScript). Check it manually.', kind: 'no_source' };
}

// ---------------------------------------------------------------- collection
// Each source returns the articles it found, or null when the portal did not answer at all.
const article = (url, title, published, text, source, paragraphs = []) => ({ url, title: nfc(title), published, text: nfc(text), source, paragraphs: paragraphs.map(nfc) });
const localStamp = (d) => ist(d).local; // WordPress filters by the site's local time; these portals run on India time

async function fromWp(f, api, since, until, maxPages = 20) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const q = new URLSearchParams({ per_page: '100', page: String(page), _fields: 'link,date,title,content', after: localStamp(since), before: localStamp(until) });
    const r = await f.get(`${api}?${q}`);
    if (!r) return page === 1 ? null : out;
    let posts;
    try { posts = JSON.parse(r.text); } catch { break; }
    if (!Array.isArray(posts)) break;
    for (const p of posts) {
      const html = (p.content && p.content.rendered) || '';
      const paras = html.split(/<\/p>|<br\s*\/?>|<\/h[1-6]>/).map(cleanText).filter((x) => x.length > 40);
      out.push(article(p.link, cleanText(p.title && p.title.rendered), parseDate(p.date), cleanText(html), 'wp', paras));
    }
    if (posts.length < 100) break;
  }
  return out;
}

// The WordPress search: posts that mention a word, inside the window, with their full text in one request.
async function fromWpSearch(f, api, word, since, until) {
  const q = new URLSearchParams({ search: word, per_page: '30', _fields: 'link,date,title,content', after: localStamp(since), before: localStamp(until) });
  const r = await f.get(`${api}?${q}`);
  if (!r) return null;
  let posts;
  try { posts = JSON.parse(r.text); } catch { return []; }
  if (!Array.isArray(posts)) return [];
  return posts.map((p) => {
    const html = (p.content && p.content.rendered) || '';
    const paras = html.split(/<\/p>|<br\s*\/?>|<\/h[1-6]>/).map(cleanText).filter((x) => x.length > 40);
    return article(p.link, cleanText(p.title && p.title.rendered), parseDate(p.date), cleanText(html), 'wp', paras);
  });
}

async function fromSitemap(f, url, depth = 0) {
  const r = await f.get(url);
  if (!r) return null;
  let doc;
  try { doc = xml.parse(r.text); } catch { return []; }
  if (doc.sitemapindex && depth === 0) {
    const kids = (doc.sitemapindex.sitemap || []).map((s) => txt(s.loc)).filter(Boolean);
    const recent = kids.filter((k) => /news|latest|today/i.test(k));
    const pick = (recent.length ? recent : kids.slice(-2)).slice(0, 2);
    const parts = await Promise.all(pick.map((k) => fromSitemap(f, k, 1)));
    return parts.every((p) => p === null) && pick.length ? null : parts.flatMap((p) => p || []);
  }
  return ((doc.urlset && doc.urlset.url) || []).map((u) => {
    const loc = txt(u.loc);
    const n = u['news:news'] || {};
    const title = txt(n['news:title']) || safeDecode(loc.replace(/\/$/, '').split('/').pop() || '').replace(/[-_]/g, ' ');
    return loc ? article(loc, title, parseDate(txt(n['news:publication_date']) || txt(u.lastmod)), '', 'sitemap') : null;
  }).filter(Boolean);
}

async function fromRss(f, url) {
  const r = await f.get(url);
  if (!r) return null;
  let doc;
  try { doc = xml.parse(r.text); } catch { return []; }
  const items = (doc.rss && doc.rss.channel && doc.rss.channel.item) || (doc.feed && doc.feed.entry) || [];
  return items.map((it) => {
    const link = typeof it.link === 'object' ? (Array.isArray(it.link) ? it.link[0]['@_href'] : it.link['@_href'] || txt(it.link)) : txt(it.link);
    const body = txt(it['content:encoded']) || txt(it.description) || txt(it.summary) || txt(it.content);
    return link ? article(link, cleanText(txt(it.title)), parseDate(txt(it.pubDate) || txt(it.updated)), cleanText(body), 'rss') : null;
  }).filter(Boolean);
}

async function fromSection(f, url, source = 'section') {
  const r = await f.get(url);
  if (!r) return null;
  const $ = cheerio.load(r.text);
  return headlineLinks($, url).map(({ link, title }) => article(link, title, null, '', source));
}

// The words to ask a portal's own search for: for each key fact the shortest Hindi wording and the shortest Latin wording,
// leaving out the wordings that name the Chief Minister (they would bring back hundreds of unrelated stories). The news items take
// turns, so that with many items each one still gets searched for.
const GENERIC_WORD = /साय|साई|\bSai\b|मुख्यमंत्री|Chief Minister|\bCM\b|सीएम/i;
const DEVANAGARI = /[\u0900-\u097F]/;
function searchWords(news) {
  const out = [];
  const add = (t) => { if (t && !out.includes(t)) out.push(t); };
  // facts with a Hindi spelling first: an English label such as "GUMLA ACCIDENT" rarely finds anything
  const keys = news.map((n) => (n.keyFacts || []).slice().sort((a, b) => b.aliases.some((x) => DEVANAGARI.test(x)) - a.aliases.some((x) => DEVANAGARI.test(x))));
  const short = (list) => list.slice().sort((a, b) => a.length - b.length)[0];
  for (let turn = 0; keys.some((k) => k[turn]); turn++) {
    for (const k of keys) {
      if (!k[turn]) continue;
      const ok = k[turn].aliases.filter((a) => !GENERIC_WORD.test(a));
      add(short(ok.filter((a) => DEVANAGARI.test(a)))); add(short(ok.filter((a) => !DEVANAGARI.test(a))));
    }
  }
  return out.slice(0, Math.min(24, Math.max(12, news.length * 2)));
}

// Download one article page; keep its headline, publish time and body paragraphs.
async function fetchArticle(f, art) {
  const r = await f.get(art.url);
  if (!r) return art;
  const $ = cheerio.load(r.text);
  art.published = art.published || parseDate($('meta[property="article:published_time"]').attr('content') || $('time[datetime]').first().attr('datetime'));
  const h1 = nfc($('h1').first().text().replace(/\s+/g, ' ').trim());
  if (h1) art.title = h1;
  $('script, style, noscript, nav, header, footer, aside, form').remove();
  const body = $('article').first().length ? $('article').first() : $('main').first().length ? $('main').first() : $('body');
  art.paragraphs = body.find('p, h2, h3, li').map((_, e) => nfc($(e).text().replace(/\s+/g, ' ').trim())).get().filter((p) => p.length > 40);
  art.text = art.paragraphs.join(' ') || nfc(body.text().replace(/\s+/g, ' ').trim().slice(0, 20000));
  return art;
}

// All articles of one portal that could carry the day's news, with text.
// `seen` is the set of URLs already read today with the same news list and found irrelevant: they are skipped.
// `news` (compiled news items, optional) lets a key fact in a headline or address put an article first in the queue.
async function collect(f, portal, since, until, cfg, seen, news = []) {
  const ep = portal.endpoints || {};
  const stats = {};
  const poolMap = new Map();
  // Only pages on the portal's own site (or its sub-sites) are followed.
  const site = host(portal.base || ep.wp || ep.rss || ep.section || (ep.sitemaps || [])[0] || '');
  const own = (u) => { const h = host(u); return !site || h === site || h.endsWith(`.${site}`) || site.endsWith(`.${h}`); };

  // Every source is asked at the same time; they are merged in order of usefulness.
  const jobs = [];
  if (ep.wp) jobs.push(['WordPress posts', fromWp(f, ep.wp, since, until, cfg.crawl.wpMaxPages || 20)]);
  for (const sm of ep.sitemaps || []) jobs.push([`sitemap ${sm.split('/').pop()}`, fromSitemap(f, sm)]);
  if (ep.rss) jobs.push(['RSS items', fromRss(f, ep.rss)]);
  if (ep.section) jobs.push([ep.section.replace(/\/$/, '') === portal.base ? 'home page links' : 'section links', fromSection(f, ep.section)]);
  for (const c of ep.categories || []) jobs.push(['category page', fromSection(f, c)]);
  const words = news.length ? searchWords(news) : [];
  if (ep.wp) for (const w of words) jobs.push([`WordPress search "${w}"`, fromWpSearch(f, ep.wp, w, since, until)]);
  else if (ep.search) for (const w of [...words.filter((x) => DEVANAGARI.test(x)), ...words.filter((x) => !DEVANAGARI.test(x))].slice(0, Math.min(12, Math.max(6, news.length)))) jobs.push([`search "${w}"`, fromSection(f, ep.search + encodeURIComponent(w), 'search')]);
  const got = await Promise.all(jobs.map((j) => j[1].catch(() => null)));
  let unreachable = 0;
  jobs.forEach(([key], i) => {
    const items = got[i];
    if (items === null) { unreachable++; stats[`${key} (no answer)`] = 0; return; }
    stats[key] = items.length;
    for (const a of items) if (a.url && own(a.url) && !poolMap.has(a.url)) poolMap.set(a.url, a);
  });
  if (jobs.length && unreachable === jobs.length) throw new PortalError('connection', 'The portal did not answer (no connection, or it blocked this server).');

  const rUrl = new RegExp(nfc(cfg.regionUrl), 'i');
  const rTitle = new RegExp(nfc(cfg.regionTitle), 'i');
  const hit = (a) => news.some((n) => n.keyFacts.some((x) => x.in(`${a.title} ${safeDecode(a.url)}`)));
  const inWindow = (a) => !a.published || (a.published >= since && a.published <= until);
  const priority = (a) => (hit(a) ? -1 : a.source === 'section' || a.source === 'search' ? 0 : rUrl.test(a.url) ? 1 : rTitle.test(a.title) ? 2 : 3);

  const arts = [...poolMap.values()].filter(inWindow);
  const todo = arts.filter((a) => !a.text && !(seen && seen.has(a.url)));
  const related = todo.filter((a) => priority(a) < 3).sort((a, b) => priority(a) - priority(b)).slice(0, cfg.crawl.maxArticlesPerPortal);
  const other = todo.filter((a) => priority(a) === 3 && a.published).sort((a, b) => b.published - a.published).slice(0, cfg.crawl.maxUnsignalled);
  const need = [...related, ...other];

  const deadline = Date.now() + cfg.crawl.portalBudgetMs;
  let skipped = 0;
  await pool(need, cfg.crawl.perPortal, async (a) => { if (Date.now() > deadline) { skipped++; return a; } return fetchArticle(f, a); });
  const read = need.filter((a) => a.text);
  const failedPages = need.length - read.length - skipped;
  stats['pages read'] = read.length;
  if (skipped) stats['pages skipped (time limit)'] = skipped;
  if (failedPages > 0) stats['pages that did not open'] = failedPages;
  stats['urls seen'] = poolMap.size;
  const warning = need.length >= 5 && (failedPages + skipped) / need.length > 0.3
    ? `${failedPages + skipped} of ${need.length} pages could not be read, so a "Not published" result may be incomplete.` : '';
  return { articles: arts.filter(inWindow), read: read.map((a) => a.url), stats, warning };
}

// A portal with no WordPress API, no sitemap, no search box and no state menu can only be read through the newest headlines on its
// home page (or a feed of about ten). A story that has scrolled off is invisible there, so "Not published" is not certain.
function limitedView(ep) {
  ep = ep || {};
  if (ep.wp || ep.sitemaps || ep.search || (ep.categories && ep.categories.length)) return '';
  return 'This portal has no feed, sitemap or search that the tracker can use: only its newest headlines can be read, so a story that has scrolled off may be missed. Not published is not certain here.';
}

function crawlWindow(issuedTimes, cfg, now = new Date()) {
  const t = issuedTimes.map((d) => d.getTime());
  const lo = new Date(Math.min(...t) - cfg.crawl.windowHoursBefore * 3600e3);
  const hi = new Date(Math.min(Math.max(...t) + cfg.crawl.windowHoursAfter * 3600e3, now.getTime() + 3600e3));
  return { since: lo, until: hi };
}

module.exports = { Fetcher, PortalError, limitedView, searchWords, discover, collect, fetchArticle, crawlWindow, publicHost, anyReachable, resolveState };
