// Checking a filled-in form against its definition. No database here: everything the check
// needs is passed in, so the same rules can be tested on their own.

export interface Field {
  key: string; label: string;
  kind?: 'text' | 'long_text' | 'date' | 'datetime' | 'money' | 'number' | 'choice' | 'list' | 'file' | 'calculated';
  required?: boolean; required_when?: { field: string; equals: string };
  choices?: string[]; list?: string; own_only?: boolean; formula?: string; copies_to_lines?: boolean; default_from_profile?: string;
}
export interface FormDef {
  fields: Field[];
  lines?: { label: string; min?: number; fields: Field[] };
  total?: { sum?: string; sum_product?: [string, string] };
  rules?: { check: string; message: string }[];
  dedupe?: string[];
  number_label?: string;
}
/** listKey -> item id -> label, holding only the items this person may choose. */
export type Lists = Map<string, Map<string, string>>;
export interface Checked {
  problems: { path: string; message: string }[];
  data: { fields: Record<string, unknown>; lines: Record<string, unknown>[] };
  total: number | null; summary: string; files: string[]; dedupeKeys: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const realDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const cents = (n: number) => Math.round(n * 100) / 100;
const MAX_LINES = 60;

/** One value. Returns the cleaned value, or a problem in plain words. Empty comes back as undefined. */
function clean(f: Field, raw: unknown, lists: Lists): { value?: unknown; problem?: string } {
  if (raw == null || raw === '') return {};
  const kind = f.kind ?? 'text';
  if (kind === 'text' || kind === 'long_text') {
    const s = String(raw).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
    const max = kind === 'text' ? 300 : 4000;
    if (s.length > max) return { problem: `${f.label} is too long. Keep it under ${max} characters.` };
    return s ? { value: s } : {};
  }
  if (kind === 'date') return typeof raw === 'string' && realDate(raw) ? { value: raw } : { problem: `${f.label} is not a real date.` };
  if (kind === 'datetime') {
    const m = typeof raw === 'string' && /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d$/.exec(raw);
    return m && realDate(m[1]) ? { value: raw } : { problem: `${f.label} needs a date and a time.` };
  }
  if (kind === 'money' || kind === 'number') {
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n)) return { problem: `${f.label} has to be a number.` };
    if (n <= 0) return { problem: `${f.label} has to be more than zero.` };
    if (n > 1_000_000) return { problem: `${f.label} is too large.` };
    if (kind === 'money' && Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { problem: `${f.label} can have at most two decimal places.` };
    return { value: kind === 'money' ? cents(n) : n };
  }
  if (kind === 'choice') return f.choices?.includes(String(raw)) ? { value: String(raw) } : { problem: `Pick one of the choices for ${f.label}.` };
  if (kind === 'list') {
    const id = typeof raw === 'object' && raw ? String((raw as any).id ?? '') : String(raw);
    const label = lists.get(f.list ?? '')?.get(id);
    // The label is stored with the choice, so an old request still reads correctly after a list item is renamed.
    return label ? { value: { id, label } } : { problem: `Pick ${f.label} from the list.` };
  }
  if (kind === 'file') return typeof raw === 'string' && UUID.test(raw) ? { value: raw.toLowerCase() } : { problem: `${f.label} did not attach. Add it again.` };
  return {};
}

