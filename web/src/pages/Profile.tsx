import { useEffect, useState } from 'react';
import { AdminUser, api, Me } from '../api';
import PersonEditor from './PersonEditor';
import { PushState, pushState, turnPushOff, turnPushOn } from '../push';
import { signOut } from '../auth';

const ROLE: Record<string, string> = { viewer: 'Viewer', submitter: 'Submitter', manager: 'Manager', director: 'Director', admin: 'Admin' };

export default function Profile({ me, onChange }: { me: Me; onChange?: () => void }) {
  const u = me.user;
  const isAdmin = u.kind === 'staff' && u.role === 'admin';
  const [people, setPeople] = useState<AdminUser[] | null>(null);
  const [editing, setEditing] = useState(false);
  const loadPeople = () => api.admin.users().then(r => setPeople(r.users)).catch(() => undefined);
  useEffect(() => { if (isAdmin) loadPeople(); }, []);
  const mine = people?.find(p => p.id === u.id);
  return (
    <>
      <h1>My profile</h1>
      {u.kind === 'outside' ? <div className="card">
        <h2 className="first">Your account</h2>
        <dl className="kv"><dt>Name</dt><dd>{u.display_name}</dd><dt>Email</dt><dd>{u.email}</dd><dt>Access</dt><dd>{u.permissions.length ? u.permissions.map(p => p.replace(/_/g, ' ')).join(', ') : 'Nothing switched on yet'}</dd></dl>
        <p className="note">This is an outside account. {u.permissions.length ? 'To change your password, ask the person who invited you for a new invite link.' : 'The person who invited you still needs to switch on what you should see.'}</p>
      </div> : <><div className="card">
        <h2 className="first">From your employee record</h2>
        <dl className="kv">
          <dt>Name</dt><dd>{u.display_name}</dd>
          <dt>Email</dt><dd>{u.email}</dd>
          <dt>Title</dt><dd>{u.title ?? 'Not set'}</dd>
          <dt>Department</dt><dd>{u.department ?? 'Not set'}</dd>
          <dt>Location</dt><dd>{u.location ?? 'Not set'}</dd>
          <dt>Reports to</dt><dd>{u.manager_name ?? 'Not set'}</dd>
        </dl>
        {isAdmin ? <>
          {!editing && <div className="chips"><button className="btn sm alt" disabled={!mine} onClick={() => setEditing(true)}>Edit my profile</button></div>}
          {editing && mine && <PersonEditor person={mine} people={people!} onSaved={() => { loadPeople(); onChange?.(); }} />}
          <p className="note">As an Admin you can edit your own profile here, and anyone else's under Admin, People.</p>
        </> : <p className="note">These are kept the same in BambooHR, Microsoft and the portal. To change one, send a profile change request under Requests.</p>}
      </div>
      <div className="card">
        <h2 className="first">In the portal</h2>
        <dl className="kv">
          <dt>Role</dt><dd>{ROLE[u.role]}</dd>
          <dt>Extra access</dt><dd>{u.permissions.length ? u.permissions.map(p => p.replace(/_/g, ' ')).join(', ') : 'None'}</dd>
        </dl>
      </div></>}
      <DeviceNotifications />
      <button className="btn alt" onClick={() => signOut()}>Sign out</button>
    </>
  );
}

function DeviceNotifications() {
  const [state, setState] = useState<PushState | 'loading'>('loading');
  const [key, setKey] = useState<string | null>(null);
  const [available, setAvailable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    pushState().then(setState).catch(() => setState('unsupported'));
    api.notifications().then(r => { setKey(r.public_key); setAvailable(r.push_available); }).catch(() => setAvailable(false));
  }, []);
  const run = async (work: () => Promise<void>) => { setBusy(true); setNote(''); try { await work(); } catch { setNote('That did not work. Check your connection and try again.'); } setBusy(false); };

  return (
    <div className="card">
      <h2 className="first">Notifications on this device</h2>
      {state === 'loading' && <p className="note">Checking…</p>}
      {!available && state !== 'loading' && <p className="note">Notifications to phones have not been switched on for the portal yet. You will still see new items on the Home page.</p>}
      {available && state === 'on' && <>
        <p><span className="pill ok">On</span></p>
        <p className="note">This device buzzes when something needs you, such as an approval or a new announcement.</p>
        <div className="chips">
          <button className="btn sm alt" disabled={busy} onClick={() => run(async () => { const r = await api.pushTest(); setNote(r.devices ? 'Test sent. It should arrive in a few seconds.' : 'The test could not be delivered to this device. Turn notifications off and on again.'); })}>Send a test</button>
          <button className="btn sm alt" disabled={busy} onClick={() => run(async () => setState(await turnPushOff()))}>Turn off</button>
        </div>
      </>}
      {available && state === 'off' && <>
        <p className="note">Turn this on to get a notification on this device when something needs you. You can turn it off again here at any time.</p>
        <button className="btn" disabled={busy || !key} onClick={() => run(async () => { const s = await turnPushOn(key!); setState(s); if (s === 'off') setNote('Notifications were not allowed. Tap Turn on again and choose Allow.'); })}>{busy ? 'Turning on…' : 'Turn on notifications'}</button>
      </>}
      {available && state === 'blocked' && <p className="note">Notifications are blocked for the portal on this device. To allow them, open your browser or phone settings, find this site under Notifications, and set it to Allow. Then come back here.</p>}
      {available && state === 'needs-install' && <p className="note">On an iPhone or iPad, add the portal to your Home Screen first: tap the Share button, then Add to Home Screen. Open the portal from the new icon and come back to this page to turn notifications on.</p>}
      {available && state === 'unsupported' && <p className="note">This browser cannot show notifications from the portal. You will still see new items on the Home page.</p>}
      {note && <p className="note" role="status">{note}</p>}
    </div>
  );
}
