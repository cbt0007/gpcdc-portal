import { app } from '@azure/functions';
import { HttpError, PortalUser, ROLE_RANK, Role } from '../lib/auth';
import { db } from '../lib/db';
import { checkForm, checkRecord, Field, FormDef, Lists, nextStep, Step } from '../lib/forms';
import * as bamboo from '../lib/bamboo';
import * as graph from '../lib/graph';
import { recordName, requestPdf } from '../lib/record';
import { readJson, secured } from '../lib/http';
import { notify } from '../lib/notify';
import { cleanTags } from '../lib/uploads';

// Requests: forms that go through approval steps. Who may act and who may look is decided
// in the database (can_act_on, can_see_submission); this file moves a request from step to step.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };
/** The result of a database call, or its error thrown. Rows are loosely typed: there are no generated database types here. */
const got = (r: { data: unknown; error: unknown }): any => { if (r.error) throw r.error; return r.data; };
const staff = (u: PortalUser) => { if (u.kind !== 'staff') throw new HttpError(403, 'Requests are for staff accounts.'); };
const labelOf = (prefix: string | null, n: number | string) => `${prefix ? `${prefix}-` : ''}${n}`;

const allFields = (form: FormDef): Field[] => [...form.fields, ...(form.lines?.fields ?? [])];

/** The list choices this person may pick from, for the lists a form uses. A card that belongs to someone else is left out. */
async function listsFor(form: FormDef, user: PortalUser): Promise<{ lists: Lists; raw: Record<string, { id: string; label: string }[]> }> {
  const used = allFields(form).filter(f => f.kind === 'list' && f.list);
  const keys = [...new Set(used.map(f => f.list!))];
  const lists: Lists = new Map(), raw: Record<string, { id: string; label: string }[]> = {};
  if (!keys.length) return { lists, raw };
  const own = new Set(used.filter(f => f.own_only).map(f => f.list!));
  const items = got(await db().from('list_items').select('id, list_key, label, owner_id').in('list_key', keys).eq('active', true).order('sort').order('label'));
  for (const k of keys) { lists.set(k, new Map()); raw[k] = []; }
  for (const i of items) {
    if (own.has(i.list_key) && i.owner_id && i.owner_id !== user.id) continue;
    lists.get(i.list_key)!.set(i.id, i.label); raw[i.list_key].push({ id: i.id, label: i.label });
  }
  return { lists, raw };
}

const stepsOf = async (workflowId: string): Promise<Step[]> =>
  got(await db().from('workflow_steps').select('position, name, kind, approver, approver_role, approver_user, condition, on_reject, record_fields, action_key').eq('workflow_id', workflowId).order('position'));

/** Who a step waits on by name. Null means "whoever holds the role", worked out by can_act_on. */
async function assigneeFor(step: Step, submitterId: string): Promise<string | null> {
  const id = step.approver === 'user' ? step.approver_user
    : step.approver === 'manager' ? got(await db().from('users').select('manager_id').eq('id', submitterId).single()).manager_id : null;
  if (!id) return null;
  const u = got(await db().from('users').select('id, active').eq('id', id).maybeSingle());
  return u?.active ? u.id : null;     // someone who has left does not hold up a request
}

/** Tells the people a request is now waiting on. Returns how many there are, so the sender can be told if it is nobody. */
async function tellApprovers(subId: string, label: string, processName: string, fromName: string, log: (e: unknown) => void): Promise<number> {
  const ids = (got(await db().rpc('step_audience', { p_sub: subId })) as string[]) ?? [];
  // No amounts here: this text can show on a lock screen.
  await notify(ids, { title: `${label} is waiting on you`, body: `${processName} from ${fromName}`, link: `/?request=${subId}` }, log);
  return ids.length;
}

const storageReady = () => !!process.env.GRAPH_DRIVE_ID && !!process.env.GRAPH_CLIENT_SECRET;

/**
 * Files a PDF copy of a finished request in Documents, next to its receipts. Returns the document id, or null if there
 * was nothing to do. A request is finished whether or not this works: a failure is logged and can be retried from the request.
 */
