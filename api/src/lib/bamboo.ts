// The portal's connection to BambooHR. Two jobs: read the employee list so the portal knows each
// person's title, department, location and manager, and post an approved timesheet adjustment.
// The key belongs to a dedicated "Portal Integration" account and is held in the API settings only.

export class BambooError extends Error { constructor(public status: number, message: string, public fields: Record<string, string> = {}) { super(message); } }

export const ready = () => !!process.env.BAMBOOHR_SUBDOMAIN && !!process.env.BAMBOOHR_API_KEY;
const base = () => {
  const sub = process.env.BAMBOOHR_SUBDOMAIN ?? '';
  if (!/^[a-z0-9-]{1,60}$/i.test(sub)) throw new Error('BAMBOOHR_SUBDOMAIN must be the company name from the BambooHR address, for example gpcdc.');
  return `https://${sub}.bamboohr.com/api/v1`;
};

async function call(path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${base()}${path}`, { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: `Basic ${Buffer.from(`${process.env.BAMBOOHR_API_KEY}:x`).toString('base64')}`, 'Content-Type': 'application/json', Accept: 'application/json' } });
  const text = await res.text();
  let json: any = {}; try { json = text ? JSON.parse(text) : {}; } catch { /* BambooHR sometimes answers in plain text */ }
  if (!res.ok) throw new BambooError(res.status, String(json?.detail ?? json?.error ?? res.headers.get('x-bamboohr-error-message') ?? 'BambooHR refused the request.'), json?.fields ?? {});
  return json;
}

export interface Employee { id: string; email: string | null; name: string; title: string | null; department: string | null; location: string | null; supervisorId: string | null; active: boolean;
  firstName?: string | null; middleName?: string | null; lastName?: string | null; employeeNumber?: string | null }
const str = (v: unknown) => { const s = String(v ?? '').trim(); return s && s !== 'null' ? s : null; };

/** Everyone in BambooHR, current and former, with the handful of fields the portal keeps in step. */
export async function employees(): Promise<Employee[]> {
  const r = await call('/reports/custom?format=json&onlyCurrent=true', { title: 'Portal sync',
    fields: ['displayName', 'firstName', 'middleName', 'lastName', 'employeeNumber', 'workEmail', 'homeEmail', 'jobTitle', 'department', 'location', 'supervisorEId', 'status'] });
  return (Array.isArray(r?.employees) ? r.employees : []).map((e: any): Employee => ({
    id: String(e.id), email: (str(e.workEmail) ?? str(e.homeEmail))?.toLowerCase() ?? null, name: str(e.displayName) ?? ([str(e.firstName), str(e.lastName)].filter(Boolean).join(' ') || `Employee ${e.id}`),
    title: str(e.jobTitle), department: str(e.department), location: str(e.location), supervisorId: str(e.supervisorEId),
    active: String(e.status ?? '').toLowerCase() !== 'inactive',
    firstName: str(e.firstName), middleName: str(e.middleName), lastName: str(e.lastName), employeeNumber: str(e.employeeNumber) }));
}

export interface ClockEntry { employeeId: number; date: string; start: string; end: string; note: string }

/**
 * Turns "time in" and "time out" (as typed on the form, in local time) into BambooHR clock entries.
 * BambooHR keeps one entry per day, so a shift that runs past midnight becomes two.
 */
export function clockEntries(employeeId: string, timeIn: string, timeOut: string, note: string): ClockEntry[] {
  const m = (s: string) => /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(s);
  const a = m(timeIn), b = m(timeOut), id = Number(employeeId);
  if (!a || !b || !Number.isInteger(id) || id <= 0) throw new BambooError(400, 'The times on this request could not be read.');
  if (timeOut <= timeIn) throw new BambooError(400, 'Time out has to be after time in.');
  const n = note.replace(/\s+/g, ' ').trim().slice(0, 250);
  if (a[1] === b[1]) return [{ employeeId: id, date: a[1], start: a[2], end: b[2], note: n }];
  const next = new Date(`${a[1]}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  if (next.toISOString().slice(0, 10) !== b[1]) throw new BambooError(400, 'This adjustment covers more than two days. Enter it in BambooHR by hand.');
  const out: ClockEntry[] = [{ employeeId: id, date: a[1], start: a[2], end: '23:59', note: n }];
  if (b[2] !== '00:00') out.push({ employeeId: id, date: b[1], start: '00:00', end: b[2], note: n });
  return out;
}