const hoursBetween = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string'
  ? Math.round(((Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 3_600_000) * 100) / 100 : NaN;

/** Rules are written as "left operator right", where each side is a field name or a number. Dates compare as text. */
function ruleHolds(check: string, v: Record<string, unknown>): boolean {
  const m = /^\s*(\w+)\s*(<=|>=|<|>)\s*(\w+(?:\.\d+)?)\s*$/.exec(check);
  if (!m) return true;
  const side = (t: string) => /^\d/.test(t) ? Number(t) : v[t];
  const a = side(m[1]), b = side(m[3]);
  if (a == null || b == null || (typeof a === 'number' && isNaN(a))) return true;   // nothing to compare yet; "required" covers missing values
  return m[2] === '<' ? a < b : m[2] === '>' ? a > b : m[2] === '<=' ? a <= b : a >= b;
}

const plain = (v: unknown): string => v == null ? '' : typeof v === 'object' ? String((v as any).id ?? '') : String(v);

export function checkForm(form: FormDef, input: unknown, lists: Lists, submitterId: string): Checked {
  const src = (input && typeof input === 'object' ? input : {}) as { fields?: Record<string, unknown>; lines?: unknown };
  const problems: Checked['problems'] = [], files: string[] = [];
  const fields: Record<string, unknown> = {};

  const take = (defs: Field[], from: Record<string, unknown>, into: Record<string, unknown>, path: string, prefix: string) => {
    for (const f of defs) {
      if (f.kind === 'calculated') continue;
      const r = clean(f, from[f.key], lists);
      if (r.problem) problems.push({ path: `${path}${f.key}`, message: prefix + r.problem });
      else if (r.value !== undefined) { into[f.key] = r.value; if (f.kind === 'file') files.push(r.value as string); }
    }
    for (const f of defs) {
      if (f.kind === 'calculated' && f.formula) {
        const m = /^hours_between\((\w+),\s*(\w+)\)$/.exec(f.formula);
        if (m) { const h = hoursBetween(into[m[1]], into[m[2]]); if (!isNaN(h)) into[f.key] = h; }
        continue;
      }
      const needed = f.required || (f.required_when && plain(into[f.required_when.field]) === f.required_when.equals);
      if (needed && into[f.key] === undefined && !problems.some(p => p.path === `${path}${f.key}`))
        problems.push({ path: `${path}${f.key}`, message: `${prefix}${f.label} is needed.` });
    }
  };
  take(form.fields, src.fields ?? {}, fields, 'fields.', '');
  for (const r of form.rules ?? []) if (!ruleHolds(r.check, fields)) problems.push({ path: 'rules', message: r.message });

  const lines: Record<string, unknown>[] = [];
  if (form.lines) {
    const raw = Array.isArray(src.lines) ? src.lines : [];
    if (raw.length > MAX_LINES) problems.push({ path: 'lines', message: `That is more than ${MAX_LINES} ${form.lines.label.toLowerCase()}s. Split it into two requests.` });
    raw.slice(0, MAX_LINES).forEach((l, i) => {
      const from = { ...(l && typeof l === 'object' ? l as Record<string, unknown> : {}) };
      // A header value marked "copies to lines" fills any line that left it blank.
      for (const h of form.fields) if (h.copies_to_lines && (from[h.key] == null || from[h.key] === '') && fields[h.key] !== undefined) from[h.key] = plain(fields[h.key]);
      const into: Record<string, unknown> = {};
      take(form.lines!.fields, from, into, `lines.${i}.`, `${form.lines!.label} ${i + 1}: `);
      lines.push(into);
    });
    const min = form.lines.min ?? 0;
    if (lines.length < min) problems.push({ path: 'lines', message: `Add at least ${min === 1 ? `one ${form.lines.label.toLowerCase()}` : `${min} ${form.lines.label.toLowerCase()}s`}.` });
  }
  if (new Set(files).size !== files.length) problems.push({ path: 'files', message: 'The same file is attached twice.' });

  const num = (l: Record<string, unknown>, path: string) => Number(l[path.replace(/^lines\./, '')] ?? 0);
  let total: number | null = null;
  if (form.total?.sum) total = cents(lines.reduce((t, l) => t + num(l, form.total!.sum!), 0));
  if (form.total?.sum_product) total = cents(lines.reduce((t, l) => t + num(l, form.total!.sum_product![0]) * num(l, form.total!.sum_product![1]), 0));

  // The same thing sent twice: one key per line when the pattern looks at lines, otherwise one for the request.
  const dedupeKeys: string[] = [];
  if (form.dedupe?.length) {
    const perLine = form.dedupe.some(p => p.startsWith('lines.'));
    const keyFor = (line: Record<string, unknown>) => form.dedupe!.map(p => p === 'submitter' ? submitterId : p.startsWith('lines.') ? plain(line[p.slice(6)]) : plain(fields[p]));
    for (const line of perLine ? lines : [{}]) { const parts = keyFor(line); if (parts.every(Boolean)) dedupeKeys.push(parts.join('|').toLowerCase()); }
  }

  // One line that says what this is, for lists and notifications. Never an amount.
  const words = [...form.fields.map(f => fields[f.key]), ...(form.lines?.fields.map(f => lines[0]?.[f.key]) ?? [])]
    .map(v => typeof v === 'object' && v ? (v as any).label : v).filter(v => typeof v === 'string' && !UUID.test(v) && !/^\d{4}-\d{2}-\d{2}/.test(v)) as string[];
  const summary = (words.find(w => w.length > 2) ?? '').slice(0, 90);

  return { problems, data: { fields, lines }, total, summary, files: [...new Set(files)], dedupeKeys: [...new Set(dedupeKeys)] };
}

export interface Step { position: number; name: string; kind: 'approve' | 'record'; approver: 'manager' | 'role' | 'user'; approver_role: string | null;
  approver_user: string | null; condition: { field: string; op: string; value: number } | null; on_reject: 'to_submitter' | 'back_one_step';
  record_fields: Field[] | null; action_key?: string | null }

/** The next step after `after` whose condition holds for this request, or null when the request is finished. */
export function nextStep(steps: Step[], after: number, facts: Record<string, unknown>): Step | null {
  for (const s of [...steps].sort((a, b) => a.position - b.position)) {
    if (s.position <= after) continue;
    const c = s.condition;
    if (!c) return s;
    const v = Number(facts[c.field]);
    const ok = c.op === '>' ? v > c.value : c.op === '>=' ? v >= c.value : c.op === '<' ? v < c.value : c.op === '<=' ? v <= c.value : v === c.value;
    if (ok) return s;
  }
  return null;
}

/** What the person closing a "record" step has to enter (a check number, a date paid). */
export function checkRecord(defs: Field[] | null, input: unknown): { problems: string[]; data: Record<string, unknown> } {
  const from = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>, data: Record<string, unknown> = {}, problems: string[] = [];
  for (const f of defs ?? []) {
    const r = clean(f, from[f.key], new Map());
    if (r.problem) problems.push(r.problem);
    else if (r.value !== undefined) data[f.key] = r.value;
    else if (f.required) problems.push(`${f.label} is needed.`);
  }
  return { problems, data };
}

// ---------------------------------------------------------------- an Admin editing a form's approval steps

export interface StepInput { name: string; kind: 'approve' | 'record'; approver: 'manager' | 'role' | 'user'; approver_role: string | null; approver_user: string | null;
  condition: { field: 'total'; op: string; value: number } | null; on_reject: 'to_submitter' | 'back_one_step'; record_fields: Field[] | null; action_key: string | null }
const STEP_ROLES = ['submitter', 'manager', 'director', 'admin'];
const ACTIONS = ['bamboohr_post_clock_entry'];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'value';

/** Checks a set of steps typed into the builder. Returns clean steps ready to store, or the first problem in plain words. */
export function cleanSteps(input: unknown, formHasTotal: boolean): { steps?: StepInput[]; problem?: string } {
  if (!Array.isArray(input) || !input.length) return { problem: 'A form needs at least one step.' };
  if (input.length > 12) return { problem: 'That is more than 12 steps. Trim it down.' };
  const steps: StepInput[] = [];
  for (const [i, raw] of input.entries()) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>, n = `Step ${i + 1}`;
    const name = String(r.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name) return { problem: `${n} needs a name.` };
    if (steps.some(s => s.name.toLowerCase() === name.toLowerCase())) return { problem: `Two steps are both called "${name}". Give each its own name.` };
    if (r.kind !== 'approve' && r.kind !== 'record') return { problem: `${n}: choose whether it is an approval or something to mark as done.` };
    if (!['manager', 'role', 'user'].includes(r.approver)) return { problem: `${n}: choose who it goes to.` };
    if (r.approver === 'role' && !STEP_ROLES.includes(r.approver_role)) return { problem: `${n}: choose a role.` };
    if (r.approver === 'user' && !(typeof r.approver_user === 'string' && UUID.test(r.approver_user))) return { problem: `${n}: choose a person.` };
    let condition: StepInput['condition'] = null;
    if (r.condition) {
      if (!formHasTotal) return { problem: `${n}: this form has no total, so a step cannot depend on the amount.` };
      const value = Number(r.condition.value);
      if (!['>', '>=', '<', '<='].includes(r.condition.op) || !Number.isFinite(value) || value < 0) return { problem: `${n}: the amount rule is not complete.` };
      condition = { field: 'total', op: r.condition.op, value };
    }
    let record_fields: Field[] | null = null;
    if (r.kind === 'record' && Array.isArray(r.record_fields) && r.record_fields.length) {
      if (r.record_fields.length > 6) return { problem: `${n}: ask for at most six things.` };
      record_fields = [];
      for (const f of r.record_fields) {
        const label = String(f?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!label) return { problem: `${n}: each thing to record needs a label.` };
        let key = typeof f.key === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(f.key) ? f.key : slug(label);
        while (record_fields.some(x => x.key === key)) key += '_2';
        record_fields.push({ key, label, ...(f.kind === 'date' ? { kind: 'date' as const } : {}), required: f.required !== false });
      }
    }
    steps.push({ name, kind: r.kind, approver: r.approver, approver_role: r.approver === 'role' ? r.approver_role : null, approver_user: r.approver === 'user' ? r.approver_user : null,
      condition, on_reject: r.on_reject === 'back_one_step' && i > 0 ? 'back_one_step' : 'to_submitter', record_fields, action_key: ACTIONS.includes(r.action_key) ? r.action_key : null });
  }
  if (steps.every(s => s.condition)) return { problem: 'At least one step has to apply to every request. Take the amount rule off one of them.' };
  return { steps };
}