async function fileRecord(subId: string, actorId: string, log: (e: unknown) => void): Promise<string | null> {
  try {
    if (!storageReady()) return null;
    const s = got(await db().from('submissions').select('*').eq('id', subId).single());
    if (s.status !== 'complete') return null;
    const p = got(await db().from('processes').select('name, form, filing, workflow_id, number_prefix').eq('id', s.process_id).single());
    const docs = got(await db().from('documents').select('id, name, source').eq('submission_id', s.id).neq('status', 'retired'));
    const have = docs.find((d: any) => d.source === 'process'); if (have) return have.id;
    const steps = await stepsOf(s.workflow_id ?? p.workflow_id), label = labelOf(p.number_prefix, s.number);
    const events = got(await db().from('submission_events').select('position, action, comment, data, at, users(display_name)').eq('submission_id', s.id).order('at'));
    const sender = got(await db().from('users').select('display_name').eq('id', s.submitted_by).single()).display_name;
    const org = got(await db().from('org_settings').select('org_name, timezone').single());
    const form = s.form ?? p.form;
    const bytes = await requestPdf({ org: org.org_name, label, processName: p.name, status: 'Complete', submittedBy: sender, submittedAt: s.submitted_at, closedAt: s.closed_at, form, data: s.data, total: s.total,
      events: events.map((e: any) => ({ action: e.action, by: e.users?.display_name ?? null, step: steps.find(x => x.position === e.position)?.name ?? null, comment: e.comment, data: e.data, at: e.at })),
      attachments: docs.map((d: any) => d.name), timeZone: org.timezone || 'America/Chicago' });
    const name = recordName(p.filing?.name, { label, processName: p.name, submitter: sender, 
      // The date in the file name is the day it was sent where the organization is, not the day it was in UTC.
      date: new Date(s.submitted_at).toLocaleDateString('en-CA', { timeZone: org.timezone || 'America/Chicago' }), fields: s.data?.fields ?? {} });
    const cats = got(await db().from('categories').select('id, name, drive_folder_id, retention_months').in('name', [p.filing?.category, 'Receipts and request records'].filter(Boolean)));
    const cat = cats.find((c: any) => c.name === p.filing?.category) ?? cats[0];
    if (!cat) throw new Error('No category to file request records in.');
    let folderId = cat.drive_folder_id as string | null;
    if (!folderId) { folderId = await graph.ensureCategoryFolder(cat.name); await db().from('categories').update({ drive_folder_id: folderId }).eq('id', cat.id); }
    const session = await graph.createUploadSession(folderId, name);
    let stored: graph.StoredFile | undefined;
    try { for (let at = 0; !stored;) { const r = await graph.putChunk(session.uploadUrl, bytes.subarray(at, Math.min(at + graph.CHUNK_SIZE, bytes.byteLength)), at, bytes.byteLength); stored = r.file; at = r.nextByte; } }
    catch (e) { await graph.cancelUpload(session.uploadUrl); throw e; }
    const months = cat.retention_months as number | null;
    const doc = await db().from('documents').insert({ category_id: cat.id, name, status: 'filed', drive_item_id: stored.id, size_bytes: stored.size, mime_type: 'application/pdf', tags: cleanTags([...(p.filing?.tags ?? []), label, 'Record']),
      source: 'process', submission_id: s.id, uploaded_by: actorId, owner_id: s.submitted_by, retain_until: months ? new Date(new Date().setMonth(new Date().getMonth() + months)).toISOString().slice(0, 10) : null }).select('id').single();
    if (doc.error) { await graph.deleteItem(stored.id).catch(log); throw doc.error; }     // never leave a file the portal has no record of
    await db().from('audit_log').insert({ actor_id: actorId, action: 'request.record_filed', entity: 'document', entity_id: doc.data.id, detail: { label, name } });
    return doc.data.id;
  } catch (e) { log(e); return null; }
}

// GET /api/processes: the forms this person can fill in.
app.http('processes', { methods: ['GET'], authLevel: 'anonymous', route: 'processes', handler: secured(async (_req, user) => {
  staff(user);
  const rows = got(await db().from('processes').select('key, name, description, form, filing, submit_min_role').eq('active', true).order('name'));
  const cats = got(await db().from('categories').select('id, name').eq('active', true));
  const out = [];
  for (const p of rows) {
    if (ROLE_RANK[user.role] < ROLE_RANK[p.submit_min_role as Role]) continue;
    const { raw } = await listsFor(p.form, user);
    out.push({ key: p.key, name: p.name, description: p.description, form: p.form, lists: raw,
      upload_category_id: cats.find((c: any) => c.name === p.filing?.category)?.id ?? null });
  }
  return { processes: out, profile: { location: user.location, department: user.department } };
}) });

