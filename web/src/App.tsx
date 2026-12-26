import { useEffect, useState } from 'react';
import { api, ApiError, Me } from './api';
import { acceptInvite, configured, isSignedIn, outsideSignIn, readInvite, signIn, signOut } from './auth';
import Home from './pages/Home';
import Documents from './pages/Documents';
import Profile from './pages/Profile';
import Admin from './pages/Admin';
import Requests from './pages/Requests';
import { applyBrand } from './brand';
import GlobalSearch from './GlobalSearch';
import Avatar from './Avatar';

type Tab = 'home' | 'documents' | 'requests' | 'profile' | 'admin';
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'home', label: 'Home', icon: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { key: 'documents', label: 'Documents', icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' },
  { key: 'requests', label: 'Requests', icon: 'M9 4h6a1 1 0 0 1 1 1v1h2a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h2V5a1 1 0 0 1 1-1zM9 12l2 2 4-4' },
  { key: 'profile', label: 'Profile', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0' },
  { key: 'admin', label: 'Admin', icon: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4' },
];

export default function App() {
  const [state, setState] = useState<'loading' | 'signed-out' | 'ready' | 'error' | 'setup'>(configured ? 'loading' : 'setup');
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const startCategory = new URLSearchParams(location.search).get('category') ?? '';
  // Coming back from Google after connecting an account for the import.
  const [importResult] = useState(() => new URLSearchParams(location.search).get('import') ?? '');
  useEffect(() => { if (importResult) history.replaceState(null, '', '/'); }, []);
  const [startRequest, setStartRequest] = useState(() => new URLSearchParams(location.search).get('request') ?? '');   // from a notification
  const [tab, setTab] = useState<Tab>(startRequest ? 'requests' : startCategory || importResult ? 'documents' : 'home');
  const [start, setStart] = useState('');   // a Home shortcut asking a page to open on a particular job
  const go = (target: string) => { const [page, job] = target.split(':'); if (!['requests', 'documents', 'profile'].includes(page)) return; setStart(job ?? ''); setTab(page as Tab); window.scrollTo(0, 0); };
  const [photoVersion, setPhotoVersion] = useState(0);
  const openProfile = () => { setStart(''); setStartRequest(''); setTab('profile'); window.scrollTo(0, 0); };
  const invite = new URLSearchParams(location.hash.slice(1)).get('invite');   // after the #, so the secret never reaches a server log

  useEffect(() => {
    if (!configured) return;
    (async () => {
      try {
        if (!(await isSignedIn())) return setState('signed-out');
        const m = await api.me();
        applyBrand(m.org);   // branding comes from settings
        setMe(m); setState('ready');
      } catch (e) { setError(e instanceof ApiError ? e.message : 'The portal could not start. Check your connection and try again.'); setState('error'); }
    })();
  }, []);

  if (invite) return <Splash><AcceptInvite token={invite} /></Splash>;
  if (state === 'setup') return <Splash><p>The portal has not been connected to Microsoft sign-in yet. Set the two values in <code>web/.env.example</code> and rebuild.</p></Splash>;
  if (state === 'loading') return <Splash><p>Opening the portal…</p></Splash>;
  if (state === 'signed-out') return <Splash><p>Sign in with your Greater Peace CDC work account.</p><button className="btn light" onClick={() => signIn()}>Sign in with Microsoft</button><OutsideSignIn /></Splash>;
  if (state === 'error' || !me) return <Splash><p role="alert">{error}</p><button className="btn light" onClick={() => location.reload()}>Try again</button><button className="link light" onClick={() => signOut()}>Sign out</button></Splash>;

  const isAdmin = me.user.kind === 'staff' && me.user.role === 'admin';
  const canRequest = me.user.kind === 'staff' || me.user.permissions.includes('board_approver');   // a Board Approver is an outside account   // the API checks this again on every admin request
  return (
    <div className="app">
      <header className="bar">
        <img src="/favicon.svg" alt="" width={36} height={36} />
        <div className="t"><b>{me.org.short_name}</b><span>{me.user.kind === 'outside' ? 'Portal' : 'Staff portal'}</span></div>
        <button type="button" className={`me-btn ${tab === 'profile' ? 'on' : ''}`} aria-label="My profile" aria-current={tab === 'profile' ? 'page' : undefined} onClick={openProfile}><Avatar id={me.user.id} name={me.user.display_name} size={32} version={photoVersion} /></button>
      </header>
      <main>
        <GlobalSearch me={me} onRequest={id => { setStartRequest(id); setStart(''); setTab('requests'); window.scrollTo(0, 0); }} onPeople={() => { setStart(''); setTab('admin'); window.scrollTo(0, 0); }} />
        <div className="page">
        {tab === 'home' && <Home me={me} go={go} />}
        {tab === 'documents' && <Documents startCategory={startCategory} importResult={importResult} startUpload={start === 'upload'} canDelete={isAdmin} />}
        {tab === 'requests' && canRequest && <Requests key={startRequest} me={me} startId={startRequest} startNew={start === 'new'} />}
        {tab === 'profile' && <Profile me={me} onChange={() => api.me().then(setMe).catch(() => undefined)} photoVersion={photoVersion} onPhoto={() => setPhotoVersion(v => v + 1)} />}
        {tab === 'admin' && isAdmin && <Admin me={me} onOrgChange={org => setMe(m => m && { ...m, org: { ...m.org, ...org } })} />}
      </div></main>
      <nav className="tabs" aria-label="Sections"><div>
        {TABS.filter(t => t.key !== 'profile' && (t.key !== 'admin' || isAdmin) && (t.key !== 'requests' || canRequest)).map(t => (
          <button key={t.key} type="button" className={tab === t.key ? 'on' : ''} aria-current={tab === t.key ? 'page' : undefined} onClick={() => { setStart(''); setStartRequest(''); setTab(t.key); window.scrollTo(0, 0); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>{t.label}
          </button>
        ))}
      </div>
        {/* Shown on a wide screen only, at the foot of the side menu. */}
        <button type="button" className={`who ${tab === 'profile' ? 'on' : ''}`} aria-current={tab === 'profile' ? 'page' : undefined} title="My profile" onClick={openProfile}>
          <Avatar id={me.user.id} name={me.user.display_name} size={36} version={photoVersion} />
          <span className="who-t"><b>{me.user.display_name}</b><span>{me.user.email}</span></span>
        </button>
      </nav>
    </div>
  );
}

function Splash({ children }: { children: React.ReactNode }) {
  return <div className="splash"><img src="/logo-white.svg" alt="Greater Peace Community Development Corporation" />{children}</div>;
}

/** Board members and outside partners: email and password, checked by the portal. */
function OutsideSignIn() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  if (!open) return <button className="link light" onClick={() => setOpen(true)}>Board member or outside partner? Sign in with email</button>;
  return (
    <form className="door" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setError('');
      try { await outsideSignIn(email, password); location.assign('/'); }
      catch (err) { setError(err instanceof Error ? err.message : 'Sign-in did not work. Try again.'); setBusy(false); }
    }}>
      <label htmlFor="o-email">Email</label>
      <input id="o-email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required />
      <label htmlFor="o-pass">Password</label>
      <input id="o-pass" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn light" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p className="small">Forgot your password? Ask the person who invited you for a new invite link.</p>
    </form>
  );
}

/** The page an invite link opens: the person sets their own name and password. */
function AcceptInvite({ token }: { token: string }) {
  const [inv, setInv] = useState<{ email: string; display_name: string | null; returning: boolean } | null>(null);
  const [name, setName] = useState(''); const [password, setPassword] = useState(''); const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [dead, setDead] = useState('');
  useEffect(() => { readInvite(token).then(i => { setInv(i); setName(i.display_name ?? ''); }).catch(e => setDead(e instanceof Error ? e.message : 'This invite could not be opened.')); }, [token]);
  if (dead) return <><p role="alert">{dead}</p><button className="btn light" onClick={() => location.assign('/')}>Go to sign-in</button></>;
  if (!inv) return <p>Checking your invite…</p>;
  return (
    <form className="door" onSubmit={async e => {
      e.preventDefault(); setError('');
      if (password !== again) { setError('The two passwords do not match.'); return; }
      setBusy(true);
      try { await acceptInvite(token, name, password); await outsideSignIn(inv.email, password); location.assign('/'); }
      catch (err) { setError(err instanceof Error ? err.message : 'That did not work. Try again.'); setBusy(false); }
    }}>
      <p>{inv.returning ? 'Set a new password for' : 'You have been invited to the Greater Peace CDC portal as'} <b>{inv.email}</b>.</p>
      <label htmlFor="i-name">Your name</label>
      <input id="i-name" autoComplete="name" value={name} onChange={e => setName(e.target.value)} required />
      <label htmlFor="i-pass">Choose a password (at least 12 characters)</label>
      <input id="i-pass" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required minLength={12} />
      <label htmlFor="i-again">Type it again</label>
      <input id="i-again" type="password" autoComplete="new-password" value={again} onChange={e => setAgain(e.target.value)} required />
      {error && <p className="err" role="alert">{error}</p>}
      <button className="btn light" disabled={busy}>{busy ? 'Setting up…' : inv.returning ? 'Save new password' : 'Create my account'}</button>
      {!inv.returning && <p className="small">Your account starts with no access. The person who invited you will switch on what you need.</p>}
    </form>
  );
}
