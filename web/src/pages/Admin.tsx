import { useEffect, useState } from 'react';
import { Activity, AdminCategory, AdminList, AdminProcess, AdminUser, api, ApiError, FormField, Me, OrgSettings, Permission, Role, Shortcut, StepDef } from '../api';
import PersonEditor from './PersonEditor';
import { Field, GroupHead, useFinder } from '../finder';
import { Fragment } from 'react';
import { applyBrand } from '../brand';

const ROLES: Role[] = ['viewer', 'submitter', 'manager', 'director', 'admin'];
const ROLE: Record<Role, string> = { viewer: 'Viewer', submitter: 'Submitter', manager: 'Manager', director: 'Director', admin: 'Admin' };
const SECTIONS = ['People', 'Org chart', 'Home buttons', 'Permissions', 'Categories', 'Lists', 'Forms', 'BambooHR', 'Storage', 'Settings', 'Activity'] as const;
const msg = (e: unknown, fallback: string) => e instanceof ApiError ? e.message : fallback;
const when = (s: string | null) => s ? new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Never';

/** Runs a change, shows any problem in plain words, and reloads the section afterward. */
function useSaver(reload: () => void) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (work: () => Promise<unknown>, fallback = 'That change did not save. Check your connection and try again.') => {
    setBusy(true); setError('');
    try { await work(); reload(); return true; } catch (e) { setError(msg(e, fallback)); reload(); return false; } finally { setBusy(false); }
  };
  return { error, setError, busy, save };
}

export default function Admin({ me, onOrgChange }: { me: Me; onOrgChange?: (org: Partial<OrgSettings>) => void }) {
  const [section, setSection] = useState<typeof SECTIONS[number]>('People');
  return (
    <>
      <h1>Admin</h1>
      <div className="chips" role="tablist" aria-label="Admin sections">
        {SECTIONS.map(s => <button key={s} role="tab" aria-selected={section === s} className={`chip ${section === s ? 'on' : ''}`} onClick={() => setSection(s)}>{s}</button>)}
      </div>
      {section === 'People' && <People me={me} />}
      {section === 'Org chart' && <OrgChart />}
      {section === 'Home buttons' && <HomeButtons />}
      {section === 'Permissions' && <Permissions />}
      {section === 'Categories' && <Categories />}
      {section === 'Lists' && <Lists />}
      {section === 'Forms' && <Forms />}
      {section === 'BambooHR' && <Bamboo />}
      {section === 'Storage' && <Storage />}
      {section === 'Settings' && <Settings onSaved={o => onOrgChange?.(o)} />}
      {section === 'Activity' && <ActivityLog />}
    </>
  );
}

