import { useEffect, useMemo, useState } from 'react';

/**
 * One search, filter, group and sort tool used on every list in the portal.
 * Search understands: plain words (all must match), "exact phrases", -word to leave something out,
 * field:value (tag:payroll, by:chris, type:pdf), after:2026-01-01 / before:2026-02-01, and size:>5mb.
 */
export interface Field<T> {
  key: string; label: string;
  get: (t: T) => string | number | string[] | null | undefined;
  kind?: 'text' | 'number' | 'date';
  aliases?: string[];        // other names usable in field:value
  filter?: boolean;          // offer a dropdown of this field's values
  group?: boolean;           // offer "Group by" on this field
  sort?: boolean;            // offer "Sort by" on this field (default true)
}
export interface Sort { key: string; dir: 'asc' | 'desc' }
interface Term { not: boolean; field: string | null; value: string }

export function parseQuery(q: string): Term[] {
  const out: Term[] = [];
  for (const m of q.matchAll(/(-?)(?:([A-Za-z_]+):)?(?:"([^"]*)"|(\S+))/g)) {
    const value = (m[3] ?? m[4] ?? '').toLowerCase();
    if (value) out.push({ not: m[1] === '-', field: m[2]?.toLowerCase() ?? null, value });
  }
  return out;
}
const texts = (v: unknown): string[] => v == null ? [] : Array.isArray(v) ? v.map(x => String(x).toLowerCase()) : [String(v).toLowerCase()];
const bytes = (s: string) => { const m = /^([\d.]+)\s*(kb|mb|gb|b)?$/.exec(s); return m ? Number(m[1]) * ({ b: 1, kb: 1024, mb: 1048576, gb: 1073741824 }[m[2] ?? 'b'] as number) : NaN; };
const monthOf = (v: unknown) => { const d = new Date(String(v)); return isNaN(+d) ? 'No date' : d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); };

export function matches<T>(item: T, terms: Term[], fields: Field<T>[]): boolean {
  return terms.every(t => {
    let hit: boolean;
    const dateField = fields.find(f => f.kind === 'date');
    if ((t.field === 'after' || t.field === 'before') && dateField) {
      const d = +new Date(String(dateField.get(item))), limit = +new Date(t.value);
      hit = !isNaN(d) && !isNaN(limit) && (t.field === 'after' ? d >= limit : d < limit + 86400000);
    } else if (t.field) {
      const f = fields.find(f => f.key.toLowerCase() === t.field || f.label.toLowerCase().split(' ')[0] === t.field || f.aliases?.includes(t.field!));
      if (!f) hit = fields.some(f => texts(f.get(item)).some(x => x.includes(`${t.field}:${t.value}`)));
      else if (f.kind === 'number' && /^[<>]/.test(t.value)) { const n = Number(f.get(item)), lim = bytes(t.value.slice(1)); hit = !isNaN(n) && !isNaN(lim) && (t.value[0] === '>' ? n > lim : n < lim); }
      else hit = texts(f.kind === 'date' ? monthOf(f.get(item)) + ' ' + String(f.get(item)) : f.get(item)).some(x => x.includes(t.value));
    } else hit = fields.some(f => f.kind !== 'number' && texts(f.get(item)).some(x => x.includes(t.value)));
    return t.not ? !hit : hit;
  });
}

export function compare<T>(a: T, b: T, f: Field<T> | undefined, dir: 'asc' | 'desc'): number {
  if (!f) return 0;
  const first = (v: unknown) => Array.isArray(v) ? v[0] : v;
  const x = first(f.get(a)), y = first(f.get(b));
  if (x == null || x === '') return y == null || y === '' ? 0 : 1;      // blanks always last
  if (y == null || y === '') return -1;
  const n = f.kind === 'number' ? Number(x) - Number(y) : f.kind === 'date' ? +new Date(String(x)) - +new Date(String(y)) : String(x).localeCompare(String(y), 'en', { sensitivity: 'base', numeric: true });
  return dir === 'asc' ? n : -n;
}

export interface Group<T> { name: string; items: T[] }

