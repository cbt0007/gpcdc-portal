import { app, InvocationContext } from '@azure/functions';
import { ensurePath, targetPath } from '../lib/organize';
import { atLeast, HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import * as google from '../lib/google';
import * as graph from '../lib/graph';
import { open, readJson, secured } from '../lib/http';
import { cleanTags, maxUploadBytes } from '../lib/uploads';

// Bringing files over from Google Drive. The person's browser only ever talks to the portal:
// the portal reads from Google and writes to its own storage, a few megabytes at a time, so
// a file of any size gets across and a dropped connection carries on where it stopped.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };
const WORK_MS = Number(process.env.IMPORT_STEP_MS || 15_000);   // how long one request keeps working before it reports back
const ENDED = 'The connection to this Google account has ended. Connect it again, then carry on.';

function allowed(user: PortalUser) {
  if (!atLeast(user, 'submitter')) throw new HttpError(403, 'Your account cannot bring files into the portal.');
  if (!google.ready()) throw new HttpError(503, 'The Google Drive import has not been set up yet. Ask an Admin.');
}
/** The result of a database call, or its error thrown. The database has no generated types here, so rows are loosely typed. */
const fail = (r: { data: unknown; error: unknown }): any => { if (r.error) throw r.error; return r.data; };
const maybe = fail;   // same check; the name marks lookups that may find nothing

async function account(user: PortalUser, where: { id?: string; email?: string }) {
  let q = db().from('google_accounts').select('id, email, refresh_token').eq('user_id', user.id);
  q = where.id ? q.eq('id', where.id) : q.eq('email', where.email!);
  return maybe(await q.maybeSingle());
}
async function tokenFor(acc: { id: string; refresh_token: string }): Promise<string> {
  try { return await google.accessToken(acc.id, acc.refresh_token); }
  catch (e) { if (e instanceof google.GoogleError && e.signedOut) throw new HttpError(409, ENDED); throw e; }
}
/** Turns a Google problem on a screen the person is looking at into a plain message. */
function googleDown(e: unknown): unknown {
  if (!(e instanceof google.GoogleError)) return e;
  if (e.signedOut) return new HttpError(409, ENDED);
  if (e.status === 404) return new HttpError(404, 'That folder is no longer in Google Drive.');
  return new HttpError(502, 'Google Drive did not answer. Try again in a minute.');
}

const progress = async (jobId: string) => {
  const p = (fail(await db().rpc('import_progress', { p_job: jobId })) as any[])[0];
  return { waiting: Number(p.waiting) + Number(p.working), done: Number(p.done), skipped: Number(p.skipped), failed: Number(p.failed), bytes_done: Number(p.bytes_done) };
};

// GET /api/import/google: this person's connected accounts and recent imports.
app.http('import-home', { methods: ['GET'], authLevel: 'anonymous', route: 'import/google', handler: secured(async (_req, user) => {
  if (!atLeast(user, 'submitter')) throw new HttpError(403, 'Your account cannot bring files into the portal.');
  if (!google.ready()) return { available: false, accounts: [], jobs: [] };
  const accounts = fail(await db().from('google_accounts').select('id, email, connected_at').eq('user_id', user.id).order('email'));
  const jobs = fail(await db().from('import_jobs').select('id, source_account, status, stop_reason, created_at, categories(name)')
    .eq('user_id', user.id).order('created_at', { ascending: false }).limit(10));
  return { available: true, accounts, jobs: await Promise.all(jobs.map(async (j: any) => ({
    id: j.id, source_account: j.source_account, status: j.status, stop_reason: j.stop_reason, created_at: j.created_at,
    category_name: j.categories?.name ?? '', ...(await progress(j.id)) }))) };
}) });

// POST /api/import/google/connect: where to send the person to give read-only permission.
app.http('import-connect', { methods: ['POST'], authLevel: 'anonymous', route: 'import/google/connect', handler: secured(async (_req, user) => {
  allowed(user);
  const s = google.newState();
  await db().from('google_oauth_states').delete().lt('created_at', new Date(Date.now() - 600_000).toISOString());
  fail(await db().from('google_oauth_states').insert({ state_hash: s.hash, user_id: user.id }));
  return { url: google.consentUrl(s.state) };
}) });

// GET /api/import/google/callback: Google sends the person back here. There is no portal sign-in on this
// request, so the one-time code handed out by "connect" is what says whose account this is.
app.http('import-callback', { methods: ['GET'], authLevel: 'anonymous', route: 'import/google/callback', handler: open(async (req, ctx) => {
  const back = (result: string) => ({ status: 302, headers: { Location: `/?import=${result}`, 'Cache-Control': 'no-store' } });
  const state = req.query.get('state'), code = req.query.get('code');
  if (!state || !google.ready()) return back('failed');
  const cutoff = new Date(Date.now() - 600_000).toISOString();
  const used = fail(await db().from('google_oauth_states').delete().eq('state_hash', google.hashState(state)).gt('created_at', cutoff).select('user_id'));
  if (!used.length) return back('failed');
  if (!code) return back('declined');
  const userId = used[0].user_id as string;
  try {
    const { refreshToken, email } = await google.finishSignIn(code);
    const saved = fail(await db().from('google_accounts').upsert({ user_id: userId, email, refresh_token: google.seal(refreshToken), connected_at: new Date().toISOString() },
      { onConflict: 'user_id,email' }).select('id').single());
    google.forget(saved.id);
    await db().from('audit_log').insert({ actor_id: userId, action: 'import.google_connected', entity: 'google_account', entity_id: saved.id, detail: { email } });
    return back('connected');
  } catch (e) {
    ctx.error(e);
    return back(e instanceof google.GoogleError && e.reason === 'scope' ? 'declined' : 'failed');
  }
}) });

// DELETE /api/import/google/accounts/{id}: disconnect. Also tells Google to cancel the permission.
app.http('import-disconnect', { methods: ['DELETE'], authLevel: 'anonymous', route: 'import/google/accounts/{id}', handler: secured(async (req, user) => {
  const acc = await account(user, { id: idParam(req.params.id) });
  if (!acc) throw new HttpError(404, 'That Google account is not connected.');
  await google.revoke(acc.refresh_token).catch(() => undefined);
  fail(await db().from('google_accounts').delete().eq('id', acc.id));
  google.forget(acc.id);
  await db().from('audit_log').insert({ actor_id: user.id, action: 'import.google_disconnected', entity: 'google_account', entity_id: acc.id, detail: { email: acc.email } });
  return { ok: true };
}) });

// GET /api/import/google/accounts/{id}/files?folder=&page=: look inside a folder to choose what to bring over.
app.http('import-browse', { methods: ['GET'], authLevel: 'anonymous', route: 'import/google/accounts/{id}/files', handler: secured(async (req, user, ctx) => {
  allowed(user);
  const acc = await account(user, { id: idParam(req.params.id) });
  if (!acc) throw new HttpError(404, 'That Google account is not connected.');
  const folder = req.query.get('folder') || 'root', page = req.query.get('page');
  if (!google.validId(folder)) throw new HttpError(400, 'That folder was not readable.');
  try {
    const r = await google.listFolder(await tokenFor(acc), folder, page, 100);
    return { next: r.next, files: r.files.map(f => {
      const plan = f.isFolder ? null : google.planFor(f, maxUploadBytes());
      return { id: f.id, name: f.name, folder: f.isFolder, size: f.size, modified: f.modified,
        problem: plan && (plan.action === 'skip' || plan.action === 'fail') ? plan.note : null };
    }) };
  } catch (e) { ctx.error(e); throw googleDown(e); }
}) });

// POST /api/import/jobs: start bringing over the chosen files and folders.
app.http('import-start', { methods: ['POST'], authLevel: 'anonymous', route: 'import/jobs', handler: secured(async (req, user) => {
  allowed(user);
  const b = await readJson<{ account_id?: string; category_id?: string; tags?: unknown; picks?: unknown }>(req);
  if (!b.account_id || !UUID.test(b.account_id)) throw new HttpError(400, 'Choose a Google account.');
  if (!b.category_id || !UUID.test(b.category_id)) throw new HttpError(400, 'Choose a category for the files.');
  const picks = [...new Set(Array.isArray(b.picks) ? b.picks.filter(google.validId) : [])].filter(p => p !== 'shared');
  if (!picks.length) throw new HttpError(400, 'Choose at least one file or folder.');
  if (picks.length > 500) throw new HttpError(400, 'Choose up to 500 items at a time. A folder counts as one, however much is inside it.');
  const acc = await account(user, { id: b.account_id });
  if (!acc) throw new HttpError(404, 'That Google account is not connected.');
  if (!fail(await db().rpc('can_upload_to_category', { p_user: user.id, p_cat: b.category_id }))) throw new HttpError(403, 'You cannot add files to that category.');

  const job = fail(await db().from('import_jobs').insert({ user_id: user.id, source_account: acc.email, category_id: b.category_id,
    tags: cleanTags(b.tags).slice(0, 11) }).select('id').single());
  const rows = picks.map(google_id => ({ job_id: job.id, google_id }));
  const added = await db().from('import_items').insert(rows);
  if (added.error) { await db().from('import_jobs').delete().eq('id', job.id); throw added.error; }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'import.started', entity: 'import_job', entity_id: job.id,
    detail: { source_account: acc.email, picks: picks.length, category_id: b.category_id } });
  return { id: job.id };
}) });

