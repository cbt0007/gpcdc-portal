import { app } from '@azure/functions';
import { HttpError } from '../lib/auth';
import { db } from '../lib/db';
import { readJson, secured } from '../lib/http';
import { notify, pushReady } from '../lib/notify';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// GET /api/notifications: my most recent notifications, and how many I have not read.
app.http('notifications-list', { methods: ['GET'], authLevel: 'anonymous', route: 'notifications', handler: secured(async (_req, user) => {
  const rows = await db().from('notifications').select('id, title, body, link, created_at, read_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(50);
  if (rows.error) throw rows.error;
  return { notifications: rows.data, unread: rows.data.filter(r => !r.read_at).length, push_available: pushReady(), public_key: process.env.VAPID_PUBLIC_KEY ?? null };
}) });

// POST /api/notifications/read: mark one (id) or all of mine as read.
app.http('notifications-read', { methods: ['POST'], authLevel: 'anonymous', route: 'notifications/read', handler: secured(async (req, user) => {
  const b = await readJson<{ id?: string }>(req);
  let q = db().from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', user.id).is('read_at', null);
  if (b.id) { if (!UUID.test(b.id)) throw new HttpError(404, 'Not found.'); q = q.eq('id', b.id); }
  const r = await q;
  if (r.error) throw r.error;
  return { ok: true };
}) });

// POST /api/push/subscribe: switch notifications on for this device.
app.http('push-subscribe', { methods: ['POST'], authLevel: 'anonymous', route: 'push/subscribe', handler: secured(async (req, user) => {
  const b = await readJson<{ endpoint?: string; keys?: { p256dh?: string; auth?: string }; device?: string }>(req);
  const endpoint = String(b.endpoint ?? '');
  if (!/^https:\/\/[^\s]{10,1000}$/.test(endpoint) || !b.keys?.p256dh || !b.keys?.auth) throw new HttpError(400, 'This device did not give the portal what it needs to send notifications.');
  // A device belongs to whoever signed in on it last.
  const saved = await db().from('push_subscriptions').upsert({ user_id: user.id, endpoint, p256dh: String(b.keys.p256dh).slice(0, 200), auth: String(b.keys.auth).slice(0, 100), device: text(b.device, 80) || null }, { onConflict: 'endpoint' });
  if (saved.error) throw saved.error;
  await db().from('users').update({ notify_push: true }).eq('id', user.id);
  return { ok: true };
}) });

// POST /api/push/unsubscribe: switch notifications off for this device.
app.http('push-unsubscribe', { methods: ['POST'], authLevel: 'anonymous', route: 'push/unsubscribe', handler: secured(async (req, user) => {
  const endpoint = String((await readJson<{ endpoint?: string }>(req)).endpoint ?? '');
  const r = await db().from('push_subscriptions').delete().eq('user_id', user.id).eq('endpoint', endpoint);
  if (r.error) throw r.error;
  return { ok: true };
}) });

// POST /api/push/test: send myself a test notification, to check this device is set up.
app.http('push-test', { methods: ['POST'], authLevel: 'anonymous', route: 'push/test', handler: secured(async (_req, user, ctx) => {
  const r = await notify([user.id], { title: 'Notifications are working', body: 'This is a test from the portal.', link: '/' }, e => ctx.error(e));
  return { devices: r.devices, push_available: pushReady() };
}) });

// POST /api/categories/{id}/notify: tell everyone who can see a category that there is something new in it.
// Only someone who can upload there may send it, and it only reaches people who can already see that category.
app.http('category-notify', { methods: ['POST'], authLevel: 'anonymous', route: 'categories/{id}/notify', handler: secured(async (req, user, ctx) => {
  const id = req.params.id;
  if (!id || !UUID.test(id)) throw new HttpError(404, 'Not found.');
  const may = await db().rpc('can_upload_to_category', { p_user: user.id, p_cat: id });
  if (may.error) throw may.error;
  if (!may.data) throw new HttpError(403, 'Only someone who can add files to this category can send a notice about it.');
  const b = await readJson<{ message?: string }>(req);
  const cat = await db().from('categories').select('name').eq('id', id).single();
  if (cat.error) throw cat.error;
  const audience = await db().rpc('category_audience', { p_cat: id });
  if (audience.error) throw audience.error;
  const ids = ((audience.data ?? []) as any[]).map(r => typeof r === 'string' ? r : r.category_audience).filter((x: string) => x && x !== user.id);
  const sent = await notify(ids, { title: `New in ${cat.data.name}`, body: text(b.message, 140) || `${user.display_name} added files.`, link: `/?category=${id}` }, e => ctx.error(e));
  await db().from('audit_log').insert({ actor_id: user.id, action: 'category.notify', entity: 'category', entity_id: id, detail: { name: cat.data.name, people: ids.length } });
  return { people: ids.length, devices: sent.devices };
}) });
