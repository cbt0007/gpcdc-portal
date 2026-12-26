import { app } from '@azure/functions';
import { HttpError, PortalUser } from '../lib/auth';
import { db, signInClient } from '../lib/db';
import { open, readJson, secured } from '../lib/http';
import { cleanEmail, hashInviteToken, newInviteToken, passwordProblem } from '../lib/invites';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function admin(user: PortalUser) { if (user.kind !== 'staff' || user.role !== 'admin') throw new HttpError(403, 'Only an Admin can do this.'); }
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const session = (s: any) => ({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at });

// ---------------------------------------------------------------- Admin: invites

// GET /api/admin/invites: invites that have not been used yet.
app.http('admin-invites', { methods: ['GET'], authLevel: 'anonymous', route: 'manage/invites', handler: secured(async (_req, user) => {
  admin(user);
  const rows = await db().from('invites').select('id, email, created_at').is('accepted_at', null).order('created_at', { ascending: false });
  if (rows.error) throw rows.error;
  return { invites: rows.data };
}) });

// POST /api/admin/invites: make an invite link for one outside person. The link is shown once, to the Admin, to send on.
app.http('admin-invite-create', { methods: ['POST'], authLevel: 'anonymous', route: 'manage/invites', handler: secured(async (req, user) => {
  admin(user);
  const email = cleanEmail((await readJson<{ email?: string }>(req)).email);
  if (!email) throw new HttpError(400, 'Enter the person\'s email address.');
  const staff = await db().from('users').select('id').eq('email', email).eq('kind', 'staff').maybeSingle();
  if (staff.error) throw staff.error;
  if (staff.data) throw new HttpError(409, 'That email belongs to a staff account. Staff sign in with Microsoft and do not need an invite.');
  const { token, hash } = newInviteToken();
  // A new invite replaces any unused one for the same person, so only the newest link works.
  const cleared = await db().from('invites').delete().eq('email', email).is('accepted_at', null);
  if (cleared.error) throw cleared.error;
  const made = await db().from('invites').insert({ email, token_hash: hash, invited_by: user.id }).select('id').single();
  if (made.error) throw made.error;
  const existing = await db().from('users').select('id').eq('email', email).eq('kind', 'outside').maybeSingle();
  await db().from('audit_log').insert({ actor_id: user.id, action: 'invite.create', entity: 'invite', entity_id: made.data.id, detail: { name: email, resets_password: !!existing.data } });
  return { id: made.data.id, email, token, resets_password: !!existing.data };
}) });

// DELETE /api/admin/invites/{id}: cancel an invite that has not been used.
app.http('admin-invite-cancel', { methods: ['DELETE'], authLevel: 'anonymous', route: 'manage/invites/{id}', handler: secured(async (req, user) => {
  admin(user);
  const id = req.params.id;
  if (!id || !UUID.test(id)) throw new HttpError(404, 'Not found.');
  const gone = await db().from('invites').delete().eq('id', id).is('accepted_at', null).select('email');
  if (gone.error) throw gone.error;
  if (gone.data.length) await db().from('audit_log').insert({ actor_id: user.id, action: 'invite.cancel', entity: 'invite', entity_id: id, detail: { name: gone.data[0].email } });
  return { ok: true };
}) });

// ---------------------------------------------------------------- before sign-in

async function openInvite(token: unknown) {
  const t = String(token ?? '');
  if (t.length < 20 || t.length > 100) throw new HttpError(404, 'This invite link is not valid. Ask for a new one.');
  const inv = await db().from('invites').select('id, email, accepted_at').eq('token_hash', hashInviteToken(t)).maybeSingle();
  if (inv.error) throw inv.error;
  if (!inv.data || inv.data.accepted_at) throw new HttpError(404, 'This invite link has already been used or was cancelled. Ask for a new one.');
  return inv.data;
}

// GET /api/outside/invite?token=…: is this invite still good, and who is it for.
app.http('outside-invite', { methods: ['GET'], authLevel: 'anonymous', route: 'outside/invite', handler: open(async req => {
  const inv = await openInvite(req.query.get('token'));
  const existing = await db().from('users').select('display_name').eq('email', inv.email).eq('kind', 'outside').maybeSingle();
  return { email: inv.email, display_name: existing.data?.display_name ?? null, returning: !!existing.data };
}) });