export function useFinder<T>(items: T[] | null, fields: Field<T>[], opts: { id: string; text?: string; onText?: (s: string) => void; sort?: Sort; onSort?: (s: Sort) => void; defaultSort?: Sort; placeholder?: string; pageSize?: number } ) {
  const [ownText, setOwnText] = useState('');
  const text = opts.text ?? ownText, setText = opts.onText ?? setOwnText;
  const [ownSort, setOwnSort] = useState<Sort>(opts.defaultSort ?? { key: fields[0].key, dir: 'asc' });
  const sort = opts.sort ?? ownSort, setSort = opts.onSort ?? setOwnSort;
  const [then, setThen] = useState('');
  const [groupBy, setGroupBy] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const dateField = fields.find(f => f.kind === 'date');
  const filterable = fields.filter(f => f.filter), groupable = fields.filter(f => f.group), sortable = fields.filter(f => f.sort !== false);

  const choices = useMemo(() => Object.fromEntries(filterable.map(f => [f.key, [...new Set((items ?? []).flatMap(i => { const v = f.get(i); return v == null || v === '' ? [] : Array.isArray(v) ? v.map(String) : [f.kind === 'date' ? monthOf(v) : String(v)]; }))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))])), [items]);

  const shown = useMemo(() => {
    if (!items) return null;
    const terms = parseQuery(text);
    const out = items.filter(i => matches(i, terms, fields)
      && Object.entries(picked).every(([k, v]) => { if (!v) return true; const f = fields.find(x => x.key === k)!, val = f.get(i); return Array.isArray(val) ? val.map(String).includes(v) : (f.kind === 'date' ? monthOf(val) : String(val ?? '')) === v; })
      && (!dateField || ((!from || +new Date(String(dateField.get(i))) >= +new Date(from)) && (!to || +new Date(String(dateField.get(i))) < +new Date(to) + 86400000))));
    const f1 = fields.find(f => f.key === sort.key), f2 = fields.find(f => f.key === then);
    return out.sort((a, b) => compare(a, b, f1, sort.dir) || compare(a, b, f2, 'asc'));
  }, [items, text, picked, from, to, sort.key, sort.dir, then]);

  // Long lists come a page at a time. A grouped list is not paged: its groups start folded instead.
  const [size, setSize] = useState(opts.pageSize ?? 50);
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [text, picked, from, to, size, groupBy]);
  const total = shown?.length ?? 0, pages = size ? Math.max(1, Math.ceil(total / size)) : 1, at = Math.min(page, pages - 1);
  const groups = useMemo((): Group<T>[] | null => {
    if (!shown) return null;
    const g = fields.find(f => f.key === groupBy);
    if (!g) return [{ name: '', items: size ? shown.slice(at * size, at * size + size) : shown }];
    const map = new Map<string, T[]>();
    for (const i of shown) {
      const v = g.get(i), names = v == null || v === '' || (Array.isArray(v) && !v.length) ? [`No ${g.label.toLowerCase()}`] : Array.isArray(v) ? v.map(String) : [g.kind === 'date' ? monthOf(v) : String(v)];
      for (const n of names) map.set(n, [...(map.get(n) ?? []), i]);
    }
    const list = [...map.entries()].map(([name, items]) => ({ name, items }));
    return g.kind === 'date' ? list : list.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }, [shown, groupBy, size, at]);

  useEffect(() => { if (groupBy && groups && total > 100) setClosed(new Set(groups.map(x => x.name))); }, [groupBy]);
  const pager = !groupBy && total > 25 ? (
    <div className="pager">
      <span className="note">{size ? `${at * size + 1} to ${Math.min(total, at * size + size)} of ${total}` : `All ${total}`}</span>
      {size > 0 && pages > 1 && <>
        <button type="button" className="btn sm alt" disabled={at === 0} onClick={() => setPage(0)} aria-label="First page">«</button>
        <button type="button" className="btn sm alt" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>
        <span className="note">Page {at + 1} of {pages}</span>
        <button type="button" className="btn sm alt" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button>
        <button type="button" className="btn sm alt" disabled={at >= pages - 1} onClick={() => setPage(pages - 1)} aria-label="Last page">»</button>
      </>}
      <label className="sr" htmlFor={`f-${opts.id}-size`}>Rows per page</label>
      <select id={`f-${opts.id}-size`} value={size} onChange={e => setSize(Number(e.target.value))}>
        {[25, 50, 100, 250].map(n => <option key={n} value={n}>{n} per page</option>)}<option value={0}>Show all</option>
      </select>
    </div>) : null;
  const active = Object.values(picked).filter(Boolean).length + (from ? 1 : 0) + (to ? 1 : 0) + (groupBy ? 1 : 0) + (then ? 1 : 0);
  const clear = () => { setPicked({}); setFrom(''); setTo(''); setGroupBy(''); setThen(''); setText(''); };
  const id = `f-${opts.id}`;

  const bar = (
    <div className="finder">
      <div className="finder-top">
        <label className="sr" htmlFor={`${id}-q`}>Search</label>
        <input id={`${id}-q`} type="search" value={text} onChange={e => setText(e.target.value)} placeholder={opts.placeholder ?? 'Search'} />
        <button type="button" className={`btn sm alt ${open ? 'on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>Filter, group, sort{active ? ` (${active})` : ''}</button>
        {(active > 0 || text) && <button type="button" className="link" onClick={clear}>Clear</button>}
      </div>
      {open && <div className="finder-panel form">
        {filterable.map(f => <div key={f.key} className="field">
          <label htmlFor={`${id}-${f.key}`}>{f.label}</label>
          <select id={`${id}-${f.key}`} value={picked[f.key] ?? ''} onChange={e => setPicked({ ...picked, [f.key]: e.target.value })}>
            <option value="">Any</option>{choices[f.key]?.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>)}
        {dateField && <>
          <div className="field"><label htmlFor={`${id}-from`}>{dateField.label} from</label><input id={`${id}-from`} type="date" value={from} onChange={e => setFrom(e.target.value)} /></div>
          <div className="field"><label htmlFor={`${id}-to`}>{dateField.label} to</label><input id={`${id}-to`} type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
        </>}
        {groupable.length > 0 && <div className="field"><label htmlFor={`${id}-g`}>Group by</label>
          <select id={`${id}-g`} value={groupBy} onChange={e => { setGroupBy(e.target.value); setClosed(new Set()); }}><option value="">No grouping</option>{groupable.map(f => <option key={f.key} value={f.key}>{f.kind === 'date' ? `${f.label} (month)` : f.label}</option>)}</select></div>}
        <div className="field"><label htmlFor={`${id}-s`}>Sort by</label>
          <select id={`${id}-s`} value={sort.key} onChange={e => setSort({ key: e.target.value, dir: sort.dir })}>{sortable.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></div>
        <div className="field"><label htmlFor={`${id}-d`}>Order</label>
          <select id={`${id}-d`} value={sort.dir} onChange={e => setSort({ key: sort.key, dir: e.target.value as 'asc' | 'desc' })}><option value="asc">A to Z, oldest, smallest first</option><option value="desc">Z to A, newest, largest first</option></select></div>
        <div className="field"><label htmlFor={`${id}-t`}>Then by</label>
          <select id={`${id}-t`} value={then} onChange={e => setThen(e.target.value)}><option value="">Nothing</option>{sortable.filter(f => f.key !== sort.key).map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></div>
        <p className="note tips">Search tips: "exact phrase" · -word leaves it out · {fields.filter(f => f.kind !== 'number' && f.kind !== 'date').slice(0, 3).map(f => `${f.aliases?.[0] ?? f.key.split('_')[0]}:word`).join(' · ')}{dateField ? ' · after:2026-01-01 · before:2026-02-01' : ''}{fields.some(f => f.kind === 'number') ? ` · ${fields.find(f => f.kind === 'number')!.aliases?.[0] ?? 'size'}:>5mb` : ''}</p>
      </div>}
    </div>
  );
  const isOpen = (name: string) => !closed.has(name);
  const toggle = (name: string) => setClosed(s => { const n = new Set(s); n.has(name) ? n.delete(name) : n.add(name); return n; });
  return { bar, pager, shown, groups, grouped: !!groupBy, isOpen, toggle, count: shown?.length ?? 0 };
}

/** The heading over one group, with a count; click to fold it away. */
export function GroupHead({ name, count, open, onToggle }: { name: string; count: number; open: boolean; onToggle: () => void }) {
  return <button type="button" className="grp-head" aria-expanded={open} onClick={onToggle}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} /></svg><b>{name}</b><span className="pill">{count}</span></button>;
}
