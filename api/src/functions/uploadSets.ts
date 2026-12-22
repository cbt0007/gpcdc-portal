import { app } from '@azure/functions';
import { atLeast, HttpError, PortalUser } from '../lib/auth';
import { db } from '../lib/db';
import { readJson, secured } from '../lib/http';
import { cleanPeriod, cleanTags, matchSlots } from '../lib/uploads';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (v: string | undefined) => { if (!v || !UUID.test(v)) throw new HttpError(404, 'Not found.'); return v; };

async function mayUse(user: PortalUser, setId: string) {
  const ok = await db().rpc('can_use_upload_set', { p_user: user.id, p_set: setId });
  if (ok.error) throw ok.error;
  if (!ok.data) throw new HttpError(404, 'That upload set was not found.');
}
async function mayManage(user: PortalUser, setId: string) {
  const ok = await db().rpc('can_manage_upload_set', { p_user: user.id, p_set: setId });
  if (ok.error) throw ok.error;
  if (!ok.data) throw new HttpError(403, 'Only the person who made this set, or an Admin, can change it.');
}

async function slotsFor(user: PortalUser, setIds: string[]) {
  if (!setIds.length) return [];
  const slots = await db().from('upload_set_slots').select('id, set_id, position, label, category_id, match_words, tags, required, name_pattern, categories(name)')
    .in('set_id', setIds).order('position');
  if (slots.error) throw slots.error;
  const cats = [...new Set(slots.data.map(s => s.category_id as string))];
  const allowed = new Map<string, boolean>();
  for (const c of cats) {
    const ok = await db().rpc('can_upload_to_category', { p_user: user.id, p_cat: c });
    if (ok.error) throw ok.error;
    allowed.set(c, !!ok.data);
  }
  return slots.data.map((s: any) => ({ id: s.id, set_id: s.set_id, position: s.position, label: s.label, category_id: s.category_id,
    category_name: s.categories?.name ?? '', match_words: s.match_words, tags: s.tags, required: s.required, name_pattern: s.name_pattern,
    can_upload: allowed.get(s.category_id) ?? false }));
}

// GET /api/upload-sets: the sets this person can use, each with its slots.
app.http('upload-sets-list', { methods: ['GET'], authLevel: 'anonymous', route: 'upload-sets', handler: secured(async (_req, user) => {
  const sets = await db().rpc('upload_sets_for', { p_user: user.id });
  if (sets.error) throw sets.error;
  const slots = await slotsFor(user, (sets.data ?? []).map((s: any) => s.id));
  return { sets: (sets.data ?? []).map((s: any) => ({ ...s, slots: slots.filter(x => x.set_id === s.id) })), can_create: atLeast(user, 'manager') };
}) });

interface SlotInput { label?: string; category_id?: string; match_words?: unknown; tags?: unknown; required?: boolean }
interface SetInput { name?: string; description?: string; period_hint?: string; min_role?: string | null; slots?: SlotInput[] }
const ROLES = ['viewer', 'submitter', 'manager', 'director', 'admin'];

async function checkedSet(user: PortalUser, b: SetInput) {
  const name = String(b.name ?? '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'Give the set a name.');
  if (!Array.isArray(b.slots) || !b.slots.length) throw new HttpError(400, 'Add at least one file to the set.');
  if (b.slots.length > 30) throw new HttpError(400, 'A set can hold up to 30 files.');
  const seen = new Set<string>();
  const slots = [];
  for (const [i, s] of b.slots.entries()) {
    const label = String(s.label ?? '').trim().slice(0, 80);
    if (!label) throw new HttpError(400, `File ${i + 1} needs a name.`);
    if (seen.has(label.toLowerCase())) throw new HttpError(400, `Two files are both called "${label}". Give each its own name.`);
    seen.add(label.toLowerCase());
    if (!s.category_id || !UUID.test(s.category_id)) throw new HttpError(400, `Choose a category for "${label}".`);
    const ok = await db().rpc('can_upload_to_category', { p_user: user.id, p_cat: s.category_id });
    if (ok.error) throw ok.error;
    if (!ok.data) throw new HttpError(403, `You cannot file "${label}" in that category.`);
    slots.push({ position: i + 1, label, category_id: s.category_id, match_words: cleanTags(s.match_words).map(w => w.toLowerCase()),
      tags: cleanTags(s.tags), required: s.required !== false });
  }
  const minRole = b.min_role && ROLES.includes(b.min_role) ? b.min_role : null;
  return { set: { name, description: String(b.description ?? '').trim().slice(0, 300) || null, period_hint: String(b.period_hint ?? '').trim().slice(0, 120) || null, min_role: minRole }, slots };
}
const nameTaken = (e: any) => e?.code === '23505' ? new HttpError(409, 'There is already a set with that name.') : e;

// POST /api/upload-sets: make a new set. Managers and above.
app.http('upload-sets-create', { methods: ['POST'], authLevel: 'anonymous', route: 'upload-sets', handler: secured(async (req, user) => {
  if (!atLeast(user, 'manager')) throw new HttpError(403, 'Managers and above can make upload sets.');
  const { set, slots } = await checkedSet(user, await readJson<SetInput>(req));
  const made = await db().from('upload_sets').insert({ ...set, owner_id: user.id }).select('id').single();
  if (made.error) throw nameTaken(made.error);
  const added = await db().from('upload_set_slots').insert(slots.map(s => ({ ...s, set_id: made.data.id })));
  if (added.error) { await db().from('upload_sets').delete().eq('id', made.data.id); throw added.error; }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'upload_set.create', entity: 'upload_set', entity_id: made.data.id, detail: { name: set.name } });
  return { id: made.data.id };
}) });

