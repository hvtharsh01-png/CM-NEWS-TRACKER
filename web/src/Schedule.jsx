import React, { useEffect, useState } from 'react';
import { READ_ONLY, SERVERLESS, api, isRetry, when, todayIST, megabytes } from './api.js';
import { Banner, Icon } from './ui.jsx';
import RunPanel from './RunPanel.jsx';

export default function Schedule({ state, reload, goDay, setState }) {
  const { settings, schedule, job } = state;
  const [limit, setLimit] = useState('');
  const [times, setTimes] = useState(settings.schedule.runTimes.join(', '));
  const [finalTime, setFinalTime] = useState(settings.schedule.finalTime);
  const [sh, setSh] = useState({ ...settings.share, to: settings.share.to.join(', '), smtp: { ...settings.share.smtp } });
  const [ret, setRet] = useState({ ...settings.retention });
  const [usage, setUsage] = useState(null);
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState({});
  const say = (k, text, kind = 'good') => setMsg((m) => ({ ...m, [k]: { text, kind } }));
  const M = ({ k }) => (msg[k] ? <span className={`msg ${msg[k].kind}`} role="status">{msg[k].text}</span> : null);
  const guard = (k, fn, ok) => async () => { try { await fn(); if (ok) say(k, ok); } catch (e) { say(k, e.message, 'err'); } };

  useEffect(() => { if (!READ_ONLY) api('api/storage').then(setUsage).catch(() => {}); }, []);

  const retryRows = state.results ? state.results.rows.filter((r) => isRetry(r.kind)).length : 0;
  const started = () => setState((s) => ({ ...s, job: { ...s.job, running: true, phase: 'preparing', kind: 'manual', done: 0, total: 0, log: [], error: '', startedAt: new Date().toISOString(), live: { checked: 0, readable: 0, unreachable: 0 } } }));
  const run = guard('run', async () => { await api('api/run', { method: 'POST', body: { date: state.date, limit } }); started(); });
  const retry = guard('run', async () => { await api('api/run', { method: 'POST', body: { date: state.date, only: 'failed' } }); started(); });
  const saveSchedule = guard('sched', async () => { await api('api/settings', { method: 'PUT', body: { schedule: { runTimes: times.split(','), finalTime } } }); await reload(); }, 'Schedule saved.');
  const sharePayload = () => ({ share: { ...sh, to: sh.to.split(/[,\n;]/) } });
  const saveShare = guard('share', async () => { await api('api/settings', { method: 'PUT', body: sharePayload() }); await reload(); }, 'Sharing settings saved.');
  const testShare = guard('share', async () => { await api('api/settings', { method: 'PUT', body: sharePayload() }); const r = await api('api/share/test', { method: 'POST' }); say('share', `Test message sent to ${r.to.join(', ')}.`); });
  const shareNow = guard('share', async () => { const r = await api('api/share', { method: 'POST', body: { date: state.date } }); await reload(); say('share', `Results for ${state.date} sent to ${r.shared.to.join(', ')}.`); });
  const saveRetention = guard('keep', async () => { await api('api/settings', { method: 'PUT', body: { retention: ret } }); await reload(); }, 'Limits saved. Old days are cleaned up once a day.');
  const cleanNow = guard('keep', async () => { const r = await api('api/cleanup', { method: 'POST' }); setUsage(r.usage); say('keep', r.removed ? `Removed ${r.removed} old items (${megabytes(r.bytes)}).` : 'Nothing was older than the limits.'); });
  const savePassword = guard('pw', async () => { await api('api/settings', { method: 'PUT', body: { password } }); setPassword(''); }, 'Password changed. Everyone signs in with the new one.');
  const smtp = (k, v) => setSh((s) => ({ ...s, smtp: { ...s.smtp, [k]: v } }));
  const days = (k, label) => (
    <div className="field"><label htmlFor={`keep-${k}`}>{label}</label><input type="number" id={`keep-${k}`} min="0" max="3650" value={ret[k] ?? ''} onChange={(e) => setRet({ ...ret, [k]: e.target.value })} /></div>
  );

  return (
    <div className="stack">
      {schedule.retryAfter && <Banner kind="warn" icon="wifi">The last scheduled check found no internet connection. It will be tried again after {when(schedule.retryAfter)} IST.</Banner>}

      {SERVERLESS && (
        <section className="card">
          <h2><Icon name="zap" />On demand</h2>
          <p className="muted">This online version has no schedule: a check runs when you click <b>Run check</b>. The page sends the portals to the server in small groups, shows the progress, and puts the results together here. {state.storageCloud ? 'The news, results and decisions are saved in the tracker\'s Vercel storage, so every computer that signs in sees them.' : 'The news, results and your decisions are kept in this browser on this computer only.'} <b>Download Excel</b> saves the report. There are no photos and no e-mail in this version.</p>
        </section>
      )}
      <div className="grid-2">
        <section className="card" hidden={SERVERLESS}>
          <h2><Icon name="clock" />Automatic schedule</h2>
          <dl className="kv">
            <dt>Runs today's news at</dt><dd>{schedule.runTimes.join(', ')} and a final run at {schedule.finalTime} (India time)</dd>
            <dt>Next run</dt><dd>{schedule.finalDoneToday ? 'tomorrow (today\'s final run is done)' : schedule.next}</dd>
            <dt>Last automatic run</dt><dd>{when(schedule.lastRun) || 'none yet'}</dd>
            <dt>After the final run</dt><dd>{settings.share.enabled && settings.share.ready ? `results are e-mailed to ${settings.share.to.join(', ')}` : 'sharing by e-mail is not switched on'}</dd>
          </dl>
          <div className="fields">
            <div className="field"><label htmlFor="s-times">Run times (24-hour, separated by commas)</label><input type="text" id="s-times" value={times} onChange={(e) => setTimes(e.target.value)} /></div>
            <div className="field"><label htmlFor="s-final">Final run (the final report)</label><input type="text" id="s-final" value={finalTime} onChange={(e) => setFinalTime(e.target.value)} /></div>
          </div>
          <div className="inline"><button type="button" className="btn" disabled={READ_ONLY} onClick={saveSchedule}>Save schedule</button><M k="sched" /></div>
        </section>

        <section className="card">
          <h2><Icon name="zap" />Run the check now</h2>
          <p className="muted small">Checks the news of {state.date}{state.date === (state.today || todayIST()) ? ' (today)' : ''}. New portals are discovered first; then the tracker crawls, matches, saves the results, takes photos and writes the Excel report. A portal that cannot be reached is tried again at the end.</p>
          <div className="inline">
            <label htmlFor="r-limit" className="small muted">Portals to check</label>
            <input type="number" id="r-limit" min="1" placeholder="All" value={limit} onChange={(e) => setLimit(e.target.value)} style={{ width: 110 }} />
            <button type="button" className="btn" disabled={READ_ONLY || job.running || !state.news.length} onClick={run}><Icon name="play" size={16} />{job.running ? 'Running…' : 'Run check'}</button>
            <button type="button" className="btn ghost" disabled={READ_ONLY || job.running || !retryRows} onClick={retry}><Icon name="refresh" size={16} />Retry unreachable{retryRows ? ` (${retryRows})` : ''}</button>
          </div>
          {!state.news.length && <span className="muted small">Add news for this day first.</span>}
          <M k="run" />
          {job.running
            ? <RunPanel job={job} shownDate={state.date} goDay={goDay} />
            : job.finishedAt && <div className={`msg ${job.error ? 'err' : 'good'}`} role="status">{job.error ? `Stopped with an error: ${job.error}` : `Last ${job.kind} run finished ${when(job.finishedAt)}. See Results.`}</div>}
        </section>
      </div>

      <section className="card" hidden={SERVERLESS}>
        <h2><Icon name="report" />Share results by e-mail</h2>
        <p className="muted small">The message lists where each news item was published and carries a small Excel summary. The photos are on the Results page and in the full Excel report (Download Excel). Ask IT for the department's mail server details.</p>
        <div className="inline">
          <label className="check"><input type="checkbox" id="sh-on" checked={!!sh.enabled} onChange={(e) => setSh({ ...sh, enabled: e.target.checked })} /> Send automatically</label>
          <select id="sh-when" value={sh.when} onChange={(e) => setSh({ ...sh, when: e.target.value })} aria-label="When to send"><option value="final">after the final run only</option><option value="every">after every run</option></select>
        </div>
        <div className="fields">
          <div className="field wide"><label htmlFor="sh-to">Send to (addresses separated by commas)</label><input type="text" id="sh-to" value={sh.to} onChange={(e) => setSh({ ...sh, to: e.target.value })} placeholder="officer@cg.gov.in, desk@cg.gov.in" /></div>
          <div className="field"><label htmlFor="sh-host">Mail server (SMTP host)</label><input type="text" id="sh-host" value={sh.smtp.host} onChange={(e) => smtp('host', e.target.value)} /></div>
          <div className="field"><label htmlFor="sh-port">Port</label><input type="number" id="sh-port" value={sh.smtp.port} onChange={(e) => smtp('port', e.target.value)} /></div>
          <div className="field"><label htmlFor="sh-user">Mail account</label><input type="text" id="sh-user" value={sh.smtp.user} onChange={(e) => smtp('user', e.target.value)} autoComplete="off" /></div>
          <div className="field"><label htmlFor="sh-pass">Mail password</label><input type="password" id="sh-pass" value={sh.smtp.pass} onChange={(e) => smtp('pass', e.target.value)} placeholder={sh.smtp.hasPass ? 'saved - leave blank to keep' : ''} autoComplete="new-password" /></div>
          <div className="field"><label htmlFor="sh-from">From address (optional)</label><input type="text" id="sh-from" value={sh.from} onChange={(e) => setSh({ ...sh, from: e.target.value })} /></div>
          <div className="field"><label className="check" style={{ marginTop: 24 }}><input type="checkbox" id="sh-secure" checked={!!sh.smtp.secure} onChange={(e) => smtp('secure', e.target.checked)} /> Server uses SSL (port 465)</label></div>
        </div>
        <div className="inline">
          <button type="button" className="btn" disabled={READ_ONLY} onClick={saveShare}>Save</button>
          <button type="button" className="btn ghost" disabled={READ_ONLY} onClick={testShare}>Save and send a test message</button>
          <button type="button" className="btn ghost" disabled={READ_ONLY || !state.results} onClick={shareNow}>Send the results of {state.date} now</button>
          <M k="share" />
        </div>
        {state.results && state.results.shareError && <Banner kind="err">Last attempt to share failed: {state.results.shareError}</Banner>}
      </section>

      <section className="card" hidden={SERVERLESS}>
        <h2>Storage and automatic cleanup</h2>
        <p className="muted small">Photos, reports and caches of old days are deleted automatically once a day, so the data folder does not fill up. Today is never touched. Write 0 to keep for ever.{usage ? ` The data folder holds about ${megabytes(usage.bytes)} now (photos ${megabytes(usage.parts.proof)}, reports ${megabytes(usage.parts.reports)}).` : ''}</p>
        <div className="fields">
          {days('proofDays', 'Keep photos for (days)')}
          {days('reportDays', 'Keep Excel reports for (days)')}
          {days('resultsDays', 'Keep results and news for (days)')}
        </div>
        <div className="inline">
          <button type="button" className="btn" disabled={READ_ONLY} onClick={saveRetention}>Save limits</button>
          <button type="button" className="btn ghost" disabled={READ_ONLY} onClick={cleanNow}><Icon name="trash" size={16} />Clean up now</button>
          <M k="keep" />
        </div>
      </section>

      {settings.auth && settings.auth.requirePassword && (
        <section className="card">
          <h2>Password</h2>
          <div className="inline">
            <label htmlFor="pw-new" className="small muted">New password for everyone</label>
            <input type="password" id="pw-new" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            <button type="button" className="btn ghost" disabled={READ_ONLY || password.length < 8} onClick={savePassword}>Change password</button>
            <M k="pw" />
          </div>
        </section>
      )}
    </div>
  );
}
