import { HttpError } from '../lib/auth';
import { app } from '@azure/functions';
import { db } from '../lib/db';
import { secured } from '../lib/http';

// GET /api/categories: the categories this person can see, with how many documents are in each.
app.http('categories-list', { methods: ['GET'], authLevel: 'anonymous', route: 'categories', handler: secured(async (_req, user) => {
  const { data, error } = await db().rpc('categories_for', { p_user: user.id });
  if (error) throw error;
  return { categories: data };
}) });

// GET /api/documents?category=<id>&q=<search>: listing only. File content, upload and download arrive with the OneDrive connection.
app.http('documents-list', { methods: ['GET'], authLevel: 'anonymous', route: 'documents', handler: secured(async (req, user) => {
  const category = req.query.get('category') || null, q = req.query.get('q')?.trim() || null;
  // The database hands rows back a thousand at a time, so ask until there are no more (5,000 at most).
  const documents: unknown[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await db().rpc('documents_for', { p_user: user.id, p_category: category, p_search: q }).range(from, from + 999);
    if (error) throw error;
    documents.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return { documents };
}) });

// ---------------------------------------------------------------- saved views
// A saved view is a person's own shortcut to a category, a search and a sort order. It holds no documents,
// only the settings, so what it shows is always worked out fresh from what that person may see.

const UUID_V = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SORTS = ['created_at', 'name', 'category_name', 'size_bytes', 'uploaded_by_name'];

/** Keeps only the settings a view may hold. Exported for tests. */
export function cleanView(input: unknown): { name: string; definition: { category: string; q: string; sort: string; dir: 'asc' | 'desc' } } | string {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, any>, d = (b.definition && typeof b.definition === 'object' ? b.definition : {}) as Record<string, any>;
  const name = String(b.name ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) return 'Give the view a name.';
  const category = typeof d.category === 'string' && UUID_V.test(d.category) ? d.category : '';
  const q = String(d.q ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
  return { name, definition: { category, q, sort: SORTS.includes(d.sort) ? d.sort : 'created_at', dir: d.dir === 'asc' ? 'asc' : 'desc' } };
}

app.http('views-list', { methods: ['GET'], authLevel: 'anonymous', route: 'views', handler: secured(async (_req, user) => {
  const { data, error } = await db().from('saved_views').select('id, name, definition').eq('owner_id', user.id).eq('area', 'documents').order('name');
  if (error) throw error;
  return { views: data };
}) });

app.http('views-save', { methods: ['POST'], authLevel: 'anonymous', route: 'views', handler: secured(async (req, user) => {
  const v = cleanView(await req.json().catch(() => ({})));
  if (typeof v === 'string') throw new HttpError(400, v);
  const mine = await db().from('saved_views').select('id, name').eq('owner_id', user.id).eq('area', 'documents');
  if (mine.error) throw mine.error;
  const same = mine.data.find(x => x.name.toLowerCase() === v.name.toLowerCase());
  if (same) {   // saving under a name already used replaces that view
    const upd = await db().from('saved_views').update({ name: v.name, definition: v.definition }).eq('id', same.id);
    if (upd.error) throw upd.error;
    return { id: same.id, replaced: true };
  }
  if (mine.data.length >= 30) throw new HttpError(400, 'You have 30 saved views. Delete one you no longer use first.');
  const made = await db().from('saved_views').insert({ owner_id: user.id, area: 'documents', name: v.name, definition: v.definition }).select('id').single();
  if (made.error) throw made.error;
  return { id: made.data.id, replaced: false };
}) });

app.http('views-delete', { methods: ['DELETE'], authLevel: 'anonymous', route: 'views/{id}', handler: secured(async (req, user) => {
  const id = req.params.id ?? '';
  if (!UUID_V.test(id)) throw new HttpError(404, 'Not found.');
  const del = await db().from('saved_views').delete().eq('id', id).eq('owner_id', user.id).select('id');
  if (del.error) throw del.error;
  if (!del.data.length) throw new HttpError(404, 'That view was not found.');
  return { ok: true };
}) });
