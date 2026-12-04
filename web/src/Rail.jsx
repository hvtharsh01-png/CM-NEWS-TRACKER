import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui.jsx';

// Slim floating icon rail (same look as the Chandrapur DMF app): the bar stays narrow, a label unrolls beside the icon on hover.

export const TrackerMark = ({ size = 34 }) => (
  <svg width={size} height={size} viewBox="0 0 44 44" role="img" aria-label="CM News Tracker">
    <circle cx="22" cy="22" r="21" fill="#144a9c" stroke="#b6d3fb" strokeWidth="2" />
    <path d="M10 17a14 14 0 0 1 24 0" fill="none" stroke="#b6d3fb" strokeWidth="2.2" strokeLinecap="round" />
    <path d="M15 20.5a8.5 8.5 0 0 1 14 0" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
    <text x="22" y="35" textAnchor="middle" fontFamily="Arial, sans-serif" fontWeight="800" fontSize="13" fill="#ffffff">CM</text>
  </svg>
);

// A label that unrolls to the right of its parent. It is drawn on <body>, so a scrolling list can never clip it.
function Tip({ label }) {
  const anchor = useRef(null);
  const [pos, setPos] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = anchor.current && anchor.current.parentElement;
    if (!el) return undefined;
    const show = () => { const r = el.getBoundingClientRect(); setPos({ x: r.right + 10, y: r.top + r.height / 2 }); requestAnimationFrame(() => setOpen(true)); };
    const hide = () => setOpen(false);
    const evs = [['mouseenter', show], ['mouseleave', hide], ['focus', show], ['blur', hide], ['click', hide]];
    evs.forEach(([e, f]) => el.addEventListener(e, f));
    return () => evs.forEach(([e, f]) => el.removeEventListener(e, f));
  }, []);
  return (
    <>
      <span ref={anchor} hidden />
      {pos && createPortal(<span aria-hidden className={`unfurl-tip${open ? ' is-open' : ''}`} style={{ left: pos.x, top: pos.y }}><span>{label}</span></span>, document.body)}
    </>
  );
}

function AccountMenu({ operator, signOut, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const down = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [onClose]);
  return (
    <div className="rail-menu" ref={ref} role="menu">
      <div className="rail-menu-head"><span className="avatar" aria-hidden="true">{operator.slice(0, 1).toUpperCase()}</span><span><small>Signed in as</small><b>{operator}</b></span></div>
      <button type="button" role="menuitem" className="danger" onClick={() => { onClose(); signOut(); }}><Icon name="logout" size={17} />Sign out</button>
    </div>
  );
}

export default function Rail({ tabs, tab, badge, operator, signOut, readOnly }) {
  const [menu, setMenu] = useState(false);
  return (
    <aside className="rail" aria-label="Main navigation">
      <a href="#results" className="rail-logo"><TrackerMark size={32} /><Tip label="CM News Tracker" /></a>
      <nav className="rail-nav" aria-label="Sections">
        {tabs.map(([k, label, icon]) => {
          const active = tab === k;
          const n = k === 'results' ? badge : 0;
          return (
            <a key={k} href={`#${k}`} className={`tile${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} aria-label={label + (n ? `, ${n} waiting for your decision` : '')}>
              <Icon name={icon} size={20} />
              {n > 0 && <span className="dot" aria-hidden="true">{n > 99 ? '99+' : n}</span>}
              <Tip label={n ? `${label} · ${n} to review` : label} />
            </a>
          );
        })}
      </nav>
      {!readOnly && (
        <div className="rail-foot">
          <button type="button" className={`tile rail-user${menu ? ' open' : ''}`} onClick={() => setMenu((o) => !o)} aria-haspopup="menu" aria-expanded={menu} aria-label={`Account: ${operator}`}>
            <Icon name="user" size={19} />
            {!menu && <Tip label={`Account · ${operator}`} />}
          </button>
          {menu && <AccountMenu operator={operator} signOut={signOut} onClose={() => setMenu(false)} />}
        </div>
      )}
    </aside>
  );
}

// Slide-out navigation for phones (the icon rail is for wider screens).
export function MobileDrawer({ open, onClose, tabs, tab, badge, operator, signOut, readOnly }) {
  useEffect(() => {
    if (!open) return undefined;
    document.body.style.overflow = 'hidden';
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => { document.body.style.overflow = ''; document.removeEventListener('keydown', esc); };
  }, [open, onClose]);
  useEffect(() => { onClose(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps -- close when a section is chosen
  if (!open) return null;
  return (
    <>
      <div className="drawer-ov" onClick={onClose} />
      <nav className="drawer" aria-label="Main navigation">
        <div className="drawer-head">
          <span className="rail-logo"><TrackerMark size={30} /></span>
          <div><b>CM News Tracker</b><small>Portal publication check</small></div>
          <button type="button" className="drawer-x" onClick={onClose} aria-label="Close menu"><Icon name="x" size={18} /></button>
        </div>
        <div className="drawer-bar" />
        <div className="drawer-items">
          {tabs.map(([k, label, icon]) => (
            <a key={k} href={`#${k}`} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined}>
              <Icon name={icon} size={19} /><span>{label}</span>
              {k === 'results' && badge > 0 && <em>{badge}</em>}
            </a>
          ))}
        </div>
        {!readOnly && (
          <div className="drawer-foot">
            <div className="who"><span className="avatar" aria-hidden="true">{operator.slice(0, 1).toUpperCase()}</span><span><small>Signed in as</small><b>{operator}</b></span></div>
            <button type="button" onClick={() => { onClose(); signOut(); }}><Icon name="logout" size={18} />Sign out</button>
          </div>
        )}
      </nav>
    </>
  );
}
