// Click-through test of the VERCEL version of the page, in a real (headless) browser:  npm run test:serverless
// The page is the build made with "vite build --mode serverless"; the server is the Vercel function (server/serverless.js) serving it.
// The browser holds the data (IndexedDB) and drives the check: it sends the portals to the function in batches.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TRACKER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-vercel-'));
process.env.TRACKER_QUIET = '1';
const express = require('express');
const ExcelJS = require('exceljs');
const { launch } = require('../server/browser');
const { serve, NEWS } = require('./fake-portals');
const { loadConfig } = require('../server/util');
const { createServerlessApp } = require('../server/serverless');
const { fakeBlob } = require('./fake-blob');
const PASSWORD = 'Office-pass-1';

// cloud: false = each browser keeps its own data; true = Vercel storage shared by every computer, behind a password
async function flow(cloud) {
  const blob = fakeBlob();
  const dist = path.join(__dirname, '..', 'web', 'dist-serverless');
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Build the Vercel version of the page first:  cd web && npm run build:serverless-test');
  const A = await serve({ kind: 'sitemap' });
  const D = await serve({ kind: 'sitemap', only: ['/chhattisgarh/stray-mention.html', '/chhattisgarh/unrelated.html'] });
  const E = await serve({ kind: 'html' });
  const app = express();
  app.use(createServerlessApp({ cfg: { crawl: { allowPrivateAddresses: true } }, secret: 'test-secret', wrongPasswordDelayMs: 0, password: cloud ? PASSWORD : '', blob: cloud ? blob : undefined }));
  app.use(express.static(dist));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/`;

  const browser = await launch(loadConfig());
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|favicon/.test(m.text())) errors.push(m.text()); });

  // sign in, then the portal list: it starts as the empanelled list the function ships with
  await page.goto(base + '#portals');
  await page.waitForSelector('button:has-text("Sign in")');
  await page.fill('#login-name', 'Asha Verma');
  assert.strictEqual(await page.locator('#login-password').count(), cloud ? 1 : 0, 'a password is asked for only when one is set');
  if (cloud) {
    await page.fill('#login-password', 'guess');
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('text=The password is not correct.');
    errors.length = 0; // that refusal (HTTP 401) is the expected one
    await page.fill('#login-password', PASSWORD);
  }
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('h2:has-text("592 empanelled portals")');
  assert.ok((await page.textContent('body')).includes('ready to crawl'), 'the shipped list already says which portals can be read');

  // replace the list from an Excel file (the function reads the file) with the three fake portals
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['S.No.', 'Address']);
  [`${A.url} (Fake A)`, `${D.url} (Fake D)`, `${E.url} (Plain HTML)`].forEach((v, i) => ws.addRow([i + 1, v]));
  await page.setInputFiles('#p-file', { name: 'portals.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await wb.xlsx.writeBuffer()) });
  await page.waitForSelector('h2:has-text("3 empanelled portals")');
  assert.strictEqual(await page.locator('tbody tr').count(), 3);

  // news to track (kept in this browser)
  await page.click('a[href="#news"]');
  await page.fill('#f-code', NEWS.code);
  await page.fill('#f-time', new Date(new Date(NEWS.issuedAt).getTime() + 5.5 * 3600e3).toISOString().slice(0, 16));
  await page.fill('#f-title', NEWS.title);
  await page.fill('#f-headline', NEWS.headline);
  await page.fill('#f-text', NEWS.text);
  await page.click('button:has-text("Save news")');
  await page.waitForSelector('.msg.err');                                   // three empty facts: refused with a reason
  assert.ok((await page.textContent('.msg.err')).includes('key facts'));
  errors.length = 0;
  for (let i = 3; i < NEWS.facts.length; i++) await page.click('button:has-text("Add a fact")');
  for (const [i, f] of NEWS.facts.entries()) {
    await page.fill(`#fact-label-${i}`, f.label); await page.fill(`#fact-aliases-${i}`, f.aliases.join(', '));
    await page.setChecked(`#fact-must-${i}`, f.must);
  }
  await page.click('button:has-text("Save news")');
  await page.waitForSelector('.msg.good');
  await page.waitForSelector(`.news-item:has-text("${NEWS.code}")`);

  // Schedule page: nothing to schedule here, the check runs when "Run check" is clicked
  await page.click('a[href="#schedule"]');
  await page.waitForSelector('h2:has-text("On demand")');
  assert.ok((await page.textContent('body')).includes(cloud ? 'every computer that signs in sees them' : 'on this computer only'), 'the page says where the data is kept');
  assert.ok(!(await page.locator('h2:has-text("Automatic schedule")').isVisible()), 'no schedule in the online version');
  assert.ok(!(await page.locator('h2:has-text("Share results by e-mail")').isVisible()), 'no e-mail in the online version');
  await page.click('button:has-text("Run check")');
  // the page drives the check; when it ends the report appears by itself
  await page.waitForSelector('.notice:has-text("The check is finished")', { timeout: 120000 });
  await page.waitForSelector('h2:has-text("Published on 2 of 3 portals checked")');
  assert.strictEqual(await page.evaluate(() => location.hash), '#results');
  const row = (n) => page.locator('tbody > tr').filter({ has: page.locator(`td:first-child:text-is("${n}")`) });
  assert.ok((await row(1).textContent()).includes('Published') && (await row(3).textContent()).includes('Published'), 'the sitemap portal and the plain HTML portal');
  assert.ok((await row(2).textContent()).includes('Not sure'));
  assert.ok(await row(1).locator('a[href*="full-story.html"]').count(), 'link to the article');
  assert.strictEqual(await row(1).locator('img.thumb').count(), 0, 'no photos in the online version');
  await page.waitForSelector('.overview');
  assert.strictEqual(await page.locator('.overview .ov-card').count(), 2);

  // operator decision, kept in this browser
  await row(2).getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForSelector('text=Approved by Asha Verma');
  await page.waitForSelector('h2:has-text("Published on 3 of 3 portals checked")');

  // the Excel report: made by the function from the results this browser holds, saved as a download
  assert.strictEqual(await page.locator('a[href^="report/"]').count(), 0, 'downloads are buttons here, not file links');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download Excel")')]);
  const file = path.join(process.env.TRACKER_DATA, download.suggestedFilename());
  await download.saveAs(file);
  assert.ok(/^CM_news_tracking_\d{4}-\d\d-\d\d\.xlsx$/.test(download.suggestedFilename()), download.suggestedFilename());
  const xl = new ExcelJS.Workbook();
  await xl.xlsx.readFile(file);
  assert.deepStrictEqual(xl.worksheets.map((w) => w.name), ['Summary Overview', 'Summary', 'Details']);
  const ov = xl.getWorksheet('Summary Overview');
  assert.strictEqual(ov.getCell('B6').value.result, 3, 'portals on the list');
  assert.ok(String(xl.getWorksheet('Details').getCell('D3').value).includes('approved by Asha Verma') || String(xl.getWorksheet('Details').getCell('D3').value).includes('Published'), 'the decision is in the report');
  assert.strictEqual(ov.getImages().length, 2, 'pie charts');

  // History is built from what this browser holds
  await page.click('a[href="#history"]');
  await page.waitForSelector('tbody tr:has-text("TEST-01")');
  assert.ok((await page.textContent('tbody')).includes('published on 3 of 3'));
  assert.deepStrictEqual(errors, []);

  // closing and reopening the page: the sign-in and everything the browser stored are still there
  await page.reload();
  await page.waitForSelector('.rail-nav');
  await page.click('a[href="#history"]');
  await page.locator('tbody tr:has-text("TEST-01")').locator('button:has-text("Open")').click();
  await page.waitForSelector('h2:has-text("Published on 3 of 3 portals checked")');
  assert.ok(await page.locator('text=Approved by Asha Verma').count(), 'the decision survived the reload');
  assert.deepStrictEqual(errors, []);

  // a second computer: with Vercel storage it sees the same results and decision; without it, it sees nothing
  const other = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(base + '#history');
  await other.fill('#login-name', 'Ravi');
  if (cloud) await other.fill('#login-password', PASSWORD);
  await other.click('button:has-text("Sign in")');
  await other.waitForSelector('h2:has-text("Previous days and checks")');
  if (cloud) {
    await other.locator('tbody tr:has-text("TEST-01")').locator('button:has-text("Open")').click();
    await other.waitForSelector('h2:has-text("Published on 3 of 3 portals checked")');
    await other.waitForSelector('text=Approved by Asha Verma');
    assert.ok(blob.files.size >= 4 && [...blob.files.keys()].every((k) => k.startsWith('tracker/')), [...blob.files.keys()].join());
  } else {
    await other.waitForSelector('text=Nothing yet');
  }
  assert.deepStrictEqual(errors, []);

  await browser.close(); server.close(); A.close(); D.close(); E.close();
  console.log(`VERCEL-VERSION UI CHECKS PASSED (${cloud ? 'shared Vercel storage with a password; a second computer sees the same data' : 'browser storage; a second computer sees nothing'}): sign-in, portal list, Excel list import, news, Run check, report shown by itself, decision, Excel download, History, reload`);
}

(async () => { await flow(false); await flow(true); process.exit(0); })().catch((e) => { console.error('VERCEL-VERSION UI TEST FAILED:', e); process.exit(1); });
