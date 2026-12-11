import React, { useEffect, useRef, useState } from 'react';
import { when, duration } from './api.js';
import { Banner, Spinner } from './ui.jsx';

const STEPS = [['preparing', 'Check internet'], ['discovering', 'Find feeds'], ['crawling', 'Read portals'], ['retrying', 'Retry unreachable'], ['photos', 'Photos'], ['report', 'Report']];

// Live view of a run in progress: phase, progress, time left, and how many portals are readable or unreachable.
export default function RunPanel({ job, shownDate, goDay }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const phaseStart = useRef({ phase: '', at: Date.now() });
  if (phaseStart.current.phase !== job.phase) phaseStart.current = { phase: job.phase, at: Date.now() };

  const waiting = job.phase === 'waiting';
  const idx = Math.max(0, STEPS.findIndex(([k]) => k === (waiting ? 'preparing' : job.phase)));
  const elapsed = (Date.now() - new Date(job.startedAt).getTime()) / 1000;
  const inPhase = (Date.now() - (job.phaseAt || phaseStart.current.at)) / 1000; // the server says when this step began, so a reloaded page still estimates correctly
  const pct = job.total ? Math.min(100, (100 * job.done) / job.total) : 0;
  const eta = job.total && job.done >= 5 && job.done < job.total ? (inPhase / job.done) * (job.total - job.done) : null;
  const live = job.live || {};

  return (
    <section className="card run" aria-live="polite" aria-label="Check in progress">
      <div className="card-head">
        <h2><Spinner /> Check in progress</h2>
        <span className="spacer" />
        <span className="muted small">{job.date ? `news of ${job.date} · ` : ''}started {when(job.startedAt)} IST · {duration(elapsed)} so far</span>
      </div>
      {job.date && shownDate && job.date !== shownDate && goDay && <Banner kind="info"><span>This check is for <b>{job.date}</b>, but the page is showing {shownDate}.</span><span className="spacer" /><button type="button" className="btn small" onClick={() => goDay(job.date)}>Show {job.date}</button></Banner>}
      {waiting && <Banner kind="warn" icon="wifi">There is no internet connection from this server. The tracker keeps waiting and tries again every 30 seconds. Nothing is marked as failed.</Banner>}
      <ol className="steps">
        {STEPS.map(([k, label], i) => (
          <li key={k} className={i < idx ? 'done' : i === idx ? 'on' : ''}><span className="dot">{i < idx ? '✓' : i + 1}</span>{label}</li>
        ))}
      </ol>
      <div className={`progress${job.total ? '' : ' indeterminate'}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>
      <div className="inline small">
        <b>{job.line || 'Working'}</b>
        {job.total > 0 && <span className="muted">{job.done} of {job.total}{eta != null ? ` · about ${duration(eta)} left` : ''}</span>}
      </div>
      {live.checked > 0 && (
        <div className="live">
          <span>Portals checked <b>{live.checked}</b></span>
          <span>Readable <b>{live.readable}</b></span>
          <span>Unreachable <b>{live.unreachable}</b></span>
          {job.serverless && <p className="small muted">Keep this tab open until the check finishes: this page sends the portals to the server a few at a time, and saves the results when the last ones are in.</p>}
      {job.phase === 'photos' && <span>Results are already on this page</span>}
        </div>
      )}
      {job.phase === 'photos' && <p className="small muted">The results below are final. The photos are still being added and appear as they finish.</p>}
    </section>
  );
}
