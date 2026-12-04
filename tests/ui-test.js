// Click-through test of the web page in a real (headless) browser:  node tests/ui-test.js
// Adds portals and news through the forms, runs the check, then approves and disapproves a "Not sure" result.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TRACKER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-ui-'));
process.env.TRACKER_QUIET = '1';
const { launch } = require('../server/browser');
const { serve, NEWS } = require('./fake-portals');
const { loadConfig, ist } = require('../server/util');
const store = require('../server/store');
const { createApp } = require('../server/app');

(async () => {
  const cfg = loadConfig();
  cfg.crawl.allowPrivateAddresses = true;   // the fake portals live on 127.0.0.1
  cfg.crawl.offlineWaitMinutes = 0;
  const A = await serve({ kind: 'sitemap' });
  const D = await serve({ kind: 'sitemap', only: ['/chhattisgarh/stray-mention.html', '/chhattisgarh/unrelated.html'] });
  const OLD = '2026-01-05'; // an older day with a finished check, for History and the day box
  store.saveResults(OLD, { date: OLD, generatedAt: '2026-01-05T12:00:00.000Z', window: {}, shared: null, shareError: '', rows: [],
    news: [{ code: 'OLD-1', title: 'Older news', headline: 'Older headline of the day', url: '', issuedAt: '2026-01-05T06:00:00.000Z', facts: [] }],
    runs: [{ at: '2026-01-05T12:00:00.000Z', kind: 'final', portals: 0, seconds: 90, phases: { discover: 5, crawl: 60 } }] });
  const server = createApp(cfg).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/`;

  const browser = await launch(cfg);   // Chrome or Edge, whichever the server has
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|favicon/.test(m.text())) errors.push(m.text()); });

  // Login page: nothing of the tracker is shown before signing in; a button signs in, no password
  await page.goto(base + '#portals');
  await page.waitForSelector('button:has-text("Sign in")');
  assert.strictEqual(await page.locator('#login-password').count(), 0, 'no password field in the default mode');
  assert.ok((await page.textContent('body')).includes('Press Sign in to continue'));
  assert.strictEqual(await page.locator('.rail-nav').count(), 0);
  await page.screenshot({ path: path.join(os.tmpdir(), 'ui-login.png') });
  await page.fill('#login-name', 'Asha Verma');
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('.rail-nav');
  // the slim rail: icons only; a label unrolls beside the icon on hover; the account menu holds the name and Sign out
  assert.strictEqual((await page.locator('.rail-nav a').allTextContents()).join('').trim(), '', 'the rail shows icons only');
  await page.hover('.rail-nav a[href="#news"]');
  await page.waitForSelector('.unfurl-tip.is-open');
  assert.ok((await page.textContent('.unfurl-tip.is-open')).includes('News to track'));
  await page.mouse.move(700, 400);
  await page.click('.rail-user');
  await page.waitForSelector('.rail-menu');
  assert.ok((await page.textContent('.rail-menu')).includes('Asha Verma'));
  await page.waitForTimeout(600);                                              // let the pop-up finish animating
  await page.screenshot({ path: path.join(os.tmpdir(), 'ui-rail-menu.png') });
  await page.keyboard.press('Escape');
  await page.waitForSelector('.rail-menu', { state: 'detached' });

  // Portals: add two through the form (the #portals in the address opens that section after sign-in)
  for (const [url, name] of [[A.url, 'Fake A'], [D.url, 'Fake D']]) {
    await page.fill('#p-domain', url); await page.fill('#p-name', name);
    await page.click('button:has-text("Add portal")');
    await page.waitForSelector(`td:has-text("${name}")`);
  }
  assert.strictEqual(await page.locator('tbody tr').count(), 2);

  // News to track: fill the form
  await page.click('a[href="#news"]');
  await page.fill('#f-code', NEWS.code);
  await page.fill('#f-time', ist(new Date(NEWS.issuedAt)).local.slice(0, 16));
  await page.fill('#f-title', NEWS.title);
  await page.fill('#f-headline', NEWS.headline);
  await page.fill('#f-text', NEWS.text);
  await page.click('button:has-text("Save news")');
  await page.waitForSelector('.msg.err');                                   // three empty facts: refused with a reason
  assert.ok((await page.textContent('.msg.err')).includes('key facts'));
  errors.length = 0;                                                          // that refusal (HTTP 400) is the expected one
  for (let i = 3; i < NEWS.facts.length; i++) await page.click('button:has-text("Add a fact")');
  for (const [i, f] of NEWS.facts.entries()) {
    await page.fill(`#fact-label-${i}`, f.label); await page.fill(`#fact-aliases-${i}`, f.aliases.join(', '));
    await page.setChecked(`#fact-must-${i}`, f.must);
  }
  await page.click('button:has-text("Save news")');
  await page.waitForSelector('.msg.good');
  await page.waitForSelector(`.news-item:has-text("${NEWS.code}")`);

  // Run the check from the page and wait for it to finish
  await page.click('a[href="#schedule"]');
  assert.ok((await page.textContent('dl.kv')).includes('10:00, 13:00, 16:00 and a final run at 17:30'));
  await page.click('button:has-text("Run check")');
  // when the check ends the report appears by itself: no clicking, no refresh
  await page.waitForSelector('.notice:has-text("The check is finished")', { timeout: 120000 });
  await page.waitForSelector('h2:has-text("Published on 1 of 2 portals checked")');
  assert.strictEqual(await page.evaluate(() => location.hash), '#results', 'the report is shown by itself when the check ends');

  // the overview of all news items (the same figures and pie charts as the first sheet of the Excel report)
  await page.waitForSelector('.overview');
  const overview = await page.textContent('.overview');
  assert.ok(overview.includes('Overview: 1 news item on 2 portals') && overview.includes('Portals') && overview.includes('TEST-01'), overview.slice(0, 200));
  assert.strictEqual(await page.locator('.overview .ov-card').count(), 2, 'one card for the portals and one for the news item');
  await page.click('.overview .ov-card.pick');
  await page.waitForSelector('h2:has-text("Published on 1 of 2 portals checked")');

  // Results: one published with link, time and photo; one "Not sure" waiting for the operator
  const row = (n) => page.locator('tbody > tr').filter({ has: page.locator(`td:first-child:text-is("${n}")`) });
  assert.ok((await row(1).textContent()).includes('Published'));
  assert.ok(await row(1).locator('a[href*="full-story.html"]').count(), 'link to the article');
  assert.ok(await row(1).locator('img.thumb').count(), 'photo of the article');
  assert.ok((await row(2).textContent()).includes('Not sure'));
  await page.screenshot({ path: path.join(os.tmpdir(), 'ui-review.png') });

  await row(2).getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForSelector('text=Approved by Asha Verma');
  await page.waitForSelector('h2:has-text("Published on 2 of 2 portals checked")');
  await row(2).locator('button:has-text("Undo")').click();
  await row(2).locator('button:has-text("Disapprove")').waitFor();
  await row(2).locator('button:has-text("Disapprove")').click();
  await page.waitForSelector('text=Disapproved by Asha Verma');
  assert.ok((await row(2).textContent()).includes('Not published'));

  // Photo opens enlarged; details show the key facts; Excel link is there
  await row(1).locator('button.thumb-btn').first().click();
  await page.waitForSelector('#lightbox img');
  await page.click('#lightbox button');
  await row(1).locator('button:has-text("Details")').click();
  await page.waitForSelector('.fact.hit:has-text("Testpur")');
  assert.ok(await page.locator(`a[href="report/${ist().date}"]`).count());

  // History: the day is listed with its result and each check run on it; Open shows that day's report again
  await page.click('a[href="#history"]');
  await page.waitForSelector(`tr:has-text("${ist().date}")`);
  const today = page.locator('tbody > tr').filter({ hasText: ist().date }).first();
  assert.ok((await today.textContent()).includes('TEST-01') && (await today.textContent()).includes('published on'));
  await today.locator('button:has-text("Show checks")').click();
  await page.waitForSelector('table.runs');
  assert.ok((await page.textContent('table.runs')).includes('Run by hand'));
  await page.locator('tbody > tr').filter({ hasText: OLD }).locator('button:has-text("Open")').click();
  await page.waitForSelector('.news-tab:has-text("OLD-1")');
  assert.ok((await page.textContent('#date-select')).includes(OLD) && await page.locator('#date-select').inputValue() === OLD);

  // A check that ends while an older day is on screen (chosen on purpose): the page stays, with a button to the new report
  await page.evaluate((d) => fetch('api/run', { method: 'POST', headers: { 'X-Tracker': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ date: d }) }), ist().date);
  await page.waitForSelector('.notice:has-text("The check is finished")', { timeout: 120000 });
  assert.strictEqual(await page.locator('#date-select').inputValue(), OLD, 'a day chosen on purpose is not changed under the operator');
  await page.click('.notice button:has-text("View report")');
  await page.waitForSelector('h2:has-text("Published on")');
  assert.strictEqual(await page.locator('#date-select').inputValue(), ist().date);

  // A phone-width screen: nothing sticks out sideways
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(!(await page.locator('.rail').isVisible()), 'no rail on a phone');
  await page.click('.hamburger');                                              // the phone gets a slide-out menu instead
  await page.waitForSelector('.drawer');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(os.tmpdir(), 'ui-drawer.png') });
  await page.click('.drawer a[href="#news"]');
  await page.waitForSelector('.drawer', { state: 'detached' });
  await page.waitForSelector('h1:has-text("News to track")');
  await page.click('.hamburger'); await page.click('.drawer a[href="#results"]');
  await page.waitForSelector('.drawer', { state: 'detached' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `the page is ${overflow}px too wide at phone width`);
  await page.screenshot({ path: path.join(os.tmpdir(), 'ui-mobile.png') });
  await page.setViewportSize({ width: 1400, height: 900 });
  assert.deepStrictEqual(errors, []);

  // Sign out returns to the login page; signing in again with an empty name records "Operator"
  await page.click('.rail-user');
  await page.click('.rail-menu button:has-text("Sign out")');
  await page.waitForSelector('button:has-text("Sign in")');
  assert.strictEqual(await page.locator('.rail-nav').count(), 0);
  await page.fill('#login-name', '');
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('.rail-nav');
  await page.click('.rail-user');
  assert.ok((await page.textContent('.rail-menu')).includes('Operator'));
  await page.reload();                                                          // the session survives a reload
  await page.waitForSelector('.rail-nav');

  await browser.close(); server.close(); A.close(); D.close();
  console.log('UI CHECKS PASSED: login by button, portals and news entered through the forms, run started from the page, approve / undo / disapprove, photo, details, slim rail with hover labels and account menu, phone drawer, sign out and in');
  process.exit(0);
})().catch((e) => { console.error('UI TEST FAILED:', e); process.exit(1); });
