import { app } from '@azure/functions';
import { HttpError } from '../lib/auth';
import { db } from '../lib/db';
import * as graph from '../lib/graph';
import { readJson, secured } from '../lib/http';
import { chunkProblem, cleanFileName, cleanTags, disposition, maxUploadBytes } from '../lib/uploads';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };
const storageDown = (e: unknown) => e instanceof graph.GraphError
  ? new HttpError(502, 'The portal could not reach its file storage. Try again in a minute, and tell an Admin if it keeps happening.') : e;

// POST /api/uploads: start an upload. The file itself follows in pieces.
app.http('uploads-start', { methods: ['POST'], authLevel: 'anonymous', route: 'uploads', handler: secured(async (req, user, ctx) => {
  const b = await readJson<{ name?: string; size?: number; category_id?: string; sha256?: string; mime_type?: string;
    tags?: unknown; expires_on?: string | null; allow_duplicate?: boolean }>(req);
  const name = cleanFileName(b.name), size = Number(b.size);
  if (!name) throw new HttpError(400, 'The file needs a name.');
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(400, 'That file is empty.');
  if (size > maxUploadBytes()) throw new HttpError(413, `That file is too large. The limit is ${Math.round(maxUploadBytes() / 1048576)} MB.`);
  if (!b.category_id || !UUID.test(b.category_id)) throw new HttpError(400, 'Choose a category for the file.');
  const sha = typeof b.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(b.sha256) ? b.sha256.toLowerCase() : null;
  const expires = b.expires_on && /^\d{4}-\d{2}-\d{2}$/.test(b.expires_on) ? b.expires_on : null;

  const allowed = await db().rpc('can_upload_to_category', { p_user: user.id, p_cat: b.category_id });
  if (allowed.error) throw allowed.error;
  if (!allowed.data) throw new HttpError(403, 'You cannot add files to that category.');

  // Same file already here? Say so before any bytes move. Only name the existing copy if this person may see it.
  if (sha && !b.allow_duplicate) {
    const same = await db().from('documents').select('id, name').eq('sha256', sha).neq('status', 'retired').limit(5);
    if (same.error) throw same.error;
    if (same.data.length) {
      let shown: { id: string; name: string } | null = null;
      for (const d of same.data) {
        const ok = await db().rpc('can_see_document', { p_user: user.id, p_doc: d.id });
        if (ok.data) { shown = d; break; }
      }
      return { status: 409, jsonBody: { duplicate: true, existing: shown,
        error: shown ? `This file is already in the portal as "${shown.name}".` : 'This file is already in the portal.' } };
    }
  }

  const cat = await db().from('categories').select('id, name, drive_folder_id').eq('id', b.category_id).single();
  if (cat.error) throw cat.error;
  try {
    let folderId = cat.data.drive_folder_id as string | null;
    if (!folderId) {
      folderId = await graph.ensureCategoryFolder(cat.data.name);
      await db().from('categories').update({ drive_folder_id: folderId }).eq('id', cat.data.id);
    }
    const session = await graph.createUploadSession(folderId, name);
    const made = await db().from('uploads').insert({
      user_id: user.id, category_id: cat.data.id, name, size_bytes: size, mime_type: b.mime_type?.slice(0, 120) || null, sha256: sha,
      tags: cleanTags(b.tags), expires_on: expires, upload_url: session.uploadUrl, expires_at: session.expiresAt,
    }).select('id').single();
    if (made.error) { await graph.cancelUpload(session.uploadUrl); throw made.error; }
    return { upload_id: made.data.id, chunk_size: graph.CHUNK_SIZE };
  } catch (e) { ctx.error(e); throw storageDown(e); }
}) });

