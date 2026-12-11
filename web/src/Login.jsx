import React, { useState } from 'react';
import { api, SERVERLESS } from './api.js';
import { Icon, Spinner } from './ui.jsx';

// The default sign-in: type a name (optional) and press "Sign in". No password unless the server is set to ask for one.
export default function Login({ auth, onDone }) {
  const [name, setName] = useState(() => { try { return localStorage.getItem('cmt-name') || ''; } catch { return ''; } });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(auth && auth.unreachable ? 'The tracker server did not answer. Check that it is running, then reload this page.' : '');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const r = await api('api/login', { method: 'POST', body: { name, password } });
      try { localStorage.setItem('cmt-name', name.trim()); } catch { /* private window */ }
      onDone(r);
    } catch (ex) { setErr(ex.message); setBusy(false); }
  };

  return (
    <div className="login">
      <section className="login-art" aria-label="About the tracker">
        <div className="inline" style={{ gap: 14 }}>
          <div className="mark" aria-hidden="true">CM</div>
          <b style={{ fontSize: 18 }}>CM News Tracker</b>
        </div>
        <div style={{ display: 'grid', gap: 18 }}>
          <h1>See where the CM&rsquo;s news was published.</h1>
          <p className="lead">The tracker reads the empanelled news portals through the day and reports which ones carried each item, which did not, and which need a person to decide.</p>
        </div>
        <ul className="points">
          <li><span className="ic"><Icon name="radar" /></span><span><b>Reads every portal</b>Hundreds of news sites, checked by the facts of each release, in Hindi and English.</span></li>
          <li><span className="ic"><Icon name="clock" /></span><span><b>{SERVERLESS ? 'Runs when you click' : 'Runs through the day'}</b>{SERVERLESS ? 'Click Run check, keep the tab open, and the report appears here, ready to download as Excel.' : 'Several checks, then the final report after 5:30 pm.'}</span></li>
          <li><span className="ic"><Icon name="check" /></span><span><b>People decide the doubtful ones</b>Approve or reject, with the article and a photo in front of you.</span></li>
        </ul>
      </section>

      <section className="login-form">
        <form className="login-card" onSubmit={submit}>
          <div style={{ display: 'grid', gap: 6 }}>
            <h2>Welcome</h2>
            <p className="muted">{auth && auth.requirePassword ? 'Type your name and the tracker password to continue.' : 'Press Sign in to continue. Your name is recorded with the decisions you make.'}</p>
          </div>
          <div className="field">
            <label htmlFor="login-name">Your name</label>
            <input type="text" id="login-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional, for example Asha Verma" autoComplete="name" autoFocus maxLength={60} />
          </div>
          {auth && auth.requirePassword && (
            <div className="field">
              <label htmlFor="login-password">Password</label>
              <input type="password" id="login-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </div>
          )}
          {err && <div className="banner err" role="alert"><Icon name="alert" />{err}</div>}
          <button type="submit" className="btn big" disabled={busy}>{busy ? <><Spinner /> Signing in</> : <>Sign in</>}</button>
          <p className="faint small" style={{ textAlign: 'center' }}>{auth && auth.requirePassword ? 'Ask your administrator if you do not have the password.' : 'No password is needed on this server. Keep it inside the office network.'}</p>
        </form>
      </section>
    </div>
  );
}
