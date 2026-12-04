import React, { useState } from 'react';
import { READ_ONLY, api, when, todayIST } from './api.js';
import { Icon } from './ui.jsx';

const nowLocal = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16); // India time for the datetime box
const blank = () => ({ code: '', title: '', headline: '', text: '', url: '', time: '', facts: [{ label: '', aliases: '', must: true }, { label: '', aliases: '', must: false }, { label: '', aliases: '', must: false }] });
const toForm = (n) => ({
  code: n.code, title: n.title, headline: n.headline, text: n.text || '', url: n.url || '',
  time: new Date(new Date(n.issuedAt).getTime() + 5.5 * 3600e3).toISOString().slice(0, 16),
  facts: n.facts.map((f) => ({ label: f.label, aliases: f.aliases.join(', '), must: f.must })),
});

export default function News({ state, reload }) {
  const [form, setForm] = useState(blank());
  const [msg, setMsg] = useState({ text: '', kind: '' });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setFact = (i, k, v) => setForm((f) => ({ ...f, facts: f.facts.map((x, j) => (j === i ? { ...x, [k]: v } : x)) }));

  const suggest = () => {
    const text = `${form.headline} ${form.text}`;
    const found = [...new Set([...text.matchAll(/(\d[\d,.]*)\s+([^\s,।.;:()]+)/g)].map((m) => `${m[1]} ${m[2]}`).filter((p) => !/^(19|20)\d\d /.test(p)))].slice(0, 8);
    const have = new Set(form.facts.map((f) => f.aliases));
    setForm((f) => ({ ...f, facts: [...f.facts.filter((x) => x.label || x.aliases), ...found.filter((p) => !have.has(p)).map((p) => ({ label: p, aliases: p, must: false }))] }));
    setMsg({ text: found.length ? 'Added number phrases from the text. Edit them, and add names and places.' : 'No number phrases found in the text.', kind: '' });
  };

  const save = async (e) => {
    e.preventDefault();
    const item = {
      code: form.code.trim(), title: form.title.trim() || form.code.trim(), headline: form.headline.trim(), text: form.text.trim(), url: form.url.trim(),
      issuedAt: form.time ? `${form.time}:00+05:30` : '', mustRule: 'any',
      facts: form.facts.filter((f) => f.label.trim()).map((f) => ({ label: f.label.trim(), must: f.must, aliases: f.aliases.split(',').map((s) => s.trim()).filter(Boolean) })),
    };
    try {
      await api('api/news', { method: 'POST', body: { date: state.date, item } });
      setMsg({ text: `Saved for ${state.date}. It will be checked at the next scheduled run, or run the check now under Schedule & sharing.`, kind: 'good' });
      setForm(blank()); await reload();
    } catch (err) { setMsg({ text: err.message, kind: 'err' }); }
  };
  const remove = async (code) => {
    try { await api(`api/news/${state.date}/${encodeURIComponent(code)}`, { method: 'DELETE' }); await reload(); } catch (err) { setMsg({ text: err.message, kind: 'err' }); }
  };

  return (
    <div className="stack">
      <section className="card">
        <h2><Icon name="news" />News being tracked on {state.date}{state.date === (state.today || todayIST()) ? ' (today)' : ''}</h2>
        {!state.news.length && <p className="muted">Nothing entered for this day yet. Add the first item below.</p>}
        {state.news.map((n) => (
          <div key={n.code} className="news-item">
            <div className="inline"><b>{n.code}</b><span className="muted small">released {when(n.issuedAt)} IST · {n.facts.length} key facts</span></div>
            <div>{n.headline}</div>
            <div className="row-actions">
              <button type="button" className="chip" disabled={READ_ONLY} onClick={() => { setForm(toForm(n)); setMsg({ text: `Editing ${n.code}. Save to replace it.`, kind: '' }); window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); }}>Edit</button>
              <button type="button" className="chip" disabled={READ_ONLY} onClick={() => remove(n.code)}><Icon name="trash" size={14} />Remove</button>
            </div>
          </div>
        ))}
      </section>

      <form className="card" onSubmit={save} noValidate>
        <h2>Add a news item</h2>
        <div className="fields">
          <div className="field"><label htmlFor="f-code">Code</label><input type="text" id="f-code" value={form.code} onChange={(e) => set('code', e.target.value)} placeholder="CM-021226-01" /></div>
          <div className="field">
            <label htmlFor="f-time">Release time</label>
            <div className="inline" style={{ flexWrap: 'nowrap' }}>
              <input type="datetime-local" id="f-time" value={form.time} onChange={(e) => set('time', e.target.value)} style={{ flex: 1 }} />
              <button type="button" className="btn ghost small" onClick={() => set('time', nowLocal())}>Now</button>
            </div>
          </div>
          <div className="field"><label htmlFor="f-title">Short name</label><input type="text" id="f-title" value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Shown in tables and the e-mail" /></div>
          <div className="field wide"><label htmlFor="f-headline">Headline of the release</label><input type="text" id="f-headline" value={form.headline} onChange={(e) => set('headline', e.target.value)} /></div>
          <div className="field wide"><label htmlFor="f-url">Link to the release (optional)</label><input type="url" id="f-url" value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="https://dprcg.gov.in/post/…" /></div>
          <div className="field wide"><label htmlFor="f-text">Text of the release</label><textarea id="f-text" value={form.text} onChange={(e) => set('text', e.target.value)} /></div>
        </div>
        <div style={{ display: 'grid', gap: 10 }}>
          <h2>Key facts</h2>
          <p className="muted small">Names, numbers and places a portal keeps even when it rewrites the headline. Give every wording a fact may appear in, Hindi and English, separated by commas (for example both <i>विष्णु देव साय</i> and <i>विष्णुदेव साय</i>). Tick must-have for the one or two facts without which it is not this news.</p>
          <div style={{ display: 'grid', gap: 8 }}>
            {form.facts.map((f, i) => (
              <div className="fact-row" key={i}>
                <input type="text" id={`fact-label-${i}`} value={f.label} onChange={(e) => setFact(i, 'label', e.target.value)} placeholder="Fact name, e.g. 700-bed hospital" aria-label={`Fact ${i + 1} name`} />
                <input type="text" id={`fact-aliases-${i}`} value={f.aliases} onChange={(e) => setFact(i, 'aliases', e.target.value)} placeholder="Wordings: 700 बिस्तर, 700 बेड, 700 bed" aria-label={`Fact ${i + 1} wordings`} />
                <label className="check"><input type="checkbox" id={`fact-must-${i}`} checked={f.must} onChange={(e) => setFact(i, 'must', e.target.checked)} /> must-have</label>
                <button type="button" className="btn ghost small" onClick={() => setForm((x) => ({ ...x, facts: x.facts.filter((_, j) => j !== i) }))} aria-label={`Remove fact ${i + 1}`}>Remove</button>
              </div>
            ))}
          </div>
          <div className="inline">
            <button type="button" className="btn ghost" onClick={() => setForm((x) => ({ ...x, facts: [...x.facts, { label: '', aliases: '', must: false }] }))}>Add a fact</button>
            <button type="button" className="btn ghost" onClick={suggest}>Suggest facts from numbers in the text</button>
          </div>
        </div>
        <div className="inline">
          <button type="submit" className="btn" disabled={READ_ONLY}>Save news</button>
          <span className={`msg ${msg.kind}`} role="status">{msg.text}</span>
        </div>
      </form>
    </div>
  );
}
