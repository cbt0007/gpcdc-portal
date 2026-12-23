import { useEffect, useState } from 'react';
import { api, ApiError, Me } from './api';
import { configured, isSignedIn, signIn, signOut } from './auth';
import Home from './pages/Home';
import Documents from './pages/Documents';
import Profile from './pages/Profile';
import Admin from './pages/Admin';

type Tab = 'home' | 'documents' | 'profile' | 'admin';
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'home', label: 'Home', icon: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { key: 'documents', label: 'Documents', icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' },
  { key: 'profile', label: 'Profile', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0' },
  { key: 'admin', label: 'Admin', icon: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4' },
];

export default function App() {
  const [state, setState] = useState<'loading' | 'signed-out' | 'ready' | 'error' | 'setup'>(configured ? 'loading' : 'setup');
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('home');

  useEffect(() => {
    if (!configured) return;
    (async () => {
      try {
        if (!(await isSignedIn())) return setState('signed-out');
        const m = await api.me();
        document.documentElement.style.setProperty('--plum', m.org.color_primary);   // branding comes from settings
        setMe(m); setState('ready');
      } catch (e) { setError(e instanceof ApiError ? e.message : 'The portal could not start. Check your connection and try again.'); setState('error'); }
    })();
  }, []);

  if (state === 'setup') return <Splash><p>The portal has not been connected to Microsoft sign-in yet. Set the two values in <code>web/.env.example</code> and rebuild.</p></Splash>;
  if (state === 'loading') return <Splash><p>Opening the portal…</p></Splash>;
  if (state === 'signed-out') return <Splash><p>Sign in with your Greater Peace CDC work account.</p><button className="btn light" onClick={() => signIn()}>Sign in with Microsoft</button></Splash>;
  if (state === 'error' || !me) return <Splash><p role="alert">{error}</p><button className="btn light" onClick={() => location.reload()}>Try again</button><button className="link light" onClick={() => signOut()}>Sign out</button></Splash>;

  const isAdmin = me.user.kind === 'staff' && me.user.role === 'admin';   // the API checks this again on every admin request
  return (
    <div className="app">
      <header className="bar">
        <img src="/favicon.svg" alt="" width={36} height={36} />
        <div className="t"><b>{me.org.short_name}</b><span>Staff portal</span></div>
      </header>
      <main>
        {tab === 'home' && <Home me={me} />}
        {tab === 'documents' && <Documents />}
        {tab === 'profile' && <Profile me={me} />}
        {tab === 'admin' && isAdmin && <Admin me={me} />}
      </main>
      <nav className="tabs" aria-label="Sections"><div>
        {TABS.filter(t => t.key !== 'admin' || isAdmin).map(t => (
          <button key={t.key} type="button" className={tab === t.key ? 'on' : ''} aria-current={tab === t.key ? 'page' : undefined} onClick={() => { setTab(t.key); window.scrollTo(0, 0); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>{t.label}
          </button>
        ))}
      </div></nav>
    </div>
  );
}

function Splash({ children }: { children: React.ReactNode }) {
  return <div className="splash"><img src="/logo-white.svg" alt="Greater Peace Community Development Corporation" />{children}</div>;
}
