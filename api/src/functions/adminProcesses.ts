import { app, InvocationContext } from '@azure/functions';
import { HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import { cleanFields, cleanSteps, lockedKeys } from '../lib/forms';
import { readJson, secured } from '../lib/http';
import { cleanSettings } from '../lib/branding';
import * as bamboo from '../lib/bamboo';
import * as graph from '../lib/graph';
import * as secretbox from '../lib/secretbox';
import { notify } from '../lib/notify';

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

// GET /api/manage/bamboohr: is it connected, when did it last sync, everyone BambooHR holds and who each is connected to,
// the Microsoft accounts an Admin can connect them to, and what is still unresolved.
app.http('admin-bamboo', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/bamboohr', handler: secured(async (_req, user, ctx) => {
  admin(user);
  const last = got(await db().from('audit_log').select('at, detail').eq('action', 'bamboohr.sync').order('at', { ascending: false }).limit(1));
  const issues = got(await db().from('sync_issues').select('id, kind, detail, found_at, users(display_name)').is('resolved_at', null).order('found_at', { ascending: false }).limit(100));
  const people = got(await db().from('bamboo_people').select('bamboo_id, name, email, title, department, location, active, first_name, middle_name, last_name, employee_number').order('name').limit(2000));
  const domain = user.email.split('@')[1] ?? '';
  const staff = got(await db().from('users').select('id, email, display_name, entra_oid, bamboo_id').eq('kind', 'staff'));
  const linked = new Map<string, any>(staff.filter((s: any) => s.bamboo_id).map((s: any) => [s.bamboo_id, s]));
  let directory: graph.DirectoryAccount[] | null = null, directory_problem: string | null = null;
  try { directory = await graph.directoryAccounts(); }
  catch (e) { ctx.error(e); directory_problem = e instanceof graph.GraphError && e.status === 403
    ? 'The portal is not allowed to read the list of Microsoft accounts yet. The GPCDC Portal app needs the User.Read.All permission.'
    : 'The list of Microsoft accounts could not be read. Try again in a minute.'; }
  const waiting = new Set<string>(got(await db().from('temp_passwords').select('user_id')).map((t: any) => t.user_id));
  const taken = new Map<string, string>(staff.filter((s: any) => s.bamboo_id && s.entra_oid).map((s: any) => [String(s.entra_oid).toLowerCase(), s.bamboo_id]));
  return { connected: bamboo.ready(), last_sync: last[0] ?? null,
    issues: issues.map((i: any) => ({ id: i.id, kind: i.kind, name: i.users?.display_name ?? i.detail?.email ?? null, detail: i.detail, found_at: i.found_at })),
    people: people.map((p: any) => {
      const u = linked.get(p.bamboo_id), d = u?.entra_oid ? directory?.find(x => x.oid.toLowerCase() === String(u.entra_oid).toLowerCase()) : undefined;
      return { bamboo_id: p.bamboo_id, name: p.name, email: p.email, title: p.title, department: p.department, location: p.location, active: p.active, employee_number: p.employee_number,
        suggested_address: bamboo.suggestedAddress({ firstName: p.first_name, middleName: p.middle_name, lastName: p.last_name, employeeNumber: p.employee_number }, domain),
        account: u ? { name: u.display_name, email: u.email, enabled: d ? d.enabled : null, licensed: d ? d.licensed : null, is_you: u.id === user.id, temp_password_waiting: waiting.has(u.id) } : null };
    }),
    directory: directory?.map(d => ({ ...d, bamboo_id: taken.get(d.oid.toLowerCase()) ?? null })) ?? null, directory_problem };
}) });

