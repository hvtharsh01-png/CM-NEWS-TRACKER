import React from 'react';
import { READ_ONLY, STATUS } from './api.js';
import { Donut, Icon, ReportLink } from './ui.jsx';

// The overview of the Excel report, on the page: the portals at a glance, and one pie chart for every news item tracked that day
// (any number of items). Click an item to open its table below.
const ORDER = ['published', 'not_published', 'not_sure', 'not_checked'];

export default function Overview({ results, activeCode, onPick }) {
  const total = results.rows.length;
  const first = results.news[0];
  const notChecked = first ? results.rows.filter((r) => r.results[first.code].status === 'not_checked').length : 0;
  const per = results.news.map((n) => {
    const c = { published: 0, not_published: 0, not_sure: 0, not_checked: 0 };
    results.rows.forEach((r) => { c[r.results[n.code].status]++; });
    const checked = total - c.not_checked;
    return { n, c, checked, pct: checked ? Math.round((100 * c.published) / checked) : 0 };
  });
  const sum = (k) => per.reduce((s, p) => s + p.c[k], 0);
  const allChecked = per.reduce((s, p) => s + p.checked, 0);

  return (
    <section className="card overview" aria-label="Overview of all news items">
      <div className="card-head">
        <h2><Icon name="report" />Overview: {results.news.length} news item{results.news.length === 1 ? '' : 's'} on {total} portals</h2>
        <span className="spacer" />
        <span className="muted small">The same figures and pie charts are the first sheet of the Excel report</span>
        {!READ_ONLY && <ReportLink small className="btn small ghost" date={results.date}><Icon name="download" size={14} />Excel overview, no photos</ReportLink>}
      </div>
      <div className="ov-grid">
        <div className="ov-card">
          <b>Portals</b>
          <Donut small total={total} center={`${total - notChecked}`} label="checked" segments={[{ k: 'ok', v: total - notChecked }, { k: 'idle', v: notChecked }]} />
          <ul className="ov-legend">
            <li><span>On the list</span><b>{total}</b></li>
            <li><span><i className="sw ok" />Checked</span><b>{total - notChecked}</b></li>
            <li><span><i className="sw idle" />Not checked</span><b>{notChecked}</b></li>
          </ul>
        </div>
        {per.map(({ n, c, checked, pct }) => (
          <button key={n.code} type="button" className="ov-card pick" aria-pressed={n.code === activeCode} onClick={() => onPick(n.code)} title="Show this news item below">
            <b>{n.code} <span className="muted">{n.title}</span></b>
            <Donut small total={total} center={`${pct}%`} label="published" segments={ORDER.map((k) => ({ k: STATUS[k].k, v: c[k] }))} />
            <ul className="ov-legend">
              {ORDER.map((k) => <li key={k}><span><i className={`sw ${STATUS[k].k}`} />{STATUS[k].label}</span><b>{c[k]}</b></li>)}
              <li className="foot"><span>Published of {checked} checked</span><b>{pct}%</b></li>
            </ul>
          </button>
        ))}
      </div>
      {per.length > 1 && <div className="muted small">All items together: {sum('published')} published, {sum('not_published')} not published, {sum('not_sure')} not sure, {sum('not_checked')} not checked ({allChecked ? Math.round((1000 * sum('published')) / allChecked) / 10 : 0}% published of the checked).</div>}
    </section>
  );
}
