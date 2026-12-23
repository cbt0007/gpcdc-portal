import { useEffect, useRef, useState } from 'react';
import { api, ApiError, Category, GoogleAccount, GoogleFile, ImportJob } from '../api';

const tagList = (s: string) => s.split(',').map(t => t.trim()).filter(Boolean);
const size = (n: number | null) => n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
const say = (e: unknown, fallback: string) => e instanceof ApiError ? e.message : fallback;
const RESULT: Record<string, string> = {
  connected: 'Google account connected. Choose what to bring over.',
  declined: 'Google access was not given, so nothing was connected.',
  failed: 'The Google connection did not finish. Try Connect again.',
};

/** Brings old files over from Google Drive. Nothing in Google is changed or deleted. */
export default function Import({ categories, result, onClose, onChanged }: { categories: Category[]; result?: string; onClose: () => void; onChanged: () => void }) {
  const [home, setHome] = useState<{ available: boolean; accounts: GoogleAccount[]; jobs: ImportJob[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState<GoogleAccount | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);

  const load = () => api.imports.home().then(h => { setHome(h); setError(''); }).catch(e => setError(say(e, 'The import could not be loaded. Check your connection and try again.')));
  useEffect(() => { load(); }, []);

  async function connect() {
    setBusy(true); setError('');
    try { location.assign((await api.imports.connect()).url); }
    catch (e) { setError(say(e, 'Google could not be opened. Check your connection and try again.')); setBusy(false); }
  }
  async function disconnect(a: GoogleAccount) {
    setBusy(true); setError('');
    try { await api.imports.disconnect(a.id); await load(); }
    catch (e) { setError(say(e, 'The account could not be disconnected. Try again.')); }
    setBusy(false);
  }
  async function carryOn(j: ImportJob) {
    setBusy(true); setError('');
    try { setJob(j.status === 'running' ? j : await api.imports.resume(j.id)); }
    catch (e) { setError(say(e, 'The import could not be carried on. Try again.')); }
    setBusy(false);
  }

  if (job) return <Run job={job} onBack={() => { setJob(null); load(); onChanged(); }} />;
  if (account) return <Browse account={account} categories={categories} onBack={() => setAccount(null)} onStarted={j => { setAccount(null); setJob(j); }} />;

  return (
    <div className="card form">
      <b>Bring files from Google Drive</b>
      <p className="note">Copies files from an old Google account into the portal. The portal can only read from Google: nothing there is changed, moved or deleted.</p>
      {result && RESULT[result] && <p className={result === 'connected' ? 'note' : 'err'} role="status">{RESULT[result]}</p>}
      {error && <p className="err" role="alert">{error}</p>}
      {!home && !error && <p className="note">Loading…</p>}
      {home && !home.available && <p className="note">The Google Drive import has not been set up yet. Ask an Admin.</p>}
      {home?.available && <>
        <div className="list">
          {home.accounts.map(a => (
            <div key={a.id} className="row"><div className="m"><b>{a.email}</b>
              <div className="chips">
                <button className="btn sm" disabled={busy} onClick={() => setAccount(a)}>Choose files</button>
                <button className="btn sm alt" disabled={busy} onClick={() => disconnect(a)}>Disconnect</button>
              </div></div></div>
          ))}
        </div>
        <button className="btn alt" disabled={busy} onClick={connect}>{home.accounts.length ? 'Connect another Google account' : 'Connect a Google account'}</button>
        <p className="note">Google will ask you to sign in to the old account and allow read-only access. If Google says it “hasn’t verified this app”, that is expected for a private tool like this one: choose Continue.</p>
        {home.jobs.length > 0 && <>
          <b>Recent imports</b>
          <div className="list">
            {home.jobs.map(j => (
              <div key={j.id} className="row"><div className="m">
                <b>{j.source_account} to {j.category_name}</b>
                <small>{[j.created_at && new Date(j.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), `${j.done} copied`,
                  j.skipped ? `${j.skipped} skipped` : '', j.failed ? `${j.failed} not copied` : '', j.status !== 'done' && j.waiting ? `${j.waiting} to go` : ''].filter(Boolean).join(' · ')}</small>
                {j.status === 'stopped' && j.stop_reason && <small>Stopped: {j.stop_reason}</small>}
                <div className="chips">
                  {j.status !== 'done' && <button className="btn sm" disabled={busy} onClick={() => carryOn(j)}>Carry on</button>}
                  {j.status === 'done' && <button className="btn sm alt" disabled={busy} onClick={() => setJob(j)}>See what happened</button>}
                </div>
              </div></div>
            ))}
          </div>
        </>}
      </>}
      <button className="btn alt" disabled={busy} onClick={onClose}>Close</button>
    </div>
  );
}

/** Look through a Google account and tick what to bring over. A ticked folder brings everything inside it. */
function Browse({ account, categories, onBack, onStarted }: { account: GoogleAccount; categories: Category[]; onBack: () => void; onStarted: (j: ImportJob) => void }) {
  const [trail, setTrail] = useState<{ id: string; name: string }[]>([{ id: 'root', name: 'My Drive' }]);
  const [files, setFiles] = useState<GoogleFile[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [picks, setPicks] = useState<Map<string, string>>(new Map());
  const [target, setTarget] = useState(categories.find(c => c.name === 'Imported')?.id ?? '');
  const [tags, setTags] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const here = trail[trail.length - 1];

  async function open(id: string, page?: string | null) {
    setBusy(true); setError('');
    try {
      const r = await api.imports.browse(account.id, id, page);
      setFiles(f => page && f ? [...f, ...r.files] : r.files); setNext(r.next);
    } catch (e) { setError(say(e, 'Google Drive could not be read. Check your connection and try again.')); if (!page) setFiles([]); }
    setBusy(false);
  }
  useEffect(() => { setFiles(null); open(here.id); }, [here.id]);

  const toggle = (id: string, name: string) => setPicks(p => { const n = new Map(p); n.has(id) ? n.delete(id) : n.set(id, name); return n; });
  async function start() {
    if (!target) { setError('Choose a category for the files.'); return; }
    setBusy(true); setError('');
    try {
      const { id } = await api.imports.start({ account_id: account.id, category_id: target, tags: tagList(tags), picks: [...picks.keys()] });
      onStarted(await api.imports.job(id));
    } catch (e) { setError(say(e, 'The import could not be started. Check your connection and try again.')); setBusy(false); }
  }

  return (
    <div className="card form">
      <b>{account.email}</b>
      <div className="chips" aria-label="Where you are">
        <button className={`chip ${trail[0].id === 'root' ? 'on' : ''}`} onClick={() => setTrail([{ id: 'root', name: 'My Drive' }])}>My Drive</button>
        <button className={`chip ${trail[0].id === 'shared' ? 'on' : ''}`} onClick={() => setTrail([{ id: 'shared', name: 'Shared with me' }])}>Shared with me</button>
      </div>
      {trail.length > 1 && <p className="note">{trail.map((t, i) => <span key={t.id}>{i > 0 && ' / '}{i < trail.length - 1
        ? <button className="link" onClick={() => setTrail(trail.slice(0, i + 1))}>{t.name}</button> : <b>{t.name}</b>}</span>)}</p>}
      {here.id === 'root' && <label className="check"><input type="checkbox" checked={picks.has('root')} onChange={() => toggle('root', 'Everything in My Drive')} /> Everything in My Drive</label>}
      {error && <p className="err" role="alert">{error}</p>}
      {files === null && <p className="note">Reading Google Drive…</p>}
      {files?.length === 0 && !error && <p className="note">Nothing in this folder.</p>}
      <div className="list">
        {files?.map(f => (
          <div key={f.id} className="row"><div className="m">
            <label className="check"><input type="checkbox" checked={picks.has(f.id)} disabled={!!f.problem} onChange={() => toggle(f.id, f.name)} aria-label={`Bring over ${f.name}`} />
              <span><b>{f.name}</b>{f.folder && ' (folder)'}</span></label>
            <small>{f.problem ?? [f.folder ? 'Everything inside comes with it' : size(f.size), f.modified && `Changed ${new Date(f.modified).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`].filter(Boolean).join(' · ')}</small>
          </div>
          {f.folder && <button className="btn sm alt" disabled={busy} onClick={() => setTrail([...trail, { id: f.id, name: f.name }])} aria-label={`Open folder ${f.name}`}>Open</button>}
          </div>
        ))}
      </div>
      {next && <button className="btn alt" disabled={busy} onClick={() => open(here.id, next)}>Show more</button>}

      {picks.size > 0 && <>
        <b>{count(picks.size, 'item')} chosen</b>
        <div className="chips">{[...picks].map(([id, name]) => <button key={id} className="chip" onClick={() => toggle(id, name)} aria-label={`Remove ${name}`}>{name} ✕</button>)}</div>
        <label htmlFor="i-cat">File them under</label>
        <select id="i-cat" value={target} onChange={e => setTarget(e.target.value)} disabled={busy}>
          <option value="">Choose a category</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label htmlFor="i-tags">Tags for every file (separate with commas)</label>
        <input id="i-tags" value={tags} onChange={e => setTags(e.target.value)} placeholder="For example: Old Google files, 2023" disabled={busy} />
        <p className="note">Each file is also tagged with {account.email} and keeps the name of the Google folder it came from. Searching either one finds it later.</p>
        <button className="btn" disabled={busy} onClick={start}>{busy ? 'Starting…' : `Bring over ${count(picks.size, 'item')}`}</button>
      </>}
      <button className="btn alt" disabled={busy} onClick={onBack}>Back</button>
    </div>
  );
}

/** Keeps asking the portal to copy the next batch until the import is finished, stopped, or the page is closed. */
function Run({ job: first, onBack }: { job: ImportJob; onBack: () => void }) {
  const [job, setJob] = useState(first);
  const [note, setNote] = useState('');
  const [stalled, setStalled] = useState('');
  const [round, setRound] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (job.status !== 'running') { api.imports.job(job.id).then(j => alive.current && setJob(j)).catch(() => undefined); return; }
    let on = true;
    (async () => {
      let misses = 0;
      while (on && alive.current) {
        try {
          const j = await api.imports.step(first.id);
          if (!on || !alive.current) return;
          misses = 0; setJob(p => ({ ...p, ...j }));
          if (j.status !== 'running') { setNote(''); setJob(await api.imports.job(first.id)); return; }
          if (j.busy) { setNote('This import is also open somewhere else. Waiting for it…'); await pause(4000); }
          else if (j.wait) { setNote('Google or storage is busy. Trying again shortly…'); await pause(6000); }
          else setNote('');
        } catch (e) {
          if (!on || !alive.current) return;
          if (e instanceof ApiError && e.status >= 400 && e.status < 500) { setStalled(e.message); return; }
          if (++misses >= 5) { setStalled('The connection keeps dropping. Everything copied so far is kept.'); return; }
          setNote('Connection dropped. Trying again…'); await pause(3000 * misses);
        }
      }
    })();
    return () => { on = false; };
  }, [round, job.status === 'running']);

  async function stop() { try { setJob(await api.imports.stop(job.id)); } catch (e) { setStalled(say(e, 'Stop did not go through. Try again.')); } }
  async function again() {
    setStalled('');
    try { const j = await api.imports.resume(job.id); setJob(p => ({ ...p, ...j, problems: undefined })); setRound(r => r + 1); }
    catch (e) { setStalled(say(e, 'The import could not be carried on. Try again.')); }
  }
  const total = job.done + job.skipped + job.failed + job.waiting;
  const running = job.status === 'running' && !stalled;

  return (
    <div className="card form" aria-live="polite">
      <b>{job.status === 'done' ? 'Import finished' : job.status === 'stopped' ? 'Import stopped' : `Copying from ${job.source_account}`}</b>
      {running && <>
        <progress value={total ? total - job.waiting : 0} max={total || 1} aria-label="Import progress" />
        <p className="note">Keep this page open while it copies. If you close it, nothing is lost: come back and choose Carry on.</p>
      </>}
      <dl className="kv">
        <dt>Copied</dt><dd>{count(job.done, 'file')}{job.bytes_done ? ` (${size(job.bytes_done)})` : ''}</dd>
        {job.skipped > 0 && <><dt>Skipped</dt><dd>{job.skipped}</dd></>}
        {job.failed > 0 && <><dt>Not copied</dt><dd>{job.failed}</dd></>}
        {job.status !== 'done' && <><dt>Still to go</dt><dd>{job.waiting}{running ? ' found so far' : ''}</dd></>}
        {running && job.current && <><dt>Working on</dt><dd>{job.current}</dd></>}
      </dl>
      {running && note && <p className="note" role="status">{note}</p>}
      {job.status === 'stopped' && job.stop_reason && <p className="note">{job.stop_reason}</p>}
      {stalled && <p className="err" role="alert">{stalled}</p>}
      {job.problems && job.problems.length > 0 && <>
        <b>Files that were not copied</b>
        <div className="list">
          {job.problems.map((p, i) => (
            <div key={i} className="row"><div className="m"><b>{p.name ?? 'Unnamed item'}</b>
              <small>{[p.path, p.note].filter(Boolean).join(' · ')}</small>
              <span className={`pill ${p.status === 'failed' ? 'warn' : ''}`}>{p.status === 'failed' ? 'Not copied' : 'Skipped'}</span></div></div>
          ))}
        </div>
      </>}
      {running && <button className="btn alt" onClick={stop}>Stop</button>}
      {(job.status === 'stopped' || stalled) && <button className="btn" onClick={again}>Carry on</button>}
      {job.status === 'done' && job.failed > 0 && <button className="btn alt" onClick={again}>Try the {count(job.failed, 'file')} that failed again</button>}
      <button className="btn alt" onClick={onBack}>{job.status === 'done' ? 'Done' : 'Back'}</button>
    </div>
  );
}
