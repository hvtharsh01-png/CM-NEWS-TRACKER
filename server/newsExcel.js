// Reads the department's news sheet: Date | Topic/Subject | Link | Keywords | DPR ID (first sheet, one news item per row).
// The columns are found by their headings, so their order does not matter; "Keyword 2", "Keyword 3" columns are read too.
'use strict';
const ExcelJS = require('exceljs');
const { buildItem } = require('./newsFields');
const { ist } = require('./util');

const MAX_ROWS = 100;
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// a cell may hold plain text, a hyperlink, formatted text or a formula
function text(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v !== 'object') return String(v).trim();
  if (v.richText) return v.richText.map((x) => x.text).join('').trim();
  if (v.hyperlink) return text(v.text) || String(v.hyperlink).trim();
  if (v.result !== undefined) return text(v.result);
  return text(v.text);
}
const link = (v) => (v && typeof v === 'object' && v.hyperlink && !/^https?:/i.test(text(v)) ? String(v.hyperlink).trim() : text(v));

// 02-12-2026, 2/12/2026, 2.12.26, 2026-12-02, or a date cell (day first, as written in India)
function isoDate(v) {
  if (v && typeof v === 'object' && v.result !== undefined) return isoDate(v.result);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const s = text(v);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}

async function parseNewsExcel(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw bad('That file could not be read. Upload an Excel file (.xlsx).'); }
  const sheet = wb.worksheets[0];
  if (!sheet) throw bad('The Excel file has no sheet.');
  let headRow = 0;
  const col = { date: 0, topic: 0, link: 0, id: 0, keywords: [] };
  for (let i = 1; i <= Math.min(sheet.rowCount, 10) && !headRow; i++) {
    const found = { date: 0, topic: 0, link: 0, id: 0, keywords: [] };
    sheet.getRow(i).eachCell((c, n) => {
      const h = text(c.value).toLowerCase();
      if (/^date|दिनांक/.test(h)) found.date = n;
      else if (/topic|subject|विषय/.test(h)) found.topic = n;
      else if (/link|url|लिंक/.test(h)) found.link = n;
      else if (/keyword|कीवर्ड/.test(h)) found.keywords.push(n);
      else if (/dpr|\bid\b/.test(h)) found.id = n;
    });
    if (found.topic && found.id) { headRow = i; Object.assign(col, found); }
  }
  if (!headRow || !col.date) throw bad('The first sheet needs these column headings: Date, Topic/Subject, Link, Keywords, DPR ID. Use the Excel format from this page.');
  const items = [];
  const errors = [];
  let lastDate = '';
  for (let i = headRow + 1; i <= sheet.rowCount; i++) {
    const row = sheet.getRow(i);
    const topic = text(row.getCell(col.topic).value);
    const id = text(row.getCell(col.id).value);
    if (!topic && !id) continue; // empty row
    const rawDate = row.getCell(col.date).value;
    const date = text(rawDate) ? isoDate(rawDate) : lastDate; // a blank date means the same day as the row above
    lastDate = date;
    try {
      const item = buildItem({ date, topic, dprId: id, link: col.link ? link(row.getCell(col.link).value) : '', keywords: col.keywords.map((n) => text(row.getCell(n).value)).filter(Boolean).join(', ') });
      const same = items.findIndex((x) => x.date === date && x.item.code === item.code);
      if (same >= 0) { errors.push({ row: i, message: `DPR ID ${item.code} appears twice for ${date}; the later row is used.` }); items.splice(same, 1); }
      items.push({ date, item });
    } catch (e) { errors.push({ row: i, message: e.message }); }
    if (items.length > MAX_ROWS) throw bad(`Upload at most ${MAX_ROWS} news items at a time.`);
  }
  if (!items.length) throw bad(errors.length ? `No news could be read. Row ${errors[0].row}: ${errors[0].message}` : 'The sheet has no news rows under the headings.');
  return { items, errors, today: ist().date };
}

module.exports = { parseNewsExcel, isoDate };
