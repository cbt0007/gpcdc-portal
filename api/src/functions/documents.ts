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
  const { data, error } = await db().rpc('documents_for', { p_user: user.id, p_category: category, p_search: q });
  if (error) throw error;
  return { documents: data };
}) });