// POST /api/outside/accept: the invited person sets their name and password. The account starts with no access;
// an Admin then gives it the add-on permissions it should have.
app.http('outside-accept', { methods: ['POST'], authLevel: 'anonymous', route: 'outside/accept', handler: open(async (req, ctx) => {
  const b = await readJson<{ token?: string; display_name?: string; password?: string }>(req);
  const inv = await openInvite(b.token);
  const problem = passwordProblem(b.password, inv.email);
  if (problem) throw new HttpError(400, problem);
  const existing = await db().from('users').select('id, auth_user_id, display_name').eq('email', inv.email).maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data && !existing.data.auth_user_id) throw new HttpError(409, 'That email belongs to a staff account. Sign in with Microsoft.');
  const name = text(b.display_name, 80) || existing.data?.display_name;
  if (!name) throw new HttpError(400, 'Enter your name.');

  let userId: string, authId: string;
  if (existing.data) {
    // Returning person with a new invite: this is how a forgotten password is replaced.
    authId = existing.data.auth_user_id as string; userId = existing.data.id;
    const upd = await db().auth.admin.updateUserById(authId, { password: String(b.password) });
    if (upd.error) { ctx.error(upd.error); throw new HttpError(502, 'The password could not be saved. Try again in a minute.'); }
    await db().from('users').update({ display_name: name }).eq('id', userId);
  } else {
    const made = await db().auth.admin.createUser({ email: inv.email, password: String(b.password), email_confirm: true });
    if (made.error || !made.data.user) { ctx.error(made.error); throw new HttpError(502, 'The account could not be created. Try again in a minute, and tell the person who invited you if it keeps happening.'); }
    authId = made.data.user.id;
    const row = await db().from('users').insert({ kind: 'outside', email: inv.email, display_name: name, role: 'viewer', auth_user_id: authId }).select('id').single();
    if (row.error) { await db().auth.admin.deleteUser(authId).catch(e => ctx.error(e)); throw row.error; }   // do not leave a sign-in with no portal account behind it
    userId = row.data.id;
  }
  const used = await db().from('invites').update({ accepted_at: new Date().toISOString(), accepted_user: userId }).eq('id', inv.id).is('accepted_at', null).select('id');
  if (used.error) throw used.error;
  await db().from('audit_log').insert({ actor_id: userId, action: existing.data ? 'invite.password_reset' : 'invite.accept', entity: 'user', entity_id: userId, detail: { name: inv.email } });
  return { ok: true, email: inv.email };
}) });

// POST /api/outside/sign-in: email and password. The portal checks them; the browser never talks to the sign-in service itself.
app.http('outside-sign-in', { methods: ['POST'], authLevel: 'anonymous', route: 'outside/sign-in', handler: open(async req => {
  const b = await readJson<{ email?: string; password?: string }>(req);
  const email = cleanEmail(b.email), password = String(b.password ?? '');
  const wrong = new HttpError(401, 'That email and password do not match. Check both and try again.');   // same answer for every kind of miss
  if (!email || !password || password.length > 200) throw wrong;
  const res = await signInClient().auth.signInWithPassword({ email, password });
  if (res.error || !res.data.session || !res.data.user) {
    if (res.error?.status === 429) throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
    throw wrong;
  }
  const row = await db().from('users').select('id, active').eq('kind', 'outside').eq('auth_user_id', res.data.user.id).maybeSingle();
  if (row.error) throw row.error;
  if (!row.data) throw wrong;
  if (!row.data.active) throw new HttpError(403, 'This account has been switched off. Contact the person who invited you.');
  await db().from('audit_log').insert({ actor_id: row.data.id, action: 'outside.sign_in', entity: 'user', entity_id: row.data.id });
  return session(res.data.session);
}) });

// POST /api/outside/refresh: keep an outside person signed in without asking for the password again.
app.http('outside-refresh', { methods: ['POST'], authLevel: 'anonymous', route: 'outside/refresh', handler: open(async req => {
  const token = String((await readJson<{ refresh_token?: string }>(req)).refresh_token ?? '');
  if (!token || token.length > 500) throw new HttpError(401, 'Sign in again.');
  const res = await signInClient().auth.refreshSession({ refresh_token: token });
  if (res.error || !res.data.session) throw new HttpError(401, 'Your sign-in has expired. Sign in again.');
  return session(res.data.session);
}) });
