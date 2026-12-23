import { app } from '@azure/functions';
import { db } from '../lib/db';
import { secured } from '../lib/http';

// GET /api/me: who I am, what I can do, and the organization's branding.
app.http('me', { methods: ['GET'], authLevel: 'anonymous', route: 'me', handler: secured(async (_req, user) => {
  const org = await db().from('org_settings').select('org_name, short_name, tagline, color_primary, color_text, color_line, pending_reminder_days').single();
  if (org.error) throw org.error;
  let manager_name: string | null = null;
  if (user.manager_id) {
    const m = await db().from('users').select('display_name').eq('id', user.manager_id).maybeSingle();
    manager_name = m.data?.display_name ?? null;
  }
  return { user: { ...user, manager_name }, org: org.data };
}) });
