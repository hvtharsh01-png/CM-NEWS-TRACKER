import React, { useCallback, useEffect, useRef, useState } from 'react';
import { READ_ONLY, loadState, api } from './api.js';
import { Banner, Icon, ReportLink, Spinner } from './ui.jsx';
import Login from './Login.jsx';
import Rail, { MobileDrawer } from './Rail.jsx';
import Results from './Results.jsx';
import History from './History.jsx';
import News from './News.jsx';
import Portals from './Portals.jsx';
import Schedule from './Schedule.jsx';

const TABS = [
  ['results', 'Results', 'grid', 'Which portals published the news'],
  ['history', 'History', 'history', 'Previous days and the checks run on them'],
  ['news', 'News to track', 'news', 'Upload the news Excel or add items, then search the portals for them'],
  ['portals', 'Portals', 'globe', 'The empanelled list'],
  ['schedule', 'Schedule & sharing', 'clock', 'Run times, e-mail, storage'],
];
const currentTab = () => (TABS.some(([k]) => k === location.hash.slice(1)) ? location.hash.slice(1) : 'results');
const PHASE = { preparing: 'checking the internet', waiting: 'waiting for the internet', discovering: 'finding feeds', crawling: 'reading portals', retrying: 'retrying unreachable portals', photos: 'taking photos', report: 'writing the report' };

