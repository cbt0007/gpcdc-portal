import { authHeaders } from './auth';

export type Role = 'viewer' | 'submitter' | 'manager' | 'director' | 'admin';
export interface Me {
  user: { id: string; kind: 'staff' | 'outside'; email: string; display_name: string; role: Role; title: string | null;
          department: string | null; location: string | null; manager_name: string | null; permissions: string[] };
  org: { org_name: string; short_name: string; tagline: string | null; color_primary: string; color_text: string; color_line: string; pending_reminder_days?: number };
}
export interface Announcement { id: string; title: string; body: string; audience: string; pinned: boolean; requires_ack: boolean;
  posted_at: string; posted_by_name: string | null; acknowledged: boolean }
export interface Category { id: string; parent_id: string | null; name: string; restricted: boolean; document_count: number; can_upload: boolean }
export interface Doc { id: string; name: string; category_id: string; category_name: string; tags: string[]; size_bytes: number | null;
  uploaded_by_name: string | null; created_at: string; expires_on: string | null; folder_id: string | null }
export interface Folder { id: string; category_id: string; parent_id: string | null; name: string; mine: boolean }

export interface AdminUser { id: string; kind: 'staff' | 'outside'; email: string; display_name: string; role: Role; active: boolean;
  title: string | null; department: string | null; location: string | null; mailing_address: string | null; bamboo_id: string | null; last_sign_in: string | null; manager_id: string | null; permissions: string[] }
export interface Shortcut { id: string; label: string; kind: 'page' | 'link'; target: string; audience?: string }
export interface Permission { key: string; name: string; description: string | null; built_in: boolean; roles: Role[] }
export interface AdminCategory { id: string; name: string; min_role: Role; permission_key: string | null; team_only: boolean;
  retention_months: number | null; active: boolean; document_count: number }
export interface AdminList { key: string; name: string; items: { id: string; label: string; active: boolean; owner_id: string | null }[] }
export interface Activity { id: number; at: string; action: string; who: string; subject: string | null }

export interface Notice { id: string; title: string; body: string | null; link: string | null; created_at: string; read_at: string | null }

export interface GoogleAccount { id: string; email: string; connected_at: string }
export interface GoogleFile { id: string; name: string; folder: boolean; size: number | null; modified: string | null; problem: string | null }
export interface ImportJob { id: string; source_account: string; status: 'running' | 'done' | 'stopped'; stop_reason: string | null; category_name?: string; created_at?: string;
  waiting: number; done: number; skipped: number; failed: number; bytes_done: number; current?: string | null; wait?: boolean; busy?: boolean;
  problems?: { name: string | null; path: string; status: 'failed' | 'skipped'; note: string | null }[] }

export interface FormField { key: string; label: string; kind?: string; required?: boolean; required_when?: { field: string; equals: string };
  choices?: string[]; list?: string; formula?: string; copies_to_lines?: boolean; default_from_profile?: string }
export interface FormDef { fields: FormField[]; lines?: { label: string; min?: number; fields: FormField[] }; total?: { sum?: string; sum_product?: [string, string] }; number_label?: string }
export interface Process { key: string; name: string; description: string | null; form: FormDef; lists: Record<string, { id: string; label: string }[]>; upload_category_id: string | null }
export interface RequestRow { id: string; label: string; process_name: string; status: 'in_progress' | 'complete' | 'rejected' | 'cancelled' | 'draft'; summary: string | null; total: number | null;
  submitted_by_name: string; submitted_at: string; waiting_since: string | null; step_name: string | null; waiting_on: string | null; can_act: boolean }
