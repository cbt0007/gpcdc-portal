import { useEffect, useRef, useState } from 'react';
import Import from './Import';
import { api, ApiError, cancelUpload, Category, Doc, DuplicateError, openDocument, StoppedError, uploadFile } from '../api';

type Job = { key: number; file: File; state: 'ready' | 'uploading' | 'done' | 'duplicate' | 'failed'; progress: number; message?: string; tags: string; uploadId?: string };
const tagList = (s: string) => s.split(',').map(t => t.trim()).filter(Boolean);
const size = (n: number | null) => n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;
let nextKey = 1;

export default function Documents({ startCategory = '', importResult = '' }: { startCategory?: string; importResult?: string }) {
  const [showImport, setShowImport] = useState(!!importResult);
  const [cats, setCats] = useState<Category[]>([]);
  const [cat, setCat] = useState(startCategory);
  const [q, setQ] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  const [showUpload, setShowUpload] = useState(false);
  const [target, setTarget] = useState('');
  const [tags, setTags] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const [told, setTold] = useState('');
  const [telling, setTelling] = useState(false);

  const uploadable = cats.filter(c => c.can_upload);
  const loadCats = () => api.categories().then(r => setCats(r.categories)).catch(e => setError(e instanceof ApiError ? e.message : 'Categories could not be loaded.'));
  const loadDocs = () => api.documents(cat || undefined, q.trim() || undefined).then(r => { setDocs(r.documents); setError(''); })
    .catch(e => setError(e instanceof ApiError ? e.message : 'Documents could not be loaded.'));

  useEffect(() => { loadCats(); }, []);
  useEffect(() => { const t = setTimeout(loadDocs, 250); return () => clearTimeout(t); }, [cat, q]);

  const patch = (key: number, change: Partial<Job>) => setJobs(js => js.map(j => j.key === key ? { ...j, ...change } : j));

  async function send(job: Job, allowDuplicate = false) {
    patch(job.key, { state: 'uploading', progress: 0, message: undefined });
    try {
      await uploadFile(job.file, { categoryId: target, allowDuplicate, resumeId: job.uploadId, tags: [...tagList(tags), ...tagList(job.tags)],
        onProgress: f => patch(job.key, { progress: f }) });
      patch(job.key, { state: 'done', progress: 1, uploadId: undefined });
    } catch (e) {
      if (e instanceof DuplicateError) patch(job.key, { state: 'duplicate', message: e.message });
      else if (e instanceof StoppedError) { job.uploadId = e.uploadId; patch(job.key, { state: 'failed', message: e.message, uploadId: e.uploadId }); }
      else patch(job.key, { state: 'failed', message: e instanceof ApiError ? e.message : 'The upload stopped. Check your connection and try again.' });
    }
  }

  // One file at a time, so a phone on a weak connection is not juggling several uploads at once.
  async function run(list: Job[]) {
    setBusy(true);
    for (const job of list) await send(job);
    setBusy(false);
    loadDocs(); loadCats();
  }

  function pick(files: FileList | null) {
    if (!files?.length) return;
    if (!target) { setUploadError('Choose a category first.'); return; }
    setUploadError('');
    // Picking files only lists them. Nothing uploads until the person has had a chance to tag them.
    // Copy the picked files out first: clearing the picker below empties the browser's own list.
    const added = [...files].map(file => ({ key: nextKey++, file, state: 'ready' as const, progress: 0, tags: '' }));
    setJobs(js => [...js, ...added]);
    if (picker.current) picker.current.value = '';
  }
  const ready = jobs.filter(j => j.state === 'ready');

  async function again(job: Job, allowDuplicate: boolean) {
    setBusy(true); await send(job, allowDuplicate); setBusy(false); loadDocs(); loadCats();
  }

  async function tell() {
    setTelling(true); setUploadError('');
    try {
      const n = jobs.filter(j => j.state === 'done').length;
      const r = await api.notifyCategory(target, `${n} new ${n === 1 ? 'file' : 'files'}${tags.trim() ? `: ${tags.trim()}` : ''}`);
      setTold(r.people ? `Sent to ${r.people} ${r.people === 1 ? 'person' : 'people'} who can see this category.` : 'Nobody else can see this category yet, so nothing was sent.');
    } catch (e) { setUploadError(e instanceof ApiError ? e.message : 'The notice did not send. Check your connection and try again.'); }
    setTelling(false);
  }
  const doneCount = jobs.filter(j => j.state === 'done').length;

  async function open(d: Doc) {
    setOpening(d.id); setError('');
    try { await openDocument(d); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'The file could not be opened. Check your connection and try again.'); }
    setOpening('');
  }

  return (
    <>
      <h1>Documents</h1>

      {uploadable.length > 0 && !showUpload && !showImport && <div className="btns">
        <button className="btn" onClick={() => { setShowUpload(true); setTarget(uploadable.some(c => c.id === cat) ? cat : ''); }}>Upload files</button>
        <button className="btn alt" onClick={() => setShowImport(true)}>Bring from Google Drive</button>
      </div>}
      {showImport && cats.length > 0 && <Import categories={uploadable} result={importResult} onClose={() => setShowImport(false)} onChanged={() => { loadDocs(); loadCats(); }} />}
      {showUpload && (
        <div className="card form">
          <b>Upload files</b>
          <label htmlFor="u-cat">Category</label>
          <select id="u-cat" value={target} onChange={e => { setTarget(e.target.value); setUploadError(''); }} disabled={busy}>
            <option value="">Choose a category</option>
            {uploadable.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <label htmlFor="u-tags">Tags for every file in this upload (separate with commas)</label>
          <input id="u-tags" value={tags} onChange={e => setTags(e.target.value)} placeholder="For example: Payroll, December 2026" disabled={busy} />
          <p className="note">Tags are how you find these files later. Searching any tag brings them back.</p>
          <label htmlFor="u-files">Files</label>
          <input id="u-files" ref={picker} type="file" multiple onChange={e => pick(e.target.files)} disabled={busy || !target} />
          {!target && <p className="note">Choose a category, then pick one file or many.</p>}
          {uploadError && <p className="err" role="alert">{uploadError}</p>}

          {jobs.length > 0 && <div className="list" aria-live="polite">
            {jobs.map(j => (
              <div key={j.key} className="row">
                <div className="m">
                  <b>{j.file.name}</b>
                  <small>{size(j.file.size)}{j.state === 'uploading' && ` · Uploading ${Math.round(j.progress * 100)}%`}</small>
                  {j.state === 'ready' && <>
                    <label className="note" htmlFor={`u-t${j.key}`}>More tags for this file only (optional)</label>
                    <input id={`u-t${j.key}`} value={j.tags} onChange={e => patch(j.key, { tags: e.target.value })} placeholder="For example: General, Summary" disabled={busy} />
                    <div className="chips"><button className="btn sm alt" disabled={busy} onClick={() => setJobs(js => js.filter(x => x.key !== j.key))}>Remove</button></div>
                  </>}
                  {j.state === 'uploading' && <progress value={j.progress} max={1} aria-label={`Uploading ${j.file.name}`} />}
                  {j.state === 'done' && <span className="pill ok">Uploaded</span>}
                  {j.state === 'duplicate' && <>
                    <p className="note">{j.message} Upload it again anyway?</p>
                    <div className="chips">
                      <button className="btn sm alt" disabled={busy} onClick={() => again(j, true)}>Upload anyway</button>
                      <button className="btn sm alt" disabled={busy} onClick={() => setJobs(js => js.filter(x => x.key !== j.key))}>Skip this file</button>
                    </div>
                  </>}
                  {j.state === 'failed' && <>
                    <p className="err" role="alert">{j.message}</p>
                    <div className="chips">
                      <button className="btn sm alt" disabled={busy} onClick={() => again(j, false)}>{j.uploadId ? `Carry on from ${Math.round(j.progress * 100)}%` : 'Try again'}</button>
                      <button className="btn sm alt" disabled={busy} onClick={() => { if (j.uploadId) cancelUpload(j.uploadId); setJobs(js => js.filter(x => x.key !== j.key)); }}>Remove</button>
                    </div>
                  </>}
                </div>
              </div>
            ))}
          </div>}
          {doneCount > 0 && !busy && ready.length === 0 && (told
            ? <p className="note" role="status">{told}</p>
            : <button className="btn alt" disabled={telling} onClick={tell}>{telling ? 'Sending…' : `Tell people who can see ${uploadable.find(c => c.id === target)?.name ?? 'this category'}`}</button>)}
          {ready.length > 0 && <button className="btn" disabled={busy} onClick={() => run(ready)}>{busy ? 'Uploading…' : `Upload ${ready.length} ${ready.length === 1 ? 'file' : 'files'}`}</button>}
          <button className="btn alt" disabled={busy} onClick={() => { jobs.forEach(j => j.uploadId && cancelUpload(j.uploadId)); setShowUpload(false); setJobs([]); setUploadError(''); setTold(''); }}>Close</button>
        </div>
      )}

      <div className="form bare">
        <label htmlFor="d-q">Search</label>
        <input id="d-q" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Name, tag or category" />
      </div>
      <div className="chips">
        <button className={`chip ${cat === '' ? 'on' : ''}`} onClick={() => setCat('')}>All</button>
        {cats.map(c => <button key={c.id} className={`chip ${cat === c.id ? 'on' : ''}`} onClick={() => setCat(c.id)}>{c.name} ({c.document_count})</button>)}
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {docs === null && !error && <p className="note">Loading…</p>}
      {docs?.length === 0 && <div className="card note">{uploadable.length ? 'No documents here yet. Use Upload files to add the first one.' : 'No documents here yet.'}</div>}
      <div className="list">
        {docs?.map(d => (
          <div key={d.id} className="row">
            <div className="m"><b>{d.name}</b>
              <small>{[d.category_name, new Date(d.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), size(d.size_bytes), d.uploaded_by_name].filter(Boolean).join(' · ')}</small>
              <div className="chips">{d.tags.map(t => <button key={t} className="chip" onClick={() => setQ(t)} aria-label={`Show documents tagged ${t}`}>{t}</button>)}{d.expires_on && <span className="pill warn">Expires {d.expires_on}</span>}</div>
            </div>
            <button className="btn sm alt" disabled={opening === d.id} onClick={() => open(d)} aria-label={`Open ${d.name}`}>{opening === d.id ? 'Opening…' : 'Open'}</button>
          </div>
        ))}
      </div>
    </>
  );
}
