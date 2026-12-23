import webpush from 'web-push';
import { db } from './db';

export interface Notice { title: string; body?: string; link?: string }
export interface Subscription { id: string; user_id: string; endpoint: string; p256dh: string; auth: string }
export type Sender = (sub: Subscription, payload: string) => Promise<void>;

let configured = false;
/** True when the push keys are in the API settings. Without them, notifications still appear inside the portal; they just do not buzz a phone. */
export function pushReady(): boolean {
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return false;
  if (!configured) { webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:portal@greaterpeacecdc.org', pub, priv); configured = true; }
  return true;
}

const realSender: Sender = async (sub, payload) => {
  await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 60 * 60 * 24 });
};

/** What goes to the phone. Kept short: lock screens show it to anyone who picks the phone up. */
export function payloadFor(n: Notice): string {
  const clip = (s: string, max: number) => s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
  return JSON.stringify({ title: clip(n.title, 80), body: n.body ? clip(n.body, 140) : undefined, link: n.link && n.link.startsWith('/') ? n.link : '/' });
}

/**
 * Sends one notice to a set of subscriptions. A device that has gone away (uninstalled, permission
 * withdrawn) answers 404 or 410; those are returned so they can be forgotten. Other failures are left alone to try next time.
 */
export async function deliver(subs: Subscription[], n: Notice, send: Sender = realSender): Promise<{ sent: string[]; gone: string[]; failed: string[] }> {
  const payload = payloadFor(n), sent: string[] = [], gone: string[] = [], failed: string[] = [];
  await Promise.all(subs.map(async s => {
    try { await send(s, payload); sent.push(s.id); }
    catch (e: any) { (e?.statusCode === 404 || e?.statusCode === 410 ? gone : failed).push(s.id); }
  }));
  return { sent, gone, failed };
}

/**
 * Tells people something: always written to their notification list in the portal, and pushed to
 * each device they have switched notifications on for. Never throws: a notification that cannot be
 * delivered must not undo the thing it was about.
 */
export async function notify(userIds: string[], n: Notice, log: (e: unknown) => void = () => undefined): Promise<{ people: number; devices: number }> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return { people: 0, devices: 0 };
  try {
    const rows = await db().from('notifications').insert(ids.map(user_id => ({ user_id, title: n.title, body: n.body ?? null, link: n.link ?? null })));
    if (rows.error) throw rows.error;
    if (!pushReady()) return { people: ids.length, devices: 0 };
    const wants = await db().from('users').select('id').in('id', ids).eq('active', true).eq('notify_push', true);
    if (wants.error) throw wants.error;
    const subs = await db().from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth').in('user_id', wants.data.map(w => w.id));
    if (subs.error) throw subs.error;
    const result = await deliver(subs.data as Subscription[], n);
    if (result.gone.length) await db().from('push_subscriptions').delete().in('id', result.gone);
    if (result.sent.length) await db().from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).in('id', result.sent);
    return { people: ids.length, devices: result.sent.length };
  } catch (e) { log(e); return { people: 0, devices: 0 }; }
}
