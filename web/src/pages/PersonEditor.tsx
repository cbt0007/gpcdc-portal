import { useState } from 'react';
import { AdminUser, api, ApiError } from '../api';

/** An Admin's editor for one person's profile. Saving writes to BambooHR, the portal and Microsoft together. */
export default function PersonEditor({ person, people, onSaved }: { person: AdminUser; people: AdminUser[]; onSaved: () => void }) {
  const [title, setTitle] = useState(person.title ?? '');
  const [department, setDepartment] = useState(person.department ?? '');
  const [location, setLocation] = useState(person.location ?? '');
  const [manager, setManager] = useState(person.manager_id ?? '');
  const [address, setAddress] = useState(person.mailing_address ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const used = (k: 'title' | 'department' | 'location') => [...new Set(people.map(p => p[k]).filter(Boolean) as string[])].sort();
  const same = (a: string, b: string | null) => a.trim() === (b ?? '');
  const dirty = !same(title, person.title) || !same(department, person.department) || !same(location, person.location) || manager !== (person.manager_id ?? '') || !same(address, person.mailing_address);

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(''); setNotes([]);
    try {
      const r = await api.admin.updateUser(person.id, {
        ...(same(title, person.title) ? {} : { title }), ...(same(department, person.department) ? {} : { department }),
        ...(same(location, person.location) ? {} : { location }), ...(manager !== (person.manager_id ?? '') ? { manager_id: manager || null } : {}),
        ...(same(address, person.mailing_address) ? {} : { mailing_address: address }) });
      setNotes(r.warnings?.length ? r.warnings : ['Saved.']);
      onSaved();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'That did not save. Check your connection and try again.'); }
    setBusy(false);
  };
  const id = `pe-${person.id}`;
  return (
    <form className="form bare" onSubmit={save}>
      <b>Profile</b>
      <label htmlFor={`${id}-t`}>Title</label><input id={`${id}-t`} list={`${id}-tl`} value={title} maxLength={120} onChange={e => setTitle(e.target.value)} />
      <datalist id={`${id}-tl`}>{used('title').map(v => <option key={v} value={v} />)}</datalist>
      <label htmlFor={`${id}-d`}>Department</label><input id={`${id}-d`} list={`${id}-dl`} value={department} maxLength={120} onChange={e => setDepartment(e.target.value)} />
      <datalist id={`${id}-dl`}>{used('department').map(v => <option key={v} value={v} />)}</datalist>
      <label htmlFor={`${id}-l`}>Location</label><input id={`${id}-l`} list={`${id}-ll`} value={location} maxLength={120} onChange={e => setLocation(e.target.value)} />
      <datalist id={`${id}-ll`}>{used('location').map(v => <option key={v} value={v} />)}</datalist>
      <label htmlFor={`${id}-m`}>Reports to (approves this person's requests)</label>
      <select id={`${id}-m`} value={manager} onChange={e => setManager(e.target.value)}>
        <option value="">Nobody</option>
        {people.filter(x => x.kind === 'staff' && (x.active || x.id === person.manager_id) && x.id !== person.id).map(x => <option key={x.id} value={x.id}>{x.display_name}</option>)}
      </select>
      <label htmlFor={`${id}-a`}>Mailing address (portal only)</label><input id={`${id}-a`} value={address} maxLength={300} onChange={e => setAddress(e.target.value)} />
      <small>{person.bamboo_id ? 'Saving changes BambooHR, the portal and Microsoft together.' : 'Not connected to BambooHR yet, so saving changes the portal and Microsoft only.'}</small>
      {error && <p className="err" role="alert">{error}</p>}
      {notes.map(n => <p key={n} className="note" role="status">{n}</p>)}
      <div className="chips"><button className="btn sm" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save profile'}</button></div>
    </form>
  );
}
