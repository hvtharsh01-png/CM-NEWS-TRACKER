// Self-test: node tests/run-tests.js   (npm test)
// Runs the whole app against fake portals on localhost: crawler, matching, photos, operator review,
// schedule, sharing by e-mail, Excel report and the API the web page uses.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TRACKER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-test-'));
process.env.TRACKER_QUIET = '1';

const ExcelJS = require('exceljs');
const { SMTPServer } = require('smtp-server');
const { serve, NEWS } = require('./fake-portals');
const { loadConfig, ist, sleep } = require('../server/util');
const store = require('../server/store');
const runner = require('../server/runner');
const { Fetcher, PortalError, limitedView, searchWords, discover, collect, crawlWindow } = require('../server/crawl');
const { cleanup } = require('../server/cleanup');
const { compile, score, bestMatch } = require('../server/match');
const { createApp } = require('../server/app');

const step = (name) => console.log(`  ok  ${name}`);

(async () => {
  const cfg = loadConfig();
  const strict = JSON.parse(JSON.stringify(cfg));     // as shipped: addresses inside the office network are refused
  cfg.crawl.allowPrivateAddresses = true;             // the fake portals of this test live on 127.0.0.1
  cfg.crawl.retryDelayMs = 300;                       // the pause before unreachable portals are tried again (20 s as shipped)
  cfg.crawl.offlineWaitMinutes = 0;                   // do not wait for the internet in the test
  const A = await serve({ kind: 'sitemap' });                 // sitemap + RSS + regional section
  const B = await serve({ kind: 'wordpress' });               // WordPress API only, Hindi rewrite
  const C = await serve({ kind: 'sitemap', blocked: true });  // refuses plain requests
  const D = await serve({ kind: 'sitemap', only: ['/chhattisgarh/stray-mention.html', '/chhattisgarh/unrelated.html'] }); // weak match only
  const E = await serve({ kind: 'html' });                    // plain site: no feed, no sitemap, only headlines on the home page
  const DEAD = 'http://127.0.0.1:9';                          // nothing listens here: connection refused

  // ---- safety: the crawler does not fetch internal addresses
  const fs0 = new Fetcher(strict);
  const refusedD = await discover(fs0, A.url, strict);
  assert.ok(/inside the office network/.test(refusedD.error) && A.hits.count === 0 && (await fs0.get(A.url + '/')) === null && A.hits.count === 0);
  await fs0.close();
  step('internal and loopback addresses are refused before any request is made');

  // ---- crawler and matcher, directly
  const news = compile(NEWS);
  const { since, until } = crawlWindow([news.issued], cfg);
  const f = new Fetcher(cfg);
  const dA = await discover(f, A.url, cfg);
  assert.deepStrictEqual(Object.keys(dA.endpoints).sort(), ['rss', 'section', 'sitemaps']);
  const dB = await discover(f, B.url, cfg);
  assert.ok(dB.endpoints.wp && !dB.endpoints.sitemaps);
  step('discovery: sitemap, RSS, regional section and WordPress API recognised');

  const cA = await collect(f, { endpoints: dA.endpoints }, since, until, cfg, new Set());
  const st = Object.fromEntries(cA.articles.map((a) => [a.url.split('/').pop(), score(news, a, cfg)]));
  assert.ok(!st['old-story.html'], 'an article outside the time window must be dropped');
  assert.deepStrictEqual([st['full-story.html'].status, st['full-story.html'].matchType], ['published', 'full']);
  assert.deepStrictEqual([st['morning-roundup.html'].status, st['morning-roundup.html'].matchType], ['published', 'partial']);
  assert.strictEqual(st['sidebar-noise.html'].status, 'not_published');   // facts only in the sidebar
  assert.strictEqual(st['stray-mention.html'].status, 'not_sure');        // two stray facts in a long digest
  assert.strictEqual(st['unrelated.html'].status, 'not_published');
  assert.strictEqual(bestMatch(news, cA.articles, cfg).url.split('/').pop(), 'full-story.html');
  step('matching: full, partial, not sure, not published; old articles ignored');

  const cB = await collect(f, { endpoints: dB.endpoints }, since, until, cfg, new Set());
  const mB = bestMatch(news, cB.articles, cfg);
  assert.ok(mB.status === 'published' && mB.matchType === 'full' && mB.factsFound.length === 5 && mB.similarity > 0.3, JSON.stringify(mB));
  // the portal's own WordPress search is asked too, with words taken from the must-have facts (not the Chief Minister's name)
  const cB2 = await collect(f, { endpoints: dB.endpoints }, since, until, cfg, new Set(), [news]);
  assert.ok(Object.keys(cB2.stats).some((k) => k === 'WordPress search "टेस्टपुर"') && B.hits.searches.includes('टेस्टपुर') && B.hits.searches.includes('Testpur') && B.hits.searches.includes('300 बिस्तर'), JSON.stringify([cB2.stats, B.hits.searches]));
  const dpr = compile({ code: 'X-1', issuedAt: '2026-12-02T06:00:00+05:30', headline: 'गुमला सड़क हादसे पर शोक', text: '', mustRule: 'all', facts: [{ label: 'Gumla', must: true, aliases: ['गुमला', 'Gumla'] }, { label: 'CM', must: true, aliases: ['विष्णु देव साय', 'Vishnu Deo Sai', 'सीएम साय'] }, { label: 'Quote', must: true, aliases: ['मनखे-मनखे एक समान', 'मनखे मनखे', 'Manke Manke Ek Saman'] }] });
  assert.deepStrictEqual(searchWords([dpr]), ['गुमला', 'Gumla', 'मनखे मनखे', 'Manke Manke Ek Saman'], 'shortest Hindi and Latin wording of each must-have fact, never the Chief Minister');
  step(`WordPress portal with a rewritten Hindi headline: published (similarity ${mB.similarity})`);

  assert.strictEqual((await f.plain(C.url + '/')).status, 403);
  const dC = await discover(f, C.url, cfg);
  assert.ok(dC.endpoints.sitemaps && f.viaBrowser.has(new URL(C.url).host), JSON.stringify(dC));
  step('a portal that answers 403 to plain requests is read through the headless browser');

  // a plain HTML site: no feed or sitemap, so the headlines on its home page are read
  const dE = await discover(f, E.url, cfg);
  assert.ok(dE.endpoints.section && !dE.endpoints.sitemaps && !dE.endpoints.rss && dE.kind === '', JSON.stringify(dE));
  const cE = await collect(f, { endpoints: dE.endpoints, base: dE.base }, since, until, cfg, new Set(), [news]);
  const mE = bestMatch(news, cE.articles, cfg);
  assert.ok(mE.status === 'published' && mE.url.endsWith('full-story.html') && /home page links/.test(Object.keys(cE.stats).join()), JSON.stringify([mE.status, cE.stats]));
  assert.ok(!cE.articles.some((a) => a.url.endsWith('old-story.html')), 'the old article is dropped even though the home page lists it');
  // ...and a story that has scrolled off the home page is found through the portal's own menu page and search box
  assert.ok(dE.endpoints.search && dE.endpoints.search.endsWith('/?s=') && dE.endpoints.categories.length === 1 && dE.endpoints.categories[0].endsWith('/cg-news/'), JSON.stringify(dE.endpoints)); // the menu entry is spelt with the one-character ढ़
  const buriedUrl = E.url + '/news/buried-story.html';
  const viaSearch = await collect(f, { endpoints: { section: E.url + '/', search: dE.endpoints.search }, base: dE.base }, since, until, cfg, new Set(), [news]);
  const viaMenu = await collect(f, { endpoints: { categories: dE.endpoints.categories }, base: dE.base }, since, until, cfg, new Set(), [news]);
  for (const [how, c] of [['search box', viaSearch], ['menu page', viaMenu]]) {
    const a = c.articles.find((x) => x.url === buriedUrl);
    assert.ok(a, `the story that scrolled off the home page is found through the ${how}: ${JSON.stringify(c.stats)}`);
    const sc = score(news, a, cfg);
    assert.strictEqual(sc.status, 'published');
    assert.ok(sc.factsFound.includes('Rs 45 crore'), 'करोड़ written with one character on the page matches the wording typed with a nukta mark');
  }
  assert.ok(Object.keys(viaSearch.stats).some((k) => k.startsWith('search "')) && !Object.keys(viaSearch.stats).some((k) => /Sai|साय/.test(k)), 'the search words come from the must-have facts, not from the Chief Minister\'s name');
  assert.ok(limitedView({ section: 'x' }) && limitedView({ rss: 'x' }) && !limitedView(dE.endpoints) && !limitedView({ sitemaps: ['x'] }) && !limitedView({ wp: 'x' }), 'a portal that can only show its newest headlines says so');
  step('a plain HTML site is read through its home page, state menu and search box; a story that scrolled off is found; one-character Hindi letters match; limited portals say so');

  // resilience: a site that does not answer is skipped quickly and is never reported as "not published"
  const t0 = Date.now();
  const dDead = await discover(f, DEAD, cfg);
  assert.ok(dDead.kind === 'connection' && !Object.keys(dDead.endpoints).length, JSON.stringify(dDead));
  await assert.rejects(collect(f, { endpoints: { sitemaps: [DEAD + '/news-sitemap.xml'], rss: DEAD + '/feed/' }, base: DEAD }, since, until, cfg, new Set(), [news]), (e) => e instanceof PortalError && e.kind === 'connection');
  assert.ok(Date.now() - t0 < 12000, `a dead site must fail fast (took ${Date.now() - t0} ms)`);
  assert.ok(f.state(new URL(DEAD).host).dead, 'circuit breaker: later requests to the dead site are skipped at once');
  const t1 = Date.now(); await f.get(DEAD + '/x'); assert.ok(Date.now() - t1 < 50);
  const nx = await discover(f, 'no-such-site-for-the-test.invalid', { ...cfg, crawl: { ...cfg.crawl, allowPrivateAddresses: false } });
  assert.ok(['dead', 'connection'].includes(nx.kind), nx.kind); // 'dead' when DNS answers "no such name"; 'connection' if the test machine has no DNS at all
  step('an unreachable site fails fast (connection, not "not published"); a domain that does not exist is named as such');
  await f.close();

  // ---- the app, through the same API the web page uses
  const server = createApp(cfg).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Sign-in: a "Sign in" button on the login page, no password. The name typed there is the operator.
  const jar = { cookie: '' };
  const api = async (method, url, body, raw) => {
    const r = await fetch(base + url, { method, headers: { Cookie: jar.cookie, 'X-Tracker': '1', 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }, body: raw || (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer() };
  };
  assert.strictEqual((await fetch(base + '/api/state')).status, 401);                        // not signed in
  assert.strictEqual((await fetch(base + `/proof/${ist().date}/x.jpg`)).status, 401);
  assert.strictEqual((await fetch(base + `/report/${ist().date}`)).status, 401);
  assert.strictEqual((await fetch(base + '/')).status, 200);                                 // the page itself loads, to show the login form
  const s0 = await (await fetch(base + '/api/session')).json();
  assert.deepStrictEqual([s0.signedIn, s0.requirePassword], [false, false]);
  const asJson = { 'Content-Type': 'application/json' };
  assert.strictEqual((await fetch(base + '/api/login', { method: 'POST', headers: asJson, body: '{}' })).status, 403); // a request not sent by the tracker's own page
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { ...asJson, 'X-Tracker': '1' }, body: JSON.stringify({ name: 'Asha Verma' }) });
  assert.strictEqual(login.status, 200);
  const setCookie = login.headers.getSetCookie()[0];
  assert.ok(/HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie), setCookie);
  jar.cookie = setCookie.split(';')[0];
  assert.strictEqual((await api('GET', '/api/state')).body.operator, 'Asha Verma');
  const forged = jar.cookie.replace(/\.[^.]+$/, '.AAAA');
  assert.strictEqual((await fetch(base + '/api/state', { headers: { Cookie: forged } })).status, 401);           // a tampered cookie is refused
  const csrf = await fetch(base + '/api/share/test', { method: 'POST', headers: { Cookie: jar.cookie } });
  assert.strictEqual(csrf.status, 403);                                                      // signed in, but not sent by the tracker's own page
  const hdr = (await fetch(base + '/api/state', { headers: { Cookie: jar.cookie } })).headers;
  assert.ok(hdr.get('x-frame-options') === 'DENY' && hdr.get('content-security-policy').includes("script-src 'self'"));
  assert.strictEqual((await api('POST', '/api/login', { name: '' })).status, 200);           // an empty name signs in as "Operator"
  assert.strictEqual((await api('GET', '/api/nothing-here')).status, 404);
  assert.strictEqual((await api('PUT', '/api/settings', { password: 'Some-pass-123' })).status, 400); // no password in this mode
  step('sign-in by a button, no password; name recorded; tampered cookie, outside requests and signed-out access refused; security headers set');

  // portal list: import from Excel, then add / edit / delete
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['S.No.', 'Edition name']);
  [A.url + ' (Fake A)', B.url, C.url, 'www.SomeApp.example (An app)', A.url].forEach((v, i) => ws.addRow([i + 1, v]));
  let r = await api('POST', '/api/portals/import', null, Buffer.from(await wb.xlsx.writeBuffer()));
  assert.deepStrictEqual([r.status, r.body.portals], [200, 4], JSON.stringify(r.body));       // the duplicate row is dropped
  r = await api('POST', '/api/portals', { domain: D.url, name: 'Fake D' });
  assert.strictEqual(r.body.id, 5);
  assert.strictEqual((await api('POST', '/api/portals', { domain: D.url })).status, 400);       // already in the list
  await api('POST', '/api/portals', { id: 4, domain: 'someapp.example', type: 'app', name: 'An app' });
  r = await api('POST', '/api/portals', { domain: 'to-delete.example' });
  assert.strictEqual((await api('DELETE', `/api/portals/${r.body.id}`)).status, 200);
  assert.strictEqual((await api('POST', '/api/portals', { domain: DEAD, name: 'Unreachable' })).body.id, 6);   // nothing answers here
  assert.strictEqual((await api('POST', '/api/portals', { domain: E.url, name: 'Plain HTML site' })).body.id, 7);
  assert.strictEqual((await api('GET', '/api/portals')).body.length, 7);
  step('portal list: Excel import, add, edit, delete, duplicates refused');

  // news to track
  const today = ist().date;
  assert.strictEqual((await api('POST', '/api/news', { date: today, item: { ...NEWS, facts: NEWS.facts.slice(0, 1) } })).status, 400);
  assert.strictEqual((await api('POST', '/api/news', { date: '../../x', item: NEWS })).status, 400);
  assert.strictEqual((await api('POST', '/api/news', { date: today, item: NEWS })).status, 200);
  assert.strictEqual((await api('POST', '/api/run', { date: '2001-01-01' })).status, 400);
  step('news to track: saved, incomplete entries refused');

  // run from the page
  const waitJob = async () => { for (let i = 0; i < 600; i++) { const j = (await api('GET', '/api/job')).body; if (!j.running) return j; await sleep(300); } throw new Error('run did not finish'); };
  assert.strictEqual((await api('POST', '/api/run', { date: today })).status, 200);
  let j = await waitJob();
  assert.strictEqual(j.error, '', j.error);
  let state = (await api('GET', `/api/state?date=${today}`)).body;
  const res = (id) => state.results.rows.find((x) => x.portalId === id).results['TEST-01'];
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6, 7].map((id) => res(id).status), ['published', 'published', 'published', 'not_checked', 'not_sure', 'not_checked', 'published']);
  const rowOf = (id) => state.results.rows.find((x) => x.portalId === id);
  assert.deepStrictEqual([4, 6, 7].map((id) => rowOf(id).kind), ['app', 'connection', '']);   // the unreachable portal is "not checked - connection", never "not published"
  assert.ok(/did not answer|did not open/.test(rowOf(6).error), rowOf(6).error);
  assert.ok(res(1).photos.length === 2 && res(5).photos.length >= 1 && res(7).photos.length >= 1 && res(1).publishedAt, 'photos and publish time recorded');
  assert.strictEqual((await api('GET', `/proof/${today}/${res(1).photos[0]}`)).status, 200);
  assert.strictEqual((await fetch(`${base}/proof/${today}/..%2F..%2Fsettings.json`, { headers: { Cookie: jar.cookie } })).status, 400);
  assert.ok(state.results.runs.at(-1).phases.crawl >= 0 && rowOf(1).seconds >= 0, 'time per phase and per portal recorded');
  assert.ok(fs.existsSync(store.P.report(today)) && fs.existsSync(store.P.reportLean(today)) && fs.statSync(store.P.reportLean(today)).size < fs.statSync(store.P.report(today)).size, 'a small Excel without photos exists for the e-mail');
  step('run from the page: 4 published (one through the browser fallback, one from a plain HTML home page), 1 not sure, 1 app and 1 unreachable portal "not checked"; photos taken');

  // retry only the portals that could not be reached: the rest of the results stay as they are
  const goodBefore = JSON.stringify([1, 2, 3, 5, 7].map((id) => [res(id).status, res(id).url, res(id).photos]));
  assert.strictEqual((await api('POST', '/api/run', { date: today, only: 'failed' })).status, 200);
  j = await waitJob();
  assert.strictEqual(j.error, '', j.error);
  state = (await api('GET', `/api/state?date=${today}`)).body;
  assert.strictEqual(JSON.stringify([1, 2, 3, 5, 7].map((id) => [res(id).status, res(id).url, res(id).photos])), goodBefore);
  assert.strictEqual(rowOf(6).kind, 'connection');
  assert.ok(state.results.runs.at(-1).kind.includes('retry') && state.results.rows.length === 7);
  step('"retry unreachable portals" runs only those and keeps every other result');

  // operator review of the "not sure" result
  const rv = (decision) => api('POST', '/api/review', { date: today, code: 'TEST-01', portalId: 5, url: res(5).url, decision });
  await rv('approved');
  state = (await api('GET', `/api/state?date=${today}`)).body;
  assert.deepStrictEqual([res(5).status, res(5).review.decision, res(5).review.by], ['published', 'approved', 'Asha Verma']);
  await rv(null);
  state = (await api('GET', `/api/state?date=${today}`)).body;
  assert.deepStrictEqual([res(5).status, res(5).review], ['not_sure', null]);
  await rv('rejected');
  state = (await api('GET', `/api/state?date=${today}`)).body;
  assert.strictEqual(res(5).status, 'not_published');
  step('operator review: approve, undo, disapprove change the status and record who decided');

  // second run: the decision stays, photos are not re-shot, pages already read are not fetched again
  const photoTime = fs.statSync(path.join(store.P.proofDir(today), res(1).photos[0])).mtimeMs;
  const hitsBefore = A.hits.count;
  await api('POST', '/api/run', { date: today });
  j = await waitJob();
  assert.strictEqual(j.error, '', j.error);
  state = (await api('GET', `/api/state?date=${today}`)).body;
  assert.deepStrictEqual([res(5).status, res(5).autoStatus, res(1).status], ['not_published', 'not_sure', 'published']);
  assert.strictEqual(fs.statSync(path.join(store.P.proofDir(today), res(1).photos[0])).mtimeMs, photoTime);
  // 3 feeds + the 3 pages that carry a key fact + 1 for the internet check at the start of every run
  assert.ok(A.hits.count - hitsBefore <= 7, `second run should fetch only feeds and the matched articles, made ${A.hits.count - hitsBefore} requests`);
  assert.strictEqual(state.results.runs.length, 3);                                // first run, retry of unreachable portals, this run
  step('second run: review kept, photos reused, irrelevant pages not fetched again');

  // Excel report
  const small = await api('GET', `/report/${today}?photos=0`);
  assert.ok(small.status === 200 && small.body.byteLength < (await api('GET', `/report/${today}`)).body.byteLength, 'the small download (no photos) is smaller than the full report');
  r = await api('GET', `/report/${today}`);
  const xl = new ExcelJS.Workbook();
  await xl.xlsx.load(Buffer.from(r.body));
  assert.deepStrictEqual(xl.worksheets.map((w) => w.name), ['Summary Overview', 'Summary', 'Details', 'Photos']);
  assert.ok(String(xl.getWorksheet('Details').getCell('D6').value).includes('rejected by Asha Verma'));
  // the first sheet: the totals and the pie charts of the Results page (4 published, 1 not published, 2 not checked on 7 portals)
  const ov = xl.getWorksheet('Summary Overview');
  // (the Excel library's reader drops a cached result of 0; the file does hold it, which is checked on the stored XML just below)
  const val = (cell) => { const v = cell.value; return v && typeof v === 'object' && v.formula !== undefined ? (v.result === undefined ? 0 : v.result) : v; };
  const sheetXml = await (await require('jszip').loadAsync(fs.readFileSync(store.P.report(today)))).file('xl/worksheets/sheet1.xml').async('string');
  assert.ok(/Not sure\*&quot;\)<\/f><v>0<\/v>/.test(sheetXml), 'a count of 0 keeps its cached value, for viewers that do not recalculate');
  assert.deepStrictEqual([val(ov.getCell('B6')), val(ov.getCell('B7')), val(ov.getCell('B8'))], [7, 5, 2], 'portals on the list / checked / not checked');
  assert.ok(String(ov.getCell('B6').value.formula).startsWith('COUNTA(Summary!'), 'the counts are formulas on the Summary sheet');
  let ovHead = 0; ov.eachRow((row, i) => { if (!ovHead && row.getCell(1).value === 'Code') ovHead = i; });
  const item = ov.getRow(ovHead + 1);
  assert.deepStrictEqual([1, 3, 4, 5, 6, 7].map((c) => val(item.getCell(c))), ['TEST-01', 4, 1, 0, 2, 5], 'code, published, not published, not sure, not checked, checked');
  assert.ok(Math.abs(val(item.getCell(8)) - 0.8) < 1e-9, 'published share of the checked portals');
  assert.strictEqual(ov.getImages().length, 2, 'a pie for the portals checked, and one for the news item');
  const lean = new ExcelJS.Workbook();
  await lean.xlsx.readFile(store.P.reportLean(today));
  assert.deepStrictEqual(lean.worksheets.map((w) => w.name), ['Summary Overview', 'Summary', 'Details'], 'the e-mailed version has the overview too, without photos');
  assert.strictEqual(lean.getWorksheet('Summary Overview').getImages().length, 2);
  const png = require('../server/charts').pie([{ value: 3, color: [22, 163, 74] }, { value: 1, color: [220, 38, 38] }, { value: 0, color: [245, 158, 11] }]);
  assert.ok(png.slice(1, 4).toString() === 'PNG' && png.length > 500 && png.length < 20000, 'a pie chart picture');
  assert.ok(require('../server/charts').pie([{ value: 0, color: [1, 2, 3] }]).length > 100, 'a pie with nothing to show is still a picture');
  step('Excel report: Summary Overview first (totals, table per news item, pie charts), then Summary, Details with the operator\'s decision, Photos; the e-mailed copy has the overview too');

  // sharing by e-mail, against a fake mail server
  const mails = [];
  const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, session, cb) { let d = ''; stream.on('data', (c) => { d += c; }); stream.on('end', () => { mails.push({ to: session.envelope.rcptTo.map((x) => x.address), data: d }); cb(); }); } });
  await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
  assert.strictEqual((await api('POST', '/api/share', { date: today })).status, 400);              // not set up yet
  assert.strictEqual((await api('PUT', '/api/settings', { share: { enabled: true, to: ['not-an-address'], smtp: {} } })).status, 400);
  r = await api('PUT', '/api/settings', { share: { enabled: true, when: 'final', to: ['officer@example.org', 'desk@example.org'], from: 'tracker@example.org', smtp: { host: '127.0.0.1', port: smtp.server.address().port, secure: false, user: '', pass: 'secret' } } });
  assert.ok(r.body.share.ready && r.body.share.smtp.pass === '' && r.body.share.smtp.hasPass, 'the mail password is never sent back to the page');
  assert.strictEqual((await api('POST', '/api/share/test')).status, 200);
  assert.strictEqual((await api('POST', '/api/share', { date: today })).status, 200);
  assert.strictEqual(mails.length, 2);
  assert.deepStrictEqual(mails[1].to, ['officer@example.org', 'desk@example.org']);
  assert.ok(/CM_news_tracking_.*_summary\.xlsx/.test(mails[1].data) && mails[1].data.includes('TEST-01'), 'the small Excel (no photos) is what is e-mailed');
  step('sharing: test message and results with the (small) Excel attached reach both recipients');

  // schedule: 10:00, 13:00, 16:00 and a final run at 17:30 (India time), with a fake clock
  assert.deepStrictEqual([cfg.schedule.runTimes, cfg.schedule.finalTime], [['10:00', '13:00', '16:00'], '17:30']);
  const at = (hm) => new Date(`${today}T${hm}:00+05:30`);
  fs.rmSync(store.P.schedule(), { force: true });
  const runsBefore = store.getResults(today).runs.length;
  assert.strictEqual(await runner.tick(cfg, at('09:59')), null);
  assert.strictEqual(await runner.tick(cfg, at('10:00')), 'scheduled');
  assert.strictEqual(await runner.tick(cfg, at('10:01')), null);                  // a slot runs once
  assert.strictEqual(await runner.tick(cfg, at('12:59')), null);
  assert.strictEqual(await runner.tick(cfg, at('16:20')), 'scheduled');           // server was off at 13:00 and 16:00: one catch-up run
  assert.strictEqual(mails.length, 2);                                            // nothing shared before the final run
  assert.strictEqual(await runner.tick(cfg, at('17:30')), 'final');
  assert.strictEqual(mails.length, 3);                                            // final run shares the results
  assert.strictEqual(await runner.tick(cfg, at('17:31')), null);
  assert.strictEqual(await runner.tick(cfg, at('19:00')), null);                  // no runs after the final one
  const runs = store.getResults(today).runs.slice(runsBefore).map((x) => x.kind);
  assert.deepStrictEqual(runs, ['scheduled', 'scheduled', 'final']);
  const noNews = new Date(`${ist(new Date(Date.now() + 864e5)).date}T10:00:00+05:30`);
  assert.strictEqual(await runner.tick(cfg, noNews), null);                       // a day without news: nothing runs
  r = await api('PUT', '/api/settings', { schedule: { runTimes: ['09:00', '12:00'], finalTime: '18:00' } });
  assert.deepStrictEqual(r.body.schedule, { runTimes: ['09:00', '12:00'], finalTime: '18:00' });
  assert.strictEqual((await api('PUT', '/api/settings', { schedule: { runTimes: ['9am'], finalTime: '18:00' } })).status, 400);
  step('schedule: 10:00, 13:00, 16:00, final 17:30 with sharing; catch-up after downtime; times editable');

  // history: every day with news or results, newest first, with the counts and the checks run on each
  const yesterday = ist(new Date(Date.now() - 864e5)).date;
  assert.strictEqual((await api('POST', '/api/news', { date: yesterday, item: NEWS })).status, 200); // news entered, never checked
  assert.strictEqual((await fetch(base + '/api/history')).status, 401);
  r = await api('GET', '/api/history');
  assert.deepStrictEqual(r.body.map((d) => [d.date, d.results]), [[today, true], [yesterday, false]]);
  const hd = r.body[0];
  assert.ok(hd.portals === 7 && hd.news[0].code === 'TEST-01' && hd.news[0].published >= 4 && hd.news[0].checked === hd.portals - hd.news[0].not_checked, JSON.stringify(hd.news));
  assert.ok(hd.runs.length >= 6 && hd.runs.every((x, i, a) => !i || a[i - 1].at >= x.at) && hd.runs[0].phases && hd.shared, 'the checks of the day, newest first, with their times and the e-mail');
  assert.deepStrictEqual([r.body[1].newsCount, r.body[1].runs.length], [1, 0]);
  const rvBefore = hd.news[0].not_published;
  await api('POST', '/api/review', { date: today, code: 'TEST-01', portalId: 5, url: res(5).url, decision: 'approved' });
  assert.strictEqual((await api('GET', '/api/history')).body[0].news[0].published, hd.news[0].published + (res(5).status === 'published' ? 0 : 1)); // a decision changes the day's counts at once
  await api('POST', '/api/review', { date: today, code: 'TEST-01', portalId: 5, url: res(5).url, decision: 'rejected' });
  assert.strictEqual((await api('GET', '/api/state')).body.date, today, 'the page opens on today, whatever older days exist');
  step('history: every day with news or results, newest first, with counts, the checks run on each and the e-mail; decisions update the counts');

  // no internet: the run is not started, the slot is given back and tried again ten minutes later
  const offCfg = JSON.parse(JSON.stringify(cfg));
  offCfg.crawl.proxy = 'http://127.0.0.1:9';                                       // a proxy that is down: nothing can be reached
  fs.rmSync(store.P.schedule(), { force: true });
  assert.strictEqual(await runner.tick(offCfg, at('10:00')), 'scheduled');
  assert.ok(/no internet/i.test((await api('GET', '/api/job')).body.error), 'the page says why nothing ran');
  const stOff = JSON.parse(fs.readFileSync(store.P.schedule(), 'utf8'));
  assert.ok(stOff.retryAfter > at('10:00').getTime() && !stOff.slotDone, JSON.stringify(stOff));
  assert.strictEqual(await runner.tick(offCfg, at('10:05')), null);                // still waiting
  assert.strictEqual(await runner.tick(cfg, at('10:11')), 'scheduled');            // the internet is back: the slot runs
  step('no internet: nothing is marked failed or "not published"; the check is tried again ten minutes later');

  // automatic cleanup of old days (today is never touched), limits editable
  const oldDay = '2020-01-01';
  fs.mkdirSync(store.P.proofDir(oldDay), { recursive: true }); fs.writeFileSync(path.join(store.P.proofDir(oldDay), 'a.jpg'), 'x');
  fs.writeFileSync(store.P.report(oldDay), 'x'); fs.writeFileSync(store.P.seen(oldDay), '{}');
  assert.strictEqual((await api('PUT', '/api/settings', { retention: { proofDays: 0, reportDays: 0, resultsDays: 0 } })).status, 200); // 0 = keep for ever
  cleanup(cfg);
  assert.ok(fs.existsSync(store.P.proofDir(oldDay)) && fs.existsSync(store.P.report(oldDay)) && !fs.existsSync(store.P.seen(oldDay)), 'kept for ever, except the short-lived cache');
  assert.strictEqual((await api('PUT', '/api/settings', { retention: { proofDays: 30, reportDays: 30, resultsDays: 365 } })).status, 200);
  assert.strictEqual((await api('PUT', '/api/settings', { retention: { proofDays: -1, reportDays: 30, resultsDays: 365 } })).status, 400);
  r = await api('POST', '/api/cleanup');
  assert.ok(r.status === 200 && r.body.removed === 2 && !fs.existsSync(store.P.proofDir(oldDay)) && !fs.existsSync(store.P.report(oldDay)), JSON.stringify(r.body));
  assert.ok(fs.existsSync(store.P.proofDir(today)) && fs.existsSync(store.P.report(today)) && store.getResults(today), 'today is kept');
  assert.ok((await api('GET', '/api/storage')).body.bytes > 0);
  step('cleanup: days older than the limit are deleted, today is kept, 0 keeps for ever, limits editable on the page');

  // Windows: the PC is kept awake while a check runs (a laptop that sleeps mid-check drops its network)
  const awake = require('../server/keepAwake').start();
  if (process.platform === 'win32') assert.ok(awake.pid > 0, 'the keep-awake helper starts');
  awake.stop();
  assert.strictEqual(loadConfig().keepAwake, true);
  step('keep-awake: the PC is kept awake for the length of a check (Windows)');

  // password mode (config.json auth.requirePassword): shared password, change, lock-out after ten wrong ones
  const pcfg = JSON.parse(JSON.stringify(cfg));
  pcfg.auth.requirePassword = true;
  store.setPassword('Test-pass-123');
  const pserver = createApp(pcfg).listen(0, '127.0.0.1');
  await new Promise((ok) => pserver.once('listening', ok));
  const pbase = `http://127.0.0.1:${pserver.address().port}`;
  const plogin = (name, password) => fetch(pbase + '/api/login', { method: 'POST', headers: { ...asJson, 'X-Tracker': '1' }, body: JSON.stringify({ name, password }) });
  assert.strictEqual((await (await fetch(pbase + '/api/session')).json()).requirePassword, true);
  assert.strictEqual((await plogin('Asha', 'wrong')).status, 401);
  const pok = await plogin('Asha', 'Test-pass-123');
  assert.strictEqual(pok.status, 200);
  const pcookie = pok.headers.getSetCookie()[0].split(';')[0];
  const papi = async (method, url, body) => { const x = await fetch(pbase + url, { method, headers: { Cookie: pcookie, 'X-Tracker': '1', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: x.status, body: await x.json() }; };
  assert.strictEqual((await papi('PUT', '/api/settings', { password: 'short' })).status, 400);
  assert.strictEqual((await papi('PUT', '/api/settings', { password: 'New-pass-4567' })).status, 200);
  assert.strictEqual((await plogin('Asha', 'Test-pass-123')).status, 401);        // the old password no longer works
  assert.strictEqual((await plogin('Asha', 'New-pass-4567')).status, 200);
  for (let i = 0; i < 10; i++) assert.strictEqual((await plogin('x', 'guess')).status, 401);
  assert.strictEqual((await plogin('Asha', 'New-pass-4567')).status, 429);        // locked out, even with the right password
  pserver.close();
  step('password mode: shared password, change works, ten wrong passwords lock that computer out');

  // ---- the Vercel function (server/serverless.js): no disk, no scheduler, no Chrome; the page sends the portals in batches
  const sl = require('../server/serverless');
  const slServer = sl.createServerlessApp({ cfg: { crawl: { allowPrivateAddresses: true } }, secret: 'test-secret' }).listen(0, '127.0.0.1');
  await new Promise((ok) => slServer.once('listening', ok));
  const slBase = 'http://127.0.0.1:' + slServer.address().port;
  const slJar = { c: '' };
  const sl_ = async (method, url, body, raw) => {
    const x = await fetch(slBase + url, { method, headers: { Cookie: slJar.c, 'X-Tracker': '1', 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }, body: raw || (body ? JSON.stringify(body) : undefined) });
    const type = x.headers.get('content-type') || '';
    return { status: x.status, headers: x.headers, body: type.includes('json') ? await x.json() : Buffer.from(await x.arrayBuffer()) };
  };
  assert.deepStrictEqual([(await fetch(slBase + '/api/info').then((x) => x.json())).mode, (await fetch(slBase + '/api/seed')).status], ['serverless', 401]);
  const slLogin = await fetch(slBase + '/api/login', { method: 'POST', headers: { 'X-Tracker': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Asha' }) });
  assert.strictEqual(slLogin.status, 200);
  slJar.c = slLogin.headers.getSetCookie()[0].split(';')[0];
  assert.strictEqual((await fetch(slBase + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);   // not sent by the tracker's own page
  assert.strictEqual((await fetch(slBase + '/api/seed', { headers: { Cookie: slJar.c.replace(/\.[^.]+$/, '.AAAA') } })).status, 401);                     // a forged cookie
  const seed = (await sl_('GET', '/api/seed')).body;
  assert.ok(seed.length === 592 && seed.filter((p) => Object.keys(p.endpoints || {}).length).length > 500, 'the portal list comes with what is known about each portal');
  // one batch: discovery (nothing is known about these portals), reading and matching, all inside the one request
  const batch = [{ id: 1, domain: A.url, type: 'news' }, { id: 2, domain: B.url, type: 'news' }, { id: 3, domain: E.url, type: 'news' }, { id: 4, domain: DEAD, type: 'news' }, { id: 5, domain: 'someapp.example', type: 'app' }];
  const slStart = Date.now();
  const cr = await sl_('POST', '/api/check', { news: [NEWS], portals: batch });
  assert.strictEqual(cr.status, 200, JSON.stringify(cr.body));
  const slRow = (id) => cr.body.rows.find((x) => x.portalId === id);
  assert.deepStrictEqual([1, 2, 3].map((id) => slRow(id).results['TEST-01'].status), ['published', 'published', 'published'], JSON.stringify(cr.body.rows.map((x) => [x.portalId, x.kind, x.error])));
  assert.deepStrictEqual([slRow(4).kind, slRow(4).results['TEST-01'].status, slRow(5).kind], ['connection', 'not_checked', 'app'], 'an unreachable portal is "not checked", an app is skipped');
  assert.ok(cr.body.portals.find((x) => x.id === 1).endpoints.sitemaps && cr.body.portals.find((x) => x.id === 3).endpoints.search, 'what was found about each portal is returned, so the page can keep it');
  assert.ok(cr.body.window.since < cr.body.window.until && Date.now() - slStart < 50000, 'a batch finishes well inside the function limit (' + (Date.now() - slStart) + ' ms)');
  // a portal whose feeds are already known is read without discovery
  const known = await sl_('POST', '/api/check', { news: [NEWS], portals: [{ id: 1, domain: A.url, type: 'news', dv: 99, endpoints: cr.body.portals.find((x) => x.id === 1).endpoints }] });
  assert.strictEqual(known.body.rows[0].results['TEST-01'].status, 'published');
  // bad input is refused with a reason
  assert.strictEqual((await sl_('POST', '/api/check', { news: [], portals: batch })).status, 400);
  assert.strictEqual((await sl_('POST', '/api/check', { news: [{ ...NEWS, facts: NEWS.facts.slice(0, 1) }], portals: batch })).status, 400);
  assert.strictEqual((await sl_('POST', '/api/check', { news: [NEWS], portals: Array.from({ length: 17 }, (_, i) => ({ id: i + 1, domain: 'x' + i + '.example' })) })).status, 400);
  // the Excel report is made from the results the page holds and sent back as a download (no disk)
  const day = { date: today, generatedAt: new Date().toISOString(), window: cr.body.window, shared: null, runs: [{ at: new Date().toISOString(), kind: 'manual', portals: 5, seconds: 12, phases: { crawl: 12 } }],
    news: [{ code: NEWS.code, title: NEWS.title, headline: NEWS.headline, url: '', issuedAt: NEWS.issuedAt, facts: NEWS.facts.map((f) => ({ label: f.label, must: f.must })) }], rows: cr.body.rows };
  const rep = await sl_('POST', '/api/report', { results: day });
  assert.ok(rep.status === 200 && /spreadsheetml/.test(rep.headers.get('content-type')) && /CM_news_tracking_/.test(rep.headers.get('content-disposition')) && rep.body.length > 5000);
  const slXl = new ExcelJS.Workbook(); await slXl.xlsx.load(rep.body);
  assert.deepStrictEqual(slXl.worksheets.map((w) => w.name), ['Summary Overview', 'Summary', 'Details'], 'the same report as the local one, without photos');
  const slOv = slXl.getWorksheet('Summary Overview');
  assert.deepStrictEqual([slOv.getCell('B6').value.result, slOv.getCell('B8').value.result], [5, 2], 'portals on the list / not checked');
  assert.strictEqual(slOv.getImages().length, 2);
  assert.strictEqual((await sl_('POST', '/api/report', { results: { date: 'x', rows: [] } })).status, 400);
  // an Excel list of portals is read and tidied for the page to merge
  const wb2 = new ExcelJS.Workbook(); const ws2 = wb2.addWorksheet('S'); ws2.addRow(['S.No.', 'Address']); ['https://www.One.example/ (One)', 'two.example', 'two.example'].forEach((v, i) => ws2.addRow([i + 1, v]));
  const pp = await sl_('POST', '/api/parse-portals', null, Buffer.from(await wb2.xlsx.writeBuffer()));
  assert.deepStrictEqual(pp.body.map((x) => [x.domain, x.name]), [['one.example', 'One'], ['two.example', '']]);
  step('Vercel function: sign-in cookie, portal list, a batch check (discovery, reading, matching), bad input refused, Excel report sent as a download, Excel portal list parsed');
  slServer.close();

  // ---- online version: the app password, and shared storage in Vercel Blob
  const { fakeBlob } = require('./fake-blob');
  const zlib = require('zlib');
  const blob = fakeBlob();
  const startSl = async (options) => {
    const s = sl.createServerlessApp({ secret: 'test-secret', wrongPasswordDelayMs: 0, blob, ...options }).listen(0, '127.0.0.1');
    await new Promise((ok) => s.once('listening', ok));
    return { s, url: 'http://127.0.0.1:' + s.address().port };
  };
  const signIn = async (app, password) => {
    const x = await fetch(app.url + '/api/login', { method: 'POST', headers: { 'X-Tracker': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Asha', password }) });
    return { status: x.status, cookie: x.status === 200 ? x.headers.getSetCookie()[0].split(';')[0] : '' };
  };
  const call = (app, cookie, method, url, body, headers = {}) => fetch(app.url + url, { method, headers: { Cookie: cookie, 'X-Tracker': '1', 'Content-Type': 'application/octet-stream', ...headers }, body });
  const noPassword = await startSl({ password: '' });
  const info0 = await (await fetch(noPassword.url + '/api/info')).json();
  assert.deepStrictEqual([info0.storage, info0.storageNeedsPassword], ['browser', true], 'with no password nothing is stored where others could read it');
  const open0 = await signIn(noPassword);
  assert.strictEqual((await call(noPassword, open0.cookie, 'GET', '/api/store?key=portals')).status, 404);
  noPassword.s.close();

  const locked = await startSl({ password: 'Office-pass-1' });
  assert.strictEqual((await (await fetch(locked.url + '/api/info')).json()).storage, 'cloud');
  assert.strictEqual((await (await fetch(locked.url + '/api/session')).json()).requirePassword, true);
  assert.deepStrictEqual([(await signIn(locked)).status, (await signIn(locked, 'office-pass-1')).status], [401, 401]);
  assert.strictEqual((await call(locked, open0.cookie, 'GET', '/api/seed')).status, 401, 'a cookie from the version without a password does not get in');
  assert.strictEqual((await call(locked, '', 'GET', '/api/store?key=portals')).status, 401);
  const me = await signIn(locked, 'Office-pass-1');
  assert.strictEqual(me.status, 200);
  const key = '/api/store?key=' + encodeURIComponent('news:2026-01-02');
  const packed = (v) => zlib.gzipSync(JSON.stringify(v));
  assert.strictEqual((await call(locked, me.cookie, 'GET', key)).status, 204, 'nothing stored yet');
  assert.strictEqual((await call(locked, me.cookie, 'PUT', key, packed({ items: ['one'] }))).status, 200);
  assert.strictEqual((await call(locked, me.cookie, 'PUT', key, packed({ items: ['two'] }))).status, 200, 'saving again replaces it');
  assert.ok(blob.files.has('tracker/news/2026-01-02.json.gz'));
  const back = Buffer.from(await (await call(locked, me.cookie, 'GET', key)).arrayBuffer());
  assert.deepStrictEqual(JSON.parse(zlib.gunzipSync(back).toString()), { items: ['two'] });
  assert.deepStrictEqual(await (await call(locked, me.cookie, 'GET', '/api/store-keys')).json(), ['news:2026-01-02']);
  for (const bad of ['../secret', 'settings', 'news:../../x', 'results:2026-1-2']) assert.strictEqual((await call(locked, me.cookie, 'PUT', '/api/store?key=' + encodeURIComponent(bad), packed({}))).status, 400, bad);
  assert.strictEqual((await call(locked, me.cookie, 'PUT', key, Buffer.from('not gzip'))).status, 400);
  assert.strictEqual((await fetch(locked.url + key, { method: 'DELETE', headers: { Cookie: me.cookie } })).status, 403, 'not sent by the tracker\'s own page');
  assert.strictEqual((await call(locked, me.cookie, 'DELETE', key)).status, 200);
  assert.strictEqual((await call(locked, me.cookie, 'GET', key)).status, 204);
  const zipped = await call(locked, me.cookie, 'POST', '/api/report', packed({ results: day }));
  assert.ok(zipped.status === 200 && /spreadsheetml/.test(zipped.headers.get('content-type')), 'the report is also made from compressed results');
  for (let i = 0; i < 10; i++) await signIn(locked, 'wrong');
  assert.strictEqual((await signIn(locked, 'Office-pass-1')).status, 429, 'locked out after ten wrong passwords');
  locked.s.close();
  step('online version: password required (and lock-out); shared Vercel storage only with a password; save, read, replace, list, delete; only the tracker\'s own files');

  // ---- news as the department sends it: Date, Topic/Subject, Link, Keywords, DPR ID
  const { buildItem } = require('../server/newsFields');
  const { parseNewsExcel, isoDate } = require('../server/newsExcel');
  const { compile: compileNews, score: scoreNews } = require('../server/match');
  const gumla = buildItem({
    date: '2026-12-02', dprId: 'DPR-530', keywords: 'GUMLA ACCIDENT',
    topic: 'गुमला सड़क हादसे में जनहानि पर मुख्यमंत्री श्री विष्णु देव साय ने जताया गहरा शोक',
    link: 'https://dprcg.gov.in/post/1/Raipur-Chief-Minister-Shri-Vishnu-Deo-Sai-has-expressed-deep-grief-over-the-loss-of-life-in-the-Gumla-road-accident',
  });
  assert.deepStrictEqual(gumla.facts.find((x) => x.label === 'गुमला').aliases, ['गुमला', 'Gumla'], 'the place is found in both spellings');
  const judge = (title, text) => scoreNews(compileNews(gumla), { url: 'u', title, text, paragraphs: [text], published: null }, cfg).status;
  assert.strictEqual(judge('गुमला हादसे पर मुख्यमंत्री साय ने जताया शोक', 'गुमला सड़क हादसे में जनहानि पर विष्णु देव साय ने शोक जताया।'), 'published');
  assert.strictEqual(judge('CM Sai condoles Gumla road accident deaths', 'Chief Minister Vishnu Deo Sai expressed grief over the accident in Gumla.'), 'published');
  assert.strictEqual(judge('रायगढ़ सड़क हादसे पर मुख्यमंत्री साय ने जताया शोक', 'सड़क हादसे में जनहानि पर विष्णु देव साय ने गहरा शोक जताया।'), 'not_published', 'another accident');
  assert.strictEqual(judge('गुमला में सड़क हादसा', 'गुमला में सड़क हादसे में जनहानि हुई। पुलिस जांच कर रही है।'), 'not_published', 'the accident without the Chief Minister');
  const kharora = buildItem({ date: '2026-12-02', dprId: 'DPR-531', topic: 'मुख्यमंत्री श्री विष्णु देव साय ने सतनाम धाम खरोरा में गुरुगद्दी के दर्शन कर लिया आशीर्वाद', link: 'https://dprcg.gov.in/post/2/Raipur-Chief-Minister-Shri-Vishnu-Deo-Sai-visited-Satnam-Dham-Kharora-paid-obeisance-at-the-Guru-Gaddi' });
  for (const [hi, en] of [['सतनाम', 'Satnam'], ['खरोरा', 'Kharora'], ['गुरुगद्दी', 'Guru Gaddi']]) assert.deepStrictEqual((kharora.facts.find((x) => x.label === hi) || {}).aliases, [hi, en]);
  for (const bad of [{ dprId: '' }, { date: '2026-02-30' }, { topic: 'x' }, { link: 'javascript:alert(1)' }]) assert.throws(() => buildItem({ date: '2026-12-02', topic: gumla.headline, dprId: 'DPR-1', ...bad }));
  for (const [written, read] of [['02-12-2026', '2026-12-02'], ['2/12/26', '2026-12-02'], ['2026-12-02', '2026-12-02'], [46358, '2026-12-02'], [new Date('2026-12-02T00:00:00Z'), '2026-12-02']]) assert.strictEqual(isoDate(written), read, String(written));
  const book = new (require('exceljs').Workbook)();
  const sh = book.addWorksheet('Sheet1');
  sh.addRow(['DPR ID', 'Date', 'Topic/Subject', 'Link', 'Keywords']); // the columns may be in any order
  sh.addRow(['DPR-530', '02-12-2026', gumla.headline, { text: gumla.url, hyperlink: gumla.url }, 'GUMLA ACCIDENT']);
  sh.addRow(['DPR 531', '', kharora.headline, kharora.url, 'GURU GADDI, खरोरा']); // blank date: same as above
  const parsed = await parseNewsExcel(await book.xlsx.writeBuffer());
  assert.deepStrictEqual(parsed.items.map((x) => [x.date, x.item.code, x.item.url === (x.item.code === 'DPR-530' ? gumla.url : kharora.url)]), [['2026-12-02', 'DPR-530', true], ['2026-12-02', 'DPR-531', true]]);
  assert.deepStrictEqual(parsed.items[1].item.keywords, ['GURU GADDI', 'खरोरा']);
  const template = require('fs').readFileSync(require('path').join(__dirname, '../web/public/DPR_news_format.xlsx'));
  await assert.rejects(parseNewsExcel(template), /no news rows/);
  await assert.rejects(parseNewsExcel(Buffer.from('not excel')), /could not be read/);
  step('news in the department format: names picked from topic and link in both spellings, other accidents rejected, Excel with any column order and date style, bad input refused');

  server.close(); smtp.close(); [A, B, C, D, E].forEach((x) => x.close());
  console.log('\nALL CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error('\nTEST FAILED:', e); process.exit(1); });