export async function postClockEntries(entries: ClockEntry[]): Promise<void> { await call('/time_tracking/clock_entries/store', { entries }); }

/** Why BambooHR said no, for the Admin looking at the screen. */
export function reason(e: BambooError): string {
  if (e.status === 401) return 'BambooHR did not accept the portal\'s key. An Admin needs to check the BambooHR key in the portal\'s settings.';
  if (/access denied/i.test(e.message)) return 'The Portal Integration account in BambooHR can see the Job Information fields but is not allowed to edit them. In BambooHR, open Settings, Access Levels, Portal Integration and set Job Information (date, location, department, job title, reports to) to Edit.';
  if (e.status === 403) return 'The Portal Integration account in BambooHR is not allowed to do this. Check its access level.';
  if (e.status === 409) return 'BambooHR already has a clock entry that overlaps this one. Fix it in BambooHR, then choose "I entered it by hand".';
  if (e.status === 400) return `BambooHR would not take it: ${e.message}`;
  if (e.status === 404) return 'BambooHR could not find that person or that table. Run a sync under Admin, BambooHR and try again.';
  return `BambooHR answered with error ${e.status}${e.message && e.message !== 'BambooHR refused the request.' ? `: ${e.message}` : ''}.`;
}

export interface OfficialLists { titles: string[]; departments: string[]; locations: string[] }
/** The choices BambooHR itself offers for job title, department and location, so the portal only ever sends a value BambooHR already has. */
export async function officialLists(): Promise<OfficialLists> {
  const all = await call('/meta/lists');
  const pick = (alias: string) => {
    const f = (Array.isArray(all) ? all : []).find((l: any) => l?.alias === alias);
    return [...new Set<string>((f?.options ?? []).filter((o: any) => String(o?.archived ?? 'no') !== 'yes').map((o: any) => String(o?.name ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  };
  return { titles: pick('jobTitle'), departments: pick('department'), locations: pick('location') };
}

export interface PortalPerson { id: string; email: string; active: boolean; bamboo_id: string | null; title: string | null; department: string | null; location: string | null; manager_id: string | null }
export interface SyncPlan { updates: { id: string; change: Record<string, unknown> }[]; issues: { kind: string; user_id: string | null; detail: Record<string, unknown> }[]; matched: number }

/**
 * Works out what a sync would change, without changing anything. BambooHR owns title, department,
 * location and manager. BambooHR accounts are opened with a personal email, so nobody is matched by
 * email: an Admin connects each portal account to its BambooHR person once, and only connected
 * people are synced. Nobody is ever switched off by a sync: someone who has left BambooHR is
 * listed for an Admin to deal with.
 */
export function planSync(staff: PortalPerson[], emps: Employee[]): SyncPlan {
  const byId = new Map(emps.map(e => [e.id, e])), portalByBamboo = new Map(staff.filter(s => s.bamboo_id).map(s => [s.bamboo_id as string, s]));
  const plan: SyncPlan = { updates: [], issues: [], matched: 0 };
  for (const p of staff) {
    if (!p.bamboo_id) { if (p.active) plan.issues.push({ kind: 'not_connected', user_id: p.id, detail: { email: p.email } }); continue; }
    const e = byId.get(p.bamboo_id);
    if (!e) { plan.issues.push({ kind: 'gone_from_bamboohr', user_id: p.id, detail: { email: p.email } }); continue; }
    plan.matched++;
    const boss = e.supervisorId ? portalByBamboo.get(e.supervisorId) : undefined;
    const want: Record<string, unknown> = { title: e.title, department: e.department, location: e.location };
    // A manager who is not connected yet cannot be linked. Keep whatever is set until they are.
    // A blank supervisor in BambooHR never clears a manager set in the portal: only a named one replaces it.
    if (boss && boss.id !== p.id) want.manager_id = boss.id;
    else if (e.supervisorId && !boss) plan.issues.push({ kind: 'manager_not_connected', user_id: p.id, detail: { email: p.email, manager: byId.get(e.supervisorId)?.name ?? 'someone no longer in BambooHR' } });
    const change = Object.fromEntries(Object.entries(want).filter(([k, v]) => (p as any)[k] !== v));
    if (Object.keys(change).length) plan.updates.push({ id: p.id, change });
    if (!e.active && p.active) plan.issues.push({ kind: 'left_bamboohr', user_id: p.id, detail: { email: p.email } });
  }
  return plan;
}

/** The Microsoft address for a person: initials (first, middle if there is one, last) plus the employee number padded to four digits, for example ast0745. */
export function suggestedAddress(p: { firstName?: string | null; middleName?: string | null; lastName?: string | null; employeeNumber?: string | null }, domain: string): string | null {
  const letters = [p.firstName, p.middleName, p.lastName].map(n => (n ?? '').normalize('NFKD').replace(/[^A-Za-z]/g, '').charAt(0).toLowerCase());
  const num = String(p.employeeNumber ?? '').replace(/\D/g, '');
  if (!letters[0] || !letters[2] || !num || !domain) return null;
  return `${letters.join('')}${num.padStart(4, '0')}@${domain}`;
}

export interface JobChange { title?: string | null; department?: string | null; location?: string | null; reportsTo?: string }
export interface JobRow { id?: string | number; date?: string; location?: string | null; division?: string | null; department?: string | null; jobTitle?: string | null; reportsTo?: string | null }

/**
 * BambooHR keeps job details as a dated history. A change is a new row dated today that carries the
 * current row forward with the changed fields replaced; a second change on the same day edits that row.
 */
export function jobRow(rows: JobRow[], change: JobChange, today: string): { rowId: string | null; body: Record<string, string> } {
  const current = rows.filter(r => r.date && r.date <= today).sort((a, b) => String(a.date).localeCompare(String(b.date))).pop();
  const keep = (v: unknown) => str(v) ?? '';
  const body: Record<string, string> = { date: today, location: keep(current?.location), division: keep(current?.division), department: keep(current?.department), jobTitle: keep(current?.jobTitle), reportsTo: keep(current?.reportsTo) };
  if (change.title !== undefined) body.jobTitle = change.title ?? '';
  if (change.department !== undefined) body.department = change.department ?? '';
  if (change.location !== undefined) body.location = change.location ?? '';
  if (change.reportsTo !== undefined) body.reportsTo = change.reportsTo;
  // A blank that was already blank is left out: BambooHR can refuse an empty value, and leaving it out changes nothing.
  const cleared = new Set([change.title !== undefined && 'jobTitle', change.department !== undefined && 'department', change.location !== undefined && 'location', change.reportsTo !== undefined && 'reportsTo']);
  for (const k of Object.keys(body)) if (body[k] === '' && !cleared.has(k)) delete body[k];
  return { rowId: current?.date === today && current.id != null ? String(current.id) : null, body };
}

const empId = (id: string) => { if (!/^\d{1,12}$/.test(id)) throw new BambooError(400, 'That BambooHR employee number could not be read.'); return id; };

/** Writes a job change to BambooHR, then reads the person back so the caller can see what BambooHR now holds. */
export async function updateJob(bambooId: string, change: JobChange, today = new Date().toISOString().slice(0, 10)): Promise<{ title: string | null; department: string | null; location: string | null; supervisorId: string | null }> {
  const id = empId(bambooId);
  const rows = await call(`/employees/${id}/tables/jobInfo`);
  const { rowId, body } = jobRow(Array.isArray(rows) ? rows : [], change, today);
  await call(`/employees/${id}/tables/jobInfo${rowId ? `/${rowId}` : ''}`, body);
  const now = await call(`/employees/${id}?fields=jobTitle,department,location,supervisorEId`);
  return { title: str(now?.jobTitle), department: str(now?.department), location: str(now?.location), supervisorId: str(now?.supervisorEId) };
}
