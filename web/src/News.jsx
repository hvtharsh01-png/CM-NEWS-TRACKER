import React, { useRef, useState } from 'react';
import { READ_ONLY, api, safeUrl, todayIST } from './api.js';
import { Icon } from './ui.jsx';

// The department's own format: Date, Topic/Subject, Link, Keywords, DPR ID. Nothing else is asked for.
const blank = (date) => ({ date, topic: '', link: '', keywords: ['', '', ''], dprId: '', replaces: null });
const dmy = (d) => String(d).split('-').reverse().join('-');
const keywordsOf = (n) => n.keywords || (n.title && n.title !== n.code ? [n.title] : []);

export default function News({ state, reload, goDay, setState }) {
  const [form, setForm] = useState(() => blank(state.date));
  const [msg, setMsg] = useState({ text: '', kind: '' });
  const [upload, setUpload] = useState({ text: '', kind: '', errors: [] });
  const [unticked, setUnticked] = useState(() => new Set()); // news is searched unless unticked
  const [runErr, setRunErr] = useState('');
  const file = useRef(null);
  const formBox = useRef(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setKeyword = (i, v) => setForm((f) => ({ ...f, keywords: f.keywords.map((x, j) => (j === i ? v : x)) }));

  const key = (code) => `${state.date}|${code}`;
  const ticked = state.news.filter((n) => !unticked.has(key(n.code))).map((n) => n.code);
  const tick = (codes, on) => setUnticked((s) => { const next = new Set(s); for (const c of codes) { if (on) next.delete(key(c)); else next.add(key(c)); } return next; });
  const running = !!(state.job && state.job.running);

  const search = async () => {
    setRunErr('');
    try {
      await api('api/run', { method: 'POST', body: { date: state.date, codes: ticked } });
      setState((s) => ({ ...s, job: { ...s.job, running: true, phase: 'preparing', kind: 'manual', date: state.date, done: 0, total: 0, log: [], error: '', startedAt: new Date().toISOString(), live: { checked: 0, readable: 0, unreachable: 0 } } }));
      location.hash = '#results';
    } catch (e) { setRunErr(e.message); }
  };

  const importFile = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    setUpload({ text: 'Reading the file…', kind: '', errors: [] });
    try {
      const r = await api('api/news/import', { method: 'POST', raw: await f.arrayBuffer() });
      const dates = [...new Set(r.added.map((x) => x.date))].sort().reverse();
      setUpload({ text: `${r.added.length} news ${r.added.length === 1 ? 'item' : 'items'} added for ${dates.map(dmy).join(', ')}. Tick the ones to search for below.`, kind: 'good', errors: r.errors });
      setUnticked(new Set());
      await goDay(dates.includes(state.date) ? state.date : dates[0]);
    } catch (err) { setUpload({ text: err.message, kind: 'err', errors: [] }); }
    e.target.value = '';
  };

  const save = async (e) => {
    e.preventDefault();
    const fields = { date: form.date, topic: form.topic.trim(), link: form.link.trim(), keywords: form.keywords.map((k) => k.trim()).filter(Boolean), dprId: form.dprId.trim() };
    try {
      await api('api/news', { method: 'POST', body: { fields, replaces: form.replaces } });
      setMsg({ text: `Saved ${fields.dprId} for ${dmy(fields.date)}.`, kind: 'good' });
      setForm(blank(fields.date));
      if (fields.date === state.date) await reload(); else await goDay(fields.date);
    } catch (err) { setMsg({ text: err.message, kind: 'err' }); }
  };
  const edit = (n) => {
    const kw = keywordsOf(n);
    setForm({ date: state.date, topic: n.headline, link: n.url || '', keywords: [...kw, ...Array(Math.max(0, 3 - kw.length)).fill('')], dprId: n.code, replaces: { date: state.date, code: n.code } });
    setMsg({ text: `Editing ${n.code}. Save to replace it.`, kind: '' });
    formBox.current.scrollIntoView({ behavior: 'smooth' });
  };
  const remove = async (code) => {
    try { await api(`api/news/${state.date}/${encodeURIComponent(code)}`, { method: 'DELETE' }); await reload(); } catch (err) { setMsg({ text: err.message, kind: 'err' }); }
  };

  return (
    <div className="stack">
      <section className="card">
        <h2><Icon name="download" />Upload the news Excel</h2>
        <p className="muted">One row per news item, with the columns <b>Date, Topic/Subject, Link, Keywords, DPR ID</b>. All of them are added at once.</p>
        <div className="inline">
          <input type="file" id="n-file" ref={file} accept=".xlsx" hidden onChange={importFile} />
          <button type="button" className="btn" disabled={READ_ONLY} onClick={() => file.current.click()}>Upload Excel</button>
          <a className="btn ghost" href="DPR_news_format.xlsx" download><Icon name="download" size={16} />Download Excel format</a>
        </div>
        {upload.text && <div className={`msg ${upload.kind}`} role="status">{upload.text}</div>}
        {upload.errors.length > 0 && <ul className="msg err small">{upload.errors.map((x, i) => <li key={i}>Row {x.row}: {x.message}</li>)}</ul>}
      </section>

      <section className="card">
        <h2><Icon name="news" />News for {dmy(state.date)}{state.date === (state.today || todayIST()) ? ' (today)' : ''}</h2>
        {!state.news.length && <p className="muted">Nothing for this day yet. Upload the Excel above, or add one item below. To see another day, change <b>Day</b> at the top.</p>}
        {state.news.length > 0 && (
          <>
            <div className="scroll-x">
              <table className="news-table">
                <thead>
                  <tr>
                    <th><input type="checkbox" id="n-all" aria-label="Select all news" checked={ticked.length === state.news.length} ref={(el) => { if (el) el.indeterminate = ticked.length > 0 && ticked.length < state.news.length; }} onChange={(e) => tick(state.news.map((n) => n.code), e.target.checked)} /></th>
                    <th>Date</th><th>Topic/Subject</th><th>Link</th><th>Keywords</th><th>DPR ID</th><th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {state.news.map((n) => (
                    <tr key={n.code} className="news-item">
                      <td><input type="checkbox" aria-label={`Search for ${n.code}`} checked={ticked.includes(n.code)} onChange={(e) => tick([n.code], e.target.checked)} /></td>
                      <td className="nowrap">{dmy(state.date)}</td>
                      <td className="topic">{n.headline}</td>
                      <td>{safeUrl(n.url) ? <a href={n.url} target="_blank" rel="noopener">Open</a> : <span className="muted">none</span>}</td>
                      <td><div className="facts" style={{ marginTop: 0 }}>{keywordsOf(n).map((k) => <span key={k} className="fact">{k}</span>)}</div></td>
                      <td className="nowrap"><b>{n.code}</b></td>
                      <td><div className="row-actions">
                        <button type="button" className="chip" disabled={READ_ONLY} onClick={() => edit(n)}>Edit</button>
                        <button type="button" className="chip" disabled={READ_ONLY} onClick={() => remove(n.code)}><Icon name="trash" size={14} />Remove</button>
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="inline">
              <button type="button" className="btn" id="n-search" disabled={READ_ONLY || running || !ticked.length} onClick={search}><Icon name="play" size={16} />Search selected news ({ticked.length})</button>
              {running && <span className="muted small">A search is already running.</span>}
              {runErr && <span className="msg err" role="status">{runErr}</span>}
            </div>
          </>
        )}
      </section>

      <form className="card" onSubmit={save} noValidate ref={formBox}>
        <h2>{form.replaces ? `Edit ${form.replaces.code}` : 'Add one news item'}</h2>
        <div className="fields">
          <div className="field"><label htmlFor="f-date">Date</label><input type="date" id="f-date" value={form.date} onChange={(e) => set('date', e.target.value)} /></div>
          <div className="field"><label htmlFor="f-dpr">DPR ID</label><input type="text" id="f-dpr" value={form.dprId} onChange={(e) => set('dprId', e.target.value)} placeholder="DPR-530" /></div>
          <div className="field wide"><label htmlFor="f-topic">Topic/Subject</label><input type="text" id="f-topic" value={form.topic} onChange={(e) => set('topic', e.target.value)} placeholder="Paste the headline of the release" /></div>
          <div className="field wide"><label htmlFor="f-link">Link</label><input type="url" id="f-link" value={form.link} onChange={(e) => set('link', e.target.value)} placeholder="https://dprcg.gov.in/post/…" /></div>
          {form.keywords.map((k, i) => (
            <div className="field" key={i}><label htmlFor={`f-kw-${i}`}>Keyword {i + 1}</label><input type="text" id={`f-kw-${i}`} value={k} onChange={(e) => setKeyword(i, e.target.value)} placeholder={['e.g. गुमला', 'e.g. सड़क हादसा', 'e.g. Gumla accident'][i] || ''} /></div>
          ))}
        </div>
        <div className="inline">
          <button type="button" className="btn ghost small" onClick={() => set('keywords', [...form.keywords, ''])}>Add another keyword</button>
        </div>
        <p className="muted small">The tracker also picks up names and places from the topic and the link by itself. Keywords in Hindi, exactly as a news site would write them, help the most.</p>
        <div className="inline">
          <button type="submit" className="btn" disabled={READ_ONLY}>Save news</button>
          {form.replaces && <button type="button" className="btn ghost" onClick={() => { setForm(blank(state.date)); setMsg({ text: '', kind: '' }); }}>Cancel</button>}
          <span className={`msg ${msg.kind}`} role="status">{msg.text}</span>
        </div>
      </form>
    </div>
  );
}
