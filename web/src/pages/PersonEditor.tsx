import { useEffect, useState } from 'react';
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
  // The choices are BambooHR's own lists, so what is saved always matches a value BambooHR already has.
  const [opts, setOpts] = useState<{ source: string; problem: string | null; titles: string[]; departments: string[]; locations: string[] } | null>(null);
  useEffect(() => { api.admin.profileOptions().then(setOpts).catch(() => setOpts({ source: 'portal', problem: 'The choices could not be loaded.', titles: [], departments: [], locations: [] })); }, []);
  const pick = (key: string, label: string, value: string, set: (v: string) => void, choices: string[]) => {
    const all = value && !choices.includes(value) ? [value, ...choices] : choices;
    return <>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <select id={`${id}-${key}`} value={value} disabled={!opts} onChange={e => set(e.target.value)}>
        <option value="">Not set</option>
        {all.map(v => <option key={v} value={v}>{v}</option>)}
      </select>
    </>;
  };
  const id = `pe-${person.id}`;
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
  return (
    <form className="form bare" onSubmit={save}>
      <b>Profile</b>
      {pick('t', 'Title', title, setTitle, opts?.titles ?? [])}
      {pick('d', 'Department', department, setDepartment, opts?.departments ?? [])}
      {pick('l', 'Location', location, setLocation, opts?.locations ?? [])}
      {opts && opts.source === 'bamboohr' && <small>The choices are BambooHR's own lists. To add one, add it in BambooHR (Settings, Employee Fields) and it shows here within five minutes.</small>}
      {opts && opts.source !== 'bamboohr' && <small>BambooHR's lists could not be read{opts.problem ? ` (${opts.problem})` : ''}, so these are the values already on people's records.</small>}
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
