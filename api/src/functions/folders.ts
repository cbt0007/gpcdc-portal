import { app } from '@azure/functions';
import { HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import { readJson, secured } from '../lib/http';
import { ensurePath, targetPath } from '../lib/organize';

// Folders inside a category. The category decides who sees a file; folders keep things in order.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };
const isAdmin = (u: PortalUser) => u.kind === 'staff' && u.role === 'admin';
export const cleanFolderName = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
async function categories(user: PortalUser): Promise<{ id: string; can_upload: boolean }[]> {
  const r = await db().rpc('categories_for', { p_user: user.id });
  if (r.error) throw r.error;
  return r.data ?? [];
}

app.http('folders-list', { methods: ['GET'], authLevel: 'anonymous', route: 'folders', handler: secured(async (_req, user) => {
  const cats = (await categories(user)).map(c => c.id);
  if (!cats.length) return { folders: [] };
  const r = await db().from('folders').select('id, category_id, parent_id, name, created_by').in('category_id', cats).order('name').limit(5000);
  if (r.error) throw r.error;
  return { folders: r.data.map(({ created_by, ...f }) => ({ ...f, mine: isAdmin(user) || created_by === user.id })) };
}) });

app.http('folders-create', { methods: ['POST'], authLevel: 'anonymous', route: 'folders', handler: secured(async (req, user) => {
  const b = await readJson<{ category_id?: string; parent_id?: string | null; name?: string }>(req);
  const name = cleanFolderName(b.name);
  if (!name) throw new HttpError(400, 'Give the folder a name.');
  const cat = (await categories(user)).find(c => c.id === b.category_id);
  if (!cat || !(cat.can_upload || isAdmin(user))) throw new HttpError(403, 'You cannot add folders to that category.');
  if (b.parent_id) {
    // The parent has to be in the same category, and folders stop at eight levels.
    let at: string | null = idParam(b.parent_id), depth = 1;
    while (at) {
      const p: any = await db().from('folders').select('category_id, parent_id').eq('id', at).maybeSingle();
      if (!p.data || p.data.category_id !== cat.id) throw new HttpError(400, 'That folder is not in this category.');
      at = p.data.parent_id; if (++depth > 8) throw new HttpError(400, 'Folders can be eight levels deep at most.');
    }
  }
  const r = await db().from('folders').insert({ category_id: cat.id, parent_id: b.parent_id || null, name, created_by: user.id }).select('id').single();
  if (r.error) { if (r.error.code === '23505') throw new HttpError(409, 'There is already a folder with that name here.'); throw r.error; }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'folder.create', entity: 'folder', entity_id: r.data.id, detail: { name } });
  return { id: r.data.id };
}) });

app.http('folders-change', { methods: ['PATCH', 'DELETE'], authLevel: 'anonymous', route: 'folders/{id}', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  const f = await db().from('folders').select('id, name, category_id, created_by').eq('id', id).maybeSingle();
  if (f.error) throw f.error;
  if (!f.data || !(await categories(user)).some(c => c.id === f.data!.category_id)) throw new HttpError(404, 'That folder was not found.');
  if (!(isAdmin(user) || f.data.created_by === user.id)) throw new HttpError(403, 'Only an Admin or the person who made a folder can change it.');
  if (req.method === 'DELETE') {
    const kids = await db().from('folders').select('id', { count: 'exact', head: true }).eq('parent_id', id);
    const files = await db().from('documents').select('id', { count: 'exact', head: true }).eq('folder_id', id);
    if ((kids.count ?? 0) + (files.count ?? 0) > 0) throw new HttpError(409, 'This folder is not empty. Move or delete what is in it first.');
    const r = await db().from('folders').delete().eq('id', id); if (r.error) throw r.error;
    await db().from('audit_log').insert({ actor_id: user.id, action: 'folder.delete', entity: 'folder', entity_id: id, detail: { name: f.data.name } });
    return { ok: true };
  }
  const name = cleanFolderName((await readJson<{ name?: string }>(req)).name);
  if (!name) throw new HttpError(400, 'Give the folder a name.');
  const r = await db().from('folders').update({ name }).eq('id', id);
  if (r.error) { if (r.error.code === '23505') throw new HttpError(409, 'There is already a folder with that name here.'); throw r.error; }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'folder.rename', entity: 'folder', entity_id: id, detail: { from: f.data.name, to: name } });
  return { ok: true };
}) });

