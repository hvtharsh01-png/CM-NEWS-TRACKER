// What both browser tests do on the "News to track" page.
'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');
const { NEWS } = require('./fake-portals');
const { ist } = require('../server/util');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// type one news item into the five fields
async function enterNews(page, errors) {
  await page.click('a[href="#news"]');
  await page.fill('#f-date', ist().date);
  await page.fill('#f-dpr', NEWS.code);
  await page.click('button:has-text("Save news")');
  await page.waitForSelector('form .msg.err');                              // no topic: refused with a reason
  assert.ok((await page.textContent('form .msg.err')).includes('Topic/Subject'));
  errors.length = 0;                                                          // that refusal (HTTP 400) is the expected one
  await page.fill('#f-topic', NEWS.headline);
  const keywords = NEWS.facts.map((f) => f.aliases.join(' / '));
  for (let i = 3; i < keywords.length; i++) await page.click('button:has-text("Add another keyword")');
  for (const [i, k] of keywords.entries()) await page.fill(`#f-kw-${i}`, k);
  await page.click('button:has-text("Save news")');
  await page.waitForSelector('form .msg.good');
  await page.waitForSelector(`tr.news-item:has-text("${NEWS.code}")`);
}

// download the Excel format, fill it, upload it, tick one of the news items and search for just that one
async function uploadAndSearch(page) {
  await page.click('a[href="#news"]');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('a:has-text("Download Excel format")')]);
  const file = path.join(os.tmpdir(), `news-format-${Date.now()}.xlsx`);
  await download.saveAs(file);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const sheet = wb.worksheets[0];
  assert.deepStrictEqual(sheet.getRow(1).values.slice(1), ['Date', 'Topic/Subject', 'Link', 'Keywords', 'DPR ID']);
  const day = ist().date.split('-').reverse().join('-'); // written day first, as the department does
  sheet.addRow([day, 'टेस्टपुर में नया ब्लड बैंक जल्द शुरू होगा', '', 'टेस्टपुर / Testpur, ब्लड बैंक / blood bank', 'TEST-02']);
  sheet.addRow([day, 'जिले में धान खरीदी ने पकड़ी रफ्तार', '', 'धान खरीदी', 'TEST-03']);
  sheet.addRow([day, 'छोटा', '', '', 'TEST-04']);
  await page.setInputFiles('#n-file', { name: 'news.xlsx', mimeType: XLSX, buffer: Buffer.from(await wb.xlsx.writeBuffer()) });
  await page.waitForSelector('text=2 news items added');
  await page.waitForSelector('text=Row 4: Topic/Subject');                    // the bad row is named, the others are added
  assert.strictEqual(await page.locator('tr.news-item').count(), 3);
  assert.ok((await page.textContent('#n-search')).includes('(3)'), 'everything is ticked to begin with');
  await page.screenshot({ path: path.join(os.tmpdir(), 'ui-news.png'), fullPage: true });
  await page.uncheck(`input[aria-label="Search for ${NEWS.code}"]`);
  await page.uncheck('input[aria-label="Search for TEST-03"]');
  assert.ok((await page.textContent('#n-search')).includes('(1)'));
  await page.click('#n-search');
  await page.waitForSelector('.notice:has-text("The check is finished")', { timeout: 120000 });
  // TEST-02 was searched, the first item keeps its earlier result, TEST-03 was never searched
  await page.waitForSelector('.news-tab:has-text("TEST-02")');
  assert.strictEqual(await page.locator('.news-tab').count(), 2);
}

module.exports = { enterNews, uploadAndSearch };
