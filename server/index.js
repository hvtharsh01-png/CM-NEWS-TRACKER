// Start: node server/index.js   (start.bat does this on Windows)
'use strict';
const fs = require('fs');
const path = require('path');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 18 || (major === 18 && minor < 17)) { console.error(`Node.js 18.17 or newer is needed. This server has ${process.versions.node}. Install the current LTS from nodejs.org.`); process.exit(1); }

const { loadConfig, DATA } = require('./util');
const store = require('./store');
const runner = require('./runner');
const { cleanup } = require('./cleanup');
const { createApp } = require('./app');

// First start: copy the portal list and the pilot results into data/. Later starts leave data/ alone.
if (!fs.existsSync(store.P.portals())) fs.cpSync(path.join(__dirname, '..', 'seed'), DATA, { recursive: true });

const cfg = loadConfig();
// Sign-in is a plain button on the login page. Only with "auth": { "requirePassword": true } in config.json is a password asked for.
const firstPassword = cfg.auth.requirePassword ? store.ensurePassword() : null;
if (firstPassword) fs.writeFileSync(path.join(DATA, 'FIRST-RUN-PASSWORD.txt'), `CM News Tracker password: ${firstPassword}\nChange it on the page under Schedule & sharing, then delete this file.\n`);

// HTTPS when config.json has "tls": { "cert": "...pem", "key": "...pem" } or { "pfx": "...pfx", "passphrase": "..." }
const tls = cfg.tls || {};
const secure = !!((tls.cert && tls.key) || tls.pfx);
const app = createApp(cfg);
const server = secure
  ? require('https').createServer(tls.pfx ? { pfx: fs.readFileSync(tls.pfx), passphrase: tls.passphrase } : { cert: fs.readFileSync(tls.cert), key: fs.readFileSync(tls.key) }, app)
  : require('http').createServer(app);
server.listen(cfg.port, cfg.host, () => {
  const s = runner.scheduleInfo(cfg);
  const scheme = secure ? 'https' : 'http';
  runner.log(`CM News Tracker started on port ${cfg.port} (${scheme}). Runs at ${s.runTimes.join(', ')} and a final run at ${s.finalTime} India time.`);
  console.log(`\n  Open:      ${scheme}://localhost:${cfg.port}/   (from other computers: ${scheme}://<this-server>:${cfg.port}/)`);
  console.log(`  Sign in:   ${cfg.auth.requirePassword ? `your name and the password${firstPassword ? ` ${firstPassword}  (also saved in data\FIRST-RUN-PASSWORD.txt)` : ' set for this tracker'}` : 'click "Sign in" on the login page (no password)'}`);
  console.log('  Keep this window open, or run install-autostart.bat once to start it with Windows.\n');
}).on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${cfg.port} is already in use by another program. Change "port" in config.json.` : e.message); process.exit(1); });

// The schedule: check every 30 seconds whether a run is due.
let ticking = false;
setInterval(async () => { if (ticking) return; ticking = true; try { await runner.tick(cfg); } catch (e) { runner.log(`tick error: ${e.message}`); } ticking = false; }, 30000);
// Old photos, reports and caches are deleted automatically (limits: config.json "retention" or the Schedule & sharing page).
setTimeout(() => { try { const c = cleanup(cfg); if (c.removed) runner.log(`Cleanup: removed ${c.removed} old items (${Math.round(c.bytes / 1048576)} MB)`); } catch (e) { runner.log(`Cleanup failed: ${e.message}`); } }, 15000);
process.on('unhandledRejection', (e) => runner.log(`unhandled: ${e && e.message}`));
