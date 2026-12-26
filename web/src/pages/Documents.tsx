import { useEffect, useRef, useState } from 'react';
import Import from './Import';
import { Field, GroupHead, useFinder } from '../finder';
import { api, ApiError, cancelUpload, Category, Doc, DocView, Folder, DuplicateError, openDocument, StoppedError, uploadFile } from '../api';

type Job = { key: number; file: File; state: 'ready' | 'uploading' | 'done' | 'duplicate' | 'failed'; progress: number; message?: string; tags: string; uploadId?: string };
const tagList = (s: string) => s.split(',').map(t => t.trim()).filter(Boolean);
const DOC_FIELDS: Field<Doc>[] = [
  { key: 'name', label: 'Name', get: d => d.name },
  { key: 'category_name', label: 'Category', aliases: ['category', 'cat'], get: d => d.category_name, filter: true, group: true },
  { key: 'tags', label: 'Tag', aliases: ['tag'], get: d => d.tags, filter: true, group: true, sort: false },
  { key: 'type', label: 'File type', aliases: ['type', 'ext'], get: d => (/\.([A-Za-z0-9]{1,6})$/.exec(d.name)?.[1] ?? '').toLowerCase() || null, filter: true, group: true },
  { key: 'uploaded_by_name', label: 'Added by', aliases: ['by'], get: d => d.uploaded_by_name, filter: true, group: true },
  { key: 'created_at', label: 'Added', kind: 'date', get: d => d.created_at, filter: true, group: true },
  { key: 'size_bytes', label: 'Size', kind: 'number', aliases: ['size'], get: d => d.size_bytes },
];
const counts = (dirs: number, files: number) => `${dirs ? `${dirs} ${dirs === 1 ? 'folder' : 'folders'} · ` : ''}${files} ${files === 1 ? 'file' : 'files'}`;
const size = (n: number | null) => n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;
let nextKey = 1;
type SortKey = 'created_at' | 'name' | 'category_name' | 'size_bytes' | 'uploaded_by_name';
const COLUMNS: { key: SortKey; label: string }[] = [{ key: 'name', label: 'Name' }, { key: 'category_name', label: 'Category' }, { key: 'created_at', label: 'Added' }, { key: 'size_bytes', label: 'Size' }, { key: 'uploaded_by_name', label: 'Added by' }];

