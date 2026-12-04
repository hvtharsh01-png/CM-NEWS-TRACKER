// Health check: node server/doctor.js  (doctor.bat on Windows). Says what to fix.
'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, DATA } = require('./util');
const store = require('./store');
const { Fetcher } = require('./crawl');
const { launch, launchState } = require('./browser');
const { shareReady } = require('./report');

(async () => {
  const cfg = loadConfig();
  let ok = true;
  const check = async (name, fn, critical = true) => {
    try { const d = await fn(); console.log(`  OK    ${name}${d ? ': ' + d : ''}`); } catch (e) { console.log(`  ${critical ? 'FAIL' : 'WARN'}  ${name}: ${e.message}`); if (critical) ok = false; }
  };
  console.log('CM News Tracker - health check');
  await check('Node.js', () => { const [a, b] = process.versions.node.split('.').map(Number); if (a < 18 || (a === 18 && b < 17)) throw new Error(`18.17 or newer is needed, found ${process.versions.node}`); return process.versions.node; });
  await check('Data folder', () => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, '.write-test'), 'x'); fs.unlinkSync(path.join(DATA, '.write-test')); return DATA; });
  await check('Portal list', () => { const n = store.getPortals().length; if (!n) throw new Error('empty - import the Excel list on the Portals page'); return `${n} portals`; });
  await check('Web page files', () => { if (!fs.existsSync(path.join(__dirname, '..', 'web', 'dist', 'index.html'))) throw new Error('web/dist is missing from the package'); });
  await check('Browser for photos', async () => { const b = await launch(cfg); const p = await b.newPage(); await p.setContent('<h1>ok</h1>'); const n = (await p.screenshot()).length; const v = b.version(); await b.close(); if (n < 500) throw new Error('screenshot failed'); return `version ${v}`; });
  await check('Browser sandbox', () => { if (launchState.sandbox === false) throw new Error('off - run the tracker under a normal Windows account, not SYSTEM or an administrator'); return 'on'; }, false);
  await check('Internet access to portals', async () => {
    const f = new Fetcher(cfg);
    const got = [];
    for (const p of store.getPortals().filter((x) => x.type === 'news').slice(0, 4)) {
      const r = (await f.get(`https://${p.domain}/`)) || (await f.get(`https://www.${p.domain}/`));
      got.push(`${p.domain} ${r ? ([...f.viaBrowser].some((h) => h.includes(p.domain)) ? 'via browser' : 'direct') : 'NOT REACHED'}`);
    }
    await f.close();
    if (got.every((g) => g.endsWith('NOT REACHED'))) throw new Error(`no portal could be opened - allow outbound HTTPS, or set "proxy" in config.json (${got.join('; ')})`);
    return got.join('; ');
  });
  await check('Sharing by e-mail', () => { const s = store.getSettings(); if (!shareReady(s)) throw new Error('not set up yet - fill in the mail server and recipients under Schedule & sharing'); return `to ${s.share.to.join(', ')}${s.share.enabled ? '' : ' (switched off)'}`; }, false);
  console.log(`Result: ${ok ? 'ready' : 'NOT ready - fix the FAIL lines above'}`);
  process.exit(ok ? 0 : 1);
})();
