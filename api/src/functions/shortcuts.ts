import { app } from '@azure/functions';
import { HttpError, PortalUser, ROLE_RANK } from '../lib/auth';
import { db } from '../lib/db';
import { readJson, secured } from '../lib/http';

// Shortcut buttons on the Home page. Everyone sees the ones meant for them; an Admin manages the list.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGES = ['requests:new', 'requests', 'documents:upload', 'documents', 'profile'];
const AUDIENCES = ['everyone', 'staff', 'manager', 'director', 'admin'];
function admin(user: PortalUser) { if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can do this.'); }
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };

/** Is a shortcut for this audience shown to this person? */
export function shownTo(audience: string, user: { kind: string; role: string }): boolean {
  if (audience === 'everyone') return true;
  if (user.kind !== 'staff') return false;
  return audience === 'staff' || (ROLE_RANK as Record<string, number>)[user.role] >= (ROLE_RANK as Record<string, number>)[audience];
}

/** Checks a shortcut an Admin typed. Outside links must be https, so a button can never run a script. */
export function cleanShortcut(b: { label?: unknown; kind?: unknown; target?: unknown; audience?: unknown }): { label: string; kind: 'page' | 'link'; target: string; audience: string } {
  const label = String(b.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!label) throw new HttpError(400, 'Give the button a name.');
  const audience = String(b.audience ?? 'staff');
  if (!AUDIENCES.includes(audience)) throw new HttpError(400, 'Choose who sees the button.');
  const target = String(b.target ?? '').trim();
  if (b.kind === 'page') { if (!PAGES.includes(target)) throw new HttpError(400, 'Choose a portal page.'); return { label, kind: 'page', target, audience }; }
  let url: URL;
  try { url = new URL(target); } catch { throw new HttpError(400, 'Enter the full web address, starting with https://'); }
  if (url.protocol !== 'https:' || target.length > 500) throw new HttpError(400, 'The address must start with https://');
  return { label, kind: 'link', target: url.toString(), audience };
}

app.http('shortcuts', { methods: ['GET'], authLevel: 'anonymous', route: 'shortcuts', handler: secured(async (_req, user) => {
  const r = await db().from('home_shortcuts').select('id, label, kind, target, audience').order('position').order('created_at');
  if (r.error) throw r.error;
  return { shortcuts: r.data.filter(s => shownTo(s.audience, user)).map(({ audience, ...s }) => s) };
}) });

app.http('admin-shortcuts', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/shortcuts', handler: secured(async (_req, user) => {
  admin(user);
  const r = await db().from('home_shortcuts').select('id, label, kind, target, audience, position').order('position').order('created_at');
  if (r.error) throw r.error;
  return { shortcuts: r.data };
}) });

app.http('admin-shortcut-create', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/shortcuts', handler: secured(async (req, user) => {
  admin(user);
  const s = cleanShortcut(await readJson(req));
  const last = await db().from('home_shortcuts').select('position').order('position', { ascending: false }).limit(1);
  if (last.error) throw last.error;
  if ((await db().from('home_shortcuts').select('id', { count: 'exact', head: true })).count! >= 24) throw new HttpError(400, 'That is the most buttons the Home page holds. Remove one first.');
  const r = await db().from('home_shortcuts').insert({ ...s, position: (last.data[0]?.position ?? 0) + 1 }).select('id').single();
  if (r.error) throw r.error;
  await db().from('audit_log').insert({ actor_id: user.id, action: 'shortcut.create', entity: 'home_shortcut', entity_id: r.data.id, detail: s });
  return { id: r.data.id };
}) });

// PATCH: change a button, or move it up or down with { move: -1 | 1 }.
app.http('admin-shortcut-update', { methods: ['PATCH', 'DELETE'], authLevel: 'anonymous', route: 'manage/shortcuts/{id}', handler: secured(async (req, user) => {
  admin(user);
  const id = idParam(req.params.id);
  const all = await db().from('home_shortcuts').select('id, label, kind, target, audience, position').order('position').order('created_at');
  if (all.error) throw all.error;
  const at = all.data.findIndex(s => s.id === id);
  if (at < 0) throw new HttpError(404, 'That button was not found.');
  if (req.method === 'DELETE') {
    const r = await db().from('home_shortcuts').delete().eq('id', id); if (r.error) throw r.error;
    await db().from('audit_log').insert({ actor_id: user.id, action: 'shortcut.delete', entity: 'home_shortcut', entity_id: id, detail: { label: all.data[at].label } });
    return { ok: true };
  }
  const b = await readJson<{ move?: number; label?: string; kind?: string; target?: string; audience?: string }>(req);
  if (b.move === -1 || b.move === 1) {
    const to = at + b.move;
    if (to < 0 || to >= all.data.length) return { ok: true };
    const order = all.data.map(s => s.id); order.splice(at, 1); order.splice(to, 0, id);
    for (let i = 0; i < order.length; i++) { const r = await db().from('home_shortcuts').update({ position: i + 1 }).eq('id', order[i]); if (r.error) throw r.error; }
    return { ok: true };
  }
  const s = cleanShortcut({ ...all.data[at], ...b });
  const r = await db().from('home_shortcuts').update(s).eq('id', id); if (r.error) throw r.error;
  await db().from('audit_log').insert({ actor_id: user.id, action: 'shortcut.update', entity: 'home_shortcut', entity_id: id, detail: s });
  return { ok: true };
}) });