// PUT /api/uploads/{id}/chunk?start=<byte>: one piece of the file. The API passes it on; the browser never talks to storage.
app.http('uploads-chunk', { methods: ['PUT'], authLevel: 'anonymous', route: 'uploads/{id}/chunk', handler: secured(async (req, user, ctx) => {
  const id = idParam(req.params.id);
  const up = await db().from('uploads').select('*').eq('id', id).eq('user_id', user.id).maybeSingle();
  if (up.error) throw up.error;
  if (!up.data) throw new HttpError(404, 'That upload was not found. Start it again.');
  if (new Date(up.data.expires_at).getTime() < Date.now()) {
    await db().from('uploads').delete().eq('id', id);
    throw new HttpError(410, 'That upload took too long and was closed. Start it again.');
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  const start = Number(req.query.get('start'));
  const problem = chunkProblem(start, bytes.byteLength, Number(up.data.next_byte), Number(up.data.size_bytes));
  if (problem) return { status: 409, jsonBody: { error: problem, next_byte: Number(up.data.next_byte) } };

  let result: Awaited<ReturnType<typeof graph.putChunk>>;
  try { result = await graph.putChunk(up.data.upload_url, bytes, start, Number(up.data.size_bytes)); }
  catch (e) { ctx.error(e); throw storageDown(e); }

  if (!result.file) {
    await db().from('uploads').update({ next_byte: result.nextByte, last_piece_at: new Date().toISOString() }).eq('id', id);
    return { done: false, next_byte: result.nextByte };
  }

  // Last piece is in. Only now does the document exist.
  const cat = await db().from('categories').select('retention_months').eq('id', up.data.category_id).single();
  const months = cat.data?.retention_months as number | null | undefined;
  const retain = months ? new Date(new Date().setMonth(new Date().getMonth() + months)).toISOString().slice(0, 10) : null;
  const doc = await db().from('documents').insert({
    category_id: up.data.category_id, name: up.data.name, status: 'filed', drive_item_id: result.file.id, size_bytes: result.file.size,
    mime_type: up.data.mime_type, sha256: up.data.sha256, tags: up.data.tags, source: 'upload', uploaded_by: user.id, owner_id: user.id,
    expires_on: up.data.expires_on, retain_until: retain,
  }).select('id, name').single();
  if (doc.error) {
    // Do not leave a file in storage that the portal has no record of.
    await graph.deleteItem(result.file.id).catch(e => ctx.error(e));
    throw doc.error;
  }
  await db().from('uploads').delete().eq('id', id);
  await db().from('audit_log').insert({ actor_id: user.id, action: 'document.upload', entity: 'document', entity_id: doc.data.id,
    detail: { name: doc.data.name, size: result.file.size, category_id: up.data.category_id } });
  return { done: true, document: doc.data };
}) });

// GET /api/uploads/{id}: how far an upload has got, so a stopped upload carries on from there and not from the start.
app.http('uploads-status', { methods: ['GET'], authLevel: 'anonymous', route: 'uploads/{id}', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  const up = await db().from('uploads').select('next_byte, size_bytes, expires_at').eq('id', id).eq('user_id', user.id).maybeSingle();
  if (up.error) throw up.error;
  if (!up.data || new Date(up.data.expires_at).getTime() < Date.now()) throw new HttpError(404, 'That upload is no longer open. Start it again.');
  return { next_byte: Number(up.data.next_byte), size: Number(up.data.size_bytes), chunk_size: graph.CHUNK_SIZE };
}) });

// DELETE /api/uploads/{id}: give up on an upload.
app.http('uploads-cancel', { methods: ['DELETE'], authLevel: 'anonymous', route: 'uploads/{id}', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  const up = await db().from('uploads').select('upload_url').eq('id', id).eq('user_id', user.id).maybeSingle();
  if (up.error) throw up.error;
  if (up.data) { await graph.cancelUpload(up.data.upload_url); await db().from('uploads').delete().eq('id', id); }
  return { ok: true };
}) });

// POST /api/documents/tags: add or remove tags on many documents at once. An Admin can tag anything they can see;
// everyone else can tag the files they added themselves. Files a person may not change are skipped and counted.
app.http('documents-tags', { methods: ['POST'], authLevel: 'anonymous', route: 'documents/tags', handler: secured(async (req, user) => {
  const b = await readJson<{ ids?: unknown; add?: unknown; remove?: unknown }>(req);
  const ids = [...new Set(Array.isArray(b.ids) ? b.ids.map(String) : [])].slice(0, 500);
  if (!ids.length || ids.some(i => !/^[0-9a-f-]{36}$/i.test(i))) throw new HttpError(400, 'Choose the files first.');
  const add = cleanTags(b.add), remove = cleanTags(b.remove).map(t => t.toLowerCase());
  if (!add.length && !remove.length) throw new HttpError(400, 'Type a tag first.');
  const isAdmin = user.kind === 'staff' && user.role === 'admin';
  const found = await db().from('documents').select('id, tags, uploaded_by').in('id', ids);
  if (found.error) throw found.error;
  let changed = 0, skipped = ids.length - found.data.length;
  for (const d of found.data) {
    const sees = await db().rpc('can_see_document', { p_user: user.id, p_doc: d.id });
    if (sees.error) throw sees.error;
    if (!sees.data || !(isAdmin || d.uploaded_by === user.id)) { skipped++; continue; }
    const next = cleanTags([...(d.tags as string[]).filter(t => !remove.includes(t.toLowerCase())), ...add]);
    if (next.join('\u0000') === (d.tags as string[]).join('\u0000')) continue;
    const u = await db().from('documents').update({ tags: next }).eq('id', d.id);
    if (u.error) throw u.error;
    changed++;
  }
  if (changed) await db().from('audit_log').insert({ actor_id: user.id, action: 'document.tags', entity: 'document', entity_id: null, detail: { files: changed, added: add, removed: remove } });
  return { changed, skipped };
}) });

