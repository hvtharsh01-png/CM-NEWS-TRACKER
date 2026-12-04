// Read-only copy of the page for one day:  node server/export.js --out folder [--date 2026-11-30]
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { ROOT, loadConfig, ist } = require('./util');
const runner = require('./runner');

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const out = arg('--out');
if (!out) { console.error('Usage: node server/export.js --out folder [--date YYYY-MM-DD]'); process.exit(2); }
if (!fs.existsSync(store.P.portals())) fs.cpSync(path.join(ROOT, 'seed'), require('./util').DATA, { recursive: true });
const cfg = loadConfig();
const date = arg('--date') || store.resultDates()[0];
const results = store.getResults(date);
if (!results) { console.error(`No results for ${date}.`); process.exit(1); }
const s = store.getSettings();
const state = {
  mode: 'static', today: ist().date, date, dates: [date], operator: '', news: store.getNews(date).items,
  results: store.applyReviews(results, store.getReviews(date)), job: { running: false, log: [] }, schedule: runner.scheduleInfo(cfg),
  settings: { schedule: s.schedule || cfg.schedule, share: { enabled: false, when: 'final', to: [], from: '', ready: false, smtp: { host: '', port: 587, secure: false, user: '', pass: '', hasPass: false } } },
  portals: store.getPortals(),
};
fs.cpSync(path.join(ROOT, 'web', 'dist'), out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), fs.readFileSync(path.join(out, 'index.html'), 'utf8').replace('content="live"', 'content="static"'));
fs.writeFileSync(path.join(out, 'state.json'), JSON.stringify(state));
fs.mkdirSync(path.join(out, 'proof'), { recursive: true });
if (fs.existsSync(store.P.proofDir(date))) for (const f of fs.readdirSync(store.P.proofDir(date))) fs.copyFileSync(path.join(store.P.proofDir(date), f), path.join(out, 'proof', f));
console.log(`Exported ${date} to ${out}`);