async function runSync(user: PortalUser, ctx: InvocationContext, emps: bamboo.Employee[]) {
  const staff = got(await db().from('users').select('id, email, active, bamboo_id, title, department, location, manager_id, entra_oid').eq('kind', 'staff'));
  const plan = bamboo.planSync(staff, emps);
  let failed = 0;
  for (const u of plan.updates) {
    const r = await db().from('users').update(u.change).eq('id', u.id);
    if (r.error) { failed++; ctx.error(r.error); continue; }
    // Keep the Microsoft account the same as BambooHR and the portal.
    const oid = staff.find((s: any) => s.id === u.id)?.entra_oid as string | null;
    if (!oid) continue;
    try {
      const c = u.change as { title?: string | null; department?: string | null; location?: string | null; manager_id?: string };
      await graph.updateJob(oid, { title: c.title, department: c.department, location: c.location });
      const bossOid = c.manager_id ? staff.find((s: any) => s.id === c.manager_id)?.entra_oid as string | null : null;
      if (bossOid) await graph.setManager(oid, bossOid);
    } catch (e) { ctx.warn(`Microsoft was not updated for ${u.id}: ${e instanceof Error ? e.message : e}`); }
  }
  // The list of things for an Admin to look at is rebuilt each time, so fixed ones drop off by themselves.
  await db().from('sync_issues').update({ resolved_at: new Date().toISOString() }).is('resolved_at', null).in('kind', ['not_in_bamboohr', 'manager_not_in_portal', 'left_bamboohr', 'not_connected', 'gone_from_bamboohr', 'manager_not_connected']);
  if (plan.issues.length) got(await db().from('sync_issues').insert(plan.issues));
  return { plan, failed };
}

// POST /api/manage/bamboohr/sync: bring everyone across from BambooHR, then update title, department, location and manager
// for the people an Admin has connected. Nobody is switched off by this.
app.http('admin-bamboo-sync', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/bamboohr/sync', handler: secured(async (_req, user, ctx) => {
  admin(user);
  if (!bamboo.ready()) throw new HttpError(503, 'BambooHR has not been connected yet. The BambooHR key goes in the portal\'s settings in Azure.');
  let emps: bamboo.Employee[];
  try { emps = await bamboo.employees(); }
  catch (e) { ctx.error(e); throw new HttpError(502, e instanceof bamboo.BambooError ? bamboo.reason(e) : 'BambooHR did not answer. Try again in a minute.'); }
  const now = new Date().toISOString();
  for (let i = 0; i < emps.length; i += 200) got(await db().from('bamboo_people').upsert(emps.slice(i, i + 200).map(e => ({
    bamboo_id: e.id, name: e.name, email: e.email, title: e.title, department: e.department, location: e.location, supervisor_bamboo_id: e.supervisorId, active: e.active, synced_at: now,
    first_name: e.firstName ?? null, middle_name: e.middleName ?? null, last_name: e.lastName ?? null, employee_number: e.employeeNumber ?? null })), { onConflict: 'bamboo_id' }));
  const { plan, failed } = await runSync(user, ctx, emps);
  const summary = { in_bamboohr: emps.length, current: emps.filter(e => e.active).length, matched: plan.matched, updated: plan.updates.length - failed, failed, to_look_at: plan.issues.length };
  await db().from('audit_log').insert({ actor_id: user.id, action: 'bamboohr.sync', entity: 'bamboohr', entity_id: null, detail: summary });
  return summary;
}) });