export default function Documents({ startCategory = '', importResult = '', startUpload = false, canDelete = false }: { startCategory?: string; importResult?: string; startUpload?: boolean; canDelete?: boolean }) {
  const [sure, setSure] = useState('');
  const [removing, setRemoving] = useState('');
  const [showImport, setShowImport] = useState(!!importResult);
  const [cats, setCats] = useState<Category[]>([]);
  const [cat, setCat] = useState(startCategory);
  const [q, setQ] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  const [showUpload, setShowUpload] = useState(startUpload);
  const [target, setTarget] = useState('');
  const [tags, setTags] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const [told, setTold] = useState('');
  const [telling, setTelling] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'created_at', dir: 'desc' });
  const [views, setViews] = useState<DocView[]>([]);
  const [naming, setNaming] = useState(false);
  const [viewName, setViewName] = useState('');
  const [viewNote, setViewNote] = useState('');
  const loadViews = () => api.views().then(r => setViews(r.views)).catch(() => undefined);
  useEffect(() => { loadViews(); }, []);
  // A view counts as "on" while the screen still matches it. Change anything and it is just a starting point.
  const activeView = views.find(v => v.definition.category === cat && v.definition.q === q.trim() && v.definition.sort === sort.key && v.definition.dir === sort.dir);
  const sortBy = (key: SortKey) => setSort(s => s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'created_at' || key === 'size_bytes' ? 'desc' : 'asc' });
  // Folders. Inside a category the list shows one folder at a time; a search looks through all of them.
  const [folders, setFolders] = useState<Folder[]>([]);
  const [folder, setFolder] = useState('');
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const [pickedFolders, setPickedFolders] = useState<Set<string>>(new Set());
  const tickFolder = (id: string, on: boolean) => setPickedFolders(p => { const n = new Set(p); on ? n.add(id) : n.delete(id); return n; });
  const loadFolders = () => api.folders().then(r => setFolders(r.folders)).catch(() => undefined);
  useEffect(() => { loadFolders(); }, []);
  const byId = new Map(folders.map(f => [f.id, f]));
  const trail = (id: string | null): Folder[] => { const out: Folder[] = []; for (let f = id ? byId.get(id) : undefined; f; f = f.parent_id ? byId.get(f.parent_id) : undefined) out.unshift(f); return out; };
  const pathOf = (id: string | null) => trail(id).map(f => f.name).join(' / ');
  const browsing = !q.trim();          // no search: walk the folders. A search looks through everything.
  const atRoot = browsing && !cat;
  const [organizing, setOrganizing] = useState(false);
  const here = folders.filter(f => f.category_id === cat && (f.parent_id ?? '') === folder).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const inside = (id: string): string[] => [id, ...folders.filter(f => f.parent_id === id).flatMap(f => inside(f.id))];
  const countIn = (id: string) => { const set = new Set(inside(id)); return docs?.filter(d => d.folder_id && set.has(d.folder_id)).length ?? 0; };
  const current = folder ? byId.get(folder) : undefined;
  const inView = docs && (atRoot ? [] : browsing ? docs.filter(d => (d.folder_id ?? '') === folder) : docs);
  const fields: Field<Doc>[] = [...DOC_FIELDS, { key: 'folder', label: 'Folder', aliases: ['folder', 'in'], get: d => pathOf(d.folder_id) || null, filter: true, group: true }];
  const places = cats.filter(c => canDelete || c.id === cat).flatMap(c => [{ value: `${c.id}|`, label: c.name }, ...folders.filter(f => f.category_id === c.id).map(f => ({ value: `${c.id}|${f.id}`, label: `${c.name} / ${pathOf(f.id)}` })).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }))]);
  async function folderWork(work: () => Promise<unknown>, fallback: string) {
    setError(''); try { await work(); await loadFolders(); return true; } catch (e) { setError(e instanceof ApiError ? e.message : fallback); return false; }
  }
  const finder = useFinder(inView, fields, { id: 'docs', text: q, onText: setQ, sort, onSort: x => setSort({ key: x.key as SortKey, dir: x.dir }), placeholder: 'Search name, tag, category, person…' });
  const sorted = finder.shown;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [tagText, setTagText] = useState('');
  const [bulkNote, setBulkNote] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkSure, setBulkSure] = useState(false);
  const tick = (id: string, on: boolean) => setPicked(p => { const n = new Set(p); on ? n.add(id) : n.delete(id); return n; });
  const shownIds = sorted?.map(d => d.id) ?? [];
  const allPicked = shownIds.length > 0 && shownIds.every(i => picked.has(i));
  const bulkTagList = () => tagText.split(',').map(t => t.trim()).filter(Boolean);
  async function bulkTags(mode: 'add' | 'remove') {
    setBulkBusy(true); setBulkNote(''); setError('');
    try { const r = await api.tagDocuments([...picked], mode === 'add' ? bulkTagList() : [], mode === 'remove' ? bulkTagList() : []);
      setBulkNote(`${r.changed} ${r.changed === 1 ? 'file' : 'files'} changed${r.skipped ? `, ${r.skipped} skipped (only an Admin or the person who added a file can tag it)` : ''}.`); setTagText(''); await loadDocs(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'The tags did not save. Try again.'); }
    setBulkBusy(false);
  }
  // ---- Explorer view, and dragging things onto folders
  const [explorer, setExplorerState] = useState(() => { try { return localStorage.getItem('docs-view') === 'explorer'; } catch { return false; } });
  const setExplorer = (on: boolean) => { setExplorerState(on); try { localStorage.setItem('docs-view', on ? 'explorer' : 'tiles'); } catch { /* not remembered */ } };
  const [openNodes, setOpenNodes] = useState<Set<string>>(new Set());
  const nextFolder = useRef('');
  const goTo = (c: string, f: string) => { setPicked(new Set()); setPickedFolders(new Set()); if (c === cat) setFolder(f); else { nextFolder.current = f; setCat(c); } };
  const drag = useRef<{ files: string[]; folders: string[] } | null>(null);
  const [over, setOver] = useState('');
  const [ask, setAsk] = useState<{ files: string[]; folders: string[]; c: string; f: string | null } | null>(null);
  const startDrag = (e: React.DragEvent, kind: 'file' | 'folder', id: string) => {
    const chosen = kind === 'file' ? picked.has(id) : pickedFolders.has(id);
    drag.current = chosen ? { files: [...picked], folders: [...pickedFolders] } : kind === 'file' ? { files: [id], folders: [] } : { files: [], folders: [id] };
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id);
  };
  /** Makes an element a place things can be dropped: a folder, a category, or a step in the path. */
  const dropOn = (c: string, f: string | null) => {
    const key = `${c}|${f ?? ''}`;
    return {
      onDragOver: (e: React.DragEvent) => { if (!drag.current || (f && drag.current.folders.includes(f))) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key); },
      onDragLeave: () => setOver(o => o === key ? '' : o),
      onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(''); const d = drag.current; drag.current = null; if (!d) return;
        // Another category means different people can see the files, so that move is confirmed first.
        if (c === '' && !d.folders.length) { setBulkNote('A file has to sit inside a folder. Drop it on one of the folders on the main screen instead.'); return; }
        if (c !== cat) setAsk({ ...d, c, f }); else doMove(d.files, d.folders, c, f); },
      'data-over': over === key ? 'yes' : undefined,
    };
  };
  async function doMove(files: string[], dirs: string[], c: string, f: string | null) {
    setBulkBusy(true); setBulkNote(''); setError(''); setAsk(null);
    try {
      if (c === '') {   // the main screen: each folder becomes a top-level one there
        const r = await api.promoteFolders(dirs);
        setBulkNote(`${r.moved} ${r.moved === 1 ? 'folder' : 'folders'} moved to the main screen${r.skipped.length ? `. Not moved: ${r.skipped.join(' ')}` : ''}.${files.length ? ' The files you had selected stayed where they were: a file has to sit inside a folder.' : ''}`);
        setPicked(new Set()); setPickedFolders(new Set()); await loadFolders(); await loadDocs(); loadCats(); setBulkBusy(false); return;
      }
      const notes: string[] = [];
      if (dirs.length) { const r = await api.moveFolders(dirs, c, f); notes.push(`${r.moved} ${r.moved === 1 ? 'folder' : 'folders'} moved${r.skipped.length ? `. Not moved: ${r.skipped.join(' ')}` : ''}`); }
      if (files.length) { const r = await api.moveDocuments(files, c, f); notes.push(`${r.moved} ${r.moved === 1 ? 'file' : 'files'} moved${r.skipped ? `, ${r.skipped} skipped (only an Admin can move files someone else added, or move between categories)` : ''}`); }
      const where = [cats.find(x => x.id === c)?.name, pathOf(f)].filter(Boolean).join(' / ');
      setBulkNote(`${notes.join('. ')} to ${where}.`); setPicked(new Set()); setPickedFolders(new Set()); await loadFolders(); await loadDocs(); loadCats();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'The move did not finish. Try again.'); }
    setBulkBusy(false);
  }
  const FolderIcon = () => <svg className="fi" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>;
  const treeNode = (c: string, f: Folder | null, name: string, depth: number): JSX.Element => {
    const id = f?.id ?? '', key = `${c}|${id}`;
    const kids = folders.filter(x => x.category_id === c && (x.parent_id ?? '') === id).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    const isOpen = openNodes.has(key) || (c === cat && (id === '' || trail(folder).some(t => t.id === id)));
    return <li key={key}>
      <div className={`tnode ${c === cat && id === folder && !atRoot ? 'on' : ''}`} style={{ paddingLeft: 4 + depth * 14 }} {...dropOn(c, f?.id ?? null)}
        draggable={!!f?.mine} onDragStart={f ? e => startDrag(e, 'folder', f.id) : undefined}>
        <button type="button" className="twist" aria-label={isOpen ? `Close ${name}` : `Open ${name}`} disabled={!kids.length}
          onClick={() => setOpenNodes(s => { const n = new Set(s); isOpen ? n.delete(key) : n.add(key); return n; })}>{kids.length ? (isOpen ? '▾' : '▸') : ''}</button>
        <button type="button" className="tname" onClick={() => goTo(c, id)}><FolderIcon /><span>{name}</span></button>
      </div>
      {isOpen && kids.length > 0 && <ul>{kids.map(k => treeNode(c, k, k.name, depth + 1))}</ul>}
    </li>;
  };
  async function bulkMove() { const [c, f] = moveTo.split('|'); if (c === 'root') setAsk({ files: [...picked], folders: [...pickedFolders], c: '', f: null }); else if (c) await doMove([...picked], [...pickedFolders], c, f || null); }
  async function bulkDelete() {
    setBulkBusy(true); setBulkNote(''); setError('');
    let gone = 0; const kept: string[] = [];
    for (const id of picked) { try { await api.deleteDocument(id); gone++; } catch (e) { kept.push(e instanceof ApiError ? e.message : 'could not be deleted'); } }
    setBulkNote(`${gone} deleted${kept.length ? `, ${kept.length} kept: ${[...new Set(kept)].join(' ')}` : ''}.`);
    setPicked(new Set()); setBulkSure(false); await loadDocs(); loadCats(); setBulkBusy(false);
  }
  async function saveView() {
    setViewNote('');
    try { const r = await api.saveView(viewName, { category: cat, q: q.trim(), sort: sort.key, dir: sort.dir }); setNaming(false); setViewName(''); await loadViews(); setViewNote(r.replaced ? 'View updated.' : 'View saved.'); }
    catch (e) { setViewNote(e instanceof ApiError ? e.message : 'The view did not save. Try again.'); }
  }

  const uploadable = cats.filter(c => c.can_upload);
  const loadCats = () => api.categories().then(r => setCats(r.categories)).catch(e => setError(e instanceof ApiError ? e.message : 'Categories could not be loaded.'));
  const loadDocs = () => api.documents(cat || undefined).then(r => { setDocs(r.documents); setError(''); })
    .catch(e => setError(e instanceof ApiError ? e.message : 'Documents could not be loaded.'));

  useEffect(() => { loadCats(); }, []);
  useEffect(() => { setPicked(new Set()); setPickedFolders(new Set()); setFolder(nextFolder.current); nextFolder.current = ''; loadDocs(); }, [cat]);

  const patch = (key: number, change: Partial<Job>) => setJobs(js => js.map(j => j.key === key ? { ...j, ...change } : j));

  async function send(job: Job, allowDuplicate = false) {
    patch(job.key, { state: 'uploading', progress: 0, message: undefined });
    try {
      await uploadFile(job.file, { categoryId: target, folderId: target === cat ? folder : '', allowDuplicate, resumeId: job.uploadId, tags: [...tagList(tags), ...tagList(job.tags)],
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

      {finder.bar}
      {browsing && <div className="card folders">
        <nav className="crumbs" aria-label="Folder path">
          <button className="link" {...(canDelete ? dropOn('', null) : {})} onClick={() => { setCat(''); setFolder(''); }}>All documents</button>
          {cat && <span> › <button className="link" {...dropOn(cat, null)} onClick={() => setFolder('')}>{cats.find(c => c.id === cat)?.name ?? 'Category'}</button></span>}
          {trail(folder).map(f => <span key={f.id}> › <button className="link" {...dropOn(cat, f.id)} onClick={() => setFolder(f.id)}>{f.name}</button></span>)}
          <span className="viewpick" role="group" aria-label="View">
            <button type="button" className={`btn sm alt ${!explorer ? 'on' : ''}`} aria-pressed={!explorer} onClick={() => setExplorer(false)}>Tiles</button>
            <button type="button" className={`btn sm alt ${explorer ? 'on' : ''}`} aria-pressed={explorer} onClick={() => setExplorer(true)}>Explorer</button>
          </span>
        </nav>
        {!explorer && <div className="folder-grid">
          {!atRoot && here.map(f => <div key={f.id} className={`folder-item ${pickedFolders.has(f.id) ? 'on' : ''}`} draggable={f.mine} onDragStart={e => startDrag(e, 'folder', f.id)} {...dropOn(cat, f.id)}>
            {f.mine && <input type="checkbox" aria-label={`Select folder ${f.name}`} checked={pickedFolders.has(f.id)} onChange={e => tickFolder(f.id, e.target.checked)} />}
            <button className="folder" onClick={() => { setFolder(f.id); setPicked(new Set()); setPickedFolders(new Set()); }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
              <span><b>{f.name}</b><small>{counts(folders.filter(x => x.parent_id === f.id).length, countIn(f.id))}</small></span>
            </button>
          </div>)}
          {atRoot && cats.map(c => <button key={c.id} className="folder" {...dropOn(c.id, null)} onClick={() => setCat(c.id)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
            <span><b>{c.name}</b><small>{counts(folders.filter(x => x.category_id === c.id && !x.parent_id).length, c.document_count)}</small></span>
          </button>)}
          {!atRoot && here.length === 0 && <p className="note">No folders inside this one.</p>}
        </div>}
        <div className="finder-top">
          {newFolder === null && renaming === null && <>
            {!atRoot && (canDelete || cats.find(c => c.id === cat)?.can_upload) && <button className="btn sm alt" onClick={() => setNewFolder('')}>New folder</button>}
            {!atRoot && here.some(f => f.mine) && <button className="link" onClick={() => setPickedFolders(here.every(f => !f.mine || pickedFolders.has(f.id)) ? new Set() : new Set(here.filter(f => f.mine).map(f => f.id)))}>{here.every(f => !f.mine || pickedFolders.has(f.id)) ? 'Clear folder selection' : `Select all ${here.filter(f => f.mine).length} folders here`}</button>}
            {!atRoot && canDelete && !folder && (inView?.length ?? 0) > 0 && <button className="btn sm alt" disabled={organizing} title="Files from a Google Drive folder go into the same folders here. Other files are split by the date in their name, or the date they were made."
              onClick={async () => { setOrganizing(true); setError(''); setBulkNote('');
                try { const r = await api.organizeDocuments(cat); setBulkNote(`${r.filed} filed into ${r.folders} ${r.folders === 1 ? 'folder' : 'folders'}${r.left ? `; ${r.left} had no folder or date to go by and stayed here` : ''}.`); await loadFolders(); await loadDocs(); }
                catch (e) { setError(e instanceof ApiError ? e.message : 'The files were not organized. Try again.'); }
                setOrganizing(false); }}>{organizing ? 'Organizing…' : `Organize these ${inView!.length} loose files into folders`}</button>}
            {current?.mine && <button className="btn sm alt" onClick={() => setRenaming(current.name)}>Rename this folder</button>}
            {current?.mine && <button className="btn sm alt" onClick={async () => { const up = current.parent_id ?? ''; if (await folderWork(() => api.deleteFolder(current.id), 'The folder was not deleted. Try again.')) setFolder(up); }}>Delete this folder</button>}
          </>}
          {newFolder !== null && <form className="finder-top" onSubmit={async e => { e.preventDefault(); if (await folderWork(() => api.createFolder(cat, folder || null, newFolder), 'The folder was not made. Try again.')) setNewFolder(null); }}>
            <label className="sr" htmlFor="nf">Folder name</label><input id="nf" autoFocus value={newFolder} maxLength={80} onChange={e => setNewFolder(e.target.value)} placeholder="Folder name" />
            <button className="btn sm" disabled={!newFolder.trim()}>Make folder</button><button type="button" className="btn sm alt" onClick={() => setNewFolder(null)}>Cancel</button>
          </form>}
          {renaming !== null && current && <form className="finder-top" onSubmit={async e => { e.preventDefault(); if (await folderWork(() => api.renameFolder(current.id, renaming), 'The folder was not renamed. Try again.')) setRenaming(null); }}>
            <label className="sr" htmlFor="rf">New name</label><input id="rf" autoFocus value={renaming} maxLength={80} onChange={e => setRenaming(e.target.value)} />
            <button className="btn sm" disabled={!renaming.trim()}>Save name</button><button type="button" className="btn sm alt" onClick={() => setRenaming(null)}>Cancel</button>
          </form>}
        </div>
      </div>}
      <div className="chips viewbar">
        {views.map(v => <button key={v.id} className={`chip view ${activeView?.id === v.id ? 'on' : ''}`} aria-pressed={activeView?.id === v.id}
          onClick={() => { setCat(v.definition.category); setQ(v.definition.q); setSort({ key: v.definition.sort as SortKey, dir: v.definition.dir }); setViewNote(''); }}>★ {v.name}</button>)}
        {activeView ? <button className="link" onClick={async () => { try { await api.deleteView(activeView.id); await loadViews(); setViewNote('View deleted.'); } catch { setViewNote('The view was not deleted. Try again.'); } }}>Delete this view</button>
          : !naming && <button className="link" onClick={() => { setNaming(true); setViewNote(''); }}>Save this as a view</button>}
      </div>
      {naming && <div className="card form">
        <label htmlFor="v-name">Name for this view</label>
        <input id="v-name" value={viewName} onChange={e => setViewName(e.target.value)} placeholder="For example: December payroll" />
        <p className="note">Saves the category, the search and the sort order you have now. Only you see your views.</p>
        <div className="btns"><button className="btn" onClick={saveView}>Save view</button><button className="btn alt" onClick={() => setNaming(false)}>Cancel</button></div>
      </div>}
      {viewNote && <p className="note" role="status">{viewNote}</p>}
      {error && <p className="err" role="alert">{error}</p>}
      {docs === null && !error && <p className="note">Loading…</p>}
      {!atRoot && docs?.length === 0 && <div className="card note">{cat ? 'Nothing matches. Clear the search or choose All.' : uploadable.length ? 'No documents here yet. Use Upload files to add the first one.' : 'No documents here yet.'}</div>}
      {!atRoot && docs !== null && docs.length > 0 && sorted?.length === 0 && !(explorer && browsing && here.length > 0) && <div className="card note">{browsing ? (here.length ? 'No loose files here. Open a folder above.' : 'No files in this folder.') : 'Nothing matches. Change the search or the filters, or choose Clear.'}</div>}
      {ask && <div className="card bulk" role="alertdialog" aria-label="Confirm move">
        <b>Move {[ask.files.length ? `${ask.files.length} ${ask.files.length === 1 ? 'file' : 'files'}` : '', ask.folders.length ? `${ask.folders.length} ${ask.folders.length === 1 ? 'folder' : 'folders'}` : ''].filter(Boolean).join(' and ')} to {ask.c === '' ? 'the main screen' : [cats.find(x => x.id === ask.c)?.name, pathOf(ask.f)].filter(Boolean).join(' / ')}?</b>
        <p className="note">{ask.c === '' ? 'Each folder becomes its own top-level folder on the main screen, with everything inside it. The same people can see it as before; change that under Admin, Categories.' : 'That is a different category, so the people who can see these files will change to whoever can see that category.'}</p>
        <div className="finder-top"><button className="btn sm" disabled={bulkBusy} onClick={() => doMove(ask.files, ask.folders, ask.c, ask.f)}>Move them</button><button className="btn sm alt" onClick={() => setAsk(null)}>Cancel</button></div>
      </div>}
      {bulkNote && <p className="note" role="status">{bulkNote}</p>}
      {(picked.size > 0 || pickedFolders.size > 0) && <div className="card bulk">
        <b>{[picked.size ? `${picked.size} ${picked.size === 1 ? 'file' : 'files'}` : '', pickedFolders.size ? `${pickedFolders.size} ${pickedFolders.size === 1 ? 'folder' : 'folders'}` : ''].filter(Boolean).join(' and ')} selected</b>
        <div className="finder-top">
          <label className="sr" htmlFor="bulk-tag">Tags, separated by commas</label>
          <input id="bulk-tag" value={tagText} onChange={e => setTagText(e.target.value)} placeholder="Tags, separated by commas" />
          <button className="btn sm" disabled={bulkBusy || !picked.size || !bulkTagList().length} onClick={() => bulkTags('add')}>Add tags</button>
          <button className="btn sm alt" disabled={bulkBusy || !picked.size || !bulkTagList().length} onClick={() => bulkTags('remove')}>Remove tags</button>
          {canDelete && (bulkSure
            ? <><button className="btn sm" disabled={bulkBusy} onClick={bulkDelete}>{bulkBusy ? 'Deleting…' : `Yes, delete ${picked.size}`}</button><button className="btn sm alt" disabled={bulkBusy} onClick={() => setBulkSure(false)}>Cancel</button></>
            : <button className="btn sm alt" disabled={bulkBusy || !picked.size} onClick={() => setBulkSure(true)}>Delete selected files</button>)}
          <label className="sr" htmlFor="bulk-move">Move to</label>
          <select id="bulk-move" value={moveTo} onChange={e => setMoveTo(e.target.value)}><option value="">Move to…</option>{canDelete && pickedFolders.size > 0 && <option value="root|">All documents (the main screen)</option>}{places.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
          <button className="btn sm alt" disabled={bulkBusy || !moveTo} onClick={bulkMove}>Move</button>
          <button className="link" onClick={() => { setPicked(new Set()); setPickedFolders(new Set()); setBulkSure(false); }}>Clear selection</button>
        </div>
      </div>}
      <div className={explorer && browsing ? 'explorer' : undefined}>
      {explorer && browsing && <nav className="tree" aria-label="Folders"><div className={`tnode ${atRoot ? 'on' : ''}`} {...(canDelete ? dropOn('', null) : {})}><span className="twist" /><button type="button" className="tname" onClick={() => { setCat(''); setFolder(''); }}><FolderIcon /><span>All documents</span></button></div><ul>{cats.map(c => treeNode(c.id, null, c.name, 1))}</ul></nav>}
      {((sorted && sorted.length > 0) || (explorer && browsing && (atRoot ? cats.length > 0 : here.length > 0))) && <table className={`docs ${explorer ? 'compact' : ''}`}>
        <caption className="note">{docs!.length >= 5000 ? 'Showing the newest 5,000. Choose a category to see the rest.' : `${explorer && browsing && !atRoot && here.length ? `${here.length} ${here.length === 1 ? 'folder' : 'folders'}, ` : ''}${sorted!.length} ${sorted!.length === 1 ? 'document' : 'documents'}`}</caption>
        <thead><tr>
          <th scope="col" className="selh"><input type="checkbox" aria-label={`Select all ${shownIds.length} that match`} title={`Select all ${shownIds.length} that match, on every page`} checked={allPicked} onChange={e => setPicked(e.target.checked ? new Set(shownIds) : new Set())} /></th>
          {COLUMNS.slice(0, 2).map(c => <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}><button onClick={() => sortBy(c.key)}>{c.label}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button></th>)}
          <th scope="col">Tags</th>
          {COLUMNS.slice(2).map(c => <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}><button onClick={() => sortBy(c.key)}>{c.label}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button></th>)}
          <th scope="col"><span className="sr">Open</span></th>
        </tr></thead>
        <tbody>
          {explorer && browsing && atRoot && cats.map(c => <tr key={c.id} className="frow" {...dropOn(c.id, null)} onClick={() => goTo(c.id, '')}>
            <td className="sel" /><th scope="row" className="n"><button type="button" className="fopen"><FolderIcon />{c.name}</button></th>
            <td className="meta">Category</td><td className="tags" /><td className="meta" /><td className="meta num">{counts(folders.filter(x => x.category_id === c.id && !x.parent_id).length, c.document_count)}</td><td className="meta" /><td className="go" /></tr>)}
          {explorer && browsing && !atRoot && here.map(f => <tr key={f.id} className={`frow ${pickedFolders.has(f.id) ? 'on' : ''}`} draggable={f.mine} onDragStart={e => startDrag(e, 'folder', f.id)} {...dropOn(cat, f.id)} onDoubleClick={() => goTo(cat, f.id)}>
            <td className="sel">{f.mine && <input type="checkbox" aria-label={`Select folder ${f.name}`} checked={pickedFolders.has(f.id)} onChange={e => tickFolder(f.id, e.target.checked)} />}</td>
            <th scope="row" className="n"><button type="button" className="fopen" onClick={() => goTo(cat, f.id)}><FolderIcon />{f.name}</button></th>
            <td className="meta">Folder</td><td className="tags" /><td className="meta" /><td className="meta num">{counts(folders.filter(x => x.parent_id === f.id).length, countIn(f.id))}</td><td className="meta" /><td className="go" /></tr>)}
          {finder.groups!.flatMap(g => [finder.grouped ? <tr key={`g-${g.name}`} className="grp"><th colSpan={8}><GroupHead name={g.name} count={g.items.length} open={finder.isOpen(g.name)} onToggle={() => finder.toggle(g.name)} /></th></tr> : null,
            ...(finder.isOpen(g.name) ? g.items : []).map(d => (
            <tr key={`${g.name}-${d.id}`} className={picked.has(d.id) ? 'on' : undefined} draggable onDragStart={e => startDrag(e, 'file', d.id)}>
              <td className="sel"><input type="checkbox" aria-label={`Select ${d.name}`} checked={picked.has(d.id)} onChange={e => tick(d.id, e.target.checked)} /></td>
              <th scope="row" className="n">{d.name}{d.expires_on && <> <span className="pill warn">Expires {d.expires_on}</span></>}</th>
              <td className="meta">{d.category_name}{!browsing && d.folder_id ? ` / ${pathOf(d.folder_id)}` : ""}</td>
              <td className="tags"><div className="chips">{d.tags.map(t => <button key={t} className="chip" onClick={() => setQ(t)} aria-label={`Show documents tagged ${t}`}>{t}</button>)}</div></td>
              <td className="meta">{new Date(d.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
              <td className="meta num">{size(d.size_bytes)}</td>
              <td className="meta">{d.uploaded_by_name}</td>
              <td className="go"><div className="chips">
                <button className="btn sm alt" disabled={opening === d.id} onClick={() => open(d)} aria-label={`Open ${d.name}`}>{opening === d.id ? 'Opening…' : 'Open'}</button>
                {canDelete && (sure === d.id
                  ? <><button className="btn sm" disabled={removing === d.id} onClick={async () => { setRemoving(d.id); setError('');
                        try { await api.deleteDocument(d.id); setDocs(list => list?.filter(x => x.id !== d.id) ?? null); }
                        catch (e) { setError(e instanceof ApiError ? e.message : 'That file could not be deleted. Try again.'); }
                        setRemoving(''); setSure(''); }}>{removing === d.id ? 'Deleting…' : 'Yes, delete'}</button>
                      <button className="btn sm alt" disabled={removing === d.id} onClick={() => setSure('')}>Cancel</button></>
                  : <button className="btn sm alt" onClick={() => setSure(d.id)} aria-label={`Delete ${d.name}`}>Delete</button>)}
              </div></td>
            </tr>
          ))])}
        </tbody>
      </table>}
      </div>
      {finder.pager}
    </>
  );
}