// POST /api/documents/move: put many files into a folder (or the top of a category) in one go.
app.http('documents-move', { methods: ['POST'], authLevel: 'anonymous', route: 'documents/move', handler: secured(async (req, user) => {
  const b = await readJson<{ ids?: unknown; category_id?: string; folder_id?: string | null }>(req);
  const ids = [...new Set(Array.isArray(b.ids) ? b.ids.map(String) : [])].slice(0, 5000);
  if (!ids.length || ids.some(i => !UUID.test(i))) throw new HttpError(400, 'Choose the files first.');
  const cat = (await categories(user)).find(c => c.id === b.category_id);
  if (!cat) throw new HttpError(400, 'Choose where to move them.');
  const folder = b.folder_id ? idParam(b.folder_id) : null;
  const r = await db().rpc('move_documents', { p_user: user.id, p_ids: ids, p_category: cat.id, p_folder: folder });
  if (r.error) { if (/not in that category/.test(r.error.message)) throw new HttpError(400, 'That folder is not in that category.'); throw r.error; }
  const row = (Array.isArray(r.data) ? r.data[0] : r.data) ?? { moved: 0, skipped: ids.length };
  if (Number(row.moved)) await db().from('audit_log').insert({ actor_id: user.id, action: 'document.move', entity: 'document', detail: { files: Number(row.moved), category_id: cat.id, folder_id: folder } });
  return { moved: Number(row.moved), skipped: Number(row.skipped) };
}) });

// POST /api/manage/documents/organize { category_id }: an Admin files every loose file in a category. A file that came
// from a folder elsewhere (a Google Drive import) goes into the same folders here; any other is split by the date in
// its name, or the date it was first created. Files already in a folder are not touched.
app.http('documents-organize', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/documents/organize', handler: secured(async (req, user) => {
  if (!isAdmin(user)) throw new HttpError(403, 'Only an Admin can do this.');
  const b = await readJson<{ category_id?: string }>(req);
  const cat = idParam(b.category_id);
  const loose: { id: string; name: string; source_path: string | null; fields: any }[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const r = await db().from('documents').select('id, name, source_path, fields').eq('category_id', cat).is('folder_id', null).order('id').range(from, from + 999);
    if (r.error) throw r.error;
    loose.push(...r.data);
    if (r.data.length < 1000) break;
  }
  const cache = new Map<string, string>(), byFolder = new Map<string, string[]>();
  let left = 0;
  for (const d of loose) {
    const parts = targetPath({ name: d.name, source_path: d.source_path, source_created: d.fields?.source_created });
    if (!parts.length) { left++; continue; }
    const folder = await ensurePath(cat, parts, user.id, cache);
    byFolder.set(folder!, [...(byFolder.get(folder!) ?? []), d.id]);
  }
  let filed = 0;
  for (const [folder, ids] of byFolder) for (let i = 0; i < ids.length; i += 100) {
    const u = await db().from('documents').update({ folder_id: folder }).in('id', ids.slice(i, i + 100)).is('folder_id', null);
    if (u.error) throw u.error;
    filed += Math.min(100, ids.length - i);
  }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'document.organize', entity: 'category', entity_id: cat, detail: { filed, folders: byFolder.size, left } });
  return { filed, folders: byFolder.size, left };
}) });

// POST /api/folders/move { ids, category_id, parent_id }: move whole folders, with everything inside them, into another
// folder or to the top of a category. An Admin can move any folder anywhere; the person who made a folder can move it
// within its category. Moving to another category changes who can see the files, so only an Admin can do that.
app.http('folders-move', { methods: ['POST'], authLevel: 'anonymous', route: 'folders/move', handler: secured(async (req, user) => {
  const b = await readJson<{ ids?: unknown; category_id?: string; parent_id?: string | null }>(req);
  const ids = [...new Set(Array.isArray(b.ids) ? b.ids.map(String) : [])].slice(0, 500);
  if (!ids.length || ids.some(i => !UUID.test(i))) throw new HttpError(400, 'Choose the folders first.');
  const cats = await categories(user);
  const cat = cats.find(c => c.id === b.category_id);
  if (!cat) throw new HttpError(400, 'Choose where to move them.');
  const target = b.parent_id ? idParam(b.parent_id) : null;
  const all = await db().from('folders').select('id, category_id, parent_id, name, created_by').in('category_id', cats.map(c => c.id)).limit(5000);
  if (all.error) throw all.error;
  const byId = new Map(all.data.map(f => [f.id, f]));
  if (target && byId.get(target)?.category_id !== cat.id) throw new HttpError(400, 'That folder is not in that category.');
  const kids = (id: string): string[] => all.data.filter(f => f.parent_id === id).flatMap(f => [f.id, ...kids(f.id)]);
  const height = (id: string): number => 1 + Math.max(0, ...all.data.filter(f => f.parent_id === id).map(f => height(f.id)));
  let depth = 0; for (let at = target; at; at = byId.get(at)?.parent_id ?? null) depth++;
  const picked = new Set(ids);
  let moved = 0; const skipped: string[] = [];
  for (const id of ids) {
    const f = byId.get(id);
    if (!f) { skipped.push('A folder was not found.'); continue; }
    // A folder chosen together with a folder it sits inside travels with that one.
    let under = false; for (let at = f.parent_id; at; at = byId.get(at)?.parent_id ?? null) if (picked.has(at)) under = true;
    if (under) continue;
    const crossing = f.category_id !== cat.id;
    if (!(isAdmin(user) || (f.created_by === user.id && !crossing))) { skipped.push(`${f.name}: only an Admin can move a folder someone else made, or move one to another category.`); continue; }
    const subtree = kids(id);
    if (target === id || (target && subtree.includes(target))) { skipped.push(`${f.name}: a folder cannot go inside itself.`); continue; }
    if (!crossing && (f.parent_id ?? null) === target) continue;                       // already there
    if (depth + height(id) > 8) { skipped.push(`${f.name}: that would be more than eight folders deep.`); continue; }
    const u = await db().from('folders').update({ parent_id: target, category_id: cat.id }).eq('id', id);
    if (u.error) { if (u.error.code === '23505') { skipped.push(`${f.name}: there is already a folder with that name there.`); continue; } throw u.error; }
    if (crossing) {
      const tree = [id, ...subtree];
      for (let i = 0; i < tree.length; i += 100) {
        const part = tree.slice(i, i + 100);
        if (i > 0 || part.length > 1) { const r = await db().from('folders').update({ category_id: cat.id }).in('id', part.filter(x => x !== id)); if (r.error) throw r.error; }
        const d = await db().from('documents').update({ category_id: cat.id }).in('folder_id', part); if (d.error) throw d.error;
      }
    }
    f.parent_id = target; f.category_id = cat.id;
    moved++;
  }
  if (moved) await db().from('audit_log').insert({ actor_id: user.id, action: 'folder.move', entity: 'folder', detail: { folders: moved, category_id: cat.id, parent_id: target } });
  return { moved, skipped };
}) });

