import React, { useEffect, useState } from 'react';
import { READ_ONLY, api, when, duration } from './api.js';
import { Banner, Icon, ReportLink, Spinner } from './ui.jsx';

const KIND = { manual: 'Run by hand', scheduled: 'Scheduled', final: 'Final run', verify: 'Check' };
const kindLabel = (k) => { const base = String(k || '').replace(/ \(retry\)$/, ''); return (KIND[base] || base) + (/\(retry\)/.test(k || '') ? ' · retry of unreachable' : ''); };

// One bar per news item: how its portals split into published / not sure / not published / not checked.
const MiniBar = ({ n }) => {
  const total = n.published + n.not_sure + n.not_published + n.not_checked || 1;
  const seg = (k, v) => v > 0 && <span key={k} className={k} style={{ width: `${(100 * v) / total}%` }} />;
  return (
    <div className="hist-news">
      <div className="small"><b>{n.code}</b> <span className="muted">published on {n.published} of {n.checked} checked</span></div>
      <div className="minibar" role="img" aria-label={`${n.published} published, ${n.not_published} not published, ${n.not_sure} not sure, ${n.not_checked} not checked`}>
        {seg('ok', n.published)}{seg('warn', n.not_sure)}{seg('bad', n.not_published)}{seg('idle', n.not_checked)}
      </div>
    </div>
  );
};

// Previous days and the checks ("searches") that were run on each; any day can be reopened.
export default function History({ state, goDay }) {
  const [days, setDays] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null);
  const running = !!(state.job && state.job.running);

  // loaded when the page opens, and again whenever a check ends, so a new check appears at once
  useEffect(() => {
    if (READ_ONLY || running) return;
    api('api/history').then((d) => { setDays(d); setErr(''); }).catch((e) => setErr(e.message));
  }, [running]);

  if (READ_ONLY) return <div className="banner"><Icon name="info" />The history is available on the live tracker. This read-only copy holds one day.</div>;
  if (err) return <Banner kind="err">{err}</Banner>;
  if (!days) return <div className="loading"><Spinner /><span>Loading the history…</span></div>;

  const view = (date) => { goDay(date); location.hash = '#results'; };
  const checks = days.reduce((n, d) => n + d.runs.length, 0);

  return (
    <div className="stack">
      {running && <Banner kind="info" icon="radar">A check is running now. It joins this list when it finishes.</Banner>}
      <section className="card">
        <h2><Icon name="history" />Previous days and checks</h2>
        <p className="muted small">{days.length} day{days.length === 1 ? '' : 's'} with news or results · {checks} check{checks === 1 ? '' : 's'} run. Open a day to see its report again, or expand it to see each check that was run on it. Old days are removed automatically after the limits set under Schedule &amp; sharing.</p>
        <div className="scroll-x">
          <table>
            <thead><tr><th>Day</th><th>News tracked</th><th>Result</th><th>Checks</th><th>E-mailed</th><th>Actions</th></tr></thead>
            <tbody>
              {days.map((d) => {
                const isOpen = open === d.date;
                const today = d.date === state.today;
                const current = d.date === state.date;
                return (
                  <React.Fragment key={d.date}>
                    <tr>
                      <td><b>{d.date}</b>{today && <span className="tag">today</span>}{current && !today && <span className="tag">on screen</span>}</td>
                      <td>{d.codes.length ? d.codes.join(', ') : <span className="muted">none</span>}<div className="muted small">{d.newsCount} item{d.newsCount === 1 ? '' : 's'}</div></td>
                      <td style={{ minWidth: 230 }}>
                        {d.results ? <div style={{ display: 'grid', gap: 8 }}>{d.news.map((n) => <MiniBar key={n.code} n={n} />)}
                          {d.unreachable > 0 && <span className="small" style={{ color: 'var(--warn)' }}>{d.unreachable} portals unreachable</span>}</div>
                          : <span className="muted small">{d.newsCount ? 'Not checked yet' : 'Nothing entered'}</span>}
                      </td>
                      <td>{d.results ? <><b>{d.runs.length}</b> <span className="muted small">last {when(d.generatedAt)}</span></> : <span className="muted">–</span>}</td>
                      <td>{d.shared ? <span className="small">{when(d.shared.at)}</span> : <span className="muted">–</span>}</td>
                      <td>
                        <div className="row-actions">
                          <button type="button" className="btn small" onClick={() => view(d.date)}><Icon name="grid" size={14} />Open</button>
                          {d.results && <ReportLink className="btn small ghost" date={d.date}><Icon name="download" size={14} />Excel</ReportLink>}
                          {d.runs.length > 0 && <button type="button" className="chip" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : d.date)}>{isOpen ? 'Hide checks' : 'Show checks'}</button>}
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr><td /><td colSpan={5}>
                        <table className="runs">
                          <thead><tr><th>Started</th><th>Type</th><th>Portals</th><th>Took</th><th>Of which</th></tr></thead>
                          <tbody>{d.runs.map((r) => (
                            <tr key={r.at}>
                              <td>{when(r.at)} IST</td><td>{kindLabel(r.kind)}</td><td>{r.portals}</td><td>{duration(r.seconds)}</td>
                              <td className="small muted">{r.phases ? `find feeds ${duration(r.phases.discover || 0)} · read portals ${duration(r.phases.crawl || 0)}${r.phases.photos ? ` · photos ${duration(r.phases.photos)}` : ''}` : ''}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      </td></tr>
                    )}
                  </React.Fragment>
                );
              })}
              {!days.length && <tr><td colSpan={6} className="empty">Nothing yet. Add the day's news and run a check.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
