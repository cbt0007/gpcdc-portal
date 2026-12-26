import { useEffect, useRef, useState } from 'react';
import { AdminUser, api, Doc, Me, openDocument, RequestRow } from './api';
import { matches, parseQuery } from './finder';

/** One box that searches documents, requests and (for Admins) people. Each person only finds what they may already see. */
export default function GlobalSearch({ me, onRequest, onPeople }: { me: Me; onRequest: (id: string) => void; onPeople: () => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [docs, setDocs] = useState<Doc[]>([]); const [reqs, setReqs] = useState<RequestRow[]>([]); const [people, setPeople] = useState<AdminUser[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const staff = me.user.kind === 'staff', isAdmin = staff && me.user.role === 'admin';
  const seesAll = staff && (['manager', 'director', 'admin'].includes(me.user.role) || me.user.permissions.includes('executive_director'));
  // Everything is fetched once when the box is first used, then searched on the device, so typing is instant.
  const loaded = useRef(false);
  const load = async () => {
    if (loaded.current) return; loaded.current = true; setBusy(true);
    const [d, mine, waiting, all, users] = await Promise.all([
      api.documents().then(r => r.documents).catch(() => [] as Doc[]),
      staff ? api.requests('mine').then(r => r.requests).catch(() => []) : Promise.resolve([] as RequestRow[]),
      api.requests('waiting').then(r => r.requests).catch(() => [] as RequestRow[]),
      seesAll ? api.requests('open').then(r => r.requests).catch(() => []) : Promise.resolve([] as RequestRow[]),
      isAdmin ? api.admin.users().then(r => r.users).catch(() => []) : Promise.resolve([] as AdminUser[])]);
    setDocs(d); setReqs([...new Map([...mine, ...waiting, ...all].map(r => [r.id, r])).values()]); setPeople(users); setBusy(false);
  };
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away); return () => document.removeEventListener('mousedown', away);
  }, []);
  const terms = parseQuery(q);
  const has = terms.length > 0;
  const fd = has ? docs.filter(d => matches(d, terms, [{ key: 'name', label: 'Name', get: x => x.name }, { key: 'tags', label: 'Tag', aliases: ['tag'], get: x => x.tags }, { key: 'category_name', label: 'Category', aliases: ['category'], get: x => x.category_name }, { key: 'uploaded_by_name', label: 'By', aliases: ['by'], get: x => x.uploaded_by_name }, { key: 'created_at', label: 'Added', kind: 'date', get: x => x.created_at }])).slice(0, 8) : [];
  const fr = has ? reqs.filter(r => matches(r, terms, [{ key: 'label', label: 'Number', get: x => x.label }, { key: 'process_name', label: 'Form', get: x => x.process_name }, { key: 'summary', label: 'Summary', get: x => x.summary }, { key: 'submitted_by_name', label: 'By', aliases: ['by'], get: x => x.submitted_by_name }, { key: 'waiting_on', label: 'Waiting', get: x => x.waiting_on }, { key: 'submitted_at', label: 'Sent', kind: 'date', get: x => x.submitted_at }])).slice(0, 8) : [];
  const fp = has ? people.filter(p => matches(p, terms, [{ key: 'display_name', label: 'Name', get: x => x.display_name }, { key: 'email', label: 'Email', get: x => x.email }, { key: 'title', label: 'Title', get: x => x.title }, { key: 'department', label: 'Department', get: x => x.department }, { key: 'location', label: 'Location', get: x => x.location }])).slice(0, 8) : [];
  const none = has && !busy && !fd.length && !fr.length && !fp.length;
  const day = (s: string) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <div className="gsearch" ref={box} onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
      <label className="sr" htmlFor="gsearch">Search the whole portal</label>
      <input id="gsearch" type="search" value={q} placeholder={isAdmin ? 'Search documents, requests and people' : 'Search documents and requests'} autoComplete="off"
        onFocus={() => { load(); setOpen(true); }} onChange={e => { setQ(e.target.value); setOpen(true); }} />
      {open && has && <div className="gsearch-out" role="listbox" aria-label="Search results">
        {busy && <p className="note">Searching…</p>}
        {none && <p className="note">Nothing found. Try fewer words, or "an exact phrase".</p>}
        {fd.length > 0 && <><h2>Documents</h2>{fd.map(d => <button key={d.id} onClick={() => { openDocument(d).catch(() => undefined); setOpen(false); }}><b>{d.name}</b><small>{[d.category_name, d.tags.join(', '), day(d.created_at)].filter(Boolean).join(' · ')}</small></button>)}</>}
        {fr.length > 0 && <><h2>Requests</h2>{fr.map(r => <button key={r.id} onClick={() => { onRequest(r.id); setOpen(false); setQ(''); }}><b>{r.label} · {r.process_name}</b><small>{[r.submitted_by_name, r.summary, day(r.submitted_at)].filter(Boolean).join(' · ')}</small></button>)}</>}
        {fp.length > 0 && <><h2>People</h2>{fp.map(p => <button key={p.id} onClick={() => { onPeople(); setOpen(false); setQ(''); }}><b>{p.display_name}</b><small>{[p.email, p.title, p.department].filter(Boolean).join(' · ')}</small></button>)}</>}
      </div>}
    </div>
  );
}