// POST /api/folders/promote { ids }: move folders out to the main Documents screen. The main screen holds categories, so
// each folder becomes its own category there, carrying everything inside it. It keeps the same access rules as the
// category it came from, so nobody new can see the files; an Admin can change that under Admin, Categories. Admin only.
app.http('folders-promote', { methods: ['POST'], authLevel: 'anonymous', route: 'folders/promote', handler: secured(async (req, user) => {
  if (!isAdmin(user)) throw new HttpError(403, 'Only an Admin can move a folder to the main screen.');
  const b = await readJson<{ ids?: unknown }>(req);
  const ids = [...new Set(Array.isArray(b.ids) ? b.ids.map(String) : [])].slice(0, 100);
  if (!ids.length || ids.some(i => !UUID.test(i))) throw new HttpError(400, 'Choose the folders first.');
  const all = await db().from('folders').select('id, category_id, parent_id, name').limit(5000);
  if (all.error) throw all.error;
  const cats = await db().from('categories').select('id, name, min_role, permission_key, team_only, retention_months, sort');
  if (cats.error) throw cats.error;
  const kids = (id: string): string[] => all.data.filter(f => f.parent_id === id).flatMap(f => [f.id, ...kids(f.id)]);
  let moved = 0, sort = Math.max(0, ...cats.data.map(c => c.sort ?? 0)); const skipped: string[] = [];
  for (const id of ids) {
    const f = all.data.find(x => x.id === id);
    if (!f) { skipped.push('A folder was not found.'); continue; }
    const from = cats.data.find(c => c.id === f.category_id);
    if (!from) { skipped.push(`${f.name}: its category was not found.`); continue; }
    if (cats.data.some(c => c.name.toLowerCase() === f.name.toLowerCase())) { skipped.push(`${f.name}: the main screen already has one with that name. Rename the folder first.`); continue; }
    const made = await db().from('categories').insert({ name: f.name, min_role: from.min_role, permission_key: from.permission_key, team_only: from.team_only, retention_months: from.retention_months, sort: ++sort }).select('id').single();
    if (made.error) throw made.error;
    const cat = made.data.id as string;
    cats.data.push({ ...from, id: cat, name: f.name, sort });
    const below = kids(id);
    // Files straight inside the folder go to the top of the new category; folders inside it become its top folders.
    const loose = await db().from('documents').update({ category_id: cat, folder_id: null }).eq('folder_id', id); if (loose.error) throw loose.error;
    const top = await db().from('folders').update({ category_id: cat, parent_id: null }).eq('parent_id', id); if (top.error) throw top.error;
    for (let i = 0; i < below.length; i += 100) {
      const part = below.slice(i, i + 100);
      const r = await db().from('folders').update({ category_id: cat }).in('id', part); if (r.error) throw r.error;
      const d = await db().from('documents').update({ category_id: cat }).in('folder_id', part); if (d.error) throw d.error;
    }
    const gone = await db().from('folders').delete().eq('id', id); if (gone.error) throw gone.error;
    await db().from('audit_log').insert({ actor_id: user.id, action: 'folder.promote', entity: 'category', entity_id: cat, detail: { name: f.name, from: from.name } });
    moved++;
  }
  return { moved, skipped };
}) });
