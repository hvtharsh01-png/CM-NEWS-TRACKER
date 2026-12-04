import React, { useMemo, useState } from 'react';
import { READ_ONLY, STATUS, ORDER, KINDS, api, isRetry, when, safeUrl, photoUrl } from './api.js';
import { Banner, Donut, Icon, KindTag, Pill } from './ui.jsx';
import RunPanel from './RunPanel.jsx';
import Overview from './Overview.jsx';

const FILTERS = [['all', 'All'], ['published', 'Published'], ['not_sure', 'Not sure'], ['not_published', 'Not published'], ['not_checked', 'Not checked'], ['unreachable', 'Unreachable']];
const SORTS = [['sno', 'S.No.'], ['status', 'Status'], ['time', 'Latest published']];
const PAGE = 100;
// Why a portal was not checked. Results saved by an older version have no "kind": it is read from the error text.
const kindOf = (row, code) => {
  if (row.kind !== undefined) return row.kind;
  if (row.results[code].status !== 'not_checked') return '';
  const e = row.error || '';
  return /app without article/i.test(e) ? 'app' : /Crawl failed/i.test(e) ? 'crawl_error' : /did not open|did not answer/i.test(e) ? 'connection' : 'no_source';
};

export default function Results({ state, reload, goDay, setState, openPhoto }) {
  const { results, date, job } = state;
  const [code, setCode] = useState(null);
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('sno');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [shown, setShown] = useState(PAGE);

  const news = results ? results.news : [];
  const item = news.find((n) => n.code === code) || news[0];
  const c = useMemo(() => {
    const out = { ...Object.fromEntries(ORDER.map((k) => [k, 0])), unreachable: 0, manual: 0, partial: 0 };
    if (results && item) {
      results.rows.forEach((r) => {
        const m = r.results[item.code];
        out[m.status]++;
        if (m.status === 'not_checked') { if (isRetry(kindOf(r, item.code))) out.unreachable++; else out.manual++; }
        if (r.warning) out.partial++;
      });
    }
    return out;
  }, [results, item]);

  const startRun = async (body) => {
    setErr('');
    try { await api('api/run', { method: 'POST', body: { date, ...body } }); setState((s) => ({ ...s, job: { ...s.job, running: true, phase: 'preparing', kind: 'manual', done: 0, total: 0, log: [], error: '', startedAt: new Date().toISOString(), live: { checked: 0, readable: 0, unreachable: 0 } } })); } catch (e) { setErr(e.message); }
  };
  const review = async (row, decision) => {
    const m = row.results[item.code];
    setBusy(`${row.portalId}`); setErr('');
    try { await api('api/review', { method: 'POST', body: { date, code: item.code, portalId: row.portalId, url: m.url, decision } }); await reload(); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const pick = (f) => { setFilter(f); setShown(PAGE); };

  const panel = job && job.running ? <RunPanel job={job} shownDate={date} goDay={goDay} /> : null;
  if (!results || !item) {
    return (
      <>
        {panel}
        {job && !job.running && job.error && <Banner kind="err">The last check stopped: {job.error}</Banner>}
        {!panel && (
          <div className="card empty" style={{ justifyItems: 'center' }}>
            <Icon name="radar" size={36} />
            <h2>No results for {date} yet</h2>
            <p>{state.serverless ? (state.news.length ? 'The news is entered. Click Check all portals now: the report appears here when the check finishes.' : 'Add the day\'s news first, then click Run check.') : (state.news.length ? 'The news is entered. Results appear after the next scheduled run, or check the portals now.' : 'Add the day\'s news first. The tracker then checks the portals on schedule.')}</p>
            {state.news.length
              ? <button type="button" className="btn" disabled={READ_ONLY} onClick={() => startRun({})}><Icon name="play" size={16} />Check all portals now</button>
              : <a className="btn" href="#news">Add news</a>}
            {err && <span className="msg err">{err}</span>}
            {(() => { const last = (state.dates || []).find((d) => d !== date && d < date); return last ? <button type="button" className="chip" onClick={() => goDay(last)}>Open the latest earlier day ({last})</button> : null; })()}
          </div>
        )}
      </>
    );
  }

  const total = results.rows.length;
  const checked = total - c.not_checked;
  const pct = checked ? Math.round((100 * c.published) / checked) : 0;
  const rank = { published: 0, not_sure: 1, not_published: 2, not_checked: 3 };
  const rows = results.rows
    .filter((r) => {
      const m = r.results[item.code];
      const ok = filter === 'all' || m.status === filter || (filter === 'unreachable' && m.status === 'not_checked' && isRetry(kindOf(r, item.code)));
      return ok && (!q || r.portal.toLowerCase().includes(q.toLowerCase()) || (r.name || '').toLowerCase().includes(q.toLowerCase()));
    })
    .sort((a, b) => {
      const ma = a.results[item.code]; const mb = b.results[item.code];
      if (sort === 'status') return rank[ma.status] - rank[mb.status] || a.portalId - b.portalId;
      if (sort === 'time') return (mb.publishedAt || '').localeCompare(ma.publishedAt || '') || a.portalId - b.portalId;
      return a.portalId - b.portalId;
    });
  const open = rows.find((r) => r.portalId === sel);
  const kpi = (k, label, value, sub) => (
    <button type="button" className={`kpi ${STATUS[k].k}`} aria-pressed={filter === k} onClick={() => pick(filter === k ? 'all' : k)}>
      <div className="v">{value}</div><div className="l">{label}</div>{sub && <div className="small faint">{sub}</div>}
    </button>
  );

  return (
    <>
      {panel}
      {job && !job.running && job.error && <Banner kind="err">The last check stopped: {job.error}</Banner>}
      <div className="news-tabs" role="group" aria-label="News tracked">
        {news.map((n) => (
          <button key={n.code} type="button" className="news-tab" aria-pressed={n.code === item.code} onClick={() => { setCode(n.code); setSel(null); setShown(PAGE); }}>
            <b>{n.code}</b>{n.title}
          </button>
        ))}
      </div>

      <Overview results={results} activeCode={item.code} onPick={(k) => { setCode(k); setSel(null); setShown(PAGE); }} />

      <section className="card summary">
        <div className="head">
          <h2>Published on {c.published} of {checked} portals checked</h2>
          <div className="muted small">
            {item.headline}
            {safeUrl(item.url) && <> · <a href={item.url} target="_blank" rel="noopener">reference</a></>}
            {' · '}last run {when(results.generatedAt)} IST
            {results.shared && <> · shared by e-mail {when(results.shared.at)}</>}
          </div>
        </div>
        <Donut total={total} center={`${pct}%`} label="published" segments={[{ k: 'ok', v: c.published }, { k: 'warn', v: c.not_sure }, { k: 'bad', v: c.not_published }, { k: 'idle', v: c.not_checked }]} />
        <div className="kpis">
          {kpi('published', 'Published', c.published)}
          {kpi('not_published', 'Not published', c.not_published)}
          {kpi('not_sure', 'Not sure', c.not_sure, c.not_sure ? 'needs your decision' : '')}
          {kpi('not_checked', 'Not checked', c.not_checked, c.not_checked ? `${c.unreachable} unreachable · ${c.manual} manual` : '')}
        </div>
        <div className="banners">
          {c.not_sure > 0 && (
            <Banner kind="warn">
              <span>{c.not_sure} result{c.not_sure > 1 ? 's are' : ' is'} marked <b>Not sure</b>. Open the article or its photo, then approve or disapprove.</span>
              <span className="spacer" /><button type="button" className="btn small warn" onClick={() => pick('not_sure')}>Show them</button>
            </Banner>
          )}
          {c.unreachable > 0 && (
            <Banner kind="warn" icon="wifi">
              <span><b>{c.unreachable} portal{c.unreachable > 1 ? 's' : ''}</b> could not be reached (no connection, a blocked server, or a wrong address). They show <b>Not checked</b>, not Not published.</span>
              <span className="spacer" />
              <button type="button" className="btn small ghost" onClick={() => pick('unreachable')}>Show them</button>
              <button type="button" className="btn small" disabled={READ_ONLY || (job && job.running)} onClick={() => startRun({ only: 'failed' })}><Icon name="refresh" size={15} />Retry unreachable</button>
            </Banner>
          )}
          {c.partial > 0 && <Banner kind="info"><span><b>{c.partial} portal{c.partial > 1 ? 's' : ''}</b> could only be partly read, or can show only their newest headlines (marked ⚠ below). A <b>Not published</b> result there is not certain: open the portal and check by hand if it matters.</span></Banner>}
          {err && <Banner kind="err">{err}</Banner>}
        </div>
      </section>

      <section className="card">
        <div className="filters">
          {FILTERS.map(([k, l]) => <button key={k} type="button" className="chip" aria-pressed={filter === k} onClick={() => pick(k)}>{l}{k !== 'all' && <span className="n">{k === 'unreachable' ? c.unreachable : c[k]}</span>}</button>)}
          <span className="spacer" />
          <label className="inline small muted" style={{ gap: 6 }}>Order
            <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Order the table">{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <span className="search"><Icon name="search" size={16} /><input type="search" id="portal-search" placeholder="Find a portal" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} aria-label="Find a portal" /></span>
        </div>
        <div className="muted small">{rows.length} of {total} portals</div>
        <div className="scroll-x">
          <table>
            <thead><tr><th>S.No.</th><th>Portal</th><th>Status</th><th>Published</th><th>News on the portal</th><th>Photo</th><th>Review</th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map((r) => {
                const m = r.results[item.code];
                const u = safeUrl(m.url);
                const needsReview = (m.autoStatus || m.status) === 'not_sure';
                const kind = kindOf(r, item.code);
                return (
                  <React.Fragment key={r.portalId}>
                    <tr>
                      <td>{r.portalId}</td>
                      <td><b>{r.portal}</b>{r.name && <div className="muted small">{r.name}</div>}</td>
                      <td>
                        <Pill status={m.status} />
                        {m.status === 'published' && m.matchType === 'partial' && <span className="tag">partial</span>}
                        {m.status === 'not_checked' && <div style={{ marginTop: 4 }}><KindTag kind={kind} /></div>}
                      </td>
                      <td>{m.url ? (when(m.publishedAt) || <span className="muted">time not shown</span>) : ''}</td>
                      <td className="headline-cell">
                        {u ? <a href={u} target="_blank" rel="noopener">{m.title || u}</a> : <span className="muted small">{m.status === 'not_checked' ? (r.error || (KINDS[kind] && KINDS[kind].hint)) : 'No article in the time window carries this news.'}</span>}
                        {r.warning && <div className="small" style={{ color: 'var(--warn)', marginTop: 3 }}>⚠ {r.warning}</div>}
                        {u && <div><button type="button" className="chip" style={{ marginTop: 4 }} onClick={() => setSel(sel === r.portalId ? null : r.portalId)}>{sel === r.portalId ? 'Hide details' : 'Details'}</button></div>}
                      </td>
                      <td>{(m.photos || []).slice(0, 1).map((p) => (
                        <button key={p} type="button" className="thumb-btn" onClick={() => openPhoto(photoUrl(date, p))} aria-label={`Enlarge the photo of the article on ${r.portal}`}>
                          <img className="thumb" src={photoUrl(date, p)} alt="" loading="lazy" />
                        </button>
                      ))}{u && !(m.photos || []).length && job && job.running && job.phase === 'photos' && <span className="small faint">photo coming</span>}</td>
                      <td>
                        {needsReview && (
                          <div className="review">
                            {!m.review && <>
                              <button type="button" className="btn small good" disabled={READ_ONLY || busy === `${r.portalId}`} onClick={() => review(r, 'approved')}>Approve</button>
                              <button type="button" className="btn small danger" disabled={READ_ONLY || busy === `${r.portalId}`} onClick={() => review(r, 'rejected')}>Disapprove</button>
                            </>}
                            {m.review && <>
                              <span className="who">{m.review.decision === 'approved' ? 'Approved' : 'Disapproved'} by {m.review.by}, {when(m.review.at)}</span>
                              <button type="button" className="chip" disabled={READ_ONLY || busy === `${r.portalId}`} onClick={() => review(r, null)}>Undo</button>
                            </>}
                          </div>
                        )}
                      </td>
                    </tr>
                    {open && open.portalId === r.portalId && (
                      <tr><td /><td colSpan={6}>
                        <div className="stack" style={{ gap: 10, padding: '4px 0 10px' }}>
                          <div>
                            <div className="small muted">{m.factsFound.length} of {m.factsTotal} key facts found{m.share != null ? ` · about ${Math.round(m.share * 100)}% of the article is on this news` : ''}</div>
                            <div className="facts">{item.facts.map((f) => <span key={f.label} className={`fact${m.factsFound.includes(f.label) ? ' hit' : ''}`}>{f.label}</span>)}</div>
                          </div>
                          <div className="small muted">Checked through: {r.method}{r.seconds != null ? ` · ${r.seconds} s` : ''}</div>
                          <div className="inline">{(m.photos || []).map((p) => (
                            <button key={p} type="button" className="thumb-btn" onClick={() => openPhoto(photoUrl(date, p))} aria-label="Enlarge photo">
                              <img className="thumb" style={{ width: 260, height: 146 }} src={photoUrl(date, p)} alt={`Photo of the article on ${r.portal}`} loading="lazy" />
                            </button>
                          ))}</div>
                        </div>
                      </td></tr>
                    )}
                  </React.Fragment>
                );
              })}
              {!rows.length && <tr><td colSpan={7} className="empty">No portal matches this filter.</td></tr>}
            </tbody>
          </table>
        </div>
        {rows.length > shown && <div className="more"><button type="button" className="btn ghost" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more of {rows.length - shown} remaining</button></div>}
      </section>
    </>
  );
}
