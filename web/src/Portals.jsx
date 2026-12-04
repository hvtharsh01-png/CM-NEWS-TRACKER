import React, { useEffect, useRef, useState } from 'react';
import { READ_ONLY, KINDS, api } from './api.js';
import { Icon } from './ui.jsx';

const FILTERS = [['all', 'All'], ['ready', 'Ready'], ['failed', 'Could not be read'], ['dead', 'Domain not found'], ['app', 'Apps'], ['off', 'Switched off'], ['flag', 'To correct']];
const PAGE = 100;

export default function Portals({ state }) {
  const [list, setList] = useState(state.portals || []);
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [form, setForm] = useState({ domain: '', name: '', type: 'news' });
  const [msg, setMsg] = useState({ text: '', kind: '' });
  const file = useRef(null);

  const load = async () => { if (!READ_ONLY) setList(await api('api/portals')); };
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, kind: 'err' })); }, []);
  const act = async (fn, done) => { try { await fn(); await load(); setMsg({ text: done || '', kind: 'good' }); } catch (e) { setMsg({ text: e.message, kind: 'err' }); } };

  const ready = (p) => Object.keys(p.endpoints || {}).length > 0;
  const failed = (p) => p.type === 'news' && p.discoveredAt && !ready(p);
  const tests = {
    all: () => true, ready, failed, dead: (p) => failed(p) && p.errorKind === 'dead',
    app: (p) => p.type === 'app', off: (p) => !p.active, flag: (p) => !!p.flag,
  };
  const count = (k) => list.filter(tests[k]).length;
  const rows = list.filter((p) => tests[filter](p) && (!q || p.domain.includes(q.toLowerCase()) || (p.name || '').toLowerCase().includes(q.toLowerCase())));

  const add = (e) => { e.preventDefault(); act(() => api('api/portals', { method: 'POST', body: form }), `${form.domain} added.`).then(() => setForm({ domain: '', name: '', type: 'news' })); };
  const importFile = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    await act(async () => { const r = await api('api/portals/import', { method: 'POST', raw: await f.arrayBuffer() }); setMsg({ text: `List replaced: ${r.portals} portals (${r.added} new, ${r.removed} removed).`, kind: 'good' }); });
    e.target.value = '';
  };

  return (
    <div className="stack">
      <section className="card">
        <h2><Icon name="globe" />{list.length} empanelled portals</h2>
        <p className="muted">{count('ready')} ready to crawl · {count('failed')} could not be read · {count('app')} apps without article pages · {count('off')} switched off · {count('flag')} to correct{count('ready') ? '' : ' · portals are discovered during the first run'}</p>
        <form className="inline" onSubmit={add}>
          <input type="text" id="p-domain" placeholder="Web address, e.g. example.com" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} aria-label="Web address" style={{ minWidth: 240 }} />
          <input type="text" id="p-name" placeholder="Name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Name" />
          <select id="p-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} aria-label="Type"><option value="news">News site</option><option value="app">App (manual check)</option></select>
          <button type="submit" className="btn" disabled={READ_ONLY || !form.domain.trim()}>Add portal</button>
          <input type="file" id="p-file" ref={file} accept=".xlsx" hidden onChange={importFile} />
          <button type="button" className="btn ghost" disabled={READ_ONLY} onClick={() => file.current.click()}>Replace list from Excel</button>
        </form>
        <p className="muted small">Excel format: first sheet, serial number in column A, web address in column B, one portal per row under a header row.</p>
        <div className="filters">
          {FILTERS.map(([k, l]) => <button key={k} type="button" className="chip" aria-pressed={filter === k} onClick={() => { setFilter(k); setShown(PAGE); }}>{l}{k !== 'all' && <span className="n">{count(k)}</span>}</button>)}
          <span className="spacer" />
          <span className="search"><Icon name="search" size={16} /><input type="search" id="p-search" placeholder="Find a portal" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} aria-label="Find a portal" /></span>
        </div>
        <div className="inline small muted"><span>{rows.length} shown</span><span className={`msg ${msg.kind}`} role="status">{msg.text}</span></div>
        <div className="scroll-x">
          <table>
            <thead><tr><th>S.No.</th><th>Web address</th><th>Type</th><th>Read through</th><th>Remark</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map((p) => (
                <tr key={p.id} style={p.active ? undefined : { opacity: 0.55 }}>
                  <td>{p.id}</td>
                  <td><a href={/^http/.test(p.domain) ? p.domain : `https://${p.domain}`} target="_blank" rel="noopener"><b>{p.domain}</b></a>{p.name && <div className="muted small">{p.name}</div>}</td>
                  <td>{p.type === 'app' ? 'App' : 'News site'}</td>
                  <td>{ready(p) ? Object.keys(p.endpoints).map((e) => <span key={e} className="fact hit" style={{ marginRight: 4 }}>{e === 'wp' ? 'WordPress' : e === 'section' && /\/$/.test(p.endpoints.section) && p.endpoints.section.replace(/\/$/, '') === p.base ? 'home page' : e}</span>) : <span className="muted">{p.type === 'app' ? 'manual check' : p.discoveredAt ? 'nothing found' : 'not discovered yet'}</span>}</td>
                  <td className="small">{p.flag}{p.flag && p.error ? ' · ' : ''}{p.errorKind && KINDS[p.errorKind] && !ready(p) && <span className={`tag ${KINDS[p.errorKind].retry ? 'bad' : ''}`} style={{ marginLeft: 0, marginRight: 6 }}>{KINDS[p.errorKind].label}</span>}{p.error}</td>
                  <td><div className="row-actions">
                    <button type="button" className="chip" disabled={READ_ONLY} onClick={() => act(() => api('api/portals', { method: 'POST', body: { ...p, active: !p.active } }))}>{p.active ? 'Switch off' : 'Switch on'}</button>
                    <button type="button" className="chip" disabled={READ_ONLY} onClick={() => act(() => api('api/portals', { method: 'POST', body: { ...p, type: p.type === 'app' ? 'news' : 'app' } }))}>{p.type === 'app' ? 'Mark as news site' : 'Mark as app'}</button>
                    <button type="button" className="chip" disabled={READ_ONLY} onClick={() => act(() => api(`api/portals/${p.id}`, { method: 'DELETE' }), `${p.domain} removed.`)}>Remove</button>
                  </div></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={6} className="empty">No portal matches.</td></tr>}
            </tbody>
          </table>
        </div>
        {rows.length > shown && <div className="more"><button type="button" className="btn ghost" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more of {rows.length - shown} remaining</button></div>}
      </section>
    </div>
  );
}