function People({ me }: { me: Me }) {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [perms, setPerms] = useState<Permission[]>([]);
  const [open, setOpen] = useState('');
  const [q, setQ] = useState('');
  const load = () => Promise.all([api.admin.users(), api.admin.permissions()]).then(([u, p]) => { setUsers(u.users); setPerms(p.permissions); }).catch(e => setError(msg(e, 'People could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); }, []);
  const fields: Field<AdminUser>[] = [
    { key: 'display_name', label: 'Name', get: u => u.display_name },
    { key: 'email', label: 'Email', get: u => u.email },
    { key: 'title', label: 'Title', get: u => u.title, filter: true, group: true },
    { key: 'department', label: 'Department', aliases: ['dept'], get: u => u.department, filter: true, group: true },
    { key: 'location', label: 'Location', get: u => u.location, filter: true, group: true },
    { key: 'role', label: 'Role', get: u => u.kind === 'outside' ? 'Outside account' : ROLE[u.role], filter: true, group: true },
    { key: 'manager', label: 'Reports to', aliases: ['manager', 'boss'], get: u => users?.find(x => x.id === u.manager_id)?.display_name ?? null, filter: true, group: true },
    { key: 'state', label: 'Account', get: u => u.active ? 'On' : 'Switched off', filter: true, group: true },
    { key: 'permissions', label: 'Add-on', aliases: ['addon', 'perm'], get: u => u.permissions.map(k => perms.find(p => p.key === k)?.name ?? k), filter: true, group: true, sort: false },
    { key: 'last_sign_in', label: 'Last signed in', kind: 'date', get: u => u.last_sign_in },
  ];
  const finder = useFinder(users, fields, { id: 'people', text: q, onText: setQ, placeholder: 'Search name, email, title, department…' });
  const shown = finder.shown;

  return (
    <>
      <p className="note">People appear here after their first sign-in, or when an Admin connects them under BambooHR. Everyone starts as a Viewer. Choose Change to edit anyone's profile, your own included: the change is written to BambooHR, the portal and Microsoft together.</p>
      <Invites onChange={load} />
      {finder.bar}
      {error && <p className="err" role="alert">{error}</p>}
      {users === null && !error && <p className="note">Loading…</p>}
      {shown?.length === 0 && <div className="card note">{users?.length ? 'Nobody matches that search.' : 'Nobody has signed in yet.'}</div>}
      {finder.groups?.map(g => <Fragment key={g.name}>
      {finder.grouped && <GroupHead name={g.name} count={g.items.length} open={finder.isOpen(g.name)} onToggle={() => finder.toggle(g.name)} />}
      {finder.isOpen(g.name) && <div className="list">
        {g.items.map(u => (
          <div key={u.id} className="row">
            <div className="m">
              <b>{u.display_name}{u.id === me.user.id ? ' (you)' : ''}</b>
              <small>{[u.email, u.title, u.kind === 'outside' ? 'Outside account' : ROLE[u.role], u.manager_id ? `Reports to ${users!.find(x => x.id === u.manager_id)?.display_name ?? 'someone'}` : null, u.active ? null : 'Switched off'].filter(Boolean).join(' · ')}</small>
              {u.permissions.length > 0 && <div className="chips">{u.permissions.map(k => <span key={k} className="pill">{perms.find(p => p.key === k)?.name ?? k}</span>)}</div>}
              {open === u.id ? (
                <div className="form">
                  {u.kind === 'staff' && <>
                    <label htmlFor={`r-${u.id}`}>Role</label>
                    <select id={`r-${u.id}`} value={u.role} disabled={busy} onChange={e => save(() => api.admin.updateUser(u.id, { role: e.target.value as Role }))}>
                      {ROLES.map(r => <option key={r} value={r}>{ROLE[r]}</option>)}
                    </select>
                    <PersonEditor person={u} people={users!} onSaved={load} />
                  </>}
                  <b>Add-on permissions</b>
                  {perms.map(p => (
                    <label key={p.key} className="check">
                      <input type="checkbox" disabled={busy} checked={u.permissions.includes(p.key)}
                        onChange={e => save(() => api.admin.setUserPermissions(u.id, e.target.checked ? [...u.permissions, p.key] : u.permissions.filter(k => k !== p.key)))} />
                      <span>{p.name}{p.description ? <small> · {p.description}</small> : null}{u.kind === 'staff' && p.roles.includes(u.role) ? <small> · already included in the {ROLE[u.role]} role</small> : null}</span>
                    </label>
                  ))}
                  <small>Last signed in: {when(u.last_sign_in)}</small>
                  <div className="chips">
                    <button className="btn sm alt" disabled={busy} onClick={() => save(() => api.admin.updateUser(u.id, { active: !u.active }))}>{u.active ? 'Switch this account off' : 'Switch this account back on'}</button>
                    <button className="btn sm alt" onClick={() => setOpen('')}>Done</button>
                  </div>
                </div>
              ) : <div className="chips"><button className="btn sm alt" onClick={() => { setOpen(u.id); setError(''); }}>Change</button></div>}
            </div>
          </div>
        ))}
      </div>}
      </Fragment>)}
      {finder.pager}
    </>
  );
}

/** Who reports to whom, drawn as a tree. Changing a line here changes BambooHR and Microsoft too. */
function OrgChart() {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const load = () => api.admin.users().then(r => setUsers(r.users)).catch(e => setError(msg(e, 'The org chart could not be loaded.')));
  useEffect(() => { load(); }, []);
  const staff = (users ?? []).filter(u => u.kind === 'staff' && u.active);
  const ids = new Set(staff.map(u => u.id));
  const under = (id: string | null) => staff.filter(u => (u.manager_id && ids.has(u.manager_id) ? u.manager_id : null) === id);
  const below = (id: string): string[] => under(id).flatMap(u => [u.id, ...below(u.id)]);
  const move = async (u: AdminUser, to: string) => {
    setBusy(u.id); setError(''); setNotes([]);
    try { const r = await api.admin.updateUser(u.id, { manager_id: to || null }); setNotes(r.warnings ?? []); }
    catch (e) { setError(msg(e, 'That change did not save. Check your connection and try again.')); }
    await load(); setBusy('');
  };
  const [open, setOpen] = useState('');
  const node = (u: AdminUser): JSX.Element => {
    const kids = under(u.id), blocked = new Set([u.id, ...below(u.id)]);
    return (
      <li key={u.id}>
        <div className={`org-box ${open === u.id ? 'on' : ''}`}>
          <button type="button" className="org-name" aria-expanded={open === u.id} onClick={() => setOpen(open === u.id ? '' : u.id)}>
            <b>{u.display_name}</b>
            <small>{u.title ?? 'No title'}</small>
            {u.department && <small>{u.department}</small>}
          </button>
          {open === u.id && <div className="form bare">
            <label htmlFor={`oc-${u.id}`}>Reports to</label>
            <select id={`oc-${u.id}`} value={u.manager_id && ids.has(u.manager_id) ? u.manager_id : ''} disabled={!!busy} onChange={e => move(u, e.target.value)}>
              <option value="">Nobody (top of the chart)</option>
              {staff.filter(x => !blocked.has(x.id)).map(x => <option key={x.id} value={x.id}>{x.display_name}</option>)}
            </select>
          </div>}
        </div>
        {kids.length > 0 && <ul>{kids.map(node)}</ul>}
      </li>);
  };
  return (
    <>
      <p className="note">Tap a person to change who they report to; everyone under them moves too. The person someone reports to is who approves their requests. A change here is written to BambooHR and Microsoft as well. People with nobody above them sit along the top.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {notes.map(n => <p key={n} className="note" role="status">{n}</p>)}
      {users === null && !error && <p className="note">Loading…</p>}
      {users !== null && staff.length === 0 && <div className="card note">No staff accounts yet.</div>}
      <div className="org-wrap"><ul className="org">{under(null).map(node)}</ul></div>
    </>
  );
}

const PAGE_NAMES: Record<string, string> = { 'requests:new': 'Start a request', requests: 'Requests', 'documents:upload': 'Upload a document', documents: 'Documents', profile: 'My profile' };
const SEEN_BY: Record<string, string> = { everyone: 'Everyone, including outside accounts', staff: 'All staff', manager: 'Managers and above', director: 'Directors and above', admin: 'Admins only' };

/** The shortcut buttons on the Home page. */
function HomeButtons() {
  const [items, setItems] = useState<Shortcut[] | null>(null);
  const load = () => api.admin.shortcuts().then(r => setItems(r.shortcuts)).catch(e => setError(msg(e, 'The buttons could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); }, []);
  const [label, setLabel] = useState(''); const [kind, setKind] = useState<'page' | 'link'>('link');
  const [target, setTarget] = useState(''); const [audience, setAudience] = useState('staff');
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await save(() => api.admin.createShortcut({ label, kind, target: kind === 'page' ? (target || 'requests:new') : target, audience }))) { setLabel(''); setTarget(''); }
  };
  return (
    <>
      <p className="note">These buttons sit at the top of the Home page, in this order. Each person only sees the ones meant for them. A button can open a page in the portal or any outside web address.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {items === null && !error && <p className="note">Loading…</p>}
      {items?.length === 0 && <div className="card note">No buttons yet.</div>}
      <div className="list">
        {items?.map((s, i) => (
          <div key={s.id} className="row">
            <div className="m">
              <b>{s.label}</b>
              <small>{s.kind === 'page' ? `Opens ${PAGE_NAMES[s.target] ?? s.target}` : s.target} · {SEEN_BY[s.audience ?? 'staff']}</small>
              <div className="chips">
                <button className="btn sm alt" disabled={busy || i === 0} onClick={() => save(() => api.admin.updateShortcut(s.id, { move: -1 }))}>Move up</button>
                <button className="btn sm alt" disabled={busy || i === items.length - 1} onClick={() => save(() => api.admin.updateShortcut(s.id, { move: 1 }))}>Move down</button>
                <button className="btn sm alt" disabled={busy} onClick={() => save(() => api.admin.deleteShortcut(s.id))}>Remove</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <form className="card form" onSubmit={add}>
        <h2 className="first">Add a button</h2>
        <label htmlFor="hb-l">Name on the button</label><input id="hb-l" value={label} maxLength={40} onChange={e => setLabel(e.target.value)} required />
        <label htmlFor="hb-k">What it opens</label>
        <select id="hb-k" value={kind} onChange={e => { setKind(e.target.value as 'page' | 'link'); setTarget(''); }}><option value="link">A web address</option><option value="page">A page in the portal</option></select>
        {kind === 'link' ? <><label htmlFor="hb-t">Web address</label><input id="hb-t" type="url" value={target} onChange={e => setTarget(e.target.value)} placeholder="https://" required /></>
          : <><label htmlFor="hb-t">Page</label><select id="hb-t" value={target || 'requests:new'} onChange={e => setTarget(e.target.value)}>{Object.entries(PAGE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></>}
        <label htmlFor="hb-a">Who sees it</label>
        <select id="hb-a" value={audience} onChange={e => setAudience(e.target.value)}>{Object.entries(SEEN_BY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <div className="btns"><button className="btn" disabled={busy}>Add button</button></div>
      </form>
    </>
  );
}

/** Outside people (board members, the accounting firm) come in by invite link and set their own password. */
function Invites({ onChange }: { onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [link, setLink] = useState<{ email: string; url: string; reset: boolean } | null>(null);
  const [pending, setPending] = useState<{ id: string; email: string; created_at: string }[]>([]);
  const [copied, setCopied] = useState(false);
  const load = () => api.admin.invites().then(r => setPending(r.invites)).catch(() => undefined);
  const { error, setError, busy, save } = useSaver(() => { load(); onChange(); });
  useEffect(() => { load(); }, []);
  if (!open) return <div className="chips"><button className="btn sm alt" onClick={() => setOpen(true)}>Invite an outside person{pending.length ? ` (${pending.length} waiting)` : ''}</button></div>;
  return (
    <div className="card form">
      <b>Invite an outside person</b>
      <p className="note">For board members, the accounting firm and others without a CDC work account. They set their own name and password from the link. The account starts with no access: come back here afterward and tick the add-on permissions they should have.</p>
      <label htmlFor="v-email">Their email address</label>
      <input id="v-email" type="email" value={email} onChange={e => { setEmail(e.target.value); setError(''); }} placeholder="name@example.com" />
      <button className="btn" disabled={busy} onClick={() => save(async () => {
        const r = await api.admin.createInvite(email);
        setLink({ email: r.email, url: `${location.origin}/#invite=${r.token}`, reset: r.resets_password }); setEmail(''); setCopied(false);
      })}>Make invite link</button>
      {error && <p className="err" role="alert">{error}</p>}
      {link && <>
        <b>Link for {link.email}</b>
        <div className="copy">
          <input readOnly value={link.url} aria-label={`Invite link for ${link.email}`} onFocus={e => e.target.select()} />
          <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { setCopied(false); } }}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        <p className="note">Send this link to them yourself. It works once and is not shown again. {link.reset ? 'They already have an account, so this link lets them set a new password.' : 'Anyone who has the link can create the account, so send it only to that person.'}</p>
      </>}
      {pending.length > 0 && <>
        <b>Waiting to be used</b>
        <div className="list">{pending.map(p => (
          <div key={p.id} className="row"><div className="m"><b>{p.email}</b><small>Invited {when(p.created_at)}</small></div>
            <button className="btn sm alt" disabled={busy} onClick={() => save(async () => { await api.admin.cancelInvite(p.id); if (link?.email === p.email) setLink(null); })} aria-label={`Cancel the invite for ${p.email}`}>Cancel</button></div>
        ))}</div>
      </>}
      <button className="btn sm alt" onClick={() => { setOpen(false); setLink(null); }}>Close</button>
    </div>
  );
}

function Permissions() {
  const [perms, setPerms] = useState<Permission[] | null>(null);
  const [name, setName] = useState(''); const [description, setDescription] = useState('');
  const load = () => api.admin.permissions().then(r => setPerms(r.permissions)).catch(e => setError(msg(e, 'Permissions could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); }, []);
  return (
    <>
      <p className="note">An add-on permission opens one extra area. Give it to individual people under People, or tick a role here to give it to everyone in that role.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {perms === null && !error && <p className="note">Loading…</p>}
      <div className="list">
        {perms?.map(p => (
          <div key={p.key} className="row"><div className="m">
            <b>{p.name}</b>{p.description && <small>{p.description}</small>}
            <small>Given automatically to:</small>
            <div className="chips">
              {ROLES.map(r => (
                <label key={r} className="check"><input type="checkbox" disabled={busy} checked={p.roles.includes(r)}
                  onChange={e => save(() => api.admin.setPermissionRoles(p.key, e.target.checked ? [...p.roles, r] : p.roles.filter(x => x !== r)))} /> {ROLE[r]}</label>
              ))}
            </div>
            {p.roles.length === 0 && <small>No role. Only the people you tick under People have it.</small>}
          </div></div>
        ))}
      </div>
      <div className="card form">
        <b>New add-on permission</b>
        <label htmlFor="p-name">Name</label><input id="p-name" value={name} onChange={e => setName(e.target.value)} placeholder="For example: Grant files" />
        <label htmlFor="p-desc">What it opens (optional)</label><input id="p-desc" value={description} onChange={e => setDescription(e.target.value)} />
        <button className="btn" disabled={busy} onClick={async () => { if (await save(() => api.admin.createPermission(name, description))) { setName(''); setDescription(''); } }}>Add permission</button>
        <p className="note">A new permission does nothing until a category or announcement is set to require it.</p>
      </div>
    </>
  );
}

function Categories() {
  const [cats, setCats] = useState<AdminCategory[] | null>(null);
  const [perms, setPerms] = useState<Permission[]>([]);
  const [open, setOpen] = useState('');
  const [draft, setDraft] = useState<Partial<AdminCategory>>({});
  const blank: Partial<AdminCategory> = { name: '', min_role: 'viewer', permission_key: null, team_only: false, retention_months: null };
  const load = () => Promise.all([api.admin.categories(), api.admin.permissions()]).then(([c, p]) => { setCats(c.categories); setPerms(p.permissions); }).catch(e => setError(msg(e, 'Categories could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); }, []);
  const who = (c: AdminCategory) => c.permission_key ? `Only people with ${perms.find(p => p.key === c.permission_key)?.name ?? c.permission_key}` : `${ROLE[c.min_role]} and above`;

  const form = (id: string) => (
    <div className="form">
      <label htmlFor={`c-n${id}`}>Name</label>
      <input id={`c-n${id}`} value={draft.name ?? ''} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} />
      <label htmlFor={`c-p${id}`}>Who can see it</label>
      <select id={`c-p${id}`} value={draft.permission_key ? `p:${draft.permission_key}` : `r:${draft.min_role ?? 'viewer'}`}
        onChange={e => { const [k, v] = [e.target.value.slice(0, 1), e.target.value.slice(2)]; setDraft(d => k === 'p' ? { ...d, permission_key: v } : { ...d, permission_key: null, min_role: v as Role }); }}>
        {ROLES.map(r => <option key={r} value={`r:${r}`}>{ROLE[r]} and above</option>)}
        {perms.map(p => <option key={p.key} value={`p:${p.key}`}>Only people with: {p.name}</option>)}
      </select>
      <label className="check"><input type="checkbox" checked={!!draft.team_only} onChange={e => setDraft(d => ({ ...d, team_only: e.target.checked }))} /> Each person sees only their own files here (plus their managers, Directors and Admins)</label>
      <label htmlFor={`c-r${id}`}>Keep files for (months, leave empty for no limit)</label>
      <input id={`c-r${id}`} inputMode="numeric" value={draft.retention_months ?? ''} onChange={e => setDraft(d => ({ ...d, retention_months: e.target.value === '' ? null : Number(e.target.value) }))} />
      <p className="note">When the time is up the file is flagged for an Admin to review. Nothing is deleted automatically.</p>
    </div>
  );

  return (
    <>
      <p className="note">Categories are how documents are organized. Rename or rearrange them at any time; documents keep their links.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {cats === null && !error && <p className="note">Loading…</p>}
      <div className="list">
        {cats?.map(c => (
          <div key={c.id} className="row"><div className="m">
            <b>{c.name}{c.active ? '' : ' (switched off)'}</b>
            <small>{[who(c), c.team_only ? 'own files only' : null, c.retention_months ? `keep ${c.retention_months} months` : null, `${c.document_count} ${c.document_count === 1 ? 'document' : 'documents'}`].filter(Boolean).join(' · ')}</small>
            {open === c.id ? <>
              {form(c.id)}
              <div className="chips">
                <button className="btn sm" disabled={busy} onClick={async () => { if (await save(() => api.admin.updateCategory(c.id, draft))) setOpen(''); }}>Save</button>
                <button className="btn sm alt" disabled={busy} onClick={async () => { if (await save(() => api.admin.updateCategory(c.id, { active: !c.active }))) setOpen(''); }}>{c.active ? 'Switch off' : 'Switch back on'}</button>
                <button className="btn sm alt" onClick={() => setOpen('')}>Cancel</button>
              </div>
              {c.active && c.document_count > 0 && <small>Switching off hides this category and its {c.document_count} {c.document_count === 1 ? 'document' : 'documents'} from everyone. Nothing is deleted, and switching it back on brings them back.</small>}
            </> : <div className="chips"><button className="btn sm alt" onClick={() => { setOpen(c.id); setDraft({ name: c.name, min_role: c.min_role, permission_key: c.permission_key, team_only: c.team_only, retention_months: c.retention_months }); setError(''); }}>Change</button></div>}
          </div></div>
        ))}
      </div>
      {open === 'new'
        ? <div className="card"><b>New category</b>{form('new')}<div className="chips">
            <button className="btn sm" disabled={busy} onClick={async () => { if (await save(() => api.admin.createCategory(draft))) setOpen(''); }}>Add category</button>
            <button className="btn sm alt" onClick={() => setOpen('')}>Cancel</button></div></div>
        : <button className="btn" onClick={() => { setOpen('new'); setDraft(blank); setError(''); }}>New category</button>}
    </>
  );
}

function Lists() {
  const [lists, setLists] = useState<AdminList[] | null>(null);
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [staff, setStaff] = useState<AdminUser[]>([]);
  useEffect(() => { api.admin.users().then(r => setStaff(r.users.filter(u => u.kind === 'staff' && u.active))).catch(() => undefined); }, []);
  const load = () => api.admin.lists().then(r => { setLists(r.lists); setKey(k => k || r.lists[0]?.key || ''); }).catch(e => setError(msg(e, 'Lists could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); }, []);
  const list = lists?.find(l => l.key === key);
  return (
    <>
      <p className="note">These are the choices people pick from on forms. Switching an item off removes it from the choices but keeps it on old records.</p>
      <div className="form bare"><label htmlFor="l-key">List</label>
        <select id="l-key" value={key} onChange={e => { setKey(e.target.value); setError(''); }}>{lists?.map(l => <option key={l.key} value={l.key}>{l.name} ({l.items.filter(i => i.active).length})</option>)}</select></div>
      {error && <p className="err" role="alert">{error}</p>}
      {lists === null && !error && <p className="note">Loading…</p>}
      {list && <>
        {list.items.length === 0 && <div className="card note">Nothing on this list yet. Add the first one below.</div>}
        <div className="list">
          {list.items.map(i => (
            <div key={i.id} className="row"><div className="m"><b>{i.label}</b>{!i.active && <small>Switched off</small>}
              {list.key === 'cards' && <div className="form bare"><label htmlFor={`o-${i.id}`}>Belongs to</label>
                <select id={`o-${i.id}`} value={i.owner_id ?? ''} disabled={busy} onChange={e => save(() => api.admin.updateListItem(i.id, { owner_id: e.target.value || null }))}>
                  <option value="">Everyone can pick it</option>{staff.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
                </select></div>}
            </div>
              <button className="btn sm alt" disabled={busy} onClick={() => save(() => api.admin.updateListItem(i.id, { active: !i.active }))} aria-label={`${i.active ? 'Switch off' : 'Switch on'} ${i.label}`}>{i.active ? 'Switch off' : 'Switch on'}</button>
            </div>
          ))}
        </div>
        {list.key === 'cards' && <p className="note">Enter the card's name and last four digits only, never the full number. A card that belongs to one person only shows up on that person's forms.</p>}
        <div className="card form">
          <label htmlFor="l-add">Add to {list.name}</label>
          <input id="l-add" value={label} onChange={e => setLabel(e.target.value)} />
          <button className="btn" disabled={busy} onClick={async () => { if (await save(() => api.admin.addListItem(list.key, label))) setLabel(''); }}>Add</button>
        </div>
      </>}
    </>
  );
}

function Storage() {
  const [s, setS] = useState<Awaited<ReturnType<typeof api.storage>> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.storage().then(setS).catch(e => setError(msg(e, 'Storage use could not be read.'))); }, []);
  const gb = (n: number) => `${(n / 1073741824).toFixed(n < 10737418240 ? 1 : 0)} GB`;
  return (
    <>
      {error && <p className="err" role="alert">{error}</p>}
      {!s && !error && <p className="note">Loading…</p>}
      {s && <div className="card">
        <b>{gb(s.used_bytes)} of {gb(s.total_bytes)} used ({s.percent_used}%)</b>
        <progress value={s.used_bytes} max={s.total_bytes || 1} aria-label="Storage used" />
        {s.warning
          ? <p className="err" role="alert">Storage has passed {s.warn_at_percent}%. Plan for more room before it fills: clear out files that are past their keep-for date, or move storage to a larger account.</p>
          : <p className="note">You get a warning here when storage passes {s.warn_at_percent}%.</p>}
      </div>}
    </>
  );
}

const ACTION: Record<string, string> = {
  'document.upload': 'uploaded', 'document.view': 'opened', 'user.first_sign_in': 'signed in for the first time', 'user.update': 'changed a person\'s role or account',
  'permission.set': 'changed a person\'s add-on permissions', 'permission.create': 'added the permission', 'permission.roles': 'changed which roles get a permission',
  'invite.create': 'invited', 'invite.cancel': 'cancelled the invite for', 'invite.accept': 'accepted an invite as', 'invite.password_reset': 'set a new password as', 'outside.sign_in': 'signed in',
  'category.create': 'added the category', 'category.update': 'changed the category', 'list_item.create': 'added a list item:', 'list_item.update': 'changed a list item',
};
function ActivityLog() {
  const [rows, setRows] = useState<Activity[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.admin.activity().then(r => setRows(r.activity)).catch(e => setError(msg(e, 'Activity could not be loaded.'))); }, []);
  return (
    <>
      <p className="note">The 200 most recent actions. Every upload and every time a file is opened is recorded here.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {rows === null && !error && <p className="note">Loading…</p>}
      {rows?.length === 0 && <div className="card note">Nothing has happened yet.</div>}
      <div className="list">
        {rows?.map(r => <div key={r.id} className="row"><div className="m"><b>{r.who} {ACTION[r.action] ?? r.action}{r.subject ? ` ${r.subject}` : ''}</b><small>{when(r.at)}</small></div></div>)}
      </div>
    </>
  );
}

/** Each form's settings and the steps a request goes through after it is sent. */
function Forms() {
  const [procs, setProcs] = useState<AdminProcess[] | null>(null);
  const [staff, setStaff] = useState<AdminUser[]>([]);
  const [open, setOpen] = useState('');
  const [steps, setSteps] = useState<StepDef[]>([]);
  const [saved, setSaved] = useState('');
  const [fields, setFields] = useState<FormField[]>([]);
  const [lineFields, setLineFields] = useState<FormField[] | null>(null);
  const [lists, setLists] = useState<{ key: string; name: string }[]>([]);
  const [qSaved, setQSaved] = useState('');
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);
  const openForm = (x: AdminProcess) => { setOpen(x.key); setSteps(x.steps.map(s => ({ ...s }))); setFields(x.fields.map(f => ({ ...f }))); setLineFields(x.line_fields ? x.line_fields.map(f => ({ ...f })) : null); setSaved(''); setQSaved(''); setError(''); };
  const load = () => api.admin.processes().then(r => { setProcs(r.processes); setLists(r.lists); }).catch(e => setError(msg(e, 'Forms could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); api.admin.users().then(r => setStaff(r.users.filter(u => u.kind === 'staff' && u.active))).catch(() => undefined); }, []);
  const p = procs?.find(x => x.key === open);
  const edit = (i: number, change: Partial<StepDef>) => { setSteps(s => s.map((x, j) => j === i ? { ...x, ...change } : x)); setSaved(''); setError(''); };
  const move = (i: number, by: number) => { setSteps(s => { const n = [...s]; [n[i], n[i + by]] = [n[i + by], n[i]]; return n; }); setSaved(''); };
  const blank: StepDef = { name: '', kind: 'approve', approver: 'manager', approver_role: null, approver_user: null, condition: null, on_reject: 'to_submitter', record_fields: null, action_key: null };
  const goesTo = (s: StepDef) => s.approver === 'manager' ? "the sender's manager" : s.approver === 'role' ? `${ROLE[s.approver_role ?? 'admin']}s and above` : staff.find(u => u.id === s.approver_user)?.display_name ?? 'a named person';

  if (!p) return (
    <>
      <p className="note">Each form goes through its own steps after it is sent. Open a form to change who can send it or what its steps are.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {procs === null && !error && <p className="note">Loading…</p>}
      <div className="list">{procs?.map(x => (
        <div key={x.key} className="row"><div className="m"><b>{x.name}</b>
          <small>{[x.active ? null : 'Switched off', `Sent by ${ROLE[x.submit_min_role]}s and above`, x.open_requests ? `${x.open_requests} in progress` : null].filter(Boolean).join(' · ')}</small>
          <small>{x.steps.map(s => s.name).join(' → ')}</small></div>
          <button className="btn sm alt" onClick={() => openForm(x)} aria-label={`Change ${x.name}`}>Change</button></div>
      ))}</div>
      {!adding ? <button className="btn alt" onClick={() => setAdding(true)}>New form</button> : <div className="card form">
        <label htmlFor="nf-name">Name of the new form</label>
        <input id="nf-name" value={newName} onChange={e => setNewName(e.target.value)} placeholder="For example: Supply order" />
        <p className="note">It starts switched off, with one question and one approval step. Build it out, then switch it on.</p>
        <div className="btns">
          <button className="btn" disabled={busy} onClick={async () => {
            let key = ''; if (!(await save(async () => { key = (await api.admin.createProcess(newName, '')).key; }))) return;
            setNewName(''); setAdding(false);
            const made = (await api.admin.processes()).processes.find(x => x.key === key); if (made) openForm(made);
          }}>Create</button>
          <button className="btn alt" onClick={() => setAdding(false)}>Cancel</button>
        </div>
      </div>}
    </>
  );
  return (
    <>
      <h2>{p.name}</h2>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="card form">
        <label htmlFor="p-role">Who can send this form</label>
        <select id="p-role" value={p.submit_min_role} disabled={busy} onChange={e => save(() => api.admin.updateProcess(p.key, { submit_min_role: e.target.value as Role }))}>
          {ROLES.filter(r => r !== 'viewer').map(r => <option key={r} value={r}>{ROLE[r]}s and above</option>)}
        </select>
        <button className="btn sm alt" disabled={busy} onClick={() => save(() => api.admin.updateProcess(p.key, { active: !p.active }))}>{p.active ? 'Switch this form off' : 'Switch this form back on'}</button>
        {!p.active && <p className="note">Switched off: nobody can send a new one. Requests already sent carry on.</p>}
      </div>

      <h2>Questions</h2>
      <p className="note">What people fill in. Requests already sent keep the questions they were sent with.</p>
      <Questions id="q" fields={fields} locked={p.locked.fields} lists={lists} onChange={f => { setFields(f); setQSaved(''); setError(''); }} />
      {lineFields && <>
        <h2>For each {p.line_label?.toLowerCase()}</h2>
        <p className="note">People can add as many {p.line_label?.toLowerCase()}s as they need. These questions repeat for each one.</p>
        <Questions id="lq" fields={lineFields} locked={p.locked.lines} lists={lists} onChange={f => { setLineFields(f); setQSaved(''); setError(''); }} />
      </>}
      {qSaved && <p className="note" role="status">{qSaved}</p>}
      <button className="btn" disabled={busy} onClick={async () => { if (await save(() => api.admin.saveQuestions(p.key, fields, lineFields))) setQSaved('Questions saved.'); }}>{busy ? 'Saving…' : 'Save questions'}</button>

      <h2>Steps</h2>
      <p className="note">Steps happen in order. These rules sit on top of every step: an Admin can act on any step, the Executive Director can approve anyone's request but their own, and the Executive Director's own requests go to a Board Approver.</p>
      {steps.map((s, i) => (
        <fieldset key={i} className="line form">
          <legend>Step {i + 1}</legend>
          <label htmlFor={`s${i}-name`}>Name</label>
          <input id={`s${i}-name`} value={s.name} onChange={e => edit(i, { name: e.target.value })} placeholder="For example: Manager approval" />
          <label htmlFor={`s${i}-kind`}>What happens</label>
          <select id={`s${i}-kind`} value={s.kind} onChange={e => edit(i, { kind: e.target.value as StepDef['kind'], record_fields: e.target.value === 'record' ? s.record_fields : null })}>
            <option value="approve">Someone approves or sends it back</option><option value="record">Someone does a task and marks it done</option>
          </select>
          <label htmlFor={`s${i}-who`}>Who it goes to</label>
          <select id={`s${i}-who`} value={s.approver} onChange={e => edit(i, { approver: e.target.value as StepDef['approver'], approver_role: e.target.value === 'role' ? s.approver_role ?? 'director' : null, approver_user: null })}>
            <option value="manager">The sender's manager</option><option value="role">Anyone with a role</option><option value="user">One named person</option>
          </select>
          {s.approver === 'role' && <><label htmlFor={`s${i}-role`}>Role</label>
            <select id={`s${i}-role`} value={s.approver_role ?? 'director'} onChange={e => edit(i, { approver_role: e.target.value as Role })}>{ROLES.filter(r => r !== 'viewer').map(r => <option key={r} value={r}>{ROLE[r]}s and above</option>)}</select></>}
          {s.approver === 'user' && <><label htmlFor={`s${i}-user`}>Person</label>
            <select id={`s${i}-user`} value={s.approver_user ?? ''} onChange={e => edit(i, { approver_user: e.target.value || null })}><option value="">Choose a person</option>{staff.map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></>}
          {p.has_total && <>
            <label className="check"><input type="checkbox" checked={!!s.condition} onChange={e => edit(i, { condition: e.target.checked ? { field: 'total', op: '>', value: 500 } : null })} /> Only when the total is…</label>
            {s.condition && <div className="btns">
              <select aria-label={`Step ${i + 1} amount comparison`} value={s.condition.op} onChange={e => edit(i, { condition: { ...s.condition!, op: e.target.value } })}>
                <option value=">">more than</option><option value=">=">at least</option><option value="<">less than</option><option value="<=">at most</option></select>
              <input aria-label={`Step ${i + 1} amount`} inputMode="decimal" value={String(s.condition.value)} onChange={e => edit(i, { condition: { ...s.condition!, value: Number(e.target.value.replace(/[^0-9.]/g, '')) || 0 } })} />
            </div>}
          </>}
          {s.kind === 'approve' && i > 0 && <><label htmlFor={`s${i}-rej`}>If it is sent back</label>
            <select id={`s${i}-rej`} value={s.on_reject} onChange={e => edit(i, { on_reject: e.target.value as StepDef['on_reject'] })}><option value="to_submitter">It goes back to the sender and closes</option><option value="back_one_step">It goes back one step</option></select></>}
          {s.kind === 'record' && <>
            <b>What they have to enter</b>
            {(s.record_fields ?? []).map((f, j) => (
              <div key={j} className="btns">
                <input aria-label={`Step ${i + 1} entry ${j + 1} label`} value={f.label} placeholder="For example: Check number" onChange={e => edit(i, { record_fields: s.record_fields!.map((x, k) => k === j ? { ...x, label: e.target.value } : x) })} />
                <select aria-label={`Step ${i + 1} entry ${j + 1} type`} value={f.kind === 'date' ? 'date' : 'text'} onChange={e => edit(i, { record_fields: s.record_fields!.map((x, k) => k === j ? { ...x, kind: e.target.value === 'date' ? 'date' : undefined } : x) })}><option value="text">Text</option><option value="date">Date</option></select>
                <button type="button" className="btn sm alt" onClick={() => edit(i, { record_fields: s.record_fields!.filter((_, k) => k !== j) })} aria-label={`Remove entry ${j + 1} from step ${i + 1}`}>Remove</button>
              </div>
            ))}
            <button type="button" className="btn sm alt" onClick={() => edit(i, { record_fields: [...(s.record_fields ?? []), { label: '', required: true }] })}>Add something to enter</button>
            {s.action_key && <p className="note">This step is set up to post to BambooHR automatically once BambooHR is connected.</p>}
          </>}
          <p className="note">Goes to {goesTo(s)}{s.condition ? `, only when the total is ${({ '>': 'more than', '>=': 'at least', '<': 'less than', '<=': 'at most' } as Record<string, string>)[s.condition.op]} $${s.condition.value}` : ''}.</p>
          <div className="chips">
            <button type="button" className="btn sm alt" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move step ${i + 1} up`}>Move up</button>
            <button type="button" className="btn sm alt" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={`Move step ${i + 1} down`}>Move down</button>
            <button type="button" className="btn sm alt" disabled={steps.length === 1} onClick={() => { setSteps(x => x.filter((_, j) => j !== i)); setSaved(''); }} aria-label={`Remove step ${i + 1}`}>Remove</button>
          </div>
        </fieldset>
      ))}
      <button className="btn alt" disabled={steps.length >= 12} onClick={() => { setSteps(s => [...s, { ...blank }]); setSaved(''); }}>Add a step</button>
      {p.open_requests > 0 && <p className="note">{p.open_requests} {p.open_requests === 1 ? 'request is' : 'requests are'} in progress. They finish on the steps they were sent under. New requests use the steps you save here.</p>}
      {saved && <p className="note" role="status">{saved}</p>}
      <button className="btn" disabled={busy} onClick={async () => { if (await save(() => api.admin.saveSteps(p.key, steps))) setSaved('Steps saved.'); }}>{busy ? 'Saving…' : 'Save steps'}</button>
      <button className="btn alt" onClick={() => setOpen('')}>Back to forms</button>
    </>
  );
}

const KIND: Record<string, string> = { text: 'A short answer', long_text: 'A longer answer', date: 'A date', datetime: 'A date and time', number: 'A number', money: 'A dollar amount',
  choice: 'One of a few choices', list: 'A pick from a list', file: 'A file or photo' };

/** The questions on a form, in order. A question another part of the form depends on can be reworded but not removed or retyped. */
function Questions({ id, fields, locked, lists, onChange }: { id: string; fields: FormField[]; locked: string[]; lists: { key: string; name: string }[]; onChange: (f: FormField[]) => void }) {
  const edit = (i: number, change: Partial<FormField>) => onChange(fields.map((f, j) => j === i ? { ...f, ...change } : f));
  const move = (i: number, by: number) => { const n = [...fields]; [n[i], n[i + by]] = [n[i + by], n[i]]; onChange(n); };
  return (
    <>
      {fields.map((f, i) => {
        const fixed = f.kind === 'calculated' || locked.includes(f.key);
        return (
          <fieldset key={f.key || `new${i}`} className="line form">
            <legend>Question {i + 1}</legend>
            <label htmlFor={`${id}${i}-label`}>Wording</label>
            <input id={`${id}${i}-label`} value={f.label} onChange={e => edit(i, { label: e.target.value })} placeholder="For example: Reason for purchase" />
            {fixed ? <p className="note">{f.kind === 'calculated' ? 'Worked out automatically from other answers.' : `${KIND[f.kind ?? 'text']}. Another part of this form depends on this question, so it cannot be removed or changed to a different kind.`}</p> : <>
              <label htmlFor={`${id}${i}-kind`}>Kind of answer</label>
              <select id={`${id}${i}-kind`} value={f.kind ?? 'text'} onChange={e => edit(i, { kind: e.target.value, choices: e.target.value === 'choice' ? f.choices ?? [] : undefined, list: e.target.value === 'list' ? f.list ?? lists[0]?.key : undefined })}>
                {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              {f.kind === 'choice' && <><label htmlFor={`${id}${i}-choices`}>Choices, one per line</label>
                <textarea id={`${id}${i}-choices`} rows={3} value={(f.choices ?? []).join('\n')} onChange={e => edit(i, { choices: e.target.value.split('\n') })} /></>}
              {f.kind === 'list' && <><label htmlFor={`${id}${i}-list`}>Which list</label>
                <select id={`${id}${i}-list`} value={f.list ?? ''} onChange={e => edit(i, { list: e.target.value })}>{lists.map(l => <option key={l.key} value={l.key}>{l.name}</option>)}</select></>}
            </>}
            {f.kind !== 'calculated' && <label className="check"><input type="checkbox" checked={!!f.required} onChange={e => edit(i, { required: e.target.checked })} /> Has to be answered</label>}
            {f.required_when && <p className="note">Also needed when an earlier answer is “{f.required_when.equals}”.</p>}
            <div className="chips">
              <button type="button" className="btn sm alt" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move question ${i + 1} up`}>Move up</button>
              <button type="button" className="btn sm alt" disabled={i === fields.length - 1} onClick={() => move(i, 1)} aria-label={`Move question ${i + 1} down`}>Move down</button>
              <button type="button" className="btn sm alt" disabled={fixed || fields.length === 1} onClick={() => onChange(fields.filter((_, j) => j !== i))} aria-label={`Remove question ${i + 1}`}>Remove</button>
            </div>
          </fieldset>
        );
      })}
      <button className="btn alt" disabled={fields.length >= 40} onClick={() => onChange([...fields, { key: '', label: '', kind: 'text', required: false }])}>Add a question</button>
    </>
  );
}

/** How strongly a color stands out against white. Matches the check the portal makes when saving. */
function contrast(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return 0;
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 1.05 / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] + 0.05);
}

/** The organization's name, colors and thresholds: everything that differs from one install to the next. */
function Settings({ onSaved }: { onSaved: (o: Partial<OrgSettings>) => void }) {
  const [s, setS] = useState<OrgSettings | null>(null);
  const [note, setNote] = useState('');
  const load = () => api.admin.settings().then(setS).catch(e => setError(msg(e, 'Settings could not be loaded.')));
  const { error, setError, busy, save } = useSaver(() => undefined);
  useEffect(() => { load(); }, []);
  if (!s) return error ? <p className="err" role="alert">{error}</p> : <p className="note">Loading…</p>;
  const set = (change: Partial<OrgSettings>) => { setS({ ...s, ...change }); setNote(''); setError(''); };
  const tooLight = contrast(s.color_primary) < 4.5, textLight = contrast(s.color_text) < 7;
  return (
    <form className="card form" onSubmit={async e => { e.preventDefault(); if (await save(() => api.admin.saveSettings(s))) { applyBrand(s); onSaved(s); setNote('Settings saved.'); } }}>
      <label htmlFor="o-name">Organization name</label>
      <input id="o-name" value={s.org_name} onChange={e => set({ org_name: e.target.value })} />
      <label htmlFor="o-short">Short name (shown at the top of every screen)</label>
      <input id="o-short" value={s.short_name} maxLength={30} onChange={e => set({ short_name: e.target.value })} />
      <label htmlFor="o-tag">Tagline (optional)</label>
      <input id="o-tag" value={s.tagline ?? ''} onChange={e => set({ tagline: e.target.value })} />

      <label htmlFor="o-c1">Main color</label>
      <div className="copy"><input id="o-c1" type="color" value={/^#[0-9a-f]{6}$/i.test(s.color_primary) ? s.color_primary : '#000000'} onChange={e => set({ color_primary: e.target.value.toUpperCase() })} />
        <input aria-label="Main color code" value={s.color_primary} onChange={e => set({ color_primary: e.target.value })} /></div>
      {tooLight && <p className="err" role="alert">Too light: white text on this color would be hard to read. Pick a darker one.</p>}
      <label htmlFor="o-c2">Text color</label>
      <div className="copy"><input id="o-c2" type="color" value={/^#[0-9a-f]{6}$/i.test(s.color_text) ? s.color_text : '#000000'} onChange={e => set({ color_text: e.target.value.toUpperCase() })} />
        <input aria-label="Text color code" value={s.color_text} onChange={e => set({ color_text: e.target.value })} /></div>
      {textLight && <p className="err" role="alert">Too light to read on a white page. Pick a darker one.</p>}
      <div className="preview" aria-label="Preview" style={{ ['--plum' as string]: s.color_primary, ['--navy' as string]: s.color_text }}>
        <div className="bar"><div className="t"><b>{s.short_name || 'Short name'}</b><span>Staff portal</span></div></div>
        <div className="in"><b>How it will look</b><span className="pill">A label</span><button type="button" className="btn sm">A button</button></div>
      </div>

      <label htmlFor="o-warn">Warn Admins when storage is this full (percent)</label>
      <input id="o-warn" inputMode="numeric" value={String(s.storage_warn_percent)} onChange={e => set({ storage_warn_percent: Number(e.target.value.replace(/\D/g, '')) })} />
      <label htmlFor="o-days">Flag a request after it has waited this many days</label>
      <input id="o-days" inputMode="numeric" value={String(s.pending_reminder_days)} onChange={e => set({ pending_reminder_days: Number(e.target.value.replace(/\D/g, '')) })} />
      <p className="note">The logo, the app icon and the web address are part of how the portal is installed and are not changed here.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {note && <p className="note" role="status">{note}</p>}
      <button className="btn" disabled={busy || tooLight || textLight}>{busy ? 'Saving…' : 'Save settings'}</button>
    </form>
  );
}

const ISSUE: Record<string, (d: Record<string, string>) => string> = {
  not_connected: () => 'Has a portal account that is not connected to anyone in BambooHR yet. Connect them in the list below.',
  gone_from_bamboohr: () => 'Connected to a BambooHR record that BambooHR no longer returns. Disconnect them below and connect the right record.',
  manager_not_connected: d => `BambooHR says their manager is ${d.manager}, who is not connected to a Microsoft account yet. Connect the manager below and this fills in.`,
  left_bamboohr: () => 'Marked inactive in BambooHR but still switched on in the portal. Start a Staff offboarding request, or switch the account off under People.',
  not_in_bamboohr: () => 'Has a portal account that is not connected to anyone in BambooHR yet.',
  manager_not_in_portal: d => `BambooHR says their manager is ${d.manager}, who is not connected yet.`,
};
const plainName = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

/** The link to BambooHR: everyone it holds, which Microsoft account each one is, and what needs a person to look at. */
function Bamboo() {
  const [b, setB] = useState<Awaited<ReturnType<typeof api.admin.bamboo>> | null>(null);
  const [result, setResult] = useState('');
  const [show, setShow] = useState<'todo' | 'current' | 'former' | 'all'>('todo');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<Record<string, string>>({});
  const [addr, setAddr] = useState<Record<string, string>>({});
  const [made, setMade] = useState<{ name: string; email: string; password: string; license_problem: string | null } | null>(null);
  const [sure, setSure] = useState('');
  const [converted, setConverted] = useState<Record<string, boolean>>({});
  const load = () => api.admin.bamboo().then(setB).catch(e => setError(msg(e, 'BambooHR status could not be loaded.')));
  const { error, setError, busy, save } = useSaver(load);
  useEffect(() => { load(); }, []);
  if (!b) return error ? <p className="err" role="alert">{error}</p> : <p className="note">Loading…</p>;
  const free = (b.directory ?? []).filter(d => !d.bamboo_id);
  const byName = new Map<string, string>(); const dupes = new Set<string>();
  for (const d of free) { const k = plainName(d.name); if (byName.has(k)) dupes.add(k); else byName.set(k, d.oid); }
  const guess = (name: string) => { const k = plainName(name); return dupes.has(k) ? '' : byName.get(k) ?? ''; };
  const current = b.people.filter(p => p.active), waiting = current.filter(p => !p.account);
  const shown = (show === 'todo' ? waiting : show === 'current' ? current : show === 'former' ? b.people.filter(p => !p.active) : b.people)
    .filter(p => !q.trim() || `${p.name} ${p.email ?? ''} ${p.title ?? ''} ${p.account?.email ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const tabs: [typeof show, string][] = [['todo', `To connect (${waiting.length})`], ['current', `Current staff (${current.length})`], ['former', `Former (${b.people.length - current.length})`], ['all', `Everyone (${b.people.length})`]];
  return (
    <>
      <p className="note">BambooHR is the record for each person's title, department, location and manager. BambooHR accounts are opened with a personal email, so the portal cannot match them to Microsoft accounts by itself: an Admin connects each person once, below. After that every sync keeps them in step. A sync never switches anyone off and never changes anything in BambooHR.</p>
      <div className="card">
        <b>{b.connected ? 'Connected to BambooHR' : 'Not connected yet'}</b>
        {!b.connected && <p className="note">The BambooHR key has not been added to the portal's settings in Azure. Until it is, managers are set by hand under People, and approved timesheet adjustments are entered in BambooHR by hand.</p>}
        {b.last_sync && <p className="note">Last sync {when(b.last_sync.at)}: {b.last_sync.detail.in_bamboohr} people in BambooHR, {b.last_sync.detail.matched} connected, {b.last_sync.detail.updated} updated.</p>}
        {b.connected && <button className="btn" disabled={busy} onClick={async () => { setResult(''); let r: Record<string, number> = {}; if (await save(async () => { r = await api.admin.bambooSync(); }, 'The sync did not finish. Try again.'))
          setResult(`Done. ${r.in_bamboohr} people in BambooHR (${r.current} current), ${r.matched} connected to Microsoft accounts, ${r.updated} updated${r.failed ? `, ${r.failed} could not be saved` : ''}.`); }}>{busy ? 'Working…' : 'Sync now'}</button>}
        {result && <p className="note" role="status">{result}</p>}
        {error && <p className="err" role="alert">{error}</p>}
      </div>
      {b.directory_problem && <p className="err" role="alert">{b.directory_problem}</p>}
      {made && <div className="card" role="status">
        <b>Microsoft account created for {made.name}</b>
        <p className="note">Address: <b>{made.email}</b></p>
        <p className="note">Temporary password: <b style={{ fontFamily: 'ui-monospace, Consolas, monospace', userSelect: 'all' }}>{made.password}</b></p>
        <p className="note">This password is shown once and is not kept anywhere. Give it to {made.name}; they will be made to change it the first time they sign in. If it is lost, reset the password in the Microsoft admin center.</p>
        {made.license_problem && <p className="err" role="alert">The account was created without a license. {made.license_problem}</p>}
        <div className="chips"><button className="btn sm alt" onClick={() => setMade(null)}>I have it, hide this</button></div>
      </div>}
      {b.people.length === 0 ? (b.connected && <p className="note">Nobody has been brought over from BambooHR yet. Choose Sync now.</p>) : <>
        <h2>People in BambooHR</h2>
        <div className="chips" role="tablist" aria-label="Which people to show">
          {tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={show === k} className={show === k ? 'chip on' : 'chip'} onClick={() => setShow(k)}>{label}</button>)}
        </div>
        <label className="field"><span>Find a person</span><input value={q} onChange={e => setQ(e.target.value)} placeholder="Name, email or title" /></label>
        {shown.length === 0 && <p className="note">{show === 'todo' && !q.trim() ? 'Every current staff member is connected.' : 'Nobody matches.'}</p>}
        <div className="list">{shown.map(p => {
          const chosen = pick[p.bamboo_id] ?? guess(p.name);
          const address = addr[p.bamboo_id] ?? p.suggested_address ?? '';
          const acct = p.account;
          return (
            <div key={p.bamboo_id} className="row">
              <div className="m">
                <b>{p.name}{!p.active && <> <span className="pill">Former</span></>}</b>
                <small>{[p.employee_number && `Employee ${p.employee_number}`, p.title, p.department, p.location, p.email].filter(Boolean).join(' · ') || 'No job details in BambooHR'}</small>
                {acct ? <>
                  <small>Connected to {acct.name} ({acct.email}){acct.enabled === false ? ' · Sign-in blocked' : ''}{acct.licensed === true ? ' · Has a license' : acct.licensed === false ? ' · No license' : ''}</small>
                  {acct.enabled === false && acct.licensed && <>
                    <small>Convert this mailbox to shared in the Exchange admin center and save the OneDrive files first. A mailbox can only be converted while it still has its license, and Microsoft deletes an unlicensed mailbox after 30 days.</small>
                    <label className="check"><input type="checkbox" checked={!!converted[p.bamboo_id]} onChange={e => setConverted({ ...converted, [p.bamboo_id]: e.target.checked })} /> <span>I have converted the mailbox and saved the files</span></label>
                  </>}
                  {sure === p.bamboo_id && <small>This blocks {acct.name} from signing in to Microsoft and the portal, and tells every Admin the mailbox needs converting. Mail and files are not touched.</small>}
                </> : b.directory && <>
                  <label className="field"><span>Microsoft account for {p.name}</span>
                    <select value={chosen} onChange={e => setPick({ ...pick, [p.bamboo_id]: e.target.value })}>
                      <option value="">Choose an account</option>
                      {free.map(d => <option key={d.oid} value={d.oid}>{d.name} ({d.email}){d.enabled ? '' : ', sign-in blocked'}</option>)}
                    </select>
                    {chosen && !pick[p.bamboo_id] && <small>Suggested because the names match. Check it before you connect.</small>}
                  </label>
                  <label className="field"><span>Or create a new account with this address</span>
                    <input value={address} onChange={e => setAddr({ ...addr, [p.bamboo_id]: e.target.value })} placeholder="initials and employee number" autoCapitalize="none" spellCheck={false} />
                    {!p.suggested_address && <small>BambooHR did not give the portal this person's name parts and employee number, so type the address.</small>}
                  </label>
                </>}
              </div>
              <div className="chips">
                {acct ? <>
                  {acct.enabled !== false && !acct.is_you && (sure === p.bamboo_id
                    ? <><button className="btn sm" disabled={busy} onClick={async () => { if (await save(() => api.admin.bambooDisable(p.bamboo_id), 'That account could not be disabled. Try again.')) setSure(''); }}>Yes, disable</button>
                        <button className="btn sm alt" disabled={busy} onClick={() => setSure('')}>Cancel</button></>
                    : <button className="btn sm alt" disabled={busy} onClick={() => setSure(p.bamboo_id)}>Disable account</button>)}
                  {acct.temp_password_waiting && <button className="btn sm alt" disabled={busy} onClick={async () => { let r: Awaited<ReturnType<typeof api.admin.bambooTempPassword>> | undefined;
                    if (await save(async () => { r = await api.admin.bambooTempPassword(p.bamboo_id); }, 'The temporary password could not be shown. Try again.') && r) { setMade({ name: p.name, email: r.email, password: r.temp_password, license_problem: null }); window.scrollTo({ top: 0, behavior: 'smooth' }); } }}>Show temporary password</button>}
                  {acct.enabled === false && acct.licensed && <button className="btn sm" disabled={busy || !converted[p.bamboo_id]} onClick={() => save(() => api.admin.bambooRemoveLicense(p.bamboo_id), 'The license could not be removed. Try again.')}>Remove license</button>}
                  <button className="btn sm alt" disabled={busy} onClick={() => save(() => api.admin.bambooConnect(p.bamboo_id, null), 'That person could not be disconnected. Try again.')}>Disconnect</button>
                </> : b.directory && <>
                  <button className="btn sm" disabled={busy || !chosen} onClick={() => save(() => api.admin.bambooConnect(p.bamboo_id, chosen), 'That person could not be connected. Try again.')}>Connect</button>
                  <button className="btn sm alt" disabled={busy || !address.trim()} onClick={async () => { let r: Awaited<ReturnType<typeof api.admin.bambooCreateAccount>> | undefined;
                    if (await save(async () => { r = await api.admin.bambooCreateAccount(p.bamboo_id, address.trim()); }, 'The account could not be created. Try again.') && r) { setMade({ name: p.name, email: r.email, password: r.temp_password, license_problem: r.license_problem }); window.scrollTo({ top: 0, behavior: 'smooth' }); } }}>Create account</button>
                </>}
              </div>
            </div>
          );
        })}</div>
      </>}
      {b.issues.length > 0 && <>
        <h2>To look at</h2>
        <div className="list">{b.issues.map(i => (
          <div key={i.id} className="row"><div className="m"><b>{i.name ?? i.detail.email}</b><small>{(ISSUE[i.kind] ?? (() => i.kind))(i.detail)}</small></div></div>
        ))}</div>
      </>}
    </>
  );
}
