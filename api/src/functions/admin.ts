import { app } from '@azure/functions';
import { HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import { readJson, secured } from '../lib/http';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ['viewer', 'submitter', 'manager', 'director', 'admin'];
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
function admin(user: PortalUser) { if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can do this.'); }
const log = (user: PortalUser, action: string, entity: string, entity_id: string, detail: unknown) =>
  db().from('audit_log').insert({ actor_id: user.id, action, entity, entity_id, detail });
const taken = (e: any, message: string) => e?.code === '23505' ? new HttpError(409, message) : e;

// ---------------------------------------------------------------- people

// GET /api/admin/users: everyone with a portal account, their role and their add-on permissions.
app.http('admin-users', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/users', handler: secured(async (_req, user) => {
  admin(user);
  const users = await db().from('users').select('id, kind, email, display_name, role, active, title, department, location, last_sign_in, manager_id').order('display_name');
  const perms = await db().from('user_permissions').select('user_id, permission_key');
  if (users.error) throw users.error; if (perms.error) throw perms.error;
  return { users: users.data.map(u => ({ ...u, permissions: perms.data.filter(p => p.user_id === u.id).map(p => p.permission_key) })) };
}) });

// PATCH /api/admin/users/{id}: change a role, or switch an account on or off.
app.http('admin-user-update', { methods: ['PATCH'], authLevel: 'anonymous', route: 'manage/users/{id}', handler: secured(async (req, user) => {
  admin(user);
  const id = idParam(req.params.id);
  const b = await readJson<{ role?: string; active?: boolean; manager_id?: string | null }>(req);
  const before = await db().from('users').select('kind, role, active, display_name, manager_id').eq('id', id).maybeSingle();
  if (before.error) throw before.error;
  if (!before.data) throw new HttpError(404, 'That person was not found.');
  const change: Record<string, unknown> = {};
  if (b.role !== undefined) {
    if (!ROLES.includes(b.role)) throw new HttpError(400, 'Choose a role.');
    if (before.data.kind === 'outside') throw new HttpError(400, 'Outside accounts do not have a staff role. Give them add-on permissions.');
    change.role = b.role;
  }
  if (b.active !== undefined) change.active = !!b.active;
  if (b.manager_id !== undefined) {
    // Who approves this person's requests. Set here until BambooHR is connected and fills it in.
    if (before.data.kind === 'outside') throw new HttpError(400, 'Outside accounts do not have a manager.');
    if (b.manager_id !== null) {
      const boss = await db().from('users').select('id, kind, active').eq('id', idParam(b.manager_id)).maybeSingle();
      if (!boss.data || boss.data.kind !== 'staff' || !boss.data.active) throw new HttpError(400, 'Choose an active staff member as the manager.');
      if (boss.data.id === id) throw new HttpError(400, 'A person cannot be their own manager.');
      const loop = await db().rpc('manages', { p_boss: id, p_user: boss.data.id });
      if (loop.error) throw loop.error;
      if (loop.data) throw new HttpError(400, 'That would make a loop: this person is already above them.');
    }
    change.manager_id = b.manager_id;
  }
  if (!Object.keys(change).length) throw new HttpError(400, 'Nothing to change.');
  const upd = await db().from('users').update(change).eq('id', id);
  if (upd.error) {
    if (upd.error.code === 'P0001') throw new HttpError(409, 'This is the only Admin. Make someone else an Admin first.');
    throw upd.error;
  }
  await log(user, 'user.update', 'user', id, { before: { role: before.data.role, active: before.data.active, manager_id: before.data.manager_id }, after: change });
  return { ok: true };
}) });