// ---------------------------------------------------------------- an Admin editing a form's questions

const KINDS = ['text', 'long_text', 'date', 'datetime', 'number', 'money', 'choice', 'list', 'file'];

/** The questions a form's own rules depend on. These cannot be removed or have their type changed from the builder. */
export function lockedKeys(form: FormDef): { fields: Set<string>; lines: Set<string> } {
  const fields = new Set<string>(), lines = new Set<string>();
  const add = (path: string) => { if (path.startsWith('lines.')) lines.add(path.slice(6)); else if (path !== 'submitter') fields.add(path); };
  for (const r of form.rules ?? []) for (const w of r.check.match(/[a-z_][a-z0-9_]*/gi) ?? []) fields.add(w);
  for (const p of form.dedupe ?? []) add(p);
  if (form.total?.sum) add(form.total.sum);
  for (const p of form.total?.sum_product ?? []) add(p);
  for (const [defs, into] of [[form.fields, fields], [form.lines?.fields ?? [], lines]] as const) for (const f of defs) {
    if (f.required_when) into.add(f.required_when.field);
    if (f.kind === 'calculated') { into.add(f.key); for (const w of f.formula?.match(/\((.*)\)/)?.[1].split(',') ?? []) into.add(w.trim()); }
  }
  return { fields, lines };
}

