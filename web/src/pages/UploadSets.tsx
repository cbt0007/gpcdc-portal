import { useEffect, useRef, useState } from 'react';
import { api, ApiError, Category, DuplicateError, SetInput, UploadSet, uploadFile } from '../api';

const msg = (e: unknown, fallback: string) => e instanceof ApiError ? e.message : fallback;
type Placed = { file: File; slotId: string; state: 'ready' | 'uploading' | 'done' | 'duplicate' | 'failed'; progress: number; message?: string };

/** Upload sets: pick the files once, and each one is named, tagged and filed where it belongs. */
export default function UploadSets({ categories, onClose, onUploaded }: { categories: Category[]; onClose: () => void; onUploaded: () => void }) {
  const [sets, setSets] = useState<UploadSet[] | null>(null);
  const [canCreate, setCanCreate] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<UploadSet | null>(null);
  const [editing, setEditing] = useState<UploadSet | 'new' | null>(null);

  const load = () => api.uploadSets().then(r => { setSets(r.sets); setCanCreate(r.can_create); setError(''); }).catch(e => setError(msg(e, 'Upload sets could not be loaded.')));
  useEffect(() => { load(); }, []);

  if (editing) return <SetEditor set={editing === 'new' ? null : editing} categories={categories.filter(c => c.can_upload)}
    onDone={saved => { setEditing(null); if (saved) load(); }} />;
  if (open) return <RunSet set={open} onDone={uploaded => { setOpen(null); load(); if (uploaded) onUploaded(); }} />;

  return (
    <div className="card form">
      <b>Upload a set</b>
      <p className="note">A set is a group of files you upload together on a regular basis. Pick the files and each one is named, tagged and filed for you.</p>
      {error && <p className="err" role="alert">{error}</p>}
      {sets === null && !error && <p className="note">Loading…</p>}
      {sets?.length === 0 && <p className="note">No upload sets yet.{canCreate ? ' Make one for anything you upload on a schedule.' : ''}</p>}
      <div className="list">
        {sets?.map(s => {
          const blocked = s.slots.find(x => !x.can_upload);
          return (
            <div key={s.id} className="row">
              <div className="m"><b>{s.name}</b>
                <small>{s.slots.length} {s.slots.length === 1 ? 'file' : 'files'}{s.last_period ? ` · Last uploaded for ${s.last_period}${s.last_run_by ? ` by ${s.last_run_by}` : ''}` : ' · Not uploaded yet'}</small>
                {s.description && <small>{s.description}</small>}
                {blocked && <small>You cannot file in {blocked.category_name} yet. An Admin has to give you access to that category first.</small>}
                <div className="chips">
                  <button className="btn sm" disabled={!!blocked} onClick={() => setOpen(s)}>Upload</button>
                  {s.can_manage && <button className="btn sm alt" onClick={() => setEditing(s)}>Change</button>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="chips">
        {canCreate && <button className="btn sm alt" onClick={() => setEditing('new')}>New set</button>}
        <button className="btn sm alt" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

function RunSet({ set, onDone }: { set: UploadSet; onDone: (uploaded: boolean) => void }) {
  const [period, setPeriod] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [runId, setRunId] = useState('');
  const [placed, setPlaced] = useState<Record<string, Placed>>({});      // by slot id
  const [loose, setLoose] = useState<File[]>([]);                        // picked files with no slot yet
  const [repeat, setRepeat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ filled: number; missing: string[] } | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  async function sort() {
    if (!period.trim()) { setError('Enter the period these files are for.'); return; }
    if (!files.length) { setError('Pick the files to upload.'); return; }
    setBusy(true); setError('');
    try {
      const r = await api.startSetRun(set.id, period, files.map(f => f.name));
      const next: Record<string, Placed> = {}, left: File[] = [];
      r.matches.forEach((m, i) => { if (m.slot_id) next[m.slot_id] = { file: files[i], slotId: m.slot_id, state: 'ready', progress: 0 }; else left.push(files[i]); });
      setRunId(r.run_id); setPlaced(next); setLoose(left); setRepeat(r.already_run_for_period);
    } catch (e) { setError(msg(e, 'The files could not be sorted. Check your connection and try again.')); }
    setBusy(false);
  }

  function place(slotId: string, name: string) {
    const file = loose.find(f => f.name === name); if (!file) return;
    setLoose(l => l.filter(f => f !== file));
    setPlaced(p => ({ ...p, [slotId]: { file, slotId, state: 'ready', progress: 0 } }));
  }
  function unplace(slotId: string) {
    const p = placed[slotId]; if (!p || p.state === 'done' || p.state === 'uploading') return;
    setLoose(l => [...l, p.file]);
    setPlaced(all => { const n = { ...all }; delete n[slotId]; return n; });
  }
  const patch = (slotId: string, change: Partial<Placed>) => setPlaced(p => ({ ...p, [slotId]: { ...p[slotId], ...change } }));

  async function send(p: Placed, allowDuplicate = false) {
    patch(p.slotId, { state: 'uploading', progress: 0, message: undefined });
    try {
      await uploadFile(p.file, { runId, slotId: p.slotId, allowDuplicate, onProgress: f => patch(p.slotId, { progress: f }) });
      patch(p.slotId, { state: 'done', progress: 1 });
    } catch (e) {
      if (e instanceof DuplicateError) patch(p.slotId, { state: 'duplicate', message: e.message });
      else patch(p.slotId, { state: 'failed', message: msg(e, 'The upload stopped. Check your connection and try again.') });
    }
  }
  async function uploadAll() {
    setBusy(true); setError('');
    for (const p of Object.values(placed).filter(x => x.state === 'ready' || x.state === 'failed')) await send(p);
    setBusy(false);
  }
  async function finish() {
    setBusy(true);
    try { const r = await api.completeSetRun(runId); setResult({ filled: r.filled, missing: r.missing }); }
    catch (e) { setError(msg(e, 'The upload could not be closed. Your files are saved.')); }
    setBusy(false);
  }

  if (result) return (
    <div className="card form">
      <b>{set.name}: {period}</b>
      <p>{result.filled} of {set.slots.length} {set.slots.length === 1 ? 'file' : 'files'} uploaded and filed.</p>
      {result.missing.length > 0 && <p className="note">Not uploaded: {result.missing.join('; ')}. Open the set again with the same period to add them.</p>}
      <button className="btn" onClick={() => onDone(result.filled > 0)}>Done</button>
    </div>
  );

  const values = Object.values(placed);
  const waiting = values.filter(p => p.state === 'ready' || p.state === 'failed').length;
  const anyDone = values.some(p => p.state === 'done');

  return (
    <div className="card form">
      <b>{set.name}</b>
      {!runId ? <>
        <label htmlFor="s-period">Period</label>
        <input id="s-period" value={period} onChange={e => setPeriod(e.target.value)} placeholder={set.period_hint ?? 'For example 2026-12'} disabled={busy} />
        {set.last_period && <p className="note">Last uploaded for {set.last_period}.</p>}
        <label htmlFor="s-files">Files ({set.slots.length} expected)</label>
        <input id="s-files" ref={picker} type="file" multiple onChange={e => setFiles([...(e.target.files ?? [])])} disabled={busy} />
        {error && <p className="err" role="alert">{error}</p>}
        <div className="chips">
          <button className="btn" disabled={busy} onClick={sort}>{busy ? 'Sorting…' : 'Sort files'}</button>
          <button className="btn alt" disabled={busy} onClick={() => onDone(false)}>Back</button>
        </div>
      </> : <>
        <p className="note">Period: {period}. Check that each file is in the right place, then upload.</p>
        {repeat && <p className="note">This set was already uploaded for {period}. Files you add now are filed alongside the earlier ones.</p>}
        <div className="list" aria-live="polite">
          {set.slots.map(s => {
            const p = placed[s.id];
            return (
              <div key={s.id} className="row">
                <div className="m">
                  <b>{s.label}</b>
                  <small>Files in {s.category_name}{s.required ? '' : ' · Optional'}</small>
                  {!p && (loose.length ? <>
                    <label className="note" htmlFor={`slot-${s.id}`}>No file matched. Choose one:</label>
                    <select id={`slot-${s.id}`} value="" onChange={e => place(s.id, e.target.value)} disabled={busy}>
                      <option value="">Leave empty</option>
                      {loose.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                    </select>
                  </> : <span className="pill warn">No file</span>)}
                  {p && <small>{p.file.name}{p.state === 'uploading' ? ` · Uploading ${Math.round(p.progress * 100)}%` : ''}</small>}
                  {p?.state === 'uploading' && <progress value={p.progress} max={1} aria-label={`Uploading ${s.label}`} />}
                  {p?.state === 'ready' && <div className="chips"><button className="btn sm alt" disabled={busy} onClick={() => unplace(s.id)}>Not this file</button></div>}
                  {p?.state === 'done' && <span className="pill ok">Uploaded</span>}
                  {p?.state === 'duplicate' && <>
                    <p className="note">{p.message} Upload it again anyway?</p>
                    <div className="chips">
                      <button className="btn sm alt" disabled={busy} onClick={async () => { setBusy(true); await send(p, true); setBusy(false); }}>Upload anyway</button>
                      <button className="btn sm alt" disabled={busy} onClick={() => unplace(s.id)}>Skip</button>
                    </div>
                  </>}
                  {p?.state === 'failed' && <p className="err" role="alert">{p.message}</p>}
                </div>
              </div>
            );
          })}
        </div>
        {loose.length > 0 && <p className="note">Not placed, and will not be uploaded: {loose.map(f => f.name).join('; ')}</p>}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="chips">
          {waiting > 0 && <button className="btn" disabled={busy} onClick={uploadAll}>{busy ? 'Uploading…' : `Upload ${waiting} ${waiting === 1 ? 'file' : 'files'}`}</button>}
          <button className={waiting > 0 ? 'btn alt' : 'btn'} disabled={busy} onClick={anyDone ? finish : async () => { await api.completeSetRun(runId).catch(() => undefined); onDone(false); }}>{anyDone ? 'Finish' : 'Cancel'}</button>
        </div>
      </>}
    </div>
  );
}

type Row = { label: string; category_id: string; words: string; tags: string; required: boolean };
const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

function SetEditor({ set, categories, onDone }: { set: UploadSet | null; categories: Category[]; onDone: (saved: boolean) => void }) {
  const [name, setName] = useState(set?.name ?? '');
  const [description, setDescription] = useState(set?.description ?? '');
  const [hint, setHint] = useState(set?.period_hint ?? '');
  const [rows, setRows] = useState<Row[]>(set?.slots.map(s => ({ label: s.label, category_id: s.category_id, words: s.match_words.join(', '), tags: s.tags.join(', '), required: s.required }))
    ?? [{ label: '', category_id: '', words: '', tags: '', required: true }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = (i: number, c: Partial<Row>) => setRows(r => r.map((x, j) => j === i ? { ...x, ...c } : x));

  async function save() {
    setBusy(true); setError('');
    const input: SetInput = { name, description, period_hint: hint, min_role: null,
      slots: rows.map(r => ({ label: r.label, category_id: r.category_id, match_words: list(r.words), tags: list(r.tags), required: r.required })) };
    try { await api.saveUploadSet(input, set?.id); onDone(true); }
    catch (e) { setError(msg(e, 'The set could not be saved. Check your connection and try again.')); setBusy(false); }
  }
  async function switchOff() {
    if (!set) return;
    setBusy(true);
    try { await api.switchOffUploadSet(set.id); onDone(true); }
    catch (e) { setError(msg(e, 'The set could not be switched off.')); setBusy(false); }
  }

  return (
    <div className="card form">
      <b>{set ? 'Change upload set' : 'New upload set'}</b>
      <label htmlFor="e-name">Name</label>
      <input id="e-name" value={name} onChange={e => setName(e.target.value)} placeholder="Payroll run" />
      <label htmlFor="e-desc">What it is for (optional)</label>
      <input id="e-desc" value={description} onChange={e => setDescription(e.target.value)} />
      <label htmlFor="e-hint">What to enter for the period (optional)</label>
      <input id="e-hint" value={hint} onChange={e => setHint(e.target.value)} placeholder="Pay period end date" />
      {rows.map((r, i) => (
        <div key={i} className="card form">
          <b>File {i + 1}</b>
          <label htmlFor={`e-l${i}`}>Name</label>
          <input id={`e-l${i}`} value={r.label} onChange={e => change(i, { label: e.target.value })} placeholder="Payroll Summary, General" />
          <label htmlFor={`e-c${i}`}>File it in</label>
          <select id={`e-c${i}`} value={r.category_id} onChange={e => change(i, { category_id: e.target.value })}>
            <option value="">Choose a category</option>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            {r.category_id && !categories.some(c => c.id === r.category_id) && <option value={r.category_id}>(current category)</option>}
          </select>
          <label htmlFor={`e-w${i}`}>Words in the file's name that identify it (separate with commas)</label>
          <input id={`e-w${i}`} value={r.words} onChange={e => change(i, { words: e.target.value })} placeholder="summary, general" />
          <label htmlFor={`e-t${i}`}>Tags (optional)</label>
          <input id={`e-t${i}`} value={r.tags} onChange={e => change(i, { tags: e.target.value })} placeholder="Payroll, Summary" />
          <label className="check"><input type="checkbox" checked={r.required} onChange={e => change(i, { required: e.target.checked })} /> Expected every time</label>
          {rows.length > 1 && <button className="btn sm alt" onClick={() => setRows(x => x.filter((_, j) => j !== i))}>Remove file {i + 1}</button>}
        </div>
      ))}
      <button className="btn sm alt" onClick={() => setRows(r => [...r, { label: '', category_id: '', words: '', tags: '', required: true }])}>Add another file</button>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="chips">
        <button className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save set'}</button>
        <button className="btn alt" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
        {set && <button className="btn alt" disabled={busy} onClick={switchOff}>Switch this set off</button>}
      </div>
    </div>
  );
}