// PUT /api/admin/users/{id}/permissions: set exactly which add-on permissions one person holds.
app.http('admin-user-permissions', { methods: ['PUT'], authLevel: 'anonymous', route: 'manage/users/{id}/permissions', handler: secured(async (req, user) => {
  admin(user);
  const id = idParam(req.params.id);
  const b = await readJson<{ keys?: unknown }>(req);
  const want = [...new Set(Array.isArray(b.keys) ? b.keys.map(String) : [])];
  const known = await db().from('permissions').select('key');
  if (known.error) throw known.error;
  const bad = want.filter(k => !known.data.some(p => p.key === k));
  if (bad.length) throw new HttpError(400, 'One of those permissions does not exist.');
  const person = await db().from('users').select('id').eq('id', id).maybeSingle();
  if (!person.data) throw new HttpError(404, 'That person was not found.');
  const have = await db().from('user_permissions').select('permission_key').eq('user_id', id);
  if (have.error) throw have.error;
  const had = have.data.map(h => h.permission_key as string);
  const remove = had.filter(k => !want.includes(k)), add = want.filter(k => !had.includes(k));
  if (remove.length) { const r = await db().from('user_permissions').delete().eq('user_id', id).in('permission_key', remove); if (r.error) throw r.error; }
  if (add.length) { const r = await db().from('user_permissions').insert(add.map(k => ({ user_id: id, permission_key: k, granted_by: user.id }))); if (r.error) throw r.error; }
  if (add.length || remove.length) await log(user, 'permission.set', 'user', id, { added: add, removed: remove });
  return { ok: true, permissions: want };
}) });

// ---------------------------------------------------------------- add-on permissions

// GET /api/admin/permissions: every add-on permission and which roles get it automatically.
app.http('admin-permissions', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/permissions', handler: secured(async (_req, user) => {
  admin(user);
  const perms = await db().from('permissions').select('key, name, description, built_in').order('name');
  const roles = await db().from('role_permissions').select('role, permission_key');
  if (perms.error) throw perms.error; if (roles.error) throw roles.error;
  return { permissions: perms.data.map(p => ({ ...p, roles: roles.data.filter(r => r.permission_key === p.key).map(r => r.role) })) };
}) });

// POST /api/admin/permissions: make a new add-on permission.
app.http('admin-permission-create', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/permissions', handler: secured(async (req, user) => {
  admin(user);
  const b = await readJson<{ name?: string; description?: string }>(req);
  const name = text(b.name, 60);
  if (!name) throw new HttpError(400, 'Give the permission a name.');
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([^a-z])/, 'p_$1').slice(0, 50);
  if (!key) throw new HttpError(400, 'Use letters or numbers in the name.');
  const made = await db().from('permissions').insert({ key, name, description: text(b.description, 200) || null });
  if (made.error) throw taken(made.error, 'There is already a permission with that name.');
  await log(user, 'permission.create', 'permission', key, { name });
  return { key };
}) });

// PUT /api/admin/permissions/{key}/roles: choose which roles get an add-on automatically.
app.http('admin-permission-roles', { methods: ['PUT'], authLevel: 'anonymous', route: 'manage/permissions/{key}/roles', handler: secured(async (req, user) => {
  admin(user);
  const key = String(req.params.key ?? '');
  const b = await readJson<{ roles?: unknown }>(req);
  const want = [...new Set(Array.isArray(b.roles) ? b.roles.map(String) : [])];
  if (want.some(r => !ROLES.includes(r))) throw new HttpError(400, 'One of those roles does not exist.');
  const perm = await db().from('permissions').select('key').eq('key', key).maybeSingle();
  if (!perm.data) throw new HttpError(404, 'That permission was not found.');
  const have = await db().from('role_permissions').select('role').eq('permission_key', key);
  if (have.error) throw have.error;
  const had = have.data.map(h => h.role as string);
  const remove = had.filter(r => !want.includes(r)), add = want.filter(r => !had.includes(r));
  if (remove.length) { const r = await db().from('role_permissions').delete().eq('permission_key', key).in('role', remove); if (r.error) throw r.error; }
  if (add.length) { const r = await db().from('role_permissions').insert(add.map(role => ({ role, permission_key: key }))); if (r.error) throw r.error; }
  if (add.length || remove.length) await log(user, 'permission.roles', 'permission', key, { added: add, removed: remove });
  return { ok: true, roles: want };
}) });

// ---------------------------------------------------------------- categories