async function ownJob(user: PortalUser, id: string) {
  const job = maybe(await db().from('import_jobs').select('*').eq('id', id).eq('user_id', user.id).maybeSingle());
  if (!job) throw new HttpError(404, 'That import was not found.');
  return job;
}
// Wrapped in jsonBody because the answer has a field called "status" (running, done, stopped), which must not be read as the HTTP status.
const report = async (job: any, extra: Record<string, unknown> = {}) => ({ jsonBody: { id: job.id, status: job.status, stop_reason: job.stop_reason ?? null,
  source_account: job.source_account, ...(await progress(job.id)), ...extra } });

// GET /api/import/jobs/{id}: how it went, with every file that was not copied and why.
app.http('import-job', { methods: ['GET'], authLevel: 'anonymous', route: 'import/jobs/{id}', handler: secured(async (req, user) => {
  const job = await ownJob(user, idParam(req.params.id));
  const problems = fail(await db().from('import_items').select('name, path, status, note').eq('job_id', job.id).in('status', ['failed', 'skipped']).order('created_at').limit(500));
  return report(job, { problems });
}) });

// POST /api/import/jobs/{id}/stop and /resume
app.http('import-stop', { methods: ['POST'], authLevel: 'anonymous', route: 'import/jobs/{id}/stop', handler: secured(async (req, user) => {
  const job = await ownJob(user, idParam(req.params.id));
  if (job.status === 'running') fail(await db().from('import_jobs').update({ status: 'stopped', stop_reason: 'You stopped it.' }).eq('id', job.id));
  return report(await ownJob(user, job.id));
}) });
app.http('import-resume', { methods: ['POST'], authLevel: 'anonymous', route: 'import/jobs/{id}/resume', handler: secured(async (req, user) => {
  allowed(user);
  const job = await ownJob(user, idParam(req.params.id));
  if (job.status !== 'running') {
    if (!(await account(user, { email: job.source_account }))) throw new HttpError(409, `Connect ${job.source_account} again first.`);
    // Files that failed get another go. Files that were skipped on purpose stay skipped.
    fail(await db().from('import_items').update({ status: 'waiting', note: null, tries: 0, finished_at: null }).eq('job_id', job.id).eq('status', 'failed'));
    fail(await db().from('import_jobs').update({ status: 'running', stop_reason: null, finished_at: null }).eq('id', job.id));
  }
  return report(await ownJob(user, job.id));
}) });