// Shown on every section once a check has ended: the report is ready (or why it stopped).
function DoneNotice({ notice, state, goDay, onClose }) {
  const here = state.date === notice.date;
  const res = here && state.results;
  const close = <button type="button" className="chip" onClick={onClose} aria-label="Dismiss">Dismiss</button>;
  if (notice.error) return <Banner kind="err"><span>The check for <b>{notice.date}</b> stopped: {notice.error}</span><span className="spacer" />{close}</Banner>;
  const line = res ? res.news.map((n) => {
    const pub = res.rows.filter((r) => r.results[n.code].status === 'published').length;
    const chk = res.rows.filter((r) => r.results[n.code].status !== 'not_checked').length;
    return `${n.code}: published on ${pub} of ${chk} portals checked`;
  }).join(' · ') : '';
  return (
    <div className="notice">
      <Banner kind="good"><span><b>The check is finished.</b> The report for {notice.date} is ready{line ? ` — ${line}` : ''}.</span><span className="spacer" />
        {(!here || location.hash !== '#results' && location.hash !== '') && <button type="button" className="btn small" onClick={() => { goDay(notice.date); location.hash = '#results'; }}>View report</button>}
        {res && <ReportLink className="btn small ghost" date={notice.date}><Icon name="download" size={14} />Excel</ReportLink>}
        {close}
      </Banner>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState(READ_ONLY ? { signedIn: true, operator: '', requirePassword: false } : null); // null = still asking the server
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(currentTab());
  const [photo, setPhoto] = useState(null);
  const [drawer, setDrawer] = useState(false);
  const closeDrawer = useCallback(() => setDrawer(false), []);
  const stateRef = useRef(null);
  stateRef.current = state;
  const phaseRef = useRef('');
  const pickedRef = useRef(false);   // the operator chose a day by hand: a finished check then does not pull the page to another day
  const [notice, setNotice] = useState(null); // { date, error } once a check has ended

  const reload = useCallback(async (date) => {
    try {
      let st = await loadState(date);
      // opening the page while a check runs: show the day being checked, not the newest older day
      if (!date && !READ_ONLY && st.job && st.job.running && st.job.date && st.job.date !== st.date) st = await loadState(st.job.date);
      setState(st); setError('');
    } catch (e) { if (e.status !== 401) setError(e.message); }
  }, []);
  const pickDay = useCallback((date) => { pickedRef.current = true; return reload(date); }, [reload]);

  // Is someone signed in? (the page itself is public so that it can show the login form)
  useEffect(() => { if (!READ_ONLY) api('api/session').then(setAuth).catch(() => setAuth({ signedIn: false, requirePassword: false, unreachable: true })); }, []);
  useEffect(() => {
    const out = () => { setState(null); setAuth((a) => ({ ...(a || {}), signedIn: false })); };
    window.addEventListener('tracker:signedout', out);
    return () => window.removeEventListener('tracker:signedout', out);
  }, []);
  const signedIn = !!(auth && auth.signedIn);
  useEffect(() => { if (signedIn) reload(); }, [signedIn, reload]);

  useEffect(() => {
    const onHash = () => setTab(currentTab());
    const onKey = (e) => { if (e.key === 'Escape') setPhoto(null); };
    window.addEventListener('hashchange', onHash); document.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('hashchange', onHash); document.removeEventListener('keydown', onKey); };
  }, []);

  // Follow a run while it is in progress (every 1.5 s), notice a scheduled run starting (every 10 s), and
  // reload the results when the run reaches the photos step and when it ends.
  const running = !!(state && state.job && state.job.running);
  const loaded = !!state;
  useEffect(() => { if (running) setNotice(null); }, [running]); // a new check: clear the old notice
  useEffect(() => {
    if (READ_ONLY || !signedIn || !loaded) return undefined;
    const t = setInterval(async () => {
      try {
        const job = await api('api/job');
        const cur = stateRef.current;
        if (!cur) return;
        const was = cur.job.running;
        const started = !was && job.running;
        const finished = was && !job.running;
        const resultsSaved = job.running && job.phase !== phaseRef.current && ['photos', 'report'].includes(job.phase);
        phaseRef.current = job.running ? job.phase : '';
        setState((s) => (s ? { ...s, job } : s));
        // The check's day is shown automatically (unless the operator picked another day on purpose), so the report
        // appears by itself when the results are saved and again, with the photos, when the check ends.
        const runDay = job.date || cur.date;
        const day = runDay !== cur.date && !pickedRef.current ? runDay : cur.date;
        if (started || resultsSaved || finished) reload(day);
        if (finished) {
          pickedRef.current = false; // each check gets one decision: follow it, or (if a day was picked) offer a button
          setNotice({ date: runDay, error: job.error || '' });
          const t = currentTab();
          if (!job.error && (t === 'schedule' || t === 'results') && day === runDay) location.hash = '#results';
        }
      } catch { /* server restarting */ }
    }, running ? 1500 : 10000);
    return () => clearInterval(t);
  }, [running, signedIn, loaded, reload]);

  const signOut = async () => { try { await api('api/logout', { method: 'POST' }); } catch { /* already out */ } setState(null); setAuth((a) => ({ ...a, signedIn: false })); };

  if (!auth) return <div className="loading"><Spinner /><span>Opening the tracker…</span></div>;
  if (!signedIn) return <Login auth={auth} onDone={(r) => setAuth(r)} />;
  if (error && !state) return <main className="page"><div className="banner err"><Icon name="alert" /><span>Could not load the tracker: {error}</span><span className="spacer" /><button type="button" className="btn small" onClick={() => reload()}>Try again</button></div></main>;
  if (!state) return <div className="loading"><Spinner /><span>Loading…</span></div>;

  const view = { state, reload: () => reload(state.date), goDay: pickDay, setState, openPhoto: setPhoto };
  const [, title, , subtitle] = TABS.find(([k]) => k === tab);
  const toReview = state.results ? state.results.rows.reduce((n, r) => n + Object.values(r.results).filter((m) => m.status === 'not_sure').length, 0) : 0;
  const operator = state.operator || auth.operator || 'Operator';

  return (
    <div className="shell">
      <Rail tabs={TABS} tab={tab} badge={toReview} operator={operator} signOut={signOut} readOnly={READ_ONLY} />
      <MobileDrawer open={drawer} onClose={closeDrawer} tabs={TABS} tab={tab} badge={toReview} operator={operator} signOut={signOut} readOnly={READ_ONLY} />

      <div className="main">
        <header className="topbar">
          <button type="button" className="hamburger" onClick={() => setDrawer(true)} aria-label="Open menu" aria-expanded={drawer}><Icon name="grid" size={20} /></button>
          <div><h1>{title}</h1><div className="sub">{subtitle}</div></div>
          <span className="spacer" />
          {running && <a className="chip" href="#results" aria-pressed="true"><Spinner /> Running: {PHASE[state.job.phase] || 'working'}</a>}
          <div className="inline" style={{ gap: 8 }}>
            <label htmlFor="date-select" className="small muted">Day</label>
            <select id="date-select" value={state.date} onChange={(e) => !READ_ONLY && pickDay(e.target.value)}>
              {[...new Set([...(state.dates || []), state.date])].sort().reverse().map((d) => <option key={d}>{d}</option>)}
            </select>
          </div>
          {!READ_ONLY && state.results && <ReportLink className="btn ghost" date={state.date}><Icon name="download" size={16} />Download Excel</ReportLink>}
          {READ_ONLY && <span className="tag">Read-only copy</span>}
        </header>
        <main className="page">
          {state.storageNeedsPassword && <Banner kind="warn">Vercel storage is connected but no password is set, so everything is still saved in this browser only. In Vercel, add the environment variable <b>APP_PASSWORD</b> and redeploy.</Banner>}
          {state.serverless && !state.storageCloud && state.storagePersistent === false && <Banner kind="warn">This browser is not keeping data (a private window?). The news and results last only until this tab is closed.</Banner>}
          {READ_ONLY && tab !== 'results' && <div className="banner"><Icon name="info" />This is a read-only copy. Saving and running work when the tracker runs on your server.</div>}
          {notice && !running && <DoneNotice notice={notice} state={state} goDay={pickDay} onClose={() => setNotice(null)} />}
          {tab === 'results' && <Results {...view} />}
          {tab === 'history' && <History {...view} />}
          {tab === 'news' && <News {...view} />}
          {tab === 'portals' && <Portals {...view} />}
          {tab === 'schedule' && <Schedule {...view} />}
        </main>
      </div>

      {photo && (
        <div id="lightbox" onClick={(e) => e.target.id === 'lightbox' && setPhoto(null)}>
          <button className="btn" type="button" onClick={() => setPhoto(null)} autoFocus>Close</button>
          <img src={photo} alt="Photo of the article, enlarged" />
        </div>
      )}
    </div>
  );
}