// POST /api/submissions: send a request.
app.http('submissions-create', { methods: ['POST'], authLevel: 'anonymous', route: 'submissions', handler: secured(async (req, user, ctx) => {
  staff(user);
  const b = await readJson<{ process?: string; data?: unknown; send_anyway?: boolean }>(req);
  const p = got(await db().from('processes').select('*').eq('key', String(b.process ?? '')).eq('active', true).maybeSingle());
  if (!p) throw new HttpError(404, 'That form is not available.');
  if (ROLE_RANK[user.role] < ROLE_RANK[p.submit_min_role as Role]) throw new HttpError(403, 'Your account cannot send this form.');

  const { lists } = await listsFor(p.form, user);
  const c = checkForm(p.form, b.data, lists, user.id);
  if (c.problems.length) return { status: 400, jsonBody: { error: c.problems[0].message, problems: c.problems } };

  // Attachments must be files this person uploaded and has not already used on another request.
  if (c.files.length) {
    const docs = got(await db().from('documents').select('id').in('id', c.files).eq('uploaded_by', user.id).is('submission_id', null).eq('source', 'upload').neq('status', 'retired'));
    if (docs.length !== c.files.length) throw new HttpError(400, 'One of the attached files could not be used. Remove it and attach it again.');
  }

  if (c.dedupeKeys.length && !b.send_anyway) {
    const same = got(await db().from('submissions').select('number').eq('process_id', p.id).in('status', ['in_progress', 'complete']).overlaps('dedupe_keys', c.dedupeKeys).limit(1));
    if (same.length) return { status: 409, jsonBody: { duplicate: true, error: `This looks the same as ${labelOf(p.number_prefix, same[0].number)}, which is already in the portal. Send it anyway?` } };
  }

  const steps = await stepsOf(p.workflow_id);
  const first = nextStep(steps, 0, { total: c.total });
  const now = new Date().toISOString();
  const sub = got(await db().from('submissions').insert({
    process_id: p.id, workflow_id: p.workflow_id, form: p.form, submitted_by: user.id, data: c.data, total: c.total, summary: c.summary, dedupe_keys: c.dedupeKeys,
    status: first ? 'in_progress' : 'complete', current_step: first?.position ?? null, assigned_to: first ? await assigneeFor(first, user.id) : null,
    waiting_since: first ? now : null, closed_at: first ? null : now,
  }).select('id, number').single());
  const label = labelOf(p.number_prefix, sub.number);
  got(await db().from('submission_events').insert({ submission_id: sub.id, action: 'submitted', actor_id: user.id }));
  if (c.files.length) got(await db().from('documents').update({ submission_id: sub.id, owner_id: user.id, tags: cleanTags([...(p.filing?.tags ?? []), label]) }).in('id', c.files));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'request.sent', entity: 'submission', entity_id: sub.id, detail: { label, process: p.key } });

  const people = first ? await tellApprovers(sub.id, label, p.name, user.display_name, e => ctx.error(e)) : 0;
  if (!first) await fileRecord(sub.id, user.id, e => ctx.error(e));
  return { id: sub.id, label, waiting_on_nobody: !!first && people === 0 };
}) });

// GET /api/submissions?box=mine|waiting|open
app.http('submissions-list', { methods: ['GET'], authLevel: 'anonymous', route: 'submissions', handler: secured(async (req, user) => {
  // Not staff-only: a Board Approver is an outside account. The database decides what each person gets back.
  const box = req.query.get('box') ?? 'mine';
  if (!['mine', 'waiting', 'open'].includes(box)) throw new HttpError(400, 'Unknown list.');
  const rows = got(await db().rpc('submissions_for', { p_user: user.id, p_box: box }));
  const waiting = box === 'waiting' ? rows.length : (got(await db().rpc('submissions_for', { p_user: user.id, p_box: 'waiting' })) as unknown[]).length;
  return { requests: rows, waiting_on_me: waiting };
}) });