// PUT /api/upload-sets/{id}: change a set. Slots that keep their name keep their history.
app.http('upload-sets-update', { methods: ['PUT'], authLevel: 'anonymous', route: 'upload-sets/{id}', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  await mayUse(user, id); await mayManage(user, id);
  const { set, slots } = await checkedSet(user, await readJson<SetInput>(req));
  const upd = await db().from('upload_sets').update(set).eq('id', id);
  if (upd.error) throw nameTaken(upd.error);
  const old = await db().from('upload_set_slots').select('id, label').eq('set_id', id);
  if (old.error) throw old.error;
  const keep = new Map(old.data.map(o => [String(o.label).toLowerCase(), o.id as string]));
  const gone = old.data.filter(o => !slots.some(s => s.label.toLowerCase() === String(o.label).toLowerCase())).map(o => o.id);
  if (gone.length) { const d = await db().from('upload_set_slots').delete().in('id', gone); if (d.error) throw d.error; }
  // Park positions out of the way first so reordering never trips the "one slot per position" rule.
  for (const [i, o] of old.data.filter(o => !gone.includes(o.id)).entries()) await db().from('upload_set_slots').update({ position: 1000 + i }).eq('id', o.id);
  for (const s of slots) {
    const existing = keep.get(s.label.toLowerCase());
    const r = existing ? await db().from('upload_set_slots').update(s).eq('id', existing) : await db().from('upload_set_slots').insert({ ...s, set_id: id });
    if (r.error) throw r.error;
  }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'upload_set.update', entity: 'upload_set', entity_id: id, detail: { name: set.name } });
  return { ok: true };
}) });

// DELETE /api/upload-sets/{id}: switch a set off. Files already uploaded with it stay where they are.
app.http('upload-sets-delete', { methods: ['DELETE'], authLevel: 'anonymous', route: 'upload-sets/{id}', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  await mayUse(user, id); await mayManage(user, id);
  const r = await db().from('upload_sets').update({ active: false }).eq('id', id);
  if (r.error) throw r.error;
  await db().from('audit_log').insert({ actor_id: user.id, action: 'upload_set.switch_off', entity: 'upload_set', entity_id: id });
  return { ok: true };
}) });

// POST /api/upload-sets/{id}/runs: start filling a set for one period. Also says which picked file goes in which slot.
app.http('upload-sets-run', { methods: ['POST'], authLevel: 'anonymous', route: 'upload-sets/{id}/runs', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  await mayUse(user, id);
  const b = await readJson<{ period_label?: string; file_names?: unknown }>(req);
  const period = cleanPeriod(b.period_label);
  if (!period) throw new HttpError(400, 'Enter the period these files are for.');
  const names = Array.isArray(b.file_names) ? b.file_names.slice(0, 60).map(n => String(n ?? '')) : [];
  const slots = (await slotsFor(user, [id]));
  const blocked = slots.filter(s => !s.can_upload);
  if (blocked.length) throw new HttpError(403, `You cannot file "${blocked[0].label}" in ${blocked[0].category_name}. Ask an Admin for access to that category.`);
  const before = await db().from('upload_set_runs').select('id').eq('set_id', id).eq('period_label', period).not('completed_at', 'is', null).limit(1);
  if (before.error) throw before.error;
  const run = await db().from('upload_set_runs').insert({ set_id: id, run_by: user.id, period_label: period }).select('id').single();
  if (run.error) throw run.error;
  const matched = matchSlots(names, slots);
  return { run_id: run.data.id, period_label: period, already_run_for_period: before.data.length > 0,
    matches: names.map((name, i) => ({ name, slot_id: matched[i] })) };
}) });

// POST /api/upload-set-runs/{id}/complete: close the run and report what was and was not filled.
app.http('upload-set-runs-complete', { methods: ['POST'], authLevel: 'anonymous', route: 'upload-set-runs/{id}/complete', handler: secured(async (req, user) => {
  const id = idParam(req.params.id);
  const run = await db().from('upload_set_runs').select('id, set_id, period_label, completed_at').eq('id', id).eq('run_by', user.id).maybeSingle();
  if (run.error) throw run.error;
  if (!run.data) throw new HttpError(404, 'That upload was not found.');
  const slots = await db().from('upload_set_slots').select('id, label, required').eq('set_id', run.data.set_id).order('position');
  const docs = await db().from('documents').select('upload_slot_id').eq('upload_run_id', id).neq('status', 'retired');
  if (slots.error) throw slots.error; if (docs.error) throw docs.error;
  const filled = new Set(docs.data.map(d => d.upload_slot_id));
  const missing = slots.data.filter(s => !filled.has(s.id));
  if (!filled.size) { await db().from('upload_set_runs').delete().eq('id', id); return { filled: 0, missing: missing.map(m => m.label), missing_required: missing.filter(m => m.required).map(m => m.label) }; }
  if (!run.data.completed_at) {
    await db().from('upload_set_runs').update({ completed_at: new Date().toISOString() }).eq('id', id);
    await db().from('audit_log').insert({ actor_id: user.id, action: 'upload_set.run', entity: 'upload_set', entity_id: run.data.set_id,
      detail: { period: run.data.period_label, filled: filled.size, missing: missing.map(m => m.label) } });
  }
  return { filled: filled.size, missing: missing.map(m => m.label), missing_required: missing.filter(m => m.required).map(m => m.label) };
}) });