// PUT /api/manage/bamboohr/people/{bambooId}/account: connect a BambooHR person to a Microsoft account, or disconnect them ({ oid: null }).
// The Microsoft account does not need to have opened the portal yet: its portal account is made here as a Viewer.
app.http('admin-bamboo-connect', { methods: ['PUT'], authLevel: 'anonymous', route: 'manage/bamboohr/people/{bambooId}/account', handler: secured(async (req, user, ctx) => {
  admin(user);
  const bambooId = String(req.params.bambooId ?? '');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(bambooId)) throw new HttpError(404, 'Not found.');
  const person = got(await db().from('bamboo_people').select('bamboo_id, name').eq('bamboo_id', bambooId).maybeSingle());
  if (!person) throw new HttpError(404, 'That person is not in the list from BambooHR. Run a sync and try again.');
  const body = await readJson<{ oid?: string | null }>(req);
  const current = got(await db().from('users').select('id, display_name').eq('bamboo_id', bambooId).maybeSingle());
  if (body.oid == null) {
    if (current) { got(await db().from('users').update({ bamboo_id: null }).eq('id', current.id));
      await db().from('audit_log').insert({ actor_id: user.id, action: 'bamboohr.disconnect', entity: 'user', entity_id: current.id, detail: { bamboo_id: bambooId, bamboo_name: person.name } }); }
    return { ok: true };
  }
  const oid = String(body.oid).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(oid)) throw new HttpError(400, 'Choose a Microsoft account from the list.');
  let directory: graph.DirectoryAccount[];
  try { directory = await graph.directoryAccounts(); } catch (e) { ctx.error(e); throw new HttpError(502, 'The list of Microsoft accounts could not be read. Try again in a minute.'); }
  const acct = directory.find(d => d.oid.toLowerCase() === oid);
  if (!acct) throw new HttpError(400, 'That Microsoft account is not in the organization\'s directory.');
  let target = got(await db().from('users').select('id, kind, bamboo_id, display_name').eq('entra_oid', oid).maybeSingle())
    ?? got(await db().from('users').select('id, kind, bamboo_id, display_name').eq('email', acct.email).maybeSingle());
  if (target && target.kind !== 'staff') throw new HttpError(409, 'That email belongs to an outside account in the portal, so it cannot be connected to BambooHR.');
  if (target?.bamboo_id && target.bamboo_id !== bambooId) throw new HttpError(409, `${target.display_name} is already connected to someone else in BambooHR. Disconnect that one first.`);
  if (current && current.id !== target?.id) got(await db().from('users').update({ bamboo_id: null }).eq('id', current.id));
  if (target) got(await db().from('users').update({ bamboo_id: bambooId, entra_oid: oid }).eq('id', target.id));
  else target = got(await db().from('users').insert({ kind: 'staff', email: acct.email, entra_oid: oid, display_name: acct.name, role: 'viewer', bamboo_id: bambooId }).select('id, kind, bamboo_id, display_name').single());
  await db().from('audit_log').insert({ actor_id: user.id, action: 'bamboohr.connect', entity: 'user', entity_id: target.id, detail: { bamboo_id: bambooId, bamboo_name: person.name, account: acct.email } });
  await syncFromSaved(user, ctx);
  return { ok: true };
}) });

/** Brings job details across straight away, from the list the last sync saved. */
async function syncFromSaved(user: PortalUser, ctx: InvocationContext) {
  const saved = got(await db().from('bamboo_people').select('bamboo_id, name, email, title, department, location, supervisor_bamboo_id, active').limit(2000));
  await runSync(user, ctx, saved.map((p: any): bamboo.Employee => ({ id: p.bamboo_id, email: p.email, name: p.name, title: p.title, department: p.department, location: p.location, supervisorId: p.supervisor_bamboo_id, active: p.active })));
}
const bambooParam = (v: string | undefined) => { if (!v || !/^[A-Za-z0-9_-]{1,40}$/.test(v)) throw new HttpError(404, 'Not found.'); return v; };
const noStore = (jsonBody: unknown) => ({ status: 200, jsonBody, headers: { 'Cache-Control': 'no-store' } });
const graphSays = (e: unknown, fallback: string) => e instanceof graph.GraphError && e.status === 403
  ? 'The portal is not allowed to do this in Microsoft yet. The GPCDC Portal app needs the User.ReadWrite.All and LicenseAssignment.ReadWrite.All permissions.' : fallback;