async function load(user: PortalUser, id: string) {
  if (!got(await db().rpc('can_see_submission', { p_user: user.id, p_sub: id }))) throw new HttpError(404, 'That request was not found.');   // same answer whether missing or not theirs
  const s = got(await db().from('submissions').select('*').eq('id', id).single());
  const p = got(await db().from('processes').select('id, key, name, form, filing, workflow_id, number_prefix').eq('id', s.process_id).single());
  // The steps this request was sent under, even if the form's steps have been changed since.
  return { s, p, steps: await stepsOf(s.workflow_id ?? p.workflow_id), label: labelOf(p.number_prefix, s.number) };
}

// GET /api/submissions/{id}: the request, where it is, and everything that has happened to it.
app.http('submissions-get', { methods: ['GET'], authLevel: 'anonymous', route: 'submissions/{id}', handler: secured(async (req, user) => {
  const { s, p, steps, label } = await load(user, idParam(req.params.id));
  const events = got(await db().from('submission_events').select('position, action, comment, data, at, users(display_name)').eq('submission_id', s.id).order('at'));
  const people = got(await db().from('users').select('id, display_name').in('id', [s.submitted_by, s.assigned_to].filter(Boolean)));
  const name = (id: string | null) => people.find((u: any) => u.id === id)?.display_name ?? null;
  const docs = got(await db().from('documents').select('id, name, source').eq('submission_id', s.id).neq('status', 'retired')).map((d: any) => ({ id: d.id, name: d.name, record: d.source === 'process' }));
  const step = steps.find(x => x.position === s.current_step) ?? null;
  const canAct = !!got(await db().rpc('can_act_on', { p_user: user.id, p_sub: s.id }));
  return {
    id: s.id, label, process_name: p.name, form: s.form ?? p.form, data: s.data, total: s.total, status: s.status,
    submitted_by_name: name(s.submitted_by), submitted_at: s.submitted_at, waiting_since: s.waiting_since, closed_at: s.closed_at,
    steps: steps.map(x => ({ position: x.position, name: x.name, state: s.status === 'complete' || (s.current_step != null && x.position < s.current_step) ? 'done' : x.position === s.current_step ? 'now' : 'later' })),
    waiting_on: got(await db().rpc('waiting_on_label', { p_sub: s.id })),
    events: events.map((e: any) => ({ action: e.action, by: e.users?.display_name ?? null, comment: e.comment, data: e.data, at: e.at, step: steps.find(x => x.position === e.position)?.name ?? null })),
    documents: docs, can_act: canAct, act: canAct && step ? { kind: step.kind, name: step.name, fields: step.record_fields ?? [],
      posts_to_bamboohr: step.action_key === 'bamboohr_post_clock_entry' && bamboo.ready() } : null,
    can_file_record: s.status === 'complete' && !docs.some((d: any) => d.record) && (user.role === 'admin' || s.submitted_by === user.id) && storageReady(),
    can_cancel: s.status === 'in_progress' && s.submitted_by === user.id, can_reassign: s.status === 'in_progress' && user.role === 'admin',
  };
}) });

