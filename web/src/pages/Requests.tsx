import { Fragment, useEffect, useState } from 'react';
import { Field, GroupHead, useFinder } from '../finder';
import { api, ApiError, FormField, FormProblems, Me, openDocument, Process, RequestDetail, RequestRow, uploadFile } from '../api';

const STATUS_NAME: Record<string, string> = { in_progress: 'In progress', complete: 'Complete', rejected: 'Rejected', cancelled: 'Cancelled', draft: 'Draft' };
const REQ_FIELDS: Field<RequestRow>[] = [
  { key: 'label', label: 'Number', get: r => r.label },
  { key: 'process_name', label: 'Form', aliases: ['form'], get: r => r.process_name, filter: true, group: true },
  { key: 'status', label: 'Status', get: r => STATUS_NAME[r.status] ?? r.status, filter: true, group: true },
  { key: 'submitted_by_name', label: 'Sent by', aliases: ['by', 'from'], get: r => r.submitted_by_name, filter: true, group: true },
  { key: 'waiting_on', label: 'Waiting on', aliases: ['waiting', 'on'], get: r => r.waiting_on, filter: true, group: true },
  { key: 'summary', label: 'Summary', get: r => r.summary, sort: false },
  { key: 'submitted_at', label: 'Sent', kind: 'date', get: r => r.submitted_at, filter: true, group: true },
  { key: 'total', label: 'Amount', kind: 'number', aliases: ['amount', 'total'], get: r => r.total },
];
const money = (n: number | null | undefined) => n == null ? '' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const daysSince = (iso: string | null) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : 0;
const say = (e: unknown, fallback: string) => e instanceof ApiError ? e.message : fallback;
const STATUS: Record<string, { text: string; cls: string }> = {
  in_progress: { text: 'In progress', cls: '' }, complete: { text: 'Complete', cls: 'ok' }, rejected: { text: 'Sent back', cls: 'warn' }, cancelled: { text: 'Cancelled', cls: '' }, draft: { text: 'Draft', cls: '' },
};
const DID: Record<string, string> = { submitted: 'Sent', approved: 'Approved', rejected: 'Sent back', recorded: 'Recorded', reassigned: 'Reassigned', cancelled: 'Cancelled', failed: 'Problem' };
type Box = 'waiting' | 'mine' | 'open';