interface CatInput { name?: string; min_role?: string; permission_key?: string | null; team_only?: boolean; retention_months?: number | null; active?: boolean }
async function catFields(b: CatInput, creating: boolean) {
  const out: Record<string, unknown> = {};
  if (creating || b.name !== undefined) { const n = text(b.name, 80); if (!n) throw new HttpError(400, 'Give the category a name.'); out.name = n; }
  if (b.min_role !== undefined) { if (!ROLES.includes(b.min_role)) throw new HttpError(400, 'Choose who can see the category.'); out.min_role = b.min_role; }
  if (b.permission_key !== undefined) {
    if (b.permission_key) { const p = await db().from('permissions').select('key').eq('key', b.permission_key).maybeSingle(); if (!p.data) throw new HttpError(400, 'That permission does not exist.'); }
    out.permission_key = b.permission_key || null;
  }
  if (b.team_only !== undefined) out.team_only = !!b.team_only;
  if (b.retention_months !== undefined) {
    const m = b.retention_months === null || (b.retention_months as unknown) === '' ? null : Number(b.retention_months);
    if (m !== null && (!Number.isInteger(m) || m <= 0 || m > 1200)) throw new HttpError(400, 'Keep-for has to be a whole number of months.');
    out.retention_months = m;
  }
  if (b.active !== undefined) out.active = !!b.active;
  return out;
}

// GET /api/admin/categories: every category, including ones that are switched off.
app.http('admin-categories', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/categories', handler: secured(async (_req, user) => {
  admin(user);
  const cats = await db().from('categories').select('id, name, min_role, permission_key, team_only, retention_months, active, sort').order('sort').order('name');
  const docs = await db().from('documents').select('category_id').neq('status', 'retired');
  if (cats.error) throw cats.error; if (docs.error) throw docs.error;
  return { categories: cats.data.map(c => ({ ...c, document_count: docs.data.filter(d => d.category_id === c.id).length })) };
}) });

app.http('admin-category-create', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/categories', handler: secured(async (req, user) => {
  admin(user);
  const fields = await catFields(await readJson<CatInput>(req), true);
  const last = await db().from('categories').select('sort').lt('sort', 99).order('sort', { ascending: false }).limit(1);   // 99 is the Imported holding area, kept last
  const made = await db().from('categories').insert({ ...fields, sort: Math.min(98, (last.data?.[0]?.sort ?? 0) + 1) }).select('id').single();
  if (made.error) throw taken(made.error, 'There is already a category with that name.');
  await log(user, 'category.create', 'category', made.data.id, fields);
  return { id: made.data.id };
}) });

// PATCH /api/admin/categories/{id}: rename, change who sees it, or switch it off. Documents keep their links either way.
app.http('admin-category-update', { methods: ['PATCH'], authLevel: 'anonymous', route: 'manage/categories/{id}', handler: secured(async (req, user) => {
  admin(user);
  const id = idParam(req.params.id);
  const fields = await catFields(await readJson<CatInput>(req), false);
  if (!Object.keys(fields).length) throw new HttpError(400, 'Nothing to change.');
  const upd = await db().from('categories').update(fields).eq('id', id).select('id');
  if (upd.error) throw taken(upd.error, 'There is already a category with that name.');
  if (!upd.data.length) throw new HttpError(404, 'That category was not found.');
  await log(user, 'category.update', 'category', id, fields);
  return { ok: true };
}) });

// ---------------------------------------------------------------- lists (programs, vendors, account codes, ...)

app.http('admin-lists', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/lists', handler: secured(async (_req, user) => {
  admin(user);
  const lists = await db().from('lists').select('key, name').order('name');
  const items = await db().from('list_items').select('id, list_key, label, active, sort, owner_id').order('sort').order('label');
  if (lists.error) throw lists.error; if (items.error) throw items.error;
  return { lists: lists.data.map(l => ({ ...l, items: items.data.filter(i => i.list_key === l.key) })) };
}) });

