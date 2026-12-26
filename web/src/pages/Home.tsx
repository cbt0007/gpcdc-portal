import { useEffect, useState } from 'react';
import { Announcement, api, ApiError, Me, Notice, Shortcut } from '../api';

const AUDIENCE: Record<string, string> = { everyone: 'Everyone', staff: 'Staff only', role_and_above: 'By role', permission: 'Group', program: 'Program' };
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const ICONS: Record<string, string> = {
  'requests:new': 'M12 5v14M5 12h14',
  requests: 'M4 13l3-8h10l3 8v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 13h5l1 2h4l1-2h5',
  'documents:upload': 'M12 16V5M7 10l5-5 5 5M5 19h14',
  documents: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  link: 'M14 5h5v5M19 5l-8 8M11 7H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-5',
};
const ABOUT: Record<string, string> = { 'requests:new': 'Expense, payment, timesheet and more', requests: 'Approve or follow up', 'documents:upload': 'Add files and tag them', documents: 'Search by name, tag or category', profile: 'Your details and notifications' };
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const Icon = ({ target }: { target: string }) => <span className="ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[target] ?? ICONS.link} /></svg></span>;

export default function Home({ me, go }: { me: Me; go: (target: string) => void }) {
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
  const [waiting, setWaiting] = useState(0);
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [canPost, setCanPost] = useState(false);
  const [error, setError] = useState('');
  const [posting, setPosting] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const loadNotices = () => api.notifications().then(r => setNotices(r.notifications.filter(n => !n.read_at))).catch(() => undefined);

  const load = () => api.announcements().then(r => { setItems(r.announcements); setCanPost(r.can_post); setError(''); })
    .catch(e => setError(e instanceof ApiError ? e.message : 'Announcements could not be loaded.'));
  useEffect(() => { load(); loadNotices(); api.shortcuts().then(r => setShortcuts(r.shortcuts)).catch(() => undefined); api.requests('waiting').then(r => setWaiting(r.waiting_on_me)).catch(() => undefined); }, []);

  const ack = async (id: string) => {
    try { await api.acknowledge(id); setItems(list => list!.map(a => a.id === id ? { ...a, acknowledged: true } : a)); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'That did not save. Try again.'); }
  };

  return (
    <>
      <section className="hero">
        <img src="/logo-white.svg" alt="" aria-hidden="true" />
        <p className="hero-date">{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <h1>{greeting()}, {me.user.display_name.split(' ')[0]}</h1>
        <p className="hero-sub">{[me.user.title, me.user.location].filter(Boolean).join(' · ') || me.user.email}</p>
      </section>
      {shortcuts.length > 0 && <nav className="shortcuts" aria-label="Shortcuts">
        {shortcuts.map(s => {
          const inner = <>
            <Icon target={s.kind === 'link' ? 'link' : s.target} />
            <span className="tx"><b>{s.label}</b><small>{s.kind === 'link' ? host(s.target) : ABOUT[s.target] ?? ''}</small></span>
            {s.target === 'requests' && waiting > 0 && <span className="count" aria-label={`${waiting} waiting`}>{waiting}</span>}
            <svg className="go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
          </>;
          return s.kind === 'link'
            ? <a key={s.id} className="tile" href={s.target} target="_blank" rel="noopener noreferrer">{inner}</a>
            : <button key={s.id} type="button" className="tile" onClick={() => go(s.target)}>{inner}</button>;
        })}
      </nav>}
      <div className={`cols ${notices.length ? 'two' : ''}`}>
        <section className="h-main">
      <h2>Announcements</h2>
      {error && <p className="err" role="alert">{error}</p>}
      {items === null && !error && <p className="note">Loading…</p>}
      {items?.length === 0 && <div className="card note">No announcements right now.</div>}
      <div className="list">
        {items?.map(a => (
          <article key={a.id} className="card ann">
            <b>{a.pinned ? 'Pinned · ' : ''}{a.title}</b>
            <div className="body">{a.body}</div>
            <div className="meta">
              <span className="pill">{AUDIENCE[a.audience] ?? a.audience}</span>
              <span>{[a.posted_by_name, day(a.posted_at)].filter(Boolean).join(' · ')}</span>
              {a.requires_ack && (a.acknowledged ? <span className="pill ok">Acknowledged</span> : <button className="btn sm alt" onClick={() => ack(a.id)}>Acknowledge</button>)}
            </div>
          </article>
        ))}
      </div>
      {canPost && !posting && <button className="btn alt" onClick={() => setPosting(true)}>Post an announcement</button>}
      {canPost && posting && <PostForm onDone={() => { setPosting(false); load(); }} onCancel={() => setPosting(false)} />}
        </section>
        {notices.length > 0 && <section className="h-side">
        <h2>New for you</h2>
        <div className="list">
          {notices.map(n => (
            <div key={n.id} className="row">
              <div className="m"><b>{n.title}</b>{n.body && <small>{n.body}</small>}<small>{day(n.created_at)}</small></div>
              {n.link && n.link !== '/' && <a className="btn sm alt" href={n.link} onClick={() => { api.markRead(n.id).catch(() => undefined); }}>Open</a>}
            </div>
          ))}
        </div>
        <div className="chips"><button className="btn sm alt" onClick={() => api.markRead().then(() => setNotices([])).catch(() => undefined)}>Mark all as read</button></div>
      </section>}
      </div>
    </>
  );
}

function PostForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(''); const [body, setBody] = useState('');
  const [audience, setAudience] = useState('staff');           // default: Staff only
  const [role, setRole] = useState('manager'); const [permission, setPermission] = useState('board_member');
  const [pinned, setPinned] = useState(false); const [ack, setAck] = useState(false);
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      await api.postAnnouncement({ title, body, audience, pinned, requires_ack: ack,
        audience_role: audience === 'role_and_above' ? role : undefined, audience_permission: audience === 'permission' ? permission : undefined });
      onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'That did not post. Try again.'); setBusy(false); }
  };

  return (
    <form className="card form" onSubmit={submit}>
      <label htmlFor="a-title">Title</label><input id="a-title" value={title} onChange={e => setTitle(e.target.value)} required />
      <label htmlFor="a-body">Text</label><textarea id="a-body" rows={4} value={body} onChange={e => setBody(e.target.value)} required />
      <label htmlFor="a-aud">Who is it for</label>
      <select id="a-aud" value={audience} onChange={e => setAudience(e.target.value)}>
        <option value="staff">Staff only</option><option value="everyone">Everyone, including outside accounts</option>
        <option value="role_and_above">A role and above</option><option value="permission">A permission group</option>
      </select>
      {audience === 'role_and_above' && <><label htmlFor="a-role">Role and above</label><select id="a-role" value={role} onChange={e => setRole(e.target.value)}><option value="submitter">Submitters and above</option><option value="manager">Managers and above</option><option value="director">Directors and above</option><option value="admin">Admins</option></select></>}
      {audience === 'permission' && <><label htmlFor="a-perm">Group</label><select id="a-perm" value={permission} onChange={e => setPermission(e.target.value)}><option value="board_member">Board members</option><option value="accounting_firm">Accounting firm</option><option value="view_payroll_summary">People with View payroll summary</option></select></>}
      <label className="check"><input type="checkbox" checked={pinned} onChange={e => setPinned(e.target.checked)} /> Pin to the top</label>
      <label className="check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /> Ask readers to acknowledge</label>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="btns"><button className="btn" disabled={busy}>{busy ? 'Posting…' : 'Post'}</button><button type="button" className="btn alt" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}
