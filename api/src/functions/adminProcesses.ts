import { app } from '@azure/functions';
import { HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import { cleanFields, cleanSteps, lockedKeys } from '../lib/forms';
import { readJson, secured } from '../lib/http';
import { cleanSettings } from '../lib/branding';
import * as bamboo from '../lib/bamboo';

// Admin, Forms: who can send each form and the steps it goes through.

const ROLES = ['viewer', 'submitter', 'manager', 'director', 'admin'];
function admin(user: PortalUser) { if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can do this.'); }
const got = (r: { data: unknown; error: unknown }): any => { if (r.error) throw r.error; return r.data; };
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const keyParam = (v: string | undefined) => { if (!v || !/^[a-z][a-z0-9_]{0,60}$/.test(v)) throw new HttpError(404, 'Not found.'); return v; };

// GET /api/admin/processes
app.http('admin-processes', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/processes', handler: secured(async (_req, user) => {
  admin(user);
  const procs = got(await db().from('processes').select('id, key, name, description, submit_min_role, active, workflow_id, form').order('name'));
  const steps = got(await db().from('workflow_steps').select('workflow_id, position, name, kind, approver, approver_role, approver_user, condition, on_reject, record_fields, action_key')
    .in('workflow_id', procs.map((p: any) => p.workflow_id)).order('position'));
  const open = got(await db().from('submissions').select('process_id').eq('status', 'in_progress'));
  const lists = got(await db().from('lists').select('key, name').order('name'));
  return { lists, processes: procs.map((p: any) => ({ key: p.key, name: p.name, description: p.description, submit_min_role: p.submit_min_role, active: p.active, has_total: !!p.form?.total,
    fields: p.form.fields, line_label: p.form.lines?.label ?? null, line_fields: p.form.lines?.fields ?? null,
    locked: { fields: [...lockedKeys(p.form).fields], lines: [...lockedKeys(p.form).lines] },
    open_requests: open.filter((o: any) => o.process_id === p.id).length,
    steps: steps.filter((s: any) => s.workflow_id === p.workflow_id).map(({ workflow_id, position, ...s }: any) => s) })) };
}) });

// PATCH /api/admin/processes/{key}: rename, describe, set who can send it, or switch it off.
app.http('admin-process-update', { methods: ['PATCH'], authLevel: 'anonymous', route: 'manage/processes/{key}', handler: secured(async (req, user) => {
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
app.http('admin-process-steps', { methods: ['PUT'], authLevel: 'anonymous', route: 'manage/processes/{key}/steps', handler: secured(async (req, user) => {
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

// PUT /api/admin/processes/{key}/questions: replace the questions on a form. Requests already sent keep the questions they were sent with.
app.http('admin-process-questions', { methods: ['PUT'], authLevel: 'anonymous', route: 'manage/processes/{key}/questions', handler: secured(async (req, user) => {
  admin(user);
  const key = keyParam(req.params.key);
  const p = got(await db().from('processes').select('id, form').eq('key', key).maybeSingle());
  if (!p) throw new HttpError(404, 'That form was not found.');
  const b = await readJson<{ fields?: unknown; line_fields?: unknown }>(req);
  const listKeys = got(await db().from('lists').select('key')).map((l: any) => l.key);
  const locked = lockedKeys(p.form);
  const head = cleanFields(b.fields, p.form.fields, locked.fields, listKeys, 'The form');
  if (!head.fields) throw new HttpError(400, head.problem!);
  const form = { ...p.form, fields: head.fields };
  if (p.form.lines) {
    const lines = cleanFields(b.line_fields, p.form.lines.fields, locked.lines, listKeys, `Each ${String(p.form.lines.label).toLowerCase()}`);
    if (!lines.fields) throw new HttpError(400, `${p.form.lines.label}s: ${lines.problem}`);
    form.lines = { ...p.form.lines, fields: lines.fields };
  }
  got(await db().from('processes').update({ form }).eq('id', p.id));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'process.questions_changed', entity: 'process', entity_id: p.id,
    detail: { before: p.form.fields.map((f: any) => f.key), after: form.fields.map((f: any) => f.key) } });
  return { ok: true };
}) });

// POST /api/admin/processes: a new form. It starts with one question and one approval step, ready to be built out.
app.http('admin-process-create', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/processes', handler: secured(async (req, user) => {
  admin(user);
  const b = await readJson<{ name?: string; description?: string }>(req);
  const name = text(b.name, 80);
  if (name.length < 3) throw new HttpError(400, 'Give the form a name.');
  const taken = got(await db().from('processes').select('key, name, number_prefix'));
  if (taken.some((t: any) => t.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'There is already a form with that name.');
  let key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40); if (!/^[a-z]/.test(key)) key = `form_${key}`;
  while (taken.some((t: any) => t.key === key)) key += '_2';
  // The letters in front of the request number, for example EXP-1004.
  const letters = name.toUpperCase().replace(/[^A-Z ]/g, '').split(' ').filter(Boolean);
  let prefix = (letters.length >= 3 ? letters.slice(0, 3).map(w => w[0]).join('') : (letters.join('') + 'XXX').slice(0, 3));
  for (let n = 2; taken.some((t: any) => t.number_prefix === prefix); n++) prefix = prefix.slice(0, 2) + n;
  const wf = got(await db().from('workflows').insert({ name: `${name} · ${new Date().toISOString()}`, created_by: user.id }).select('id').single());
  const step = await db().from('workflow_steps').insert({ workflow_id: wf.id, position: 1, name: 'Director approval', kind: 'approve', approver: 'role', approver_role: 'director' });
  if (step.error) { await db().from('workflows').delete().eq('id', wf.id); throw step.error; }
  const made = await db().from('processes').insert({ key, name, description: text(b.description, 200) || null, number_prefix: prefix, workflow_id: wf.id, owner_id: user.id, active: false,
    form: { fields: [{ key: 'details', label: 'Details', kind: 'long_text', required: true }] }, filing: { category: 'Receipts and request records', tags: [name.slice(0, 40)] } }).select('id').single();
  if (made.error) { await db().from('workflows').delete().eq('id', wf.id); throw made.error; }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'process.create', entity: 'process', entity_id: made.data.id, detail: { key, name, prefix } });
  return { key };
}) });

// ---------------------------------------------------------------- organization settings

const SETTINGS = 'org_name, short_name, tagline, color_primary, color_text, storage_warn_percent, pending_reminder_days, updated_at';

// GET /api/admin/settings
app.http('admin-settings', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/settings', handler: secured(async (_req, user) => {
  admin(user);
  return got(await db().from('org_settings').select(SETTINGS).single());
}) });