// POST /api/import/jobs/{id}/step: do about fifteen seconds of copying, then say how far it has got.
// The browser calls this again and again until the job is done. Closing the browser pauses the job; nothing is lost.
app.http('import-step', { methods: ['POST'], authLevel: 'anonymous', route: 'import/jobs/{id}/step', handler: secured(async (req, user, ctx) => {
  allowed(user);
  let job = await ownJob(user, idParam(req.params.id));
  if (job.status !== 'running') return report(job);
  if (!fail(await db().rpc('import_claim', { p_job: job.id, p_user: user.id, p_seconds: 90 }))) return report(job, { busy: true });

  const stop = async (reason: string) => { await db().from('import_jobs').update({ status: 'stopped', stop_reason: reason }).eq('id', job.id); };
  let current: string | null = null, wait = false;
  try {
    const acc = await account(user, { email: job.source_account });
    if (!acc) { await stop(`${job.source_account} is no longer connected. Connect it again, then carry on.`); return report(await ownJob(user, job.id)); }
    let token: string;
    try { token = await google.accessToken(acc.id, acc.refresh_token); }
    catch (e) {
      if (e instanceof google.GoogleError && e.signedOut) { await stop(ENDED); return report(await ownJob(user, job.id)); }
      throw e;
    }
    // Still allowed to file here? Roles and categories can change while a long import runs.
    if (!fail(await db().rpc('can_upload_to_category', { p_user: user.id, p_cat: job.category_id }))) {
      await stop('You can no longer add files to the category this import was filing into.'); return report(await ownJob(user, job.id));
    }

    const until = Date.now() + WORK_MS;
    while (Date.now() < until) {
      // 'working' sorts after 'waiting', so a half-copied file is always finished before a new one starts.
      const item = maybe(await db().from('import_items').select('*').eq('job_id', job.id).in('status', ['working', 'waiting'])
        .order('status', { ascending: false }).order('created_at').limit(1).maybeSingle());
      if (!item) {
        fail(await db().from('import_jobs').update({ status: 'done', finished_at: new Date().toISOString() }).eq('id', job.id).eq('status', 'running'));
        const p = await progress(job.id);
        await db().from('audit_log').insert({ actor_id: user.id, action: 'import.finished', entity: 'import_job', entity_id: job.id, detail: p });
        break;
      }
      current = item.name ?? null;
      try { await work(job, item, token, user, until, ctx); }
      catch (e) {
        if (e instanceof google.GoogleError && e.signedOut) { google.forget(acc.id); await stop(ENDED); break; }
        if (e instanceof google.GoogleError && !e.temporary) { await settle(item.id, 'failed', google.refusal(e)); continue; }
        // Google or storage is busy. Leave the file as it is and let the browser try again shortly.
        // A file that keeps failing is set aside after five tries so it cannot hold up everything behind it.
        ctx.error(e);
        if (Number(item.tries) >= 4) { if (item.upload_url) await graph.cancelUpload(item.upload_url); await settle(item.id, 'failed', 'Could not be copied after five tries. Try it again later.', { next_byte: 0 }); continue; }
        await db().from('import_items').update({ tries: Number(item.tries) + 1 }).eq('id', item.id);
        wait = true; break;
      }
      // Someone pressed Stop while this was working.
      if (fail(await db().from('import_jobs').select('status').eq('id', job.id).single()).status !== 'running') break;
    }
  } finally {
    await db().from('import_jobs').update({ busy_until: null }).eq('id', job.id);
  }
  job = await ownJob(user, job.id);
  return report(job, { current: job.status === 'running' ? current : null, wait });
}) });