/**
 * Checks a set of questions typed into the builder against the ones stored now.
 * A question that already exists keeps its key and its special behaviour; a new one gets a key made from its label.
 */
export function cleanFields(input: unknown, existing: Field[], locked: Set<string>, listKeys: string[], what: string): { fields?: Field[]; problem?: string } {
  if (!Array.isArray(input) || !input.length) return { problem: `${what} needs at least one question.` };
  if (input.length > 40) return { problem: 'That is more than 40 questions. Trim it down.' };
  const out: Field[] = [];
  for (const [i, raw] of input.entries()) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>, n = `Question ${i + 1}`;
    const label = String(r.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!label) return { problem: `${n} needs its wording.` };
    const old = existing.find(f => f.key === r.key);
    if (old && out.some(f => f.key === old.key)) return { problem: `"${label}" is listed twice.` };
    if (old && (old.kind === 'calculated' || locked.has(old.key))) {
      // Something else on the form depends on this one: only its wording and whether it is required can change.
      out.push({ ...old, label, ...(old.kind === 'calculated' ? {} : { required: r.required !== false }) });
      continue;
    }
    if (!KINDS.includes(r.kind)) return { problem: `${n}: choose what kind of answer it takes.` };
    const f: Field = { ...(old ?? {}), key: old?.key ?? '', label, kind: r.kind, required: !!r.required };
    delete f.choices; delete f.list;
    if (r.kind === 'choice') {
      const choices = [...new Set((Array.isArray(r.choices) ? r.choices : []).map((c: unknown) => String(c ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean))] as string[];
      if (choices.length < 2) return { problem: `${n}: give at least two choices.` };
      if (choices.length > 30) return { problem: `${n}: that is more than 30 choices. Use a list instead.` };
      f.choices = choices;
    }
    if (r.kind === 'list') { if (!listKeys.includes(r.list)) return { problem: `${n}: choose which list it picks from.` }; f.list = r.list; } else delete f.own_only;
    if (!f.key) { let key = slug(label); if (!/^[a-z]/.test(key)) key = `q_${key}`; while (out.some(x => x.key === key) || existing.some(x => x.key === key)) key += '_2'; f.key = key; }
    out.push(f);
  }
  const missing = [...locked].filter(k => existing.some(f => f.key === k) && !out.some(f => f.key === k));
  if (missing.length) return { problem: `"${existing.find(f => f.key === missing[0])!.label}" cannot be removed: another part of this form depends on it.` };
  return { fields: out };
}
