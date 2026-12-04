// Excel report (Summary, Details, Photos) and the e-mail that shares it.
'use strict';
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const nodemailer = require('nodemailer');
const { pie } = require('./charts');
const { P } = require('./store');

const LABEL = { published: 'Published', not_sure: 'Not sure', not_published: 'Not published', not_checked: 'Not checked' };
const FILL = { published: 'FFC6EFCE', not_sure: 'FFFFEB9C', not_published: 'FFF8CBAD', not_checked: 'FFD9D9D9' };
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '');
const label = (m) => LABEL[m.status] + (m.status === 'published' && m.matchType === 'partial' ? ' (partial)' : '') + (m.review ? ` - ${m.review.decision} by ${m.review.by}` : '');


// ---------------------------------------------------------------- Summary Overview (the first sheet)
// The numbers of the Results page in one place: portals on the list, how many were checked, and for every news item how many
// portals published it, did not, are not sure or were not checked, with a pie chart each. Counts are live formulas on the
// Summary sheet, so they follow any edit made there; the pictures are drawn when the report is made.
const STATUS_ORDER = ['published', 'not_published', 'not_sure', 'not_checked'];
const PIE_RGB = { published: [22, 163, 74], not_published: [220, 38, 38], not_sure: [245, 158, 11], not_checked: [148, 163, 184], checked: [37, 99, 235] };
const PIE_ARGB = { published: 'FF16A34A', not_published: 'FFDC2626', not_sure: 'FFF59E0B', not_checked: 'FF94A3B8', checked: 'FF2563EB' };
const KIND_TEXT = {
  connection: 'Unreachable: no connection, or the portal blocks the server',
  dead: 'Domain not found: check the web address in the list',
  no_source: 'Manual check needed: no feed or readable headlines',
  app: 'Apps: no article pages',
  crawl_error: 'Could not be read: error',
};
const BORDER = { top: { style: 'thin', color: { argb: 'FFD9DEE7' } }, left: { style: 'thin', color: { argb: 'FFD9DEE7' } }, bottom: { style: 'thin', color: { argb: 'FFD9DEE7' } }, right: { style: 'thin', color: { argb: 'FFD9DEE7' } } };
const pieMemo = new Map();
const pieOf = (values, keys, w, h) => {
  const key = keys.join() + '|' + values.join() + '|' + w + 'x' + h;
  if (!pieMemo.has(key)) { if (pieMemo.size > 60) pieMemo.clear(); pieMemo.set(key, pie(values.map((v, i) => ({ value: v, color: PIE_RGB[keys[i]] })), { width: w, height: h })); }
  return pieMemo.get(key);
};
const colLetter = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const took = (sec) => (sec >= 60 ? Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s' : sec + ' s');

function addOverview(wb, results) {
  const ws = wb.addWorksheet('Summary Overview', { views: [{ showGridLines: false }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  [44, 30, 15, 15, 15, 15, 15, 18, 16, 64].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const rows = results.rows; const n = rows.length; const codes = results.news.map((x) => x.code);
  const first = 5; const last = 4 + n; // the portal rows of the Summary sheet
  const range = (j) => 'Summary!' + colLetter(3 + j) + first + ':' + colLetter(3 + j) + last;
  const live = (formula, result) => (n > 0 ? { formula, result } : result); // with no portals there is no range to count
  const font = (o = {}) => ({ name: 'Arial', size: 10, ...o });
  const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
  const put = (r, c, value, o = {}) => {
    const x = ws.getCell(r, c); x.value = value; x.font = font(o.font);
    if (o.fill) x.fill = fill(o.fill);
    if (o.fmt) x.numFmt = o.fmt;
    x.alignment = { vertical: 'middle', horizontal: o.h, wrapText: !!o.wrap, indent: o.indent || 0 };
    if (o.border !== false) x.border = BORDER;
    return x;
  };
  const section = (r, text, c1, c2) => { ws.mergeCells(r, c1, r, c2); put(r, c1, text, { font: { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 }, fill: 'FF1F3864', border: false }); ws.getRow(r).height = 22; };
  const head = (r, labels, c0 = 1) => labels.forEach((l, i) => put(r, c0 + i, l, { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: 'FF2F4B7C', h: 'center', wrap: true })); // header cells
  const swatch = (argb, text) => ({ richText: [{ text: '■ ', font: { name: 'Arial', size: 12, color: { argb } } }, { text, font: { name: 'Arial', size: 10, bold: true } }] });
  const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);

  ws.getCell('A1').value = 'CM news publication tracking: overview, ' + results.date;
  ws.getCell('A1').font = { name: 'Arial', bold: true, size: 16 };
  ws.getCell('A2').value = 'Last run: ' + when(results.generatedAt) + ' IST. ' + codes.length + ' news item' + (codes.length === 1 ? '' : 's') + ' tracked on ' + n + ' portals. A partial version counts as published. "Not checked" means the portal could not be read, not that the news is missing; the reason is in the Details sheet.';
  ws.getCell('A2').font = { name: 'Arial', italic: true, size: 10 };

  // ---- portals at a glance
  const nc = rows.filter((r) => r.results[codes[0]].status === 'not_checked').length;
  const kinds = {};
  for (const r of rows) if (r.results[codes[0]].status === 'not_checked') kinds[r.kind || 'no_source'] = (kinds[r.kind || 'no_source'] || 0) + 1;
  section(4, 'Portals at a glance', 1, 3);
  head(5, ['Measure', 'Portals', 'Share of the list']);
  const share = (r, v) => put(r, 3, { formula: 'IF($B$6=0,0,B' + r + '/$B$6)', result: n ? v / n : 0 }, { fmt: '0.0%', h: 'center' });
  put(6, 1, 'Portals on the list', { font: { bold: true } }); put(7 - 1, 2, live('COUNTA(Summary!B' + first + ':B' + last + ')', n), { h: 'center', font: { bold: true } }); put(6, 3, 1, { fmt: '0.0%', h: 'center' });
  put(7, 1, swatch(PIE_ARGB.checked, 'Checked (readable)')); put(7, 2, { formula: 'B6-B8', result: n - nc }, { h: 'center' }); share(7, n - nc);
  put(8, 1, swatch(PIE_ARGB.not_checked, 'Not checked')); put(8, 2, live('COUNTIF(' + range(0) + ',"Not checked*")', nc), { h: 'center' }); share(8, nc);
  let r = 9;
  for (const k of Object.keys(kinds)) { put(r, 1, KIND_TEXT[k] || k, { indent: 2, wrap: true, font: { size: 9, color: { argb: 'FF475569' } } }); put(r, 2, kinds[k], { h: 'center', font: { size: 9 } }); share(r, kinds[k]); ws.getRow(r).height = 26; r++; }
  const limited = rows.filter((x) => /newest headlines can be read/.test(x.warning || '')).length;
  const partly = rows.filter((x) => x.warning && !/newest headlines can be read/.test(x.warning)).length;
  put(r, 1, 'Marked with a warning: only the newest headlines could be read (a Not published result is not certain)', { wrap: true, font: { size: 9 } }); put(r, 2, limited, { h: 'center', font: { size: 9 } }); ws.getRow(r).height = 38; r++;
  put(r, 1, 'Marked with a warning: many pages did not open (partly read)', { wrap: true, font: { size: 9 } }); put(r, 2, partly, { h: 'center', font: { size: 9 } }); ws.getRow(r).height = 26; r++;
  let approved = 0; let rejected = 0;
  for (const x of rows) for (const c of codes) { const rv = x.results[c].review; if (rv) { if (rv.decision === 'approved') approved++; else rejected++; } }
  put(r, 1, 'Operator decisions on Not sure results: approved / disapproved', { wrap: true, font: { size: 9 } }); put(r, 2, approved + ' / ' + rejected, { h: 'center', font: { size: 9 } }); ws.getRow(r).height = 26; r++;
  const coverageId = wb.addImage({ buffer: pieOf([n - nc, nc], ['checked', 'not_checked'], 300, 215), extension: 'png' });
  ws.mergeCells(4, 5, 4, 8);
  put(4, 5, 'Portals checked (blue) and not checked (gray)', { font: { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 }, fill: 'FF1F3864', border: false });
  ws.addImage(coverageId, { tl: { col: 4.3, row: 4.15 }, ext: { width: 300, height: 215 } });

  // ---- result by news item
  const s2 = Math.max(r + 2, 21);
  section(s2, 'Result by news item', 1, 10);
  head(s2 + 1, ['Code', 'Short name', 'Published', 'Not published', 'Not sure', 'Not checked', 'Checked', 'Published, share of checked', 'Decided by operator', 'Headline of the release']);
  ws.getRow(s2 + 1).height = 32;
  const per = results.news.map((nw, j) => {
    const c = counts(results, nw.code); const row = s2 + 2 + j;
    put(row, 1, nw.code, { font: { bold: true } }); put(row, 2, nw.title, { wrap: true });
    put(row, 3, live('COUNTIF(' + range(j) + ',"Published*")', c.published), { fill: FILL.published, h: 'center', font: { bold: true } });
    put(row, 4, live('COUNTIF(' + range(j) + ',"Not published*")', c.not_published), { fill: FILL.not_published, h: 'center', font: { bold: true } });
    put(row, 5, live('COUNTIF(' + range(j) + ',"Not sure*")', c.not_sure), { fill: FILL.not_sure, h: 'center', font: { bold: true } });
    put(row, 6, live('COUNTIF(' + range(j) + ',"Not checked*")', c.not_checked), { fill: FILL.not_checked, h: 'center', font: { bold: true } });
    const checked = c.published + c.not_published + c.not_sure;
    put(row, 7, { formula: 'C' + row + '+D' + row + '+E' + row, result: checked }, { h: 'center' });
    put(row, 8, { formula: 'IF(G' + row + '=0,0,C' + row + '/G' + row + ')', result: checked ? c.published / checked : 0 }, { fmt: '0.0%', h: 'center', font: { bold: true } });
    put(row, 9, rows.filter((x) => x.results[nw.code].review).length, { h: 'center' });
    put(row, 10, nw.headline, { wrap: true });
    ws.getRow(row).height = Math.max(30, Math.ceil(String(nw.headline).length / 70) * 14);
    return { nw, c, checked };
  });
  let after = s2 + 2 + codes.length;
  if (codes.length > 1) {
    const a = s2 + 2; const z = after - 1;
    put(after, 1, 'All news items together', { font: { bold: true }, fill: 'FFE8EDF5' }); put(after, 2, '', { fill: 'FFE8EDF5' });
    for (const col of [3, 4, 5, 6, 7, 9]) put(after, col, { formula: 'SUM(' + colLetter(col) + a + ':' + colLetter(col) + z + ')', result: per.reduce((s, p) => s + (col === 3 ? p.c.published : col === 4 ? p.c.not_published : col === 5 ? p.c.not_sure : col === 6 ? p.c.not_checked : col === 7 ? p.checked : 0), 0) }, { h: 'center', font: { bold: true }, fill: 'FFE8EDF5' });
    const allChecked = per.reduce((s, p) => s + p.checked, 0); const allPub = per.reduce((s, p) => s + p.c.published, 0);
    put(after, 8, { formula: 'IF(G' + after + '=0,0,C' + after + '/G' + after + ')', result: allChecked ? allPub / allChecked : 0 }, { fmt: '0.0%', h: 'center', font: { bold: true }, fill: 'FFE8EDF5' });
    put(after, 10, '', { fill: 'FFE8EDF5' });
    after++;
  }

  // ---- one pie chart for every news item, two across; the legend (name, count, share) sits under the picture
  const s3 = after + 2;
  ws.getRow(s3 - 1).addPageBreak(); // when printed, the pie charts start on a new page
  section(s3, 'Pie charts: how the ' + n + ' portals stand for each news item', 1, 10);
  const PITCH = 20;
  per.forEach(({ nw, c, checked }, i) => {
    const top = s3 + 2 + Math.floor(i / 2) * PITCH; const right = i % 2 === 1;
    const c1 = right ? 3 : 1; const c2 = right ? 6 : 2; // columns the block spans
    ws.mergeCells(top, c1, top, c2);
    put(top, c1, nw.code + ': ' + nw.title, { font: { bold: true, size: 11 }, fill: 'FFE8EDF5', wrap: true });
    const id = wb.addImage({ buffer: pieOf(STATUS_ORDER.map((k) => c[k]), STATUS_ORDER, 330, 230), extension: 'png' });
    ws.addImage(id, { tl: { col: c1 - 1 + (right ? 0.15 : 0.1), row: top }, ext: { width: 330, height: 230 } });
    STATUS_ORDER.forEach((k, m) => {
      const lr = top + 13 + m;
      if (right) { ws.mergeCells(lr, 3, lr, 4); ws.mergeCells(lr, 5, lr, 6); }
      put(lr, c1, swatch(PIE_ARGB[k], LABEL[k]), { fill: FILL[k] });
      put(lr, right ? 5 : 2, c[k] + '  (' + pct(c[k], n) + '% of ' + n + ')', { h: 'left' });
    });
    const sr = top + 17;
    if (right) ws.mergeCells(sr, 3, sr, 6); else ws.mergeCells(sr, 1, sr, 2);
    put(sr, c1, 'Published on ' + c.published + ' of ' + checked + ' portals checked (' + pct(c.published, checked) + '%)', { font: { bold: true }, border: false });
  });
  const chartRows = Math.ceil(per.length / 2) * PITCH;

  // ---- the checks that were run on this day
  const s4 = s3 + 2 + chartRows + 1;
  section(s4, 'Checks run on this day (newest first)', 1, 10);
  head(s4 + 1, ['Started (IST)', 'Type', 'Portals', 'Took', 'Photos not taken'], 1);
  put(s4 + 1, 6, 'Steps', { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: 'FF2F4B7C', h: 'center' });
  const runs = (results.runs || []).slice().reverse().slice(0, 12);
  runs.forEach((x, i) => {
    const row = s4 + 2 + i;
    put(row, 1, when(x.at)); put(row, 2, String(x.kind || '').replace(' (retry)', ', retry of unreachable portals')); put(row, 3, x.portals, { h: 'center' });
    put(row, 4, took(x.seconds || 0), { h: 'center' }); put(row, 5, x.photoFailures || 0, { h: 'center' });
    ws.mergeCells(row, 6, row, 8);
    put(row, 6, x.phases ? 'find feeds ' + took(x.phases.discover || 0) + ', read portals ' + took(x.phases.crawl || 0) + (x.phases.photos ? ', photos ' + took(x.phases.photos) : '') : '', { font: { size: 9 } });
  });
  if (!runs.length) put(s4 + 2, 1, 'No check has been recorded.', { border: false });
}

function counts(results, code) {
  const c = { published: 0, not_sure: 0, not_published: 0, not_checked: 0 };
  for (const row of results.rows) c[row.results[code].status]++;
  return c;
}

// photos: false makes the small version for e-mail (Summary and Details only); the full one has a Photos sheet.
async function buildExcel(results, { photos = true, buffer = false } = {}) {
  const wb = new ExcelJS.Workbook();
  addOverview(wb, results); // first sheet: the totals and the pie charts of the Results page
  const head = (ws, row, labels, widths) => {
    labels.forEach((l, i) => {
      const c = ws.getCell(row, i + 1);
      c.value = l; c.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
      c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      ws.getColumn(i + 1).width = widths[i];
    });
    ws.getRow(row).height = 32;
    ws.views = [{ state: 'frozen', ySplit: row, showGridLines: false }];
  };
  const put = (ws, r, c, value, fill) => {
    const cell = ws.getCell(r, c);
    cell.value = value; cell.font = { name: 'Arial', size: 10 }; cell.alignment = { vertical: 'top', wrapText: true };
    if (fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    return cell;
  };

  // Summary
  const ws = wb.addWorksheet('Summary');
  ws.getCell('A1').value = `CM news publication tracking - ${results.date}`;
  ws.getCell('A1').font = { name: 'Arial', bold: true, size: 14 };
  ws.getCell('A2').value = `Last run: ${when(results.generatedAt)} IST. A partial version counts as published.`;
  ws.getCell('A2').font = { name: 'Arial', italic: true, size: 10 };
  head(ws, 4, ['S.No.', 'Portal', ...results.news.map((n) => `${n.code}\n${n.title}`)], [7, 36, ...results.news.map(() => 32)]);
  let r = 5;
  for (const row of results.rows) {
    put(ws, r, 1, row.portalId); put(ws, r, 2, row.portal);
    results.news.forEach((n, j) => { const m = row.results[n.code]; put(ws, r, 3 + j, label(m), FILL[m.status]); });
    r++;
  }
  const first = 5; const last = r - 1;
  r++;
  put(ws, r, 2, 'Count by status').font = { name: 'Arial', bold: true, size: 10 };
  for (const st of Object.keys(LABEL)) {
    r++;
    put(ws, r, 2, LABEL[st], FILL[st]);
    results.news.forEach((n, j) => {
      const col = ws.getColumn(3 + j).letter;
      put(ws, r, 3 + j, { formula: `COUNTIF(${col}${first}:${col}${last},"${LABEL[st]}*")`, result: counts(results, n.code)[st] });
    });
  }

  // Details
  const wd = wb.addWorksheet('Details');
  head(wd, 1, ['S.No.', 'Portal', 'News code', 'Status', 'Headline on portal', 'Link', 'Published on portal', 'Key facts found', 'Reviewed by', 'Photo file(s)', 'How it was checked'],
    [7, 28, 16, 22, 50, 50, 20, 40, 22, 34, 50]);
  r = 2;
  for (const row of results.rows) {
    for (const n of results.news) {
      const m = row.results[n.code];
      put(wd, r, 1, row.portalId); put(wd, r, 2, row.portal); put(wd, r, 3, n.code); put(wd, r, 4, label(m), FILL[m.status]);
      put(wd, r, 5, m.title);
      if (m.url) { const c = put(wd, r, 6, { text: m.url, hyperlink: m.url }); c.font = { name: 'Arial', size: 10, color: { argb: 'FF0563C1' }, underline: true }; }
      put(wd, r, 7, when(m.publishedAt));
      put(wd, r, 8, m.url ? `${m.factsFound.length} of ${m.factsTotal}: ${m.factsFound.join(', ')}` : '');
      put(wd, r, 9, m.review ? `${m.review.by}, ${when(m.review.at)}` : '');
      put(wd, r, 10, (m.photos || []).join('\n'));
      put(wd, r, 11, [row.error || row.method, row.warning ? `WARNING: ${row.warning}` : ''].filter(Boolean).join(String.fromCharCode(10)));
      r++;
    }
  }
  wd.autoFilter = { from: 'A1', to: `K${Math.max(1, r - 1)}` };

  // Photos
  const wp = photos ? wb.addWorksheet('Photos') : null;
  if (wp) {
  wp.getColumn(1).width = 120; wp.views = [{ showGridLines: false }];
  r = 1;
  for (const row of results.rows) {
    for (const n of results.news) {
      const m = row.results[n.code];
      for (const file of (m.photos || []).slice(0, 1)) { // the headline photo; the page also has the one with the passage
        const full = path.join(P.proofDir(results.date), file);
        if (!fs.existsSync(full)) continue;
        wp.getCell(r, 1).value = `${row.portalId}. ${row.portal} | ${n.code} | ${label(m)} | ${when(m.publishedAt)}`;
        wp.getCell(r, 1).font = { name: 'Arial', bold: true, size: 10 };
        wp.getCell(r + 1, 1).value = { text: m.url, hyperlink: m.url };
        wp.getCell(r + 1, 1).font = { name: 'Arial', size: 9, color: { argb: 'FF0563C1' } };
        const id = wb.addImage({ filename: full, extension: 'jpeg' });
        wp.addImage(id, { tl: { col: 0, row: r + 1.2 }, ext: { width: 820, height: 461 } });
        r += 27;
      }
    }
  }
  }

  if (buffer) return wb.xlsx.writeBuffer(); // for a download without a disk (Vercel)
  const out = photos ? P.report(results.date) : P.reportLean(results.date);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await wb.xlsx.writeFile(out);
  return out;
}

// ---- sharing by e-mail
const shareReady = (s) => !!(s.share.smtp.host && s.share.to.length);

function mailHtml(results, baseUrl) {
  const blocks = results.news.map((n) => {
    const c = counts(results, n.code);
    const pub = results.rows.filter((r) => r.results[n.code].status === 'published');
    const e = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    return `<h3 style="margin:18px 0 4px">${e(n.code)} — ${e(n.title)}</h3>
      <p style="margin:0 0 8px">Published on <b>${c.published}</b> of ${results.rows.length - c.not_checked} portals checked. Not sure: ${c.not_sure}. Not published: ${c.not_published}. Not checked: ${c.not_checked}.</p>
      ${pub.length ? `<table cellpadding="5" style="border-collapse:collapse;font-size:13px">${pub.slice(0, 60).map((r) => {
    const m = r.results[n.code];
    return `<tr><td style="border-bottom:1px solid #ddd">${e(r.portal)}</td><td style="border-bottom:1px solid #ddd">${e(when(m.publishedAt))}</td><td style="border-bottom:1px solid #ddd"><a href="${e(m.url)}">${e(m.title.slice(0, 90))}</a></td></tr>`;
  }).join('')}</table>${pub.length > 60 ? `<p>…and ${pub.length - 60} more in the Excel file.</p>` : ''}` : ''}`;
  }).join('');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#142033">
    <h2 style="margin:0">CM news tracking — ${results.date}</h2>
    <p style="color:#586579;margin:4px 0 0">Last run: ${when(results.generatedAt)} IST. The Excel summary is attached; the photos are on the tracker page and in its full report.${baseUrl ? ` Full results: <a href="${baseUrl}">${baseUrl}</a>` : ''}</p>
    ${blocks}</div>`;
}

async function sendMail(settings, results, baseUrl) {
  const s = settings.share;
  if (!shareReady(settings)) throw new Error('Sharing is not set up: add the mail server and at least one recipient under Schedule & sharing.');
  const transport = nodemailer.createTransport({
    host: s.smtp.host, port: Number(s.smtp.port) || 587, secure: !!s.smtp.secure,
    auth: s.smtp.user ? { user: s.smtp.user, pass: s.smtp.pass } : undefined,
    tls: s.smtp.allowSelfSigned ? { rejectUnauthorized: false } : undefined,
  });
  const file = fs.existsSync(P.reportLean(results.date)) ? P.reportLean(results.date) : P.report(results.date);
  const info = await transport.sendMail({
    from: s.from || s.smtp.user, to: s.to.join(', '),
    subject: `CM news tracking ${results.date}: ${results.news.map((n) => `${n.code} ${counts(results, n.code).published} published`).join('; ')}`,
    html: mailHtml(results, baseUrl),
    attachments: fs.existsSync(file) ? [{ filename: path.basename(file), path: file }] : [],
  });
  return { to: s.to, at: new Date().toISOString(), id: info.messageId };
}

async function sendTest(settings) {
  const s = settings.share;
  if (!shareReady(settings)) throw new Error('Add the mail server and at least one recipient first.');
  const transport = nodemailer.createTransport({
    host: s.smtp.host, port: Number(s.smtp.port) || 587, secure: !!s.smtp.secure,
    auth: s.smtp.user ? { user: s.smtp.user, pass: s.smtp.pass } : undefined,
    tls: s.smtp.allowSelfSigned ? { rejectUnauthorized: false } : undefined,
  });
  await transport.sendMail({ from: s.from || s.smtp.user, to: s.to.join(', '), subject: 'CM News Tracker: test message', text: 'Sharing is set up correctly. The daily results will arrive at this address.' });
  return { to: s.to };
}

module.exports = { buildExcel, sendMail, sendTest, shareReady, counts, LABEL };
