import React from 'react';
import { STATUS, KINDS, SERVERLESS, downloadReport } from './api.js';

const PATHS = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.6" /><rect x="14" y="3" width="7" height="7" rx="1.6" /><rect x="3" y="14" width="7" height="7" rx="1.6" /><rect x="14" y="14" width="7" height="7" rx="1.6" /></>,
  news: <><path d="M4 5h13a2 2 0 0 1 2 2v12H6a2 2 0 0 1-2-2z" /><path d="M19 9h2v8a2 2 0 0 1-2 2M8 9h7M8 13h7M8 17h4" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  play: <path d="M8 5l11 7-11 7z" />,
  refresh: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />,
  check: <path d="M5 12l5 5 9-10" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></>,
  logout: <path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M16 8l4 4-4 4M20 12H9" />,
  alert: <><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17h.01" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  wifi: <><path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01" /></>,
  link: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  radar: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><path d="M12 12l6-6" /></>,
  zap: <path d="M13 3L5 14h6l-1 7 8-11h-6z" />,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" /><path d="M12 8v4l3 2" /></>,
  report: <><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5M9 13h7M9 17h5" /></>,
};
export const Icon = ({ name, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{PATHS[name]}</svg>
);

export const Pill = ({ status }) => {
  const m = STATUS[status] || STATUS.not_checked;
  return <span className={`pill ${m.k}`}><i aria-hidden="true" />{m.label}</span>;
};

export const KindTag = ({ kind }) => {
  const k = KINDS[kind];
  if (!k) return null;
  return <span className={`tag ${k.retry ? 'bad' : ''}`} title={k.hint}>{k.label}</span>;
};

export const Banner = ({ kind = 'info', icon, children }) => (
  <div className={`banner ${kind}`} role={kind === 'err' ? 'alert' : 'status'}><Icon name={icon || (kind === 'good' ? 'check' : kind === 'info' ? 'info' : 'alert')} />{children}</div>
);

// Donut of status shares. segments: [{ k: 'ok'|'warn'|'bad'|'idle', v: number }]
export function Donut({ segments, total, center, label, small }) {
  const R = 56; const C = 2 * Math.PI * R;
  let off = 0;
  return (
    <div className={`donut${small ? ' sm' : ''}`} role="img" aria-label={`${label}: ${center}`}>
      <svg viewBox="0 0 150 150"><circle className="track" cx="75" cy="75" r={R} />
        {total > 0 && segments.filter((s) => s.v > 0).map((s) => {
          const len = (s.v / total) * C; const el = <circle key={s.k} className={`seg ${s.k}`} cx="75" cy="75" r={R} strokeDasharray={`${Math.max(0, len - 1.5)} ${C - Math.max(0, len - 1.5)}`} strokeDashoffset={-off} />;
          off += len; return el;
        })}
      </svg>
      <div className="mid"><b>{center}</b><span>{label}</span></div>
    </div>
  );
}

// The Excel report. On the server it is a link; on Vercel the function makes it from the results this browser holds, so it is a button.
export function ReportLink({ date, small, className, children }) {
  if (!SERVERLESS) return <a className={className} href={`report/${date}${small ? '?photos=0' : ''}`}>{children}</a>;
  return <button type="button" className={className} onClick={() => downloadReport(date).catch((e) => window.alert(e.message))}>{children}</button>;
}

export const Spinner = () => <span className="spinner" role="progressbar" aria-label="Working" />;