// PATCH /api/admin/settings: the organization's name, colors and two thresholds. Everything that makes this install "Greater Peace CDC" and not someone else.
app.http('admin-settings-update', { methods: ['PATCH'], authLevel: 'anonymous', route: 'manage/settings', handler: secured(async (req, user) => {
  admin(user);
  const c = cleanSettings(await readJson(req));
  if (!c.change) throw new HttpError(400, c.problem!);
  const before = got(await db().from('org_settings').select(SETTINGS).single());
  got(await db().from('org_settings').update({ ...c.change, updated_at: new Date().toISOString() }).eq('id', true));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'settings.update', entity: 'org_settings', entity_id: null,
    detail: { before: Object.fromEntries(Object.keys(c.change).map(k => [k, before[k]])), after: c.change } });
  return { ok: true };
}) });

// ---------------------------------------------------------------- BambooHR

// GET /api/admin/bamboohr: is it connected, when did it last sync, and what is still unresolved.
app.http('admin-bamboo', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/bamboohr', handler: secured(async (_req, user) => {
  admin(user);
  const last = got(await db().from('audit_log').select('at, detail').eq('action', 'bamboohr.sync').order('at', { ascending: false }).limit(1));
  const issues = got(await db().from('sync_issues').select('id, kind, detail, found_at, users(display_name)').is('resolved_at', null).order('found_at', { ascending: false }).limit(100));
  return { connected: bamboo.ready(), last_sync: last[0] ?? null, issues: issues.map((i: any) => ({ id: i.id, kind: i.kind, name: i.users?.display_name ?? i.detail?.email ?? null, detail: i.detail, found_at: i.found_at })) };
}) });

// POST /api/admin/bamboohr/sync: bring title, department, location and manager across from BambooHR. Nobody is switched off by this.
app.http('admin-bamboo-sync', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/bamboohr/sync', handler: secured(async (_req, user, ctx) => {
  admin(user);
  if (!bamboo.ready()) throw new HttpError(503, 'BambooHR has not been connected yet. The BambooHR key goes in the portal\'s settings in Azure.');
  let emps: bamboo.Employee[];
  try { emps = await bamboo.employees(); }
  catch (e) { ctx.error(e); throw new HttpError(502, e instanceof bamboo.BambooError ? bamboo.reason(e) : 'BambooHR did not answer. Try again in a minute.'); }
  const staff = got(await db().from('users').select('id, email, active, bamboo_id, title, department, location, manager_id').eq('kind', 'staff'));
  const plan = bamboo.planSync(staff, emps);
  let failed = 0;
  for (const u of plan.updates) { const r = await db().from('users').update(u.change).eq('id', u.id); if (r.error) { failed++; ctx.error(r.error); } }
  // The list of things for an Admin to look at is rebuilt each time, so fixed ones drop off by themselves.
  await db().from('sync_issues').update({ resolved_at: new Date().toISOString() }).is('resolved_at', null).in('kind', ['not_in_bamboohr', 'manager_not_in_portal', 'left_bamboohr']);
  if (plan.issues.length) got(await db().from('sync_issues').insert(plan.issues));
  const summary = { in_bamboohr: emps.length, matched: plan.matched, updated: plan.updates.length - failed, failed, to_look_at: plan.issues.length };
  await db().from('audit_log').insert({ actor_id: user.id, action: 'bamboohr.sync', entity: 'bamboohr', entity_id: null, detail: summary });
  return summary;
}) });