// POST /api/submissions/{id}/act: approve, send back, or record (a check number, a date paid).
app.http('submissions-act', { methods: ['POST'], authLevel: 'anonymous', route: 'submissions/{id}/act', handler: secured(async (req, user, ctx) => {
  const { s, p, steps, label } = await load(user, idParam(req.params.id));
  const b = await readJson<{ action?: string; comment?: string; data?: unknown; by_hand?: boolean }>(req);
  if (!got(await db().rpc('can_act_on', { p_user: user.id, p_sub: s.id }))) throw new HttpError(403, s.status === 'in_progress' ? 'This request is not waiting on you.' : 'This request is already closed.');
  const step = steps.find(x => x.position === s.current_step);
  if (!step) throw new HttpError(409, 'This request is not at a step that can be acted on. Ask an Admin to look at it.');
  const comment = String(b.comment ?? '').trim().slice(0, 1000) || null;
  const now = new Date().toISOString();
  // Only moves the request if it is still where this person saw it. Two people pressing at once: one wins, the other is told.
  const move = async (change: Record<string, unknown>) => {
    const rows = got(await db().from('submissions').update(change).eq('id', s.id).eq('status', 'in_progress').eq('current_step', step.position).select('id'));
    if (!rows.length) throw new HttpError(409, 'Someone else has just acted on this request. Open it again to see where it is.');
  };
  const tellSender = (title: string, body: string) => notify([s.submitted_by], { title, body, link: `/?request=${s.id}` }, e => ctx.error(e));

  if (b.action === 'reject') {
    if (!comment) throw new HttpError(400, 'Say why it is being sent back, so the person knows what to fix.');
    const back = step.on_reject === 'back_one_step' ? [...steps].reverse().find(x => x.position < step.position) : undefined;
    if (back) await move({ current_step: back.position, assigned_to: await assigneeFor(back, s.submitted_by), waiting_since: now });
    else await move({ status: 'rejected', current_step: null, assigned_to: null, waiting_since: null, closed_at: now });
    got(await db().from('submission_events').insert({ submission_id: s.id, position: step.position, action: 'rejected', actor_id: user.id, comment }));
    if (back) await tellApprovers(s.id, label, p.name, user.display_name, e => ctx.error(e));
    else {
      // Its attachments are freed so the sender can attach the same receipt to a corrected request.
      await db().from('documents').update({ submission_id: null }).eq('submission_id', s.id);
      await tellSender(`${label} was sent back`, 'Open it to see why.');
    }
    return { ok: true };
  }

  const want = step.kind === 'approve' ? 'approve' : 'record';
  if (b.action !== want) throw new HttpError(400, step.kind === 'approve' ? 'This step needs an approval or a reason for sending it back.' : 'This step needs to be recorded as done.');
  const rec = step.kind === 'record' ? checkRecord(step.record_fields, b.data) : { problems: [], data: {} };
  if (rec.problems.length) throw new HttpError(400, rec.problems[0]);

  // A step set to post to BambooHR does that first. If BambooHR says no, the request stays where it is and the reason is shown.
  let posted: Record<string, unknown> | null = null;
  if (step.action_key === 'bamboohr_post_clock_entry' && bamboo.ready() && !b.by_hand) {
    const who = got(await db().from('users').select('bamboo_id, display_name').eq('id', s.submitted_by).single());
    if (!who.bamboo_id) throw new HttpError(409, `${who.display_name} is not linked to BambooHR yet. Run the BambooHR sync under Admin, or enter the time in BambooHR and choose "I entered it by hand".`);
    try {
      const entries = bamboo.clockEntries(who.bamboo_id, s.data?.fields?.time_in, s.data?.fields?.time_out, `Portal ${label}: ${s.data?.fields?.reason?.label ?? 'adjustment'}`);
      await bamboo.postClockEntries(entries);
      posted = { posted_to: 'BambooHR', entries: entries.map(e => `${e.date} ${e.start} to ${e.end}`).join('; ') };
    } catch (e) {
      if (!(e instanceof bamboo.BambooError)) throw e;
      const why = bamboo.reason(e);
      await db().from('submission_events').insert({ submission_id: s.id, position: step.position, action: 'failed', actor_id: user.id, comment: why });
      throw new HttpError(502, why);
    }
  } else if (step.action_key === 'bamboohr_post_clock_entry' && b.by_hand) posted = { posted_to: 'Entered in BambooHR by hand' };

  const next = nextStep(steps, step.position, { total: s.total });
  if (next) await move({ current_step: next.position, assigned_to: await assigneeFor(next, s.submitted_by), waiting_since: now });
  else await move({ status: 'complete', current_step: null, assigned_to: null, waiting_since: null, closed_at: now });
  got(await db().from('submission_events').insert({ submission_id: s.id, position: step.position, action: step.kind === 'approve' ? 'approved' : 'recorded', actor_id: user.id,
    comment, data: posted ?? (Object.keys(rec.data).length ? rec.data : null) }));
  // An Admin approving their own request is allowed, and is written to the activity log so it can always be found.
  if (step.kind === 'approve' && s.submitted_by === user.id) await db().from('audit_log').insert({ actor_id: user.id, action: 'request.approved_own', entity: 'submission', entity_id: s.id, detail: { label, step: step.name } });
  if (next) {
    await tellApprovers(s.id, label, p.name, s.submitted_by === user.id ? user.display_name : (got(await db().from('users').select('display_name').eq('id', s.submitted_by).single()).display_name), e => ctx.error(e));
    if (s.submitted_by !== user.id) await tellSender(`${label}: ${step.name} done`, `Next: ${next.name}.`);
  } else {
    await fileRecord(s.id, user.id, e => ctx.error(e));
    await tellSender(`${label} is complete`, p.name);
  }
  return { ok: true };
}) });

