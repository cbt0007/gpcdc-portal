import { useEffect, useState } from 'react';
import { AdminUser, api, Me } from '../api';
import PersonEditor from './PersonEditor';
import Avatar, { forgetPhoto } from '../Avatar';
import { authHeaders } from '../auth';
import { PushState, pushState, turnPushOff, turnPushOn } from '../push';
import { signOut } from '../auth';

const ROLE: Record<string, string> = { viewer: 'Viewer', submitter: 'Submitter', manager: 'Manager', director: 'Director', admin: 'Admin' };

export default function Profile({ me, onChange, photoVersion = 0, onPhoto }: { me: Me; onChange?: () => void; photoVersion?: number; onPhoto?: () => void }) {
  const u = me.user;
  const [photoNote, setPhotoNote] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  async function newPhoto(file: File | undefined) {
    if (!file) return;
    setPhotoBusy(true); setPhotoNote('');
    try {
      // Shrink to a square of 648 at most, which is what Microsoft keeps, so a phone photo is never too large.
      const img = await createImageBitmap(file);
      const side = Math.min(img.width, img.height), out = Math.min(648, side);
      const c = document.createElement('canvas'); c.width = c.height = out;
      c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, out, out);
      const blob: Blob = await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('no picture')), 'image/jpeg', 0.9));
      const r = await fetch(`/api/people/${u.id}/photo`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', ...(await authHeaders()) }, body: blob });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'The photo did not save. Try again.');
      forgetPhoto(u.id); onPhoto?.(); setPhotoNote('Photo saved. Outlook and Teams can take a day to show it.');
    } catch (e) { setPhotoNote(e instanceof Error && e.message !== 'no picture' ? e.message : 'That picture could not be read. Use a JPG or PNG.'); }
    setPhotoBusy(false);
  }
  const isAdmin = u.kind === 'staff' && u.role === 'admin';
  const [people, setPeople] = useState<AdminUser[] | null>(null);
  const [editing, setEditing] = useState(false);
  const loadPeople = () => api.admin.users().then(r => setPeople(r.users)).catch(() => undefined);
  useEffect(() => { if (isAdmin) loadPeople(); }, []);
  const mine = people?.find(p => p.id === u.id);
  return (
    <>
      <h1>My profile</h1>
      <div className="card me-card">
        <Avatar id={u.id} name={u.display_name} size={84} version={photoVersion} />
        <div className="me-t">
          <b>{u.display_name}</b>
          <span>{[u.kind === 'staff' ? u.title : null, u.email].filter(Boolean).join(' · ')}</span>
          {u.kind === 'staff' && <label className={`btn sm alt ${photoBusy ? 'busy' : ''}`}>{photoBusy ? 'Saving…' : 'Change photo'}
            <input type="file" accept="image/jpeg,image/png" className="sr" disabled={photoBusy} onChange={e => { newPhoto(e.target.files?.[0]); e.target.value = ''; }} /></label>}
          {photoNote && <span className="note" role="status">{photoNote}</span>}
        </div>
      </div>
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
