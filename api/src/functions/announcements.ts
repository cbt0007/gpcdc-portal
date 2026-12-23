import { app } from '@azure/functions';
import { atLeast, can, HttpError } from '../lib/auth';
import { db } from '../lib/db';
import { readJson, secured } from '../lib/http';
import { notify } from '../lib/notify';

const AUDIENCES = ['everyone', 'staff', 'role_and_above', 'permission', 'program'] as const;
const ROLES = ['viewer', 'submitter', 'manager', 'director', 'admin'];

// GET /api/announcements: only the posts this person's role and permissions cover.
app.http('announcements-list', { methods: ['GET'], authLevel: 'anonymous', route: 'announcements', handler: secured(async (_req, user) => {
  const { data, error } = await db().rpc('announcements_for', { p_user: user.id });
  if (error) throw error;
  return { announcements: data, can_post: can(user, 'post_announcements') };
}) });

interface NewPost { title?: string; body?: string; audience?: string; audience_role?: string; audience_permission?: string; audience_program?: string; pinned?: boolean; requires_ack?: boolean; ends_on?: string }

// POST /api/announcements: Directors, Admins and anyone with the Post announcements add-on.
app.http('announcements-create', { methods: ['POST'], authLevel: 'anonymous', route: 'announcements', handler: secured(async (req, user, ctx) => {
  if (!can(user, 'post_announcements')) throw new HttpError(403, 'You do not have permission to post announcements.');
  const p = await readJson<NewPost>(req);
  const title = p.title?.trim(), body = p.body?.trim(), audience = p.audience ?? 'staff';   // default: Staff only
  if (!title || !body) throw new HttpError(400, 'Give the announcement a title and some text.');
  if (!AUDIENCES.includes(audience as any)) throw new HttpError(400, 'Choose who the announcement is for.');
  if (audience === 'role_and_above' && !ROLES.includes(p.audience_role ?? '')) throw new HttpError(400, 'Choose which role and above should see it.');
  if (audience === 'permission' && !p.audience_permission) throw new HttpError(400, 'Choose which permission group should see it.');
  if (audience === 'program' && !p.audience_program) throw new HttpError(400, 'Choose which program should see it.');
  const row = {
    title, body, audience, pinned: !!p.pinned, requires_ack: !!p.requires_ack, ends_on: p.ends_on || null, posted_by: user.id,
    audience_role: audience === 'role_and_above' ? p.audience_role : null,
    audience_permission: audience === 'permission' ? p.audience_permission : null,
    audience_program: audience === 'program' ? p.audience_program : null,
  };
  const made = await db().from('announcements').insert(row).select('id').single();
  if (made.error) throw made.error;
  await db().from('audit_log').insert({ actor_id: user.id, action: 'announcement.post', entity: 'announcement', entity_id: made.data.id, detail: { audience } });
  // Tell the people it is for, and only them: the same rule that decides who can read it decides who hears about it.
  const who = await db().rpc('announcement_audience', { p_ann: made.data.id });
  if (!who.error) {
    const ids = ((who.data ?? []) as any[]).map(r => typeof r === 'string' ? r : r.announcement_audience).filter((x: string) => x && x !== user.id);
    await notify(ids, { title, body, link: '/' }, e => ctx.error(e));
  }
  return { status: 201, jsonBody: { id: made.data.id } };
}) });

// POST /api/announcements/{id}/ack
app.http('announcements-ack', { methods: ['POST'], authLevel: 'anonymous', route: 'announcements/{id}/ack', handler: secured(async (req, user) => {
  const id = req.params.id;
  const seen = await db().rpc('can_see_announcement', { p_user: user.id, p_ann: id });
  if (seen.error || !seen.data) throw new HttpError(404, 'That announcement is not available.');
  const { error } = await db().from('announcement_acks').upsert({ announcement_id: id, user_id: user.id });
  if (error) throw error;
  return { ok: true };
}) });

// DELETE /api/announcements/{id}: the poster or an Admin.
app.http('announcements-delete', { methods: ['DELETE'], authLevel: 'anonymous', route: 'announcements/{id}', handler: secured(async (req, user) => {
  const row = await db().from('announcements').select('posted_by').eq('id', req.params.id).maybeSingle();
  if (!row.data) throw new HttpError(404, 'That announcement is not available.');
  if (row.data.posted_by !== user.id && !atLeast(user, 'admin')) throw new HttpError(403, 'Only the person who posted it or an Admin can remove it.');
  const { error } = await db().from('announcements').delete().eq('id', req.params.id);
  if (error) throw error;
  await db().from('audit_log').insert({ actor_id: user.id, action: 'announcement.remove', entity: 'announcement', entity_id: req.params.id });
  return { ok: true };
}) });
