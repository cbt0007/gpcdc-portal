import { getToken } from './auth';

export type Role = 'viewer' | 'submitter' | 'manager' | 'director' | 'admin';
export interface Me {
  user: { id: string; kind: 'staff' | 'outside'; email: string; display_name: string; role: Role; title: string | null;
          department: string | null; location: string | null; manager_name: string | null; permissions: string[] };
  org: { org_name: string; short_name: string; tagline: string | null; color_primary: string; color_text: string; color_line: string };
}
export interface Announcement { id: string; title: string; body: string; audience: string; pinned: boolean; requires_ack: boolean;
  posted_at: string; posted_by_name: string | null; acknowledged: boolean }
export interface Category { id: string; parent_id: string | null; name: string; restricted: boolean; document_count: number; can_upload: boolean }
export interface Doc { id: string; name: string; category_id: string; category_name: string; tags: string[]; size_bytes: number | null;
  uploaded_by_name: string | null; created_at: string; expires_on: string | null }

export interface SetSlot { id: string; position: number; label: string; category_id: string; category_name: string; match_words: string[];
  tags: string[]; required: boolean; can_upload: boolean }
export interface UploadSet { id: string; name: string; description: string | null; period_hint: string | null; can_manage: boolean;
  last_period: string | null; last_run_at: string | null; last_run_by: string | null; slots: SetSlot[] }
export interface SetInput { name: string; description: string; period_hint: string; min_role: Role | null;
  slots: { label: string; category_id: string; match_words: string[]; tags: string[]; required: boolean }[] }

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getToken();
  const res = await fetch(`/api/${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'X-Portal-Token': `Bearer ${token}`, ...(init.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'The portal could not be reached. Check your connection and try again.');
  return body as T;
}

const CHUNK_UNIT = 320 * 1024;

/** A SHA-256 fingerprint of the file, so the portal can say "this is already here" before uploading. Skipped for very large files. */
async function fingerprint(file: File): Promise<string | undefined> {
  if (file.size > 100 * 1024 * 1024 || !crypto.subtle) return undefined;
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export class DuplicateError extends ApiError {
  constructor(message: string, public existing: { id: string; name: string } | null) { super(409, message); }
}

/**
 * Uploads one file in pieces through the portal API. Calls onProgress with a number from 0 to 1.
 * Throws DuplicateError if the same file is already in the portal, unless allowDuplicate is set.
 */
export async function uploadFile(file: File, opts: { categoryId?: string; runId?: string; slotId?: string; tags?: string[]; expiresOn?: string; allowDuplicate?: boolean;
  onProgress?: (fraction: number) => void; signal?: AbortSignal }): Promise<{ id: string; name: string }> {
  const token = async () => ({ 'X-Portal-Token': `Bearer ${await getToken()}` });
  const start = await fetch('/api/uploads', { method: 'POST', signal: opts.signal, headers: { 'Content-Type': 'application/json', ...(await token()) },
    body: JSON.stringify({ name: file.name, size: file.size, category_id: opts.categoryId, sha256: await fingerprint(file), mime_type: file.type || null,
      tags: opts.tags ?? [], expires_on: opts.expiresOn || null, allow_duplicate: !!opts.allowDuplicate, run_id: opts.runId, slot_id: opts.slotId }) });
  const started = await start.json().catch(() => ({}));
  if (start.status === 409 && started.duplicate) throw new DuplicateError(started.error, started.existing ?? null);
  if (!start.ok) throw new ApiError(start.status, started.error ?? 'The upload could not be started.');

  const size: number = Math.max(CHUNK_UNIT, Math.floor(Number(started.chunk_size) / CHUNK_UNIT) * CHUNK_UNIT);
  let at = 0, retries = 0;
  try {
    for (;;) {
      const piece = file.slice(at, Math.min(at + size, file.size));
      const res = await fetch(`/api/uploads/${started.upload_id}/chunk?start=${at}`, { method: 'PUT', signal: opts.signal, body: piece,
        headers: { 'Content-Type': 'application/octet-stream', ...(await token()) } });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 && typeof body.next_byte === 'number' && retries < 3) { at = body.next_byte; retries++; continue; }   // pick up where storage says it is
      if (!res.ok) throw new ApiError(res.status, body.error ?? 'The upload stopped partway. Try again.');
      if (body.done) { opts.onProgress?.(1); return body.document; }
      at = body.next_byte; retries = 0;
      opts.onProgress?.(at / file.size);
    }
  } catch (e) {
    // Tidy up the half-finished upload. Best effort.
    fetch(`/api/uploads/${started.upload_id}`, { method: 'DELETE', headers: await token() }).catch(() => undefined);
    throw e;
  }
}

/** Fetches a document through the portal API and opens it (PDFs and images) or saves it (everything else). */
export async function openDocument(doc: { id: string; name: string }): Promise<void> {
  const res = await fetch(`/api/documents/${doc.id}/download`, { headers: { 'X-Portal-Token': `Bearer ${await getToken()}` } });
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
  announcements: () => call<{ announcements: Announcement[]; can_post: boolean }>('announcements'),
  postAnnouncement: (p: Record<string, unknown>) => call<{ id: string }>('announcements', { method: 'POST', body: JSON.stringify(p) }),
  acknowledge: (id: string) => call<{ ok: true }>(`announcements/${id}/ack`, { method: 'POST' }),
  categories: () => call<{ categories: Category[] }>('categories'),
  documents: (category?: string, q?: string) => {
    const s = new URLSearchParams(); if (category) s.set('category', category); if (q) s.set('q', q);
    return call<{ documents: Doc[] }>(`documents${s.size ? `?${s}` : ''}`);
  },
  uploadSets: () => call<{ sets: UploadSet[]; can_create: boolean }>('upload-sets'),
  saveUploadSet: (input: SetInput, id?: string) => call<{ id?: string; ok?: true }>(id ? `upload-sets/${id}` : 'upload-sets', { method: id ? 'PUT' : 'POST', body: JSON.stringify(input) }),
  switchOffUploadSet: (id: string) => call<{ ok: true }>(`upload-sets/${id}`, { method: 'DELETE' }),
  startSetRun: (id: string, period_label: string, file_names: string[]) =>
    call<{ run_id: string; period_label: string; already_run_for_period: boolean; matches: { name: string; slot_id: string | null }[] }>(`upload-sets/${id}/runs`, { method: 'POST', body: JSON.stringify({ period_label, file_names }) }),
  completeSetRun: (runId: string) => call<{ filled: number; missing: string[]; missing_required: string[] }>(`upload-set-runs/${runId}/complete`, { method: 'POST' }),
  storage: () => call<{ used_bytes: number; total_bytes: number; percent_used: number; warn_at_percent: number; warning: boolean }>('storage'),
};
