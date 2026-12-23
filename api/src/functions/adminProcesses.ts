import { app } from '@azure/functions';
import { HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import { cleanSteps } from '../lib/forms';
import { readJson, secured } from '../lib/http';

// Admin, Forms: who can send each form and the steps it goes through.

const ROLES = ['viewer', 'submitter', 'manager', 'director', 'admin'];
function admin(user: PortalUser) { if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can do this.'); }
const got = (r: { data: unknown; error: unknown }): any => { if (r.error) throw r.error; return r.data; };
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const keyParam = (v: string | undefined) => { if (!v || !/^[a-z][a-z0-9_]{0,60}$/.test(v)) throw new HttpError(404, 'Not found.'); return v; };

// GET /api/admin/processes
app.http('admin-processes', { methods: ['GET'], authLevel: 'anonymous', route: 'admin/processes', handler: secured(async (_req, user) => {
  admin(user);
  const procs = got(await db().from('processes').select('id, key, name, description, submit_min_role, active, workflow_id, form').order('name'));
  const steps = got(await db().from('workflow_steps').select('workflow_id, position, name, kind, approver, approver_role, approver_user, condition, on_reject, record_fields, action_key')
    .in('workflow_id', procs.map((p: any) => p.workflow_id)).order('position'));
  const open = got(await db().from('submissions').select('process_id').eq('status', 'in_progress'));
  return { processes: procs.map((p: any) => ({ key: p.key, name: p.name, description: p.description, submit_min_role: p.submit_min_role, active: p.active, has_total: !!p.form?.total,
    open_requests: open.filter((o: any) => o.process_id === p.id).length,
    steps: steps.filter((s: any) => s.workflow_id === p.workflow_id).map(({ workflow_id, position, ...s }: any) => s) })) };
}) });

// PATCH /api/admin/processes/{key}: rename, describe, set who can send it, or switch it off.
app.http('admin-process-update', { methods: ['PATCH'], authLevel: 'anonymous', route: 'admin/processes/{key}', handler: secured(async (req, user) => {
  admin(user);
  const key = keyParam(req.params.key);
  const b = await readJson<{ name?: string; description?: string; submit_min_role?: string; active?: boolean }>(req);
  const change: Record<string, unknown> = {};
  if (b.name !== undefined) { const n = text(b.name, 80); if (!n) throw new HttpError(400, 'The form needs a name.'); change.name = n; }
  if (b.description !== undefined) change.description = text(b.description, 200) || null;
  if (b.submit_min_role !== undefined) { if (!ROLES.includes(b.submit_min_role) || b.submit_min_role === 'viewer') throw new HttpError(400, 'Choose who can send this form. Viewers cannot send forms.'); change.submit_min_role = b.submit_min_role; }
  if (b.active !== undefined) change.active = !!b.active;
  if (!Object.keys(change).length) throw new HttpError(400, 'Nothing to change.');
  const upd = got(await db().from('processes').update(change).eq('key', key).select('id'));
  if (!upd.length) throw new HttpError(404, 'That form was not found.');
  await db().from('audit_log').insert({ actor_id: user.id, action: 'process.update', entity: 'process', entity_id: upd[0].id, detail: change });
  return { ok: true };
}) });

// PUT /api/admin/processes/{key}/steps: replace the approval steps. Requests already in progress keep the steps they were sent under.
app.http('admin-process-steps', { methods: ['PUT'], authLevel: 'anonymous', route: 'admin/processes/{key}/steps', handler: secured(async (req, user) => {
  admin(user);
  const key = keyParam(req.params.key);
  const p = got(await db().from('processes').select('id, name, form, workflow_id').eq('key', key).maybeSingle());
  if (!p) throw new HttpError(404, 'That form was not found.');
  const c = cleanSteps((await readJson<{ steps?: unknown }>(req)).steps, !!p.form?.total);
  if (!c.steps) throw new HttpError(400, c.problem!);
  const named = [...new Set(c.steps.map(s => s.approver_user).filter(Boolean))] as string[];
  if (named.length) {
    const people = got(await db().from('users').select('id').in('id', named).eq('kind', 'staff').eq('active', true));
    if (people.length !== named.length) throw new HttpError(400, 'One of the people chosen is not an active staff member.');
  }
  // A new set of steps is written alongside the old one, then the form is pointed at it. The old set stays for requests in progress.
  const wf = got(await db().from('workflows').insert({ name: `${p.name} · ${new Date().toISOString()}`, created_by: user.id }).select('id').single());
  const rows = c.steps.map((s, i) => ({ workflow_id: wf.id, position: i + 1, ...s }));
  const ins = await db().from('workflow_steps').insert(rows);
  if (ins.error) { await db().from('workflows').delete().eq('id', wf.id); throw ins.error; }
  got(await db().from('processes').update({ workflow_id: wf.id }).eq('id', p.id));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'process.steps_changed', entity: 'process', entity_id: p.id,
    detail: { from_workflow: p.workflow_id, to_workflow: wf.id, steps: c.steps.map(s => s.name) } });
  return { ok: true };
}) });