export default function Requests({ me, startId = '', startNew = false }: { me: Me; startId?: string; startNew?: boolean }) {
  const staff = me.user.kind === 'staff';
  const seesAll = staff && (['manager', 'director', 'admin'].includes(me.user.role) || me.user.permissions.includes('executive_director'));
  const [box, setBox] = useState<Box>('waiting');
  const [rows, setRows] = useState<RequestRow[] | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(startId);
  const [processes, setProcesses] = useState<Process[] | null>(null);
  const [profile, setProfile] = useState<{ location: string | null }>({ location: null });
  const [picking, setPicking] = useState(startNew);
  const [filling, setFilling] = useState<Process | null>(null);
  const [sent, setSent] = useState('');

  const load = (b = box) => api.requests(b).then(r => { setRows(r.requests); setWaiting(r.waiting_on_me); setError(''); })
    .catch(e => setError(say(e, 'Requests could not be loaded. Check your connection and try again.')));
  useEffect(() => { setRows(null); load(box); }, [box]);
  useEffect(() => { if (!staff) { setProcesses([]); return; } api.processes().then(r => { setProcesses(r.processes); setProfile(r.profile); }).catch(() => setProcesses([])); }, []);

  const finder = useFinder(rows, REQ_FIELDS, { id: 'req', defaultSort: { key: 'submitted_at', dir: 'desc' }, placeholder: 'Search number, form, person, summary…' });
  if (openId) return <Detail id={openId} onBack={() => { setOpenId(''); load(); }} />;
  if (filling) return <Fill process={filling} profile={profile} onCancel={() => setFilling(null)}
    onSent={r => { setFilling(null); setPicking(false); setBox('mine'); load('mine');
      setSent(r.waiting_on_nobody ? `${r.label} was sent, but nobody is set up to approve it yet. Tell an Admin so they can assign it.` : `${r.label} was sent.`); }} />;

  return (
    <>
      <h1>Requests</h1>
      {sent && <p className="note" role="status">{sent}</p>}
      {processes && processes.length > 0 && !picking && <button className="btn" onClick={() => { setPicking(true); setSent(''); }}>New request</button>}
      {picking && processes === null && <p className="note">Loading…</p>}
      {picking && processes?.length === 0 && <div className="card note">There is nothing you can send yet. Ask an Admin to switch a form on for you.</div>}
      {picking && processes && processes.length > 0 && <div className="card form">
        <b>What do you need to send?</b>
        <div className="list">{processes!.map(p => (
          <button key={p.key} className="row pick" onClick={() => setFilling(p)}><div className="m"><b>{p.name}</b>{p.description && <small>{p.description}</small>}</div></button>
        ))}</div>
        <button className="btn alt" onClick={() => setPicking(false)}>Close</button>
      </div>}
      <div className="chips">
        <button className={`chip ${box === 'waiting' ? 'on' : ''}`} onClick={() => setBox('waiting')}>Waiting on me ({waiting})</button>
        {staff && <button className={`chip ${box === 'mine' ? 'on' : ''}`} onClick={() => setBox('mine')}>Sent by me</button>}
        {seesAll && <button className={`chip ${box === 'open' ? 'on' : ''}`} onClick={() => setBox('open')}>All open</button>}
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {rows === null && !error && <p className="note">Loading…</p>}
      {rows?.length === 0 && <div className="card note">{box === 'waiting' ? 'Nothing is waiting on you.' : box === 'mine' ? 'You have not sent any requests yet.' : 'Nothing is open.'}</div>}
      {rows !== null && rows.length > 0 && finder.bar}
      {rows !== null && rows.length > 0 && finder.count === 0 && <div className="card note">Nothing matches. Change the search or the filters, or choose Clear.</div>}
      {finder.groups?.map(g => <Fragment key={g.name}>
      {finder.grouped && <GroupHead name={g.name} count={g.items.length} open={finder.isOpen(g.name)} onToggle={() => finder.toggle(g.name)} />}
      {finder.isOpen(g.name) && <div className="list">
        {g.items.map(r => {
          const late = r.status === 'in_progress' ? daysSince(r.waiting_since) : 0;
          return (
            <button key={r.id} className="row pick" onClick={() => setOpenId(r.id)} aria-label={`Open ${r.label}`}>
              <div className="m">
                <b>{r.label} · {r.process_name}</b>
                <small>{[box !== 'mine' && r.submitted_by_name, r.summary, money(r.total), day(r.submitted_at)].filter(Boolean).join(' · ')}</small>
                {r.status === 'in_progress'
                  ? <small>{r.step_name}: waiting on {r.waiting_on}{late >= 1 ? ` for ${late} ${late === 1 ? 'day' : 'days'}` : ''}</small>
                  : <span className={`pill ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>}
                {late >= (me.org.pending_reminder_days ?? 2) && <span className="pill warn">Waiting {late} {late === 1 ? 'day' : 'days'}</span>}
              </div>
            </button>
          );
        })}
      </div>}
      </Fragment>)}
      {finder.pager}
    </>
  );
}

// ---------------------------------------------------------------- filling in a form

type Values = Record<string, string>;
interface FileState { name: string; progress: number; error?: string }

function Input({ f, id, value, onChange, process, files, names, onFile, problem }: { f: FormField; id: string; value: string; onChange: (v: string) => void; process: Process;
  files: Record<string, FileState>; names: Record<string, string>; onFile: (file: File) => void; problem?: string }) {
  const kind = f.kind ?? 'text';
  const common = { id, value, 'aria-invalid': !!problem, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => onChange(e.target.value) };
  const items = f.list ? process.lists[f.list] ?? [] : [];
  return (
    <div className="field">
      <label htmlFor={id}>{f.label}{!f.required && !f.required_when && ' (optional)'}</label>
      {kind === 'long_text' ? <textarea rows={3} {...common} />
        : kind === 'choice' ? <select {...common}><option value="">Choose</option>{f.choices!.map(c => <option key={c}>{c}</option>)}</select>
        : kind === 'list' ? (items.length
            ? <select {...common}><option value="">Choose</option>{items.map(i => <option key={i.id} value={i.id}>{i.label}</option>)}</select>
            : <p className="note">Nothing has been added to this list yet. Ask an Admin to add it under Admin, Lists.</p>)
        : kind === 'file' ? <>
            {value ? <p className="note">Attached: {names[value] ?? 'file'} <button type="button" className="link" onClick={() => onChange('')}>Remove</button></p>
              : <input id={id} type="file" accept="image/*,application/pdf" disabled={!!files[id] && !files[id].error} onChange={e => e.target.files?.[0] && onFile(e.target.files[0])} />}
            {files[id] && !value && !files[id].error && <progress value={files[id].progress} max={1} aria-label={`Attaching ${files[id].name}`} />}
            {files[id]?.error && <p className="err" role="alert">{files[id].error}</p>}
          </>
        : <input {...common} type={kind === 'date' ? 'date' : kind === 'datetime' ? 'datetime-local' : 'text'} inputMode={kind === 'money' || kind === 'number' ? 'decimal' : undefined}
            placeholder={kind === 'money' ? '0.00' : undefined} />}
      {problem && <p className="err" role="alert">{problem}</p>}
    </div>
  );
}

function Fill({ process, profile, onCancel, onSent }: { process: Process; profile: { location: string | null }; onCancel: () => void; onSent: (r: { id: string; label: string; waiting_on_nobody: boolean }) => void }) {
  const form = process.form;
  const start = (): Values => Object.fromEntries(form.fields.filter(f => f.default_from_profile === 'location' && f.list)
    .map(f => [f.key, process.lists[f.list!]?.find(i => i.label === profile.location)?.id ?? '']));
  const [fields, setFields] = useState<Values>(start);
  const [lines, setLines] = useState<Values[]>(form.lines ? [{}] : []);
  const [files, setFiles] = useState<Record<string, FileState>>({});   // uploads in flight, by input
  const [names, setNames] = useState<Record<string, string>>({});       // finished attachments, by document id
  const [problems, setProblems] = useState<{ path: string; message: string }[]>([]);
  const [error, setError] = useState('');
  const [duplicate, setDuplicate] = useState('');
  const [busy, setBusy] = useState(false);
  const problemAt = (path: string) => problems.find(p => p.path === path)?.message.replace(/^[^:]+ \d+: /, '');
  const fixed = (path: string) => setProblems(ps => ps.filter(p => p.path !== path));   // a field that has been changed stops showing its old problem
  const uploading = Object.values(files).some(f => f.progress < 1 && !f.error);

  async function attach(id: string, file: File, set: (docId: string) => void) {
    if (!process.upload_category_id) { setFiles(s => ({ ...s, [id]: { name: file.name, progress: 0, error: 'This form has nowhere to keep attachments yet. Tell an Admin.' } })); return; }
    setFiles(s => ({ ...s, [id]: { name: file.name, progress: 0 } }));
    try {
      const doc = await uploadFile(file, { categoryId: process.upload_category_id, allowDuplicate: true, onProgress: p => setFiles(s => ({ ...s, [id]: { name: file.name, progress: Math.min(p, 0.99) } })) });
      // Once attached, the file is tracked by its document id, so removing a line above it cannot mix files up.
      setNames(s => ({ ...s, [doc.id]: file.name })); setFiles(s => { const n = { ...s }; delete n[id]; return n; }); set(doc.id);
    } catch (e) { setFiles(s => ({ ...s, [id]: { name: file.name, progress: 0, error: say(e, 'The file did not attach. Check your connection and pick it again.') } })); }
  }

  const n = (v: string | undefined) => Number(String(v ?? '').replace(/[$,\s]/g, '')) || 0;
  const total = form.total?.sum ? lines.reduce((t, l) => t + n(l[form.total!.sum!.slice(6)]), 0)
    : form.total?.sum_product ? lines.reduce((t, l) => t + n(l[form.total!.sum_product![0].slice(6)]) * n(l[form.total!.sum_product![1].slice(6)]), 0) : null;
  const calc = (f: FormField) => {
    const m = /^hours_between\((\w+),\s*(\w+)\)$/.exec(f.formula ?? ''); if (!m || !fields[m[1]] || !fields[m[2]]) return '';
    const h = (Date.parse(fields[m[2]]) - Date.parse(fields[m[1]])) / 3_600_000; return isNaN(h) ? '' : `${Math.round(h * 100) / 100}`;
  };

  async function send(anyway = false) {
    setBusy(true); setError(''); setProblems([]); setDuplicate('');
    try { onSent(await api.sendRequest(process.key, { fields, lines }, anyway)); }
    catch (e) {
      if (e instanceof FormProblems && e.duplicate) setDuplicate(e.message);
      else if (e instanceof FormProblems) { setProblems(e.problems); setError(e.problems.length === 1 ? e.problems[0].message : `${e.problems.length} things need fixing. They are marked below.`); window.scrollTo(0, 0); }
      else setError(say(e, 'The request did not send. Check your connection and try again.'));
      setBusy(false);
    }
  }

  return (
    <form className="card form" onSubmit={e => { e.preventDefault(); send(); }} noValidate>
      <h1>{process.name}</h1>
      {error && <p className="err" role="alert">{error}</p>}
      {problemAt('rules') && <p className="err" role="alert">{problemAt('rules')}</p>}
      {form.fields.map(f => f.kind === 'calculated'
        ? <p key={f.key} className="note">{f.label}: <b>{calc(f) || 'filled in for you'}</b></p>
        : (!f.required_when || fields[f.required_when.field] === f.required_when.equals) &&
          <Input key={f.key} f={f} id={`f-${f.key}`} value={fields[f.key] ?? ''} process={process} files={files} names={names} problem={problemAt(`fields.${f.key}`)}
            onChange={v => { setFields(s => ({ ...s, [f.key]: v })); fixed(`fields.${f.key}`); fixed('rules'); }} onFile={file => attach(`f-${f.key}`, file, id => { setFields(s => ({ ...s, [f.key]: id })); fixed(`fields.${f.key}`); })} />)}

      {form.lines && <>
        {lines.map((l, i) => (
          <fieldset key={i} className="line">
            <legend>{form.lines!.label} {i + 1}</legend>
            {form.lines!.fields.map(f => {
              const header = form.fields.find(h => h.copies_to_lines && h.key === f.key);
              return <Input key={f.key} f={header ? { ...f, label: `${f.label} (leave blank to use the one above)` } : f} id={`l${i}-${f.key}`} value={l[f.key] ?? ''} process={process} files={files} names={names}
                problem={problemAt(`lines.${i}.${f.key}`)} onChange={v => { setLines(s => s.map((x, j) => j === i ? { ...x, [f.key]: v } : x)); fixed(`lines.${i}.${f.key}`); }}
                onFile={file => attach(`l${i}-${f.key}`, file, id => { setLines(s => s.map((x, j) => j === i ? { ...x, [f.key]: id } : x)); fixed(`lines.${i}.${f.key}`); })} />;
            })}
            {lines.length > (form.lines!.min ?? 0) && <button type="button" className="btn sm alt" disabled={busy || uploading} onClick={() => { setLines(s => s.filter((_, j) => j !== i)); setProblems(ps => ps.filter(p => !p.path.startsWith('lines.'))); }}>Remove this {form.lines!.label.toLowerCase()}</button>}
          </fieldset>
        ))}
        {problemAt('lines') && <p className="err" role="alert">{problemAt('lines')}</p>}
        <button type="button" className="btn alt" disabled={busy} onClick={() => { setLines(s => [...s, {}]); fixed('lines'); }}>Add another {form.lines.label.toLowerCase()}</button>
      </>}
      {total != null && <p className="total">Total <b>{money(total)}</b></p>}
      {duplicate && <div className="card"><p className="note">{duplicate}</p>
        <div className="btns"><button type="button" className="btn" disabled={busy} onClick={() => send(true)}>Send it anyway</button><button type="button" className="btn alt" onClick={() => setDuplicate('')}>Go back</button></div></div>}
      {!duplicate && <button className="btn" disabled={busy || uploading}>{busy ? 'Sending…' : uploading ? 'Attaching files…' : 'Send'}</button>}
      <button type="button" className="btn alt" disabled={busy} onClick={onCancel}>Cancel</button>
    </form>
  );
}

// ---------------------------------------------------------------- one request

const show = (v: any) => v == null || v === '' ? '' : typeof v === 'object' ? v.label : String(v);

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const [r, setR] = useState<RequestDetail | null>(null);
  const [error, setError] = useState('');
  const [comment, setComment] = useState('');
  const [rec, setRec] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState<{ id: string; display_name: string }[] | null>(null);
  const [to, setTo] = useState('');
  const [opening, setOpening] = useState('');
  const load = () => api.request(id).then(d => { setR(d); setError(''); }).catch(e => setError(say(e, 'The request could not be loaded. Check your connection and try again.')));
  useEffect(() => { load(); }, [id]);

  async function run(work: () => Promise<unknown>, fallback: string) {
    setBusy(true); setError('');
    try { await work(); setComment(''); setRec({}); setPeople(null); await load(); }
    catch (e) { setError(say(e, fallback)); }
    setBusy(false);
  }
  const value = (f: FormField, from: Record<string, any>) => f.kind === 'file' ? null : f.kind === 'money' ? money(from[f.key]) : f.kind === 'date' && from[f.key] ? day(`${from[f.key]}T12:00:00`) : f.kind === 'datetime' && from[f.key]
    ? new Date(from[f.key]).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : show(from[f.key]);

  if (!r) return <><h1>Request</h1>{error ? <p className="err" role="alert">{error}</p> : <p className="note">Loading…</p>}<button className="btn alt" onClick={onBack}>Back</button></>;
  return (
    <>
      <h1>{r.label}</h1>
      <p className="note">{r.process_name} · {r.submitted_by_name} · {day(r.submitted_at)}</p>
      <div className="chips">
        <span className={`pill ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>
        {r.steps.map(s => <span key={s.position} className={`pill ${s.state === 'done' ? 'ok' : s.state === 'now' ? 'warn' : ''}`}>{s.state === 'done' ? '✓ ' : ''}{s.name}</span>)}
      </div>
      {r.waiting_on && <p className="note">Waiting on <b>{r.waiting_on}</b></p>}
      {error && <p className="err" role="alert">{error}</p>}

      <div className="detail">
      {r.act && <div className="card form d-act">
        <b>{r.act.name}</b>
        {r.act.posts_to_bamboohr && <p className="note">Post to BambooHR adds this time to the person's timesheet there. If BambooHR refuses, nothing changes here and you are told why.</p>}
        {r.act.fields.map(f => <div key={f.key} className="form bare">
          <label htmlFor={`a-${f.key}`}>{f.label}</label>
          <input id={`a-${f.key}`} type={f.kind === 'date' ? 'date' : 'text'} value={rec[f.key] ?? ''} onChange={e => setRec(s => ({ ...s, [f.key]: e.target.value }))} />
        </div>)}
        <label htmlFor="a-comment">Comment (needed if you send it back)</label>
        <textarea id="a-comment" rows={2} value={comment} onChange={e => setComment(e.target.value)} />
        <div className="btns">
          <button className="btn" disabled={busy} onClick={() => run(() => api.actOnRequest(r.id, r.act!.kind === 'approve' ? 'approve' : 'record', comment, rec), 'That did not save. Try again.')}>{r.act.kind === 'approve' ? 'Approve' : r.act.posts_to_bamboohr ? 'Post to BambooHR' : 'Mark as done'}</button>
          {r.act.posts_to_bamboohr && <button className="btn alt" disabled={busy} onClick={() => run(() => api.actOnRequest(r.id, 'record', comment, rec, true), 'That did not save. Try again.')}>I entered it by hand</button>}
          <button className="btn alt" disabled={busy} onClick={() => run(() => api.actOnRequest(r.id, 'reject', comment), 'That did not save. Try again.')}>Send back</button>
        </div>
      </div>}

      <div className="d-data">
      <div className="card">
        <dl className="kv">
          {r.form.fields.map(f => value(f, r.data.fields) ? <div key={f.key} style={{ display: 'contents' }}><dt>{f.label}</dt><dd>{value(f, r.data.fields)}</dd></div> : null)}
          {r.total != null && <><dt>Total</dt><dd><b>{money(r.total)}</b></dd></>}
        </dl>
        {r.form.lines && r.data.lines.map((l, i) => (
          <dl key={i} className="kv line"><dt><b>{r.form.lines!.label} {i + 1}</b></dt><dd />
            {r.form.lines!.fields.map(f => value(f, l) ? <div key={f.key} style={{ display: 'contents' }}><dt>{f.label}</dt><dd>{value(f, l)}</dd></div> : null)}
          </dl>
        ))}
      </div>

      {r.documents.length > 0 && <><h2>Attachments</h2><div className="list">{r.documents.map(d => (
        <div key={d.id} className="row"><div className="m"><b>{d.name}</b>{d.record && <small>The PDF copy of this request</small>}</div>
          <button className="btn sm alt" disabled={opening === d.id} onClick={async () => { setOpening(d.id); try { await openDocument(d); } catch (e) { setError(say(e, 'The file could not be opened.')); } setOpening(''); }}
            aria-label={`Open ${d.name}`}>{opening === d.id ? 'Opening…' : 'Open'}</button></div>
      ))}</div></>}

      </div>
      <div className="d-hist">
      {r.can_file_record && <button className="btn alt" disabled={busy} onClick={() => run(() => api.fileRecord(r.id), 'The PDF copy could not be filed. Try again in a minute.')}>File the PDF copy</button>}
      <h2>What has happened</h2>
      <div className="list">{r.events.map((e, i) => (
        <div key={i} className="row"><div className="m">
          <b>{DID[e.action] ?? e.action}{e.step ? `: ${e.step}` : ''}</b>
          <small>{[e.by, new Date(e.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · ')}</small>
          {e.comment && <small>“{e.comment}”</small>}
          {e.data && <small>{Object.values(e.data).map(v => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? day(`${v}T12:00:00`) : show(v)).join(' · ')}</small>}
        </div></div>
      ))}</div>

      {r.can_reassign && (people === null
        ? <button className="btn alt" disabled={busy} onClick={() => api.requestPeople().then(p => setPeople(p.people)).catch(e => setError(say(e, 'The staff list could not be loaded.')))}>Hand to someone else</button>
        : <div className="card form">
            <label htmlFor="r-to">Hand this request to</label>
            <select id="r-to" value={to} onChange={e => setTo(e.target.value)}><option value="">Choose a person</option>{people.map(p => <option key={p.id} value={p.id}>{p.display_name}</option>)}</select>
            <div className="btns"><button className="btn" disabled={busy || !to} onClick={() => run(() => api.reassignRequest(r.id, to), 'That did not save. Try again.')}>Hand over</button>
              <button className="btn alt" onClick={() => setPeople(null)}>Never mind</button></div>
          </div>)}
      {r.can_cancel && <button className="btn alt" disabled={busy} onClick={() => run(() => api.cancelRequest(r.id), 'That did not save. Try again.')}>Cancel this request</button>}
      <button className="btn alt" onClick={onBack}>Back</button>
      </div>
      </div>
    </>
  );
}