// DELETE /api/documents/{id}: an Admin removes a document. The file goes to the storage account's recycle bin (Microsoft keeps it
// there for about 93 days) and leaves the portal at once. A file that belongs to a request, or is still inside its keep-until
// date, is refused: those are records.
app.http('documents-delete', { methods: ['DELETE'], authLevel: 'anonymous', route: 'documents/{id}', handler: secured(async (req, user, ctx) => {
  if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can delete a document.');
  const id = idParam(req.params.id);
  const doc = await db().from('documents').select('name, drive_item_id, submission_id, retain_until, size_bytes, category_id, source').eq('id', id).maybeSingle();
  if (doc.error) throw doc.error;
  if (!doc.data) throw new HttpError(404, 'That document was not found.');
  if (doc.data.submission_id) throw new HttpError(409, 'This file is part of a request, so it is kept as the record of that request and cannot be deleted here.');
  if (doc.data.retain_until && doc.data.retain_until > new Date().toISOString().slice(0, 10)) throw new HttpError(409, `This file has to be kept until ${doc.data.retain_until}, so it cannot be deleted yet.`);
  if (doc.data.drive_item_id) {
    try { await graph.deleteItem(doc.data.drive_item_id); }
    catch (e) { ctx.error(e); throw storageDown(e); }
  }
  const gone = await db().from('documents').delete().eq('id', id);
  if (gone.error) throw gone.error;
  await db().from('audit_log').insert({ actor_id: user.id, action: 'document.delete', entity: 'document', entity_id: id,
    detail: { name: doc.data.name, size_bytes: doc.data.size_bytes, category_id: doc.data.category_id, source: doc.data.source } });
  return { ok: true };
}) });

// GET /api/documents/{id}/download: the file itself, after a permission check. Every open is written to the audit log.
app.http('documents-download', { methods: ['GET'], authLevel: 'anonymous', route: 'documents/{id}/download', handler: secured(async (req, user, ctx) => {
  const id = idParam(req.params.id);
  const ok = await db().rpc('can_see_document', { p_user: user.id, p_doc: id });
  if (ok.error) throw ok.error;
  // Same answer whether it does not exist or is not theirs to see.
  if (!ok.data) throw new HttpError(404, 'That document was not found.');
  const doc = await db().from('documents').select('name, mime_type, drive_item_id').eq('id', id).single();
  if (doc.error) throw doc.error;
  if (!doc.data.drive_item_id) throw new HttpError(404, 'This document has no file attached.');
  let bytes: Uint8Array;
  try { bytes = await graph.download(doc.data.drive_item_id); }
  catch (e) { ctx.error(e); throw storageDown(e); }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'document.view', entity: 'document', entity_id: id });
  const d = disposition(doc.data.mime_type, doc.data.name);
  return { status: 200, body: bytes, headers: { 'Content-Type': d.type, 'Content-Disposition': d.header,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } };
}) });

// GET /api/storage: how full the storage account is. Admins only.
app.http('storage', { methods: ['GET'], authLevel: 'anonymous', route: 'storage', handler: secured(async (_req, user, ctx) => {
  if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can see storage use.');
  const settings = await db().from('org_settings').select('storage_warn_percent').single();
  try {
    const q = await graph.quota();
    const percent = q.total ? Math.round((q.used / q.total) * 1000) / 10 : 0;
    const warnAt = settings.data?.storage_warn_percent ?? 80;
    return { used_bytes: q.used, total_bytes: q.total, remaining_bytes: q.remaining, percent_used: percent, warn_at_percent: warnAt, warning: percent >= warnAt };
  } catch (e) { ctx.error(e); throw storageDown(e); }
}) });