const settle = async (itemId: string, status: 'done' | 'skipped' | 'failed', note: string | null, more: Record<string, unknown> = {}) => {
  fail(await db().from('import_items').update({ status, note, upload_url: null, upload_expires: null, finished_at: new Date().toISOString(), ...more }).eq('id', itemId));
};

/** One unit of work: look up a pick, list a page of a folder, or copy (part of) a file. */
async function work(job: any, item: any, token: string, user: PortalUser, until: number, ctx: InvocationContext): Promise<void> {
  if (item.kind === 'pick') {
    const f = await google.getFile(token, item.google_id);
    fail(await db().from('import_items').update(describe(f)).eq('id', item.id));
    return;
  }

  if (item.kind === 'folder') {
    const page = await google.listFolder(token, item.google_id, item.page_token);
    const path = [item.path, item.name].filter(Boolean).join('/');
    if (page.files.length) fail(await db().from('import_items').upsert(page.files.map(f => ({ job_id: job.id, google_id: f.id, path, ...describe(f) })),
      { onConflict: 'job_id,google_id', ignoreDuplicates: true }));
    if (page.next) fail(await db().from('import_items').update({ page_token: page.next }).eq('id', item.id));
    else await settle(item.id, 'done', null, { page_token: null });
    return;
  }

  // A file.
  const meta: google.GFile = { id: item.google_id, name: item.name, mimeType: item.mime_type ?? '', isFolder: false, size: item.size_bytes == null ? null : Number(item.size_bytes),
    sha256: item.sha256, created: item.source_created, modified: item.source_modified, owner: item.source_owner, trashed: false, canDownload: true };
  const plan = google.planFor(meta, maxUploadBytes());
  if (plan.action === 'skip' || plan.action === 'fail') return settle(item.id, plan.action === 'skip' ? 'skipped' : 'failed', plan.note);

  if (item.status === 'waiting') {
    const before = fail(await db().from('documents').select('id').eq('source', 'google_drive').eq('source_ref', item.google_id).neq('status', 'retired').limit(1));
    if (before.length) return settle(item.id, 'skipped', 'Already brought over from Google Drive.', { document_id: before[0].id });
    if (item.sha256) {
      const same = fail(await db().from('documents').select('id').eq('sha256', item.sha256).neq('status', 'retired').limit(1));
      if (same.length) return settle(item.id, 'skipped', 'The same file is already in the portal.');
    }
  }

  const cat = fail(await db().from('categories').select('id, name, drive_folder_id, retention_months').eq('id', job.category_id).single());
  let folderId = cat.drive_folder_id as string | null;
  if (!folderId) {
    folderId = await graph.ensureCategoryFolder(cat.name);
    await db().from('categories').update({ drive_folder_id: folderId }).eq('id', cat.id);
  }

  let stored: graph.StoredFile | undefined;
  if (plan.action === 'convert') {
    const bytes = await google.exportFile(token, item.google_id, plan.mime);
    if (!bytes.byteLength) return settle(item.id, 'skipped', 'An empty file.');
    const session = await graph.createUploadSession(folderId, plan.name);
    try {
      for (let at = 0; !stored;) {
        const r = await graph.putChunk(session.uploadUrl, bytes.subarray(at, Math.min(at + graph.CHUNK_SIZE, bytes.byteLength)), at, bytes.byteLength);
        stored = r.file; at = r.nextByte;
      }
    } catch (e) { await graph.cancelUpload(session.uploadUrl); throw e; }
  } else {
    const total = meta.size!;
    let url = item.upload_url as string | null, at = Number(item.next_byte);
    if (!url || !item.upload_expires || new Date(item.upload_expires).getTime() < Date.now() + 60_000) {
      const session = await graph.createUploadSession(folderId, plan.name);
      url = session.uploadUrl; at = 0;
      fail(await db().from('import_items').update({ status: 'working', upload_url: url, upload_expires: session.expiresAt, next_byte: 0 }).eq('id', item.id));
    }
    do {
      let piece: Uint8Array;
      try { piece = await google.downloadRange(token, item.google_id, at, Math.min(at + graph.CHUNK_SIZE, total) - 1); }
      catch (e) {
        // Google will never release this file: close the half-open upload so nothing is left behind in storage.
        if (e instanceof google.GoogleError && !e.temporary && !e.signedOut) await graph.cancelUpload(url);
        throw e;
      }
      if (piece.byteLength !== Math.min(graph.CHUNK_SIZE, total - at)) {
        await graph.cancelUpload(url);
        return settle(item.id, 'failed', 'Google sent a different amount of data than the file is supposed to hold. Try it again.', { next_byte: 0 });
      }
      const r = await graph.putChunk(url, piece, at, total);
      stored = r.file; at = r.nextByte;
      if (!stored) fail(await db().from('import_items').update({ next_byte: at }).eq('id', item.id));
    } while (!stored && Date.now() < until);
    if (!stored) return;                    // out of time for this request. The next one carries on from here.
  }

  const months = cat.retention_months as number | null;
  const retain = months ? new Date(new Date().setMonth(new Date().getMonth() + months)).toISOString().slice(0, 10) : null;
  // File it where it sat in Google Drive, or by its date if it was loose.
  let portalFolder: string | null = null;
  try { portalFolder = await ensurePath(cat.id, targetPath({ name: plan.name, source_path: item.path, source_created: item.source_created }), user.id); } catch { /* left at the top of the category */ }
  const doc = await db().from('documents').insert({
    category_id: cat.id, name: plan.name, status: 'filed', drive_item_id: stored.id, size_bytes: stored.size, mime_type: plan.mime.slice(0, 120),
    sha256: plan.action === 'copy' ? item.sha256 : null, tags: cleanTags([...(job.tags ?? []), job.source_account]),
    source: 'google_drive', source_account: job.source_account, source_ref: item.google_id, source_path: item.path || null,
    uploaded_by: user.id, owner_id: user.id, retain_until: retain, folder_id: portalFolder,
    fields: { source_created: item.source_created, source_modified: item.source_modified, source_owner: item.source_owner },
  }).select('id').single();
  if (doc.error) {
    // Never leave a file in storage that the portal has no record of.
    await graph.deleteItem(stored.id).catch(e => ctx.error(e));
    if ((doc.error as any).code === '23505') return settle(item.id, 'skipped', 'Already brought over from Google Drive.');
    throw doc.error;
  }
  await settle(item.id, 'done', null, { document_id: doc.data.id, size_bytes: stored.size, next_byte: stored.size });
  await db().from('audit_log').insert({ actor_id: user.id, action: 'document.import', entity: 'document', entity_id: doc.data.id,
    detail: { name: plan.name, size: stored.size, source_account: job.source_account, source_path: item.path || null, job_id: job.id } });
}

/** What Google says about a file, written to its row. Anything Google will not release is settled here, once. */
function describe(f: google.GFile) {
  const out = f.trashed ? { status: 'skipped', note: 'In the Google Drive trash.' }
    : !f.isFolder && !f.canDownload ? { status: 'failed', note: 'Its owner has turned off downloading.' }
    : { status: 'waiting', note: null };
  return { kind: f.isFolder ? 'folder' : 'file', name: f.name.slice(0, 300), mime_type: f.mimeType.slice(0, 200), size_bytes: f.size, sha256: f.sha256,
    source_created: f.created, source_modified: f.modified, source_owner: f.owner, ...out, finished_at: out.status === 'waiting' ? null : new Date().toISOString() };
}