export interface RequestDetail { id: string; label: string; process_name: string; form: FormDef; data: { fields: Record<string, any>; lines: Record<string, any>[] }; total: number | null;
  status: RequestRow['status']; submitted_by_name: string | null; submitted_at: string; waiting_on: string | null;
  steps: { position: number; name: string; state: 'done' | 'now' | 'later' }[];
  events: { action: string; by: string | null; comment: string | null; data: Record<string, any> | null; at: string; step: string | null }[];
  documents: { id: string; name: string; record?: boolean }[]; can_file_record?: boolean; can_act: boolean; act: { kind: 'approve' | 'record'; name: string; fields: FormField[]; posts_to_bamboohr?: boolean } | null; can_cancel: boolean; can_reassign: boolean }
export interface StepDef { name: string; kind: 'approve' | 'record'; approver: 'manager' | 'role' | 'user'; approver_role: Role | null; approver_user: string | null;
  condition: { field: 'total'; op: string; value: number } | null; on_reject: 'to_submitter' | 'back_one_step'; record_fields: { key?: string; label: string; kind?: string; required?: boolean }[] | null; action_key: string | null }
export interface AdminProcess { key: string; name: string; description: string | null; submit_min_role: Role; active: boolean; has_total: boolean; open_requests: number; steps: StepDef[];
  fields: FormField[]; line_label: string | null; line_fields: FormField[] | null; locked: { fields: string[]; lines: string[] } }
export interface DocView { id: string; name: string; definition: { category: string; q: string; sort: string; dir: 'asc' | 'desc' } }
export interface OrgSettings { org_name: string; short_name: string; tagline: string | null; color_primary: string; color_text: string; storage_warn_percent: number; pending_reminder_days: number }
export class FormProblems extends Error { constructor(message: string, public problems: { path: string; message: string }[], public duplicate: boolean) { super(message); } }

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(await authHeaders()), ...(init.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'The portal could not be reached. Check your connection and try again.');
  return body as T;
}

const CHUNK_UNIT = 320 * 1024;

/** A SHA-256 fingerprint of the file, so the portal can say "this is already here" before uploading. Skipped above 100 MB, where reading the whole file would strain a phone. */
async function fingerprint(file: File): Promise<string | undefined> {
  if (file.size > 100 * 1024 * 1024 || !crypto.subtle) return undefined;
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export class DuplicateError extends ApiError {
  constructor(message: string, public existing: { id: string; name: string } | null) { super(409, message); }
}
/** The upload stopped partway but is still open. Pass uploadId back in as resumeId to carry on from where it stopped. */
export class StoppedError extends ApiError {
  constructor(message: string, public uploadId: string) { super(0, message); }
}

/**
 * Uploads one file in pieces through the portal API, however large. Calls onProgress with a number from 0 to 1.
 * Throws DuplicateError if the same file is already in the portal, unless allowDuplicate is set.
 * Throws StoppedError if the connection drops; the pieces already sent are kept.
 */
export async function uploadFile(file: File, opts: { categoryId: string; folderId?: string; tags?: string[]; expiresOn?: string; allowDuplicate?: boolean; resumeId?: string;
  onProgress?: (fraction: number) => void; signal?: AbortSignal }): Promise<{ id: string; name: string }> {
  const token = authHeaders;
  let uploadId = opts.resumeId ?? '', at = 0, chunk = 10 * CHUNK_UNIT;

  if (uploadId) {
    const st = await fetch(`/api/uploads/${uploadId}`, { signal: opts.signal, headers: await token() }).catch(() => null);
    const body = st ? await st.json().catch(() => ({})) : {};
    if (st?.ok && body.size === file.size) { at = body.next_byte; chunk = body.chunk_size; } else uploadId = '';   // closed or expired: start over
  }
  if (!uploadId) {
    const start = await fetch('/api/uploads', { method: 'POST', signal: opts.signal, headers: { 'Content-Type': 'application/json', ...(await token()) },
      body: JSON.stringify({ name: file.name, size: file.size, category_id: opts.categoryId, folder_id: opts.folderId || null, sha256: await fingerprint(file), mime_type: file.type || null,
        tags: opts.tags ?? [], expires_on: opts.expiresOn || null, allow_duplicate: !!opts.allowDuplicate }) });
    const started = await start.json().catch(() => ({}));
    if (start.status === 409 && started.duplicate) throw new DuplicateError(started.error, started.existing ?? null);
    if (!start.ok) throw new ApiError(start.status, started.error ?? 'The upload could not be started.');
    uploadId = started.upload_id; chunk = started.chunk_size;
  }

  const size = Math.max(CHUNK_UNIT, Math.floor(Number(chunk) / CHUNK_UNIT) * CHUNK_UNIT);
  let outOfStep = 0;
  opts.onProgress?.(at / file.size);
  for (;;) {
    let res: Response;
    try {
      res = await fetch(`/api/uploads/${uploadId}/chunk?start=${at}`, { method: 'PUT', signal: opts.signal, body: file.slice(at, Math.min(at + size, file.size)),
        headers: { 'Content-Type': 'application/octet-stream', ...(await token()) } });
    } catch { throw new StoppedError('The connection dropped. What was already sent is kept.', uploadId); }
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && typeof body.next_byte === 'number' && outOfStep < 3) { at = body.next_byte; outOfStep++; continue; }   // pick up where storage says it is
    if (res.status >= 500) throw new StoppedError(body.error ?? 'The upload stopped partway. What was already sent is kept.', uploadId);
    if (!res.ok) throw new ApiError(res.status, body.error ?? 'The upload stopped partway. Try again.');
    if (body.done) { opts.onProgress?.(1); return body.document; }
    at = body.next_byte; outOfStep = 0;
    opts.onProgress?.(at / file.size);
  }
}