// POST /api/submissions/{id}/cancel: the sender takes it back while it is still in progress.
app.http('submissions-cancel', { methods: ['POST'], authLevel: 'anonymous', route: 'submissions/{id}/cancel', handler: secured(async (req, user) => {
  staff(user);
  const { s } = await load(user, idParam(req.params.id));
  if (s.submitted_by !== user.id) throw new HttpError(403, 'Only the person who sent a request can cancel it.');
  const rows = got(await db().from('submissions').update({ status: 'cancelled', current_step: null, assigned_to: null, waiting_since: null, closed_at: new Date().toISOString() })
    .eq('id', s.id).eq('status', 'in_progress').select('id'));
  if (!rows.length) throw new HttpError(409, 'This request is already closed.');
  // Its attachments go back to being ordinary files of the sender's, free to attach to a corrected request.
  await db().from('documents').update({ submission_id: null }).eq('submission_id', s.id);
  got(await db().from('submission_events').insert({ submission_id: s.id, position: s.current_step, action: 'cancelled', actor_id: user.id }));
  return { ok: true };
}) });

// POST /api/submissions/{id}/reassign: an Admin hands a stuck request to someone else.
app.http('submissions-reassign', { methods: ['POST'], authLevel: 'anonymous', route: 'submissions/{id}/reassign', handler: secured(async (req, user, ctx) => {
  if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can reassign a request.');
  const { s, p, steps, label } = await load(user, idParam(req.params.id));
  const b = await readJson<{ user_id?: string }>(req);
  if (s.status !== 'in_progress') throw new HttpError(409, 'This request is already closed.');
  const step = steps.find(x => x.position === s.current_step);
  const to = b.user_id && UUID.test(b.user_id) ? got(await db().from('users').select('id, display_name, active, kind, role').eq('id', b.user_id).maybeSingle()) : null;
  if (!to || !to.active || to.kind !== 'staff') throw new HttpError(400, 'Choose an active staff member.');
  if (step?.kind === 'approve' && to.id === s.submitted_by && to.role !== 'admin') throw new HttpError(400, 'Only an Admin can approve their own request.');
  // The Executive Director's own requests are approved by a Board Approver. Handing one to anyone else would not let them act.
  if (step?.kind === 'approve' && got(await db().rpc('has_permission', { p_user: s.submitted_by, p_key: 'executive_director' })))
    throw new HttpError(400, "The Executive Director's own requests go to the Board Approvers. Give someone the Board Approver permission under Admin, People."); 
  got(await db().from('submissions').update({ assigned_to: to.id, waiting_since: new Date().toISOString() }).eq('id', s.id).eq('status', 'in_progress'));
  got(await db().from('submission_events').insert({ submission_id: s.id, position: s.current_step, action: 'reassigned', actor_id: user.id, comment: `Handed to ${to.display_name}.` }));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'request.reassigned', entity: 'submission', entity_id: s.id, detail: { label, to: to.id } });
  await tellApprovers(s.id, label, p.name, user.display_name, e => ctx.error(e));
  return { ok: true };
}) });

// GET /api/submissions-people: who a request can be handed to. Admins only.
app.http('submissions-people', { methods: ['GET'], authLevel: 'anonymous', route: 'submissions-people', handler: secured(async (_req, user) => {
  if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can reassign a request.');
  return { people: got(await db().from('users').select('id, display_name, role').eq('kind', 'staff').eq('active', true).order('display_name')) };
}) });

// POST /api/submissions/{id}/record: file the PDF copy of a finished request if it is not there yet (storage was down at the time, say).
app.http('submissions-record', { methods: ['POST'], authLevel: 'anonymous', route: 'submissions/{id}/record', handler: secured(async (req, user, ctx) => {
  const { s } = await load(user, idParam(req.params.id));
  if (s.status !== 'complete') throw new HttpError(409, 'A PDF copy is filed once a request is complete.');
  if (user.role !== 'admin' && s.submitted_by !== user.id) throw new HttpError(403, 'Only the sender or an Admin can file the PDF copy.');
  const id = await fileRecord(s.id, user.id, e => ctx.error(e));
  if (!id) throw new HttpError(502, 'The PDF copy could not be filed. Try again in a minute, and tell an Admin if it keeps happening.');
  return { document_id: id };
}) });
