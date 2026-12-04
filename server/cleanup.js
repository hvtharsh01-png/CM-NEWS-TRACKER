// Automatic cleanup: old photos, reports and caches are deleted, so the data folder does not grow without end.
// Days are recognised by the date in the folder or file name, never by file time, and today is never touched.
// Runs at start-up and once a day (see runner.tick). Limits: config.json "retention", or the page (Schedule & sharing).
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { DATA, ist, addDays } = require('./util');

const DATE_IN_NAME = /(\d{4}-\d\d-\d\d)/;
const sizeOf = (p) => {
  let n = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    for (const f of fs.readdirSync(p)) n += sizeOf(path.join(p, f));
  } catch { /* gone meanwhile */ }
  return n;
};

const limits = (cfg) => ({ ...cfg.retention, ...(store.getSettings().retention || {}) });

// What each folder holds and how long it is kept.
const RULES = (lim) => [
  { dir: 'proof', keep: lim.proofDays },
  { dir: 'reports', keep: lim.reportDays },
  { dir: 'cache', keep: lim.cacheDays },
  { dir: 'results', keep: lim.resultsDays },
  { dir: 'news', keep: lim.resultsDays },
  { dir: 'reviews', keep: lim.resultsDays },
];

function cleanup(cfg, now = new Date()) {
  const today = ist(now).date;
  const lim = limits(cfg);
  const done = { removed: 0, bytes: 0, at: now.toISOString() };
  for (const { dir, keep } of RULES(lim)) {
    const n = Number(keep);
    if (!Number.isFinite(n) || n < 1) continue; // 0 or empty = keep for ever
    const cutoff = addDays(today, -n); // dates before this are deleted
    const root = path.join(DATA, dir);
    let names = [];
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      const m = DATE_IN_NAME.exec(name);
      if (!m || m[1] >= cutoff || m[1] >= today) continue;
      const full = path.join(root, name);
      done.bytes += sizeOf(full);
      try { fs.rmSync(full, { recursive: true, force: true }); done.removed++; } catch { /* in use: next time */ }
    }
  }
  return done;
}

// Sizes for the page: how much each part of the data folder takes.
function usage(cfg) {
  const lim = limits(cfg);
  const parts = {};
  for (const { dir } of RULES(lim)) parts[dir] = sizeOf(path.join(DATA, dir));
  return { bytes: Object.values(parts).reduce((a, b) => a + b, 0), parts, limits: lim };
}

module.exports = { cleanup, usage, limits };