// POST /api/manage/bamboohr/people/{bambooId}/microsoft-account: create a Microsoft account for a BambooHR person who has none,
// give it the standard license, and connect the two. The temporary password is returned once and kept nowhere.
app.http('admin-bamboo-create-account', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/bamboohr/people/{bambooId}/microsoft-account', handler: secured(async (req, user, ctx) => {
  admin(user);
  const bambooId = bambooParam(req.params.bambooId);
  const person = got(await db().from('bamboo_people').select('bamboo_id, name, first_name, last_name, employee_number').eq('bamboo_id', bambooId).maybeSingle());
  if (!person) throw new HttpError(404, 'That person is not in the list from BambooHR. Run a sync and try again.');
  if (got(await db().from('users').select('id').eq('bamboo_id', bambooId).maybeSingle())) throw new HttpError(409, `${person.name} is already connected to a Microsoft account.`);
  const address = String((await readJson<{ address?: string }>(req)).address ?? '').trim().toLowerCase();
  const domain = user.email.split('@')[1] ?? '';
  if (!/^[a-z0-9][a-z0-9._-]{1,62}@[a-z0-9.-]+$/.test(address) || address.split('@')[1] !== domain) throw new HttpError(400, `The address must end in @${domain} and use only letters, numbers, dots and dashes.`);
  if (got(await db().from('users').select('id').eq('email', address).maybeSingle())) throw new HttpError(409, 'A portal account already uses that address.');
  let made: { oid: string; password: string };
  try { made = await graph.createAccount({ address, name: person.name, firstName: person.first_name, lastName: person.last_name, employeeNumber: person.employee_number }); }
  catch (e) { ctx.error(e); throw new HttpError(e instanceof graph.GraphError && e.status === 403 ? 502 : 409,
    graphSays(e, e instanceof graph.GraphError && e.code === 'conflict' ? 'Microsoft would not create that account. The address may already be in use.' : `Microsoft would not create that account: ${(e as Error).message}`)); }
  let license_problem: string | null = null;
  try { await graph.assignStandardLicense(made.oid); }
  catch (e) { ctx.error(e); license_problem = graphSays(e, e instanceof graph.GraphError ? e.message : 'The license could not be assigned. Assign it in the Microsoft admin center.'); }
  const row = got(await db().from('users').insert({ kind: 'staff', email: address, entra_oid: made.oid, display_name: person.name, role: 'viewer', bamboo_id: bambooId }).select('id').single());
  // Kept encrypted until the person sets their own password, so an Admin can look it up again.
  try { got(await db().from('temp_passwords').upsert({ user_id: row.id, cipher: secretbox.seal(made.password), issued_at: new Date(Date.now() + 5000).toISOString(), issued_by: user.id })); }
  catch (e) { ctx.error(e); }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'microsoft.account_created', entity: 'user', entity_id: row.id, detail: { bamboo_id: bambooId, account: address, licensed: !license_problem } });
  await syncFromSaved(user, ctx);
  return noStore({ email: address, temp_password: made.password, licensed: !license_problem, license_problem });
}) });

async function connectedAccount(bambooId: string) {
  const person = got(await db().from('bamboo_people').select('bamboo_id, name').eq('bamboo_id', bambooId).maybeSingle());
  const target = person && got(await db().from('users').select('id, email, display_name, role, active, entra_oid').eq('bamboo_id', bambooId).maybeSingle());
  if (!person || !target?.entra_oid) throw new HttpError(404, 'That person is not connected to a Microsoft account.');
  return { person, target };
}

