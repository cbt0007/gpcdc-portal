import { getToken } from './auth';

export type Role = 'viewer' | 'submitter' | 'manager' | 'director' | 'admin';
export interface Me {
  user: { id: string; kind: 'staff' | 'outside'; email: string; display_name: string; role: Role; title: string | null;
          department: string | null; location: string | null; manager_name: string | null; permissions: string[] };
  org: { org_name: string; short_name: string; tagline: string | null; color_primary: string; color_text: string; color_line: string };
}
export interface Announcement { id: string; title: string; body: string; audience: string; pinned: boolean; requires_ack: boolean;
  posted_at: string; posted_by_name: string | null; acknowledged: boolean }
export interface Category { id: string; parent_id: string | null; name: string; restricted: boolean; document_count: number }
export interface Doc { id: string; name: string; category_id: string; category_name: string; tags: string[]; size_bytes: number | null;
  uploaded_by_name: string | null; created_at: string; expires_on: string | null }

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getToken();
  const res = await fetch(`/api/${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'X-Portal-Token': `Bearer ${token}`, ...(init.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'The portal could not be reached. Check your connection and try again.');
  return body as T;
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
};