/** Gives up on an upload that stopped partway and clears what was sent. */
export async function cancelUpload(uploadId: string): Promise<void> {
  await fetch(`/api/uploads/${uploadId}`, { method: 'DELETE', headers: await authHeaders() }).catch(() => undefined);
}

/** Fetches a document through the portal API and opens it (PDFs and images) or saves it (everything else). */
export async function openDocument(doc: { id: string; name: string }): Promise<void> {
  const res = await fetch(`/api/documents/${doc.id}/download`, { headers: await authHeaders() });
  if (!res.ok) { const b = await res.json().catch(() => ({})); throw new ApiError(res.status, b.error ?? 'The file could not be opened.'); }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  if ((res.headers.get('Content-Disposition') ?? '').startsWith('inline')) { a.target = '_blank'; a.rel = 'noopener'; } else a.download = doc.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const api = {
  me: () => call<Me>('me'),
  shortcuts: () => call<{ shortcuts: Shortcut[] }>('shortcuts'),
  announcements: () => call<{ announcements: Announcement[]; can_post: boolean }>('announcements'),
  postAnnouncement: (p: Record<string, unknown>) => call<{ id: string }>('announcements', { method: 'POST', body: JSON.stringify(p) }),
  acknowledge: (id: string) => call<{ ok: true }>(`announcements/${id}/ack`, { method: 'POST' }),
  categories: () => call<{ categories: Category[] }>('categories'),
  folders: () => call<{ folders: Folder[] }>('folders'),
  createFolder: (category_id: string, parent_id: string | null, name: string) => call<{ id: string }>('folders', { method: 'POST', body: JSON.stringify({ category_id, parent_id, name }) }),
  renameFolder: (id: string, name: string) => call<{ ok: true }>(`folders/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteFolder: (id: string) => call<{ ok: true }>(`folders/${id}`, { method: 'DELETE' }),
  organizeDocuments: (category_id: string) => call<{ filed: number; folders: number; left: number }>('manage/documents/organize', { method: 'POST', body: JSON.stringify({ category_id }) }),
  moveFolders: (ids: string[], category_id: string, parent_id: string | null) => call<{ moved: number; skipped: string[] }>('folders/move', { method: 'POST', body: JSON.stringify({ ids, category_id, parent_id }) }),
  promoteFolders: (ids: string[]) => call<{ moved: number; skipped: string[] }>('folders/promote', { method: 'POST', body: JSON.stringify({ ids }) }),
  moveDocuments: (ids: string[], category_id: string, folder_id: string | null) => call<{ moved: number; skipped: number }>('documents/move', { method: 'POST', body: JSON.stringify({ ids, category_id, folder_id }) }),
  tagDocuments: (ids: string[], add: string[], remove: string[]) => call<{ changed: number; skipped: number }>('documents/tags', { method: 'POST', body: JSON.stringify({ ids, add, remove }) }),
  deleteDocument: (id: string) => call<{ ok: true }>(`documents/${id}`, { method: 'DELETE' }),
  documents: (category?: string, q?: string) => {
    const s = new URLSearchParams(); if (category) s.set('category', category); if (q) s.set('q', q);
    return call<{ documents: Doc[] }>(`documents${s.size ? `?${s}` : ''}`);
  },
  views: () => call<{ views: DocView[] }>('views'),
  saveView: (name: string, definition: DocView['definition']) => call<{ id: string; replaced: boolean }>('views', { method: 'POST', body: JSON.stringify({ name, definition }) }),
  deleteView: (id: string) => call<{ ok: true }>(`views/${id}`, { method: 'DELETE' }),
  notifications: () => call<{ notifications: Notice[]; unread: number; push_available: boolean; public_key: string | null }>('notifications'),
  markRead: (id?: string) => call<{ ok: true }>('notifications/read', { method: 'POST', body: JSON.stringify({ id }) }),
  pushSubscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string }; device: string }) => call<{ ok: true }>('push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
  pushUnsubscribe: (endpoint: string) => call<{ ok: true }>('push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }),
  pushTest: () => call<{ devices: number; push_available: boolean }>('push/test', { method: 'POST' }),
  notifyCategory: (id: string, message: string) => call<{ people: number; devices: number }>(`categories/${id}/notify`, { method: 'POST', body: JSON.stringify({ message }) }),
  admin: {
    users: () => call<{ users: AdminUser[] }>('manage/users'),
    profileOptions: () => call<{ source: 'bamboohr' | 'portal'; problem: string | null; titles: string[]; departments: string[]; locations: string[] }>('manage/profile-options'),
    shortcuts: () => call<{ shortcuts: Shortcut[] }>('manage/shortcuts'),
    createShortcut: (c: Omit<Shortcut, 'id'>) => call<{ id: string }>('manage/shortcuts', { method: 'POST', body: JSON.stringify(c) }),
    updateShortcut: (id: string, c: Partial<Shortcut> & { move?: -1 | 1 }) => call<{ ok: true }>(`manage/shortcuts/${id}`, { method: 'PATCH', body: JSON.stringify(c) }),
    deleteShortcut: (id: string) => call<{ ok: true }>(`manage/shortcuts/${id}`, { method: 'DELETE' }),
    updateUser: (id: string, change: { role?: Role; active?: boolean; manager_id?: string | null; title?: string; department?: string; location?: string; mailing_address?: string }) => call<{ ok: true; warnings?: string[] }>(`manage/users/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    setUserPermissions: (id: string, keys: string[]) => call<{ permissions: string[] }>(`manage/users/${id}/permissions`, { method: 'PUT', body: JSON.stringify({ keys }) }),
    permissions: () => call<{ permissions: Permission[] }>('manage/permissions'),
    createPermission: (name: string, description: string) => call<{ key: string }>('manage/permissions', { method: 'POST', body: JSON.stringify({ name, description }) }),
    setPermissionRoles: (key: string, roles: Role[]) => call<{ roles: Role[] }>(`manage/permissions/${key}/roles`, { method: 'PUT', body: JSON.stringify({ roles }) }),
    categories: () => call<{ categories: AdminCategory[] }>('manage/categories'),
    createCategory: (c: Partial<AdminCategory>) => call<{ id: string }>('manage/categories', { method: 'POST', body: JSON.stringify(c) }),
    updateCategory: (id: string, c: Partial<AdminCategory>) => call<{ ok: true }>(`manage/categories/${id}`, { method: 'PATCH', body: JSON.stringify(c) }),
    lists: () => call<{ lists: AdminList[] }>('manage/lists'),
    addListItem: (key: string, label: string) => call<{ id: string }>(`manage/lists/${key}/items`, { method: 'POST', body: JSON.stringify({ label }) }),
    updateListItem: (id: string, change: { label?: string; active?: boolean; owner_id?: string | null }) => call<{ ok: true }>(`manage/list-items/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    activity: () => call<{ activity: Activity[] }>('manage/activity'),
    bamboo: () => call<BambooStatus>('manage/bamboohr'),
    bambooSync: () => call<Record<string, number>>('manage/bamboohr/sync', { method: 'POST' }),
    bambooTempPassword: (bambooId: string) => call<{ email: string; temp_password: string }>(`manage/bamboohr/people/${encodeURIComponent(bambooId)}/temp-password`, { method: 'POST' }),
    bambooCreateAccount: (bambooId: string, address: string) => call<{ email: string; temp_password: string; licensed: boolean; license_problem: string | null }>(`manage/bamboohr/people/${encodeURIComponent(bambooId)}/microsoft-account`, { method: 'POST', body: JSON.stringify({ address }) }),
    bambooDisable: (bambooId: string) => call<{ ok: true }>(`manage/bamboohr/people/${encodeURIComponent(bambooId)}/disable`, { method: 'POST', body: '{}' }),
    bambooRemoveLicense: (bambooId: string) => call<{ ok: true; removed: number }>(`manage/bamboohr/people/${encodeURIComponent(bambooId)}/remove-license`, { method: 'POST', body: JSON.stringify({ converted: true }) }),
    bambooConnect: (bambooId: string, oid: string | null) => call<{ ok: true }>(`manage/bamboohr/people/${encodeURIComponent(bambooId)}/account`, { method: 'PUT', body: JSON.stringify({ oid }) }),
    settings: () => call<OrgSettings>('manage/settings'),
    saveSettings: (change: Partial<OrgSettings>) => call<{ ok: true }>('manage/settings', { method: 'PATCH', body: JSON.stringify(change) }),
    processes: () => call<{ processes: AdminProcess[]; lists: { key: string; name: string }[] }>('manage/processes'),
    createProcess: (name: string, description: string) => call<{ key: string }>('manage/processes', { method: 'POST', body: JSON.stringify({ name, description }) }),
    saveQuestions: (key: string, fields: FormField[], line_fields: FormField[] | null) => call<{ ok: true }>(`manage/processes/${key}/questions`, { method: 'PUT', body: JSON.stringify({ fields, line_fields }) }),
    updateProcess: (key: string, change: { name?: string; description?: string; submit_min_role?: Role; active?: boolean }) => call<{ ok: true }>(`manage/processes/${key}`, { method: 'PATCH', body: JSON.stringify(change) }),
    saveSteps: (key: string, steps: StepDef[]) => call<{ ok: true }>(`manage/processes/${key}/steps`, { method: 'PUT', body: JSON.stringify({ steps }) }),
    invites: () => call<{ invites: { id: string; email: string; created_at: string }[] }>('manage/invites'),
    createInvite: (email: string) => call<{ id: string; email: string; token: string; resets_password: boolean }>('manage/invites', { method: 'POST', body: JSON.stringify({ email }) }),
    cancelInvite: (id: string) => call<{ ok: true }>(`manage/invites/${id}`, { method: 'DELETE' }),
  },
  processes: () => call<{ processes: Process[]; profile: { location: string | null; department: string | null } }>('processes'),
  requests: (box: 'mine' | 'waiting' | 'open') => call<{ requests: RequestRow[]; waiting_on_me: number }>(`submissions?box=${box}`),
  request: (id: string) => call<RequestDetail>(`submissions/${id}`),
  /** Sends a form. Throws FormProblems when the form needs fixing or looks like a duplicate. */
  sendRequest: async (process: string, data: unknown, sendAnyway = false) => {
    const res = await fetch('/api/submissions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify({ process, data, send_anyway: sendAnyway }) });
    const body = await res.json().catch(() => ({}));
    if (res.status === 400 && body.problems) throw new FormProblems(body.error, body.problems, false);
    if (res.status === 409 && body.duplicate) throw new FormProblems(body.error, [], true);
    if (!res.ok) throw new ApiError(res.status, body.error ?? 'The request did not send. Check your connection and try again.');
    return body as { id: string; label: string; waiting_on_nobody: boolean };
  },
  actOnRequest: (id: string, action: 'approve' | 'reject' | 'record', comment: string, data?: Record<string, string>, byHand = false) =>
    call<{ ok: true }>(`submissions/${id}/act`, { method: 'POST', body: JSON.stringify({ action, comment, data, by_hand: byHand }) }),
  fileRecord: (id: string) => call<{ document_id: string }>(`submissions/${id}/record`, { method: 'POST' }),
  cancelRequest: (id: string) => call<{ ok: true }>(`submissions/${id}/cancel`, { method: 'POST' }),
  reassignRequest: (id: string, userId: string) => call<{ ok: true }>(`submissions/${id}/reassign`, { method: 'POST', body: JSON.stringify({ user_id: userId }) }),
  requestPeople: () => call<{ people: { id: string; display_name: string; role: Role }[] }>('submissions-people'),
  imports: {
    home: () => call<{ available: boolean; accounts: GoogleAccount[]; jobs: ImportJob[] }>('import/google'),
    connect: () => call<{ url: string }>('import/google/connect', { method: 'POST' }),
    disconnect: (id: string) => call<{ ok: true }>(`import/google/accounts/${id}`, { method: 'DELETE' }),
    browse: (account: string, folder: string, page?: string | null) =>
      call<{ files: GoogleFile[]; next: string | null }>(`import/google/accounts/${account}/files?${new URLSearchParams({ folder, ...(page ? { page } : {}) })}`),
    start: (p: { account_id: string; category_id: string; tags: string[]; picks: string[] }) => call<{ id: string }>('import/jobs', { method: 'POST', body: JSON.stringify(p) }),
    job: (id: string) => call<ImportJob>(`import/jobs/${id}`),
    step: (id: string) => call<ImportJob>(`import/jobs/${id}/step`, { method: 'POST' }),
    stop: (id: string) => call<ImportJob>(`import/jobs/${id}/stop`, { method: 'POST' }),
    resume: (id: string) => call<ImportJob>(`import/jobs/${id}/resume`, { method: 'POST' }),
  },
  storage: () => call<{ used_bytes: number; total_bytes: number; percent_used: number; warn_at_percent: number; warning: boolean }>('storage'),
};

export interface BambooPerson { bamboo_id: string; name: string; email: string | null; title: string | null; department: string | null; location: string | null; active: boolean; employee_number: string | null; suggested_address: string | null; account: { name: string; email: string; enabled: boolean | null; licensed: boolean | null; is_you: boolean; temp_password_waiting?: boolean } | null }
export interface DirectoryAccount { oid: string; email: string; name: string; enabled: boolean; licensed: boolean; bamboo_id: string | null }
export interface BambooStatus {
  connected: boolean; last_sync: { at: string; detail: Record<string, number> } | null;
  issues: { id: string; kind: string; name: string | null; detail: Record<string, string>; found_at: string }[];
  people: BambooPerson[]; directory: DirectoryAccount[] | null; directory_problem: string | null;
}