// POST /api/manage/bamboohr/people/{bambooId}/temp-password: show the temporary password again. It is only there until the
// person sets their own; after that it is deleted and cannot be shown. Every look is written to the activity log.
app.http('admin-bamboo-temp-password', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/bamboohr/people/{bambooId}/temp-password', handler: secured(async (req, user, ctx) => {
  admin(user);
  const { person, target } = await connectedAccount(bambooParam(req.params.bambooId));
  const kept = got(await db().from('temp_passwords').select('cipher, issued_at').eq('user_id', target.id).maybeSingle());
  if (!kept) throw new HttpError(404, `There is no temporary password on file for ${person.name}. Only accounts created in the portal have one, and only until the person sets their own.`);
  let changed: string | null;
  try { changed = await graph.passwordChangedAt(target.entra_oid); }
  catch (e) { ctx.error(e); throw new HttpError(502, 'Microsoft could not be asked whether the password has been changed. Try again in a minute.'); }
  if (secretbox.replaced(kept.issued_at, changed)) {
    got(await db().from('temp_passwords').delete().eq('user_id', target.id));
    throw new HttpError(410, `${person.name} has already set their own password, so the temporary one is gone.`);
  }
  let password: string;
  try { password = secretbox.open(kept.cipher); }
  catch (e) { ctx.error(e); throw new HttpError(500, 'The temporary password could not be read back. Reset the password in the Microsoft admin center.'); }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'microsoft.temp_password_viewed', entity: 'user', entity_id: target.id, detail: { account: target.email } });
  return noStore({ email: target.email, temp_password: password });
}) });

// POST /api/manage/bamboohr/people/{bambooId}/disable: block the person's Microsoft sign-in, switch their portal account off,
// and tell every Admin the mailbox needs converting. The license stays on, because a mailbox can only be converted while it has one.
app.http('admin-bamboo-disable', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/bamboohr/people/{bambooId}/disable', handler: secured(async (req, user, ctx) => {
  admin(user);
  const { person, target } = await connectedAccount(bambooParam(req.params.bambooId));
  if (target.id === user.id) throw new HttpError(400, 'You cannot disable your own account.');
  if (target.role === 'admin') throw new HttpError(400, `${target.display_name} is an Admin in the portal. Change their role under People first.`);
  try { await graph.blockSignIn(target.entra_oid); }
  catch (e) { ctx.error(e); throw new HttpError(502, graphSays(e, 'Microsoft would not block that account. Admin accounts in Microsoft have to be blocked in the Microsoft admin center.')); }
  got(await db().from('users').update({ active: false }).eq('id', target.id));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'microsoft.account_disabled', entity: 'user', entity_id: target.id, detail: { bamboo_id: person.bamboo_id, account: target.email } });
  const admins = got(await db().from('users').select('id').eq('kind', 'staff').eq('role', 'admin').eq('active', true));
  await notify(admins.map((a: any) => a.id), { title: `Convert ${target.display_name}'s mailbox`, body: `${target.email} is blocked from signing in. Convert the mailbox to shared and save the OneDrive files, then remove the license under Admin, BambooHR.`, link: '/' }, e => ctx.error(e));
  return { ok: true };
}) });

// POST /api/manage/bamboohr/people/{bambooId}/remove-license: the last step of closing an account, after the Admin has converted the mailbox.
app.http('admin-bamboo-remove-license', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/bamboohr/people/{bambooId}/remove-license', handler: secured(async (req, user, ctx) => {
  admin(user);
  const { person, target } = await connectedAccount(bambooParam(req.params.bambooId));
  if ((await readJson<{ converted?: boolean }>(req)).converted !== true) throw new HttpError(400, 'Confirm that the mailbox has been converted to shared and the files saved.');
  let removed = 0;
  try {
    const acct = (await graph.directoryAccounts()).find(d => d.oid.toLowerCase() === String(target.entra_oid).toLowerCase());
    if (!acct) throw new HttpError(404, 'That Microsoft account no longer exists.');
    if (acct.enabled) throw new HttpError(409, 'That account can still sign in. Disable it first.');
    removed = await graph.removeLicenses(target.entra_oid);
  } catch (e) { if (e instanceof HttpError) throw e; ctx.error(e); throw new HttpError(502, graphSays(e, 'Microsoft would not remove the license. Remove it in the Microsoft admin center.')); }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'microsoft.license_removed', entity: 'user', entity_id: target.id, detail: { bamboo_id: person.bamboo_id, account: target.email, licenses: removed } });
  return { ok: true, removed };
}) });