app.http('admin-list-item-create', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/lists/{key}/items', handler: secured(async (req, user) => {
  admin(user);
  const key = String(req.params.key ?? '');
  const list = await db().from('lists').select('key').eq('key', key).maybeSingle();
  if (!list.data) throw new HttpError(404, 'That list was not found.');
  const label = text((await readJson<{ label?: string }>(req)).label, 120);
  if (!label) throw new HttpError(400, 'Type what to add.');
  const last = await db().from('list_items').select('sort').eq('list_key', key).order('sort', { ascending: false }).limit(1);
  const made = await db().from('list_items').insert({ list_key: key, label, sort: (last.data?.[0]?.sort ?? 0) + 1 }).select('id').single();
  if (made.error) throw taken(made.error, 'That is already on the list.');
  await log(user, 'list_item.create', 'list', key, { label });
  return { id: made.data.id };
}) });

// PATCH /api/admin/list-items/{id}: rename an item or switch it off. Switched-off items stay on old records but can no longer be picked.
app.http('admin-list-item-update', { methods: ['PATCH'], authLevel: 'anonymous', route: 'manage/list-items/{id}', handler: secured(async (req, user) => {
  admin(user);
  const id = idParam(req.params.id);
  const b = await readJson<{ label?: string; active?: boolean; owner_id?: string | null }>(req);
  const change: Record<string, unknown> = {};
  if (b.owner_id !== undefined) {
    // A card that belongs to one person only shows in that person's choices. No owner means everyone can pick it.
    if (b.owner_id !== null) { const o = await db().from('users').select('id, kind').eq('id', idParam(b.owner_id)).maybeSingle(); if (!o.data || o.data.kind !== 'staff') throw new HttpError(400, 'Choose a staff member.'); }
    change.owner_id = b.owner_id;
  }
  if (b.label !== undefined) { const l = text(b.label, 120); if (!l) throw new HttpError(400, 'The item needs a name.'); change.label = l; }
  if (b.active !== undefined) change.active = !!b.active;
  if (!Object.keys(change).length) throw new HttpError(400, 'Nothing to change.');
  const upd = await db().from('list_items').update(change).eq('id', id).select('list_key');
  if (upd.error) throw taken(upd.error, 'That is already on the list.');
  if (!upd.data.length) throw new HttpError(404, 'That item was not found.');
  await log(user, 'list_item.update', 'list', upd.data[0].list_key, { id, ...change });
  return { ok: true };
}) });

// ---------------------------------------------------------------- activity

// GET /api/admin/activity?entity=<kind>&id=<id>: the most recent entries in the audit log, newest first.
app.http('admin-activity', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/activity', handler: secured(async (req, user) => {
  admin(user);
  let q = db().from('audit_log').select('id, action, entity, entity_id, detail, at, actor_id').order('at', { ascending: false }).limit(200);
  const entity = req.query.get('entity'), id = req.query.get('id');
  if (entity) q = q.eq('entity', entity);
  if (id) q = q.eq('entity_id', id);
  const rows = await q;
  if (rows.error) throw rows.error;
  const actorIds = [...new Set(rows.data.map(r => r.actor_id).filter(Boolean))] as string[];
  const docIds = [...new Set(rows.data.filter(r => r.entity === 'document').map(r => r.entity_id))] as string[];
  const people = actorIds.length ? await db().from('users').select('id, display_name').in('id', actorIds) : { data: [], error: null };
  const docs = docIds.length ? await db().from('documents').select('id, name').in('id', docIds) : { data: [], error: null };
  if (people.error) throw people.error; if (docs.error) throw docs.error;
  const names = new Map((people.data ?? []).map(p => [p.id, p.display_name])), files = new Map((docs.data ?? []).map(d => [d.id, d.name]));
  return { activity: rows.data.map(r => ({ id: r.id, at: r.at, action: r.action, who: names.get(r.actor_id) ?? 'Someone who has since been removed',
    subject: r.entity === 'document' ? (files.get(r.entity_id) ?? (r.detail as any)?.name ?? 'A document') : ((r.detail as any)?.name ?? (r.detail as any)?.label ?? null) })) };
}) });
