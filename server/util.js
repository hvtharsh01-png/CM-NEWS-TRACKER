// Shared helpers: paths, config, India-time clock, JSON files, text cleaning.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = process.env.TRACKER_DATA || path.join(ROOT, 'data');

const DEFAULTS = {
  port: 8080,
  host: '0.0.0.0',
  schedule: { runTimes: ['10:00', '13:00', '16:00'], finalTime: '17:30' }, // India time
  // Sign-in. By default a plain "Sign in" button on the login page (no password). Set requirePassword: true
  // in config.json to ask for the shared password again; the password is then created on first start.
  auth: { requirePassword: false },
  crawl: {
    concurrency: 32,            // portals crawled in parallel (40 was tried: on a busy line it made more portals time out, not fewer)
    perPortal: 6,               // parallel requests to one portal
    timeoutMs: 15000,
    maxArticlesPerPortal: 150,  // pages read per portal that look related (region in the address or headline, or a key fact in it)
    maxUnsignalled: 60,         // plus this many of the newest pages with no sign of being related (national sites publish hundreds)
    portalBudgetMs: 90000,      // after this long on one portal the pages not yet read are skipped, so one slow site cannot hold the run
    wpMaxPages: 20,             // pages of 100 posts read from a WordPress portal's full post list (the portal's own search covers the rest)
    discoverBudgetMs: 60000,
    discoveryVersion: 3,        // raise it to make every portal's feeds, menus and search be looked for again (v2: category menus and site search; v3: the site search of every portal, not only those without feeds)
    hostFailLimit: 3,           // a site that fails to connect this many times in a row (and never answered) is skipped for the rest of the run
    retryPasses: 1,             // portals that could not be reached are tried once more at the end of the run
    retryDelayMs: 20000,
    offlineWaitMinutes: 10,     // no internet at the start of a run: wait up to this long, then stop and try again later
    browserPages: 12,
    windowHoursBefore: 30,      // advance reports, and releases mailed before they reach the website
    windowHoursAfter: 48,
    rediscoverDays: 7,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 CG-DPR-MediaTracker/1.0',
    proxy: '',                  // e.g. http://10.1.2.3:8080
    browserFallback: true,      // portals that refuse plain requests are read through headless Chrome/Edge
  },
  keepAwake: true,              // Windows: keep the PC awake while a check runs (a sleeping PC drops its network)
  photos: { enabled: true, concurrency: 10, settleMs: 1000, quality: 60 }, // 10 articles photographed at once; set enabled: false to skip photos
  retention: { proofDays: 30, reportDays: 30, cacheDays: 7, resultsDays: 365 }, // old days are deleted automatically
  regionUrl: 'chh?att?is+h?garh|raipur|bastar',
  regionNav: 'छत्तीसगढ़|छत्तीसगढ|Chhattisgarh|रायपुर|Raipur|बस्तर|Bastar|राज्य|प्रदेश|\\bState\\b', // menu entries that lead to the state's news
  regionTitle: 'साय|विष्णु|सीएम|छत्तीसगढ़|छत्तीसगढ|रायपुर|मुख्यमंत्री|Chhattisgarh|Raipur|\\bSai\\b|\\bCM\\b',
  match: { minFacts: 2, fullHeadlineHits: 2, fullShare: 0.5, fullSimilarity: 0.45 },
  browser: { channels: ['chrome', 'msedge'], width: 1366, height: 768 },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

function loadConfig() {
  const file = path.join(ROOT, 'config.json');
  const cfg = merge(DEFAULTS, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  return cfg;
}

// ---- JSON files (written to a temp file first, so a crash never leaves half a file)
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

// ---- India time, independent of the server clock's time zone
const IST_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function ist(d = new Date()) {
  const p = Object.fromEntries(IST_FMT.formatToParts(d).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  const hm = `${p.hour}:${p.minute}`;
  return { date, hm, iso: `${date}T${hm}:${p.second}+05:30`, local: `${date}T${hm}:${p.second}` };
}
function addDays(date, n) {
  const d = new Date(`${date}T12:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() + n);
  return ist(d).date;
}
// ISO, RSS (RFC 822) or 'YYYY-MM-DD HH:MM'. A time without a zone is taken as India time.
function parseDate(value) {
  if (!value) return null;
  let s = String(value).trim();
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(s)) s = s.replace(' ', 'T') + '+05:30';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---- text
// Hindi letters such as ड़ ढ़ can be one character or a letter plus a nukta mark: identical on screen, different to a program.
// Everything read from a portal, and every wording typed by an operator, is brought to one form (NFC) before it is compared.
const nfc = (s) => String(s == null ? '' : s).normalize('NFC');

function cleanText(html) {
  if (!html) return '';
  return nfc(String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, "'").replace(/&#?\w+;/g, ' ')
    .replace(/\s+/g, ' ').trim());
}

function normDomain(raw) {
  let s = String(raw || '').trim();
  let name = '';
  const i = s.indexOf('(');
  if (i >= 0) { name = s.slice(i + 1).replace(/\)\s*$/, '').trim(); s = s.slice(0, i); }
  s = s.trim().toLowerCase().replace(/\s+/g, '');
  const plainHttp = s.startsWith('http://'); // kept only when written explicitly (a site without https)
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/.]+$/, '');
  let domain = s.split('/')[0];
  let flag = '';
  if (domain && !domain.includes('.')) { domain += '.com'; flag = 'Domain ending missing in the list - assumed .com'; }
  if (domain && plainHttp) domain = `http://${domain}`;
  return { domain, name, flag };
}

// Run fn over items with at most `limit` in flight.
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { error: e }; }
    }
  }));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { ROOT, DATA, loadConfig, readJson, writeJson, ist, addDays, parseDate, nfc, cleanText, normDomain, pool, sleep, merge };
