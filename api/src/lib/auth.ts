import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose';
import { db } from './db';

export type Role = 'viewer' | 'submitter' | 'manager' | 'director' | 'admin';
export const ROLE_RANK: Record<Role, number> = { viewer: 1, submitter: 2, manager: 3, director: 4, admin: 5 };

export interface PortalUser {
  id: string; kind: 'staff' | 'outside'; email: string; display_name: string; role: Role;
  title: string | null; department: string | null; location: string | null; manager_id: string | null;
  permissions: string[];
}

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

/** Staff: a Microsoft sign-in token issued by the CDC tenant for this app. */
async function verifyEntra(token: string): Promise<JWTPayload> {
  const tenant = process.env.ENTRA_TENANT_ID, clientId = process.env.ENTRA_CLIENT_ID;
  if (!tenant || !clientId) throw new Error('ENTRA_TENANT_ID and ENTRA_CLIENT_ID must be set in the API settings.');
  jwks ??= createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`));
  const { payload } = await jwtVerify(token, jwks, {
    issuer: `https://login.microsoftonline.com/${tenant}/v2.0`, audience: clientId,
  });
  if (payload.tid !== tenant) throw new HttpError(401, 'This sign-in is from a different organization.');
  return payload;
}

/** Works out who is calling from the Authorization header. Throws 401 or 403 if they may not come in. */
export async function requireUser(authHeader: string | null, scheme: string | null): Promise<PortalUser> {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) throw new HttpError(401, 'Sign in to continue.');
  let row: any;

  if (scheme === 'outside') {
    // Outside users: a portal-only account, checked with Supabase's own sign-in.
    const { data, error } = await db().auth.getUser(token);
    if (error || !data.user?.email) throw new HttpError(401, 'Your sign-in has expired. Sign in again.');
    const found = await db().from('users').select('*').eq('kind', 'outside').eq('email', data.user.email.toLowerCase()).maybeSingle();
    if (found.error) throw found.error;
    row = found.data;                      // no row means the account was never invited
  } else {
    let claims: JWTPayload;
    try { claims = await verifyEntra(token); }
    catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(401, 'Your sign-in has expired. Sign in again.'); }
    const oid = String(claims.oid ?? ''), email = String(claims.preferred_username ?? claims.email ?? '').toLowerCase();
    if (!oid || !email) throw new HttpError(401, 'The sign-in did not include your account details.');
    const found = await db().from('users').select('*').eq('entra_oid', oid).maybeSingle();
    if (found.error) throw found.error;
    row = found.data;
    if (!row) {
      // First sign-in: create the profile. Everyone starts as Viewer except the bootstrap Admin.
      const isBootstrap = email === (process.env.BOOTSTRAP_ADMIN_EMAIL ?? '').toLowerCase();
      const made = await db().from('users').upsert({
        kind: 'staff', email, entra_oid: oid, display_name: String(claims.name ?? email), role: isBootstrap ? 'admin' : 'viewer',
      }, { onConflict: 'email' }).select('*').single();
      if (made.error) throw made.error;
      row = made.data;
      await db().from('audit_log').insert({ actor_id: row.id, action: 'user.first_sign_in', entity: 'user', entity_id: row.id });
    }
  }

  if (!row) throw new HttpError(403, 'This account has not been invited to the portal.');
  if (!row.active) throw new HttpError(403, 'This account has been switched off. Contact an Admin.');
  const perms = await db().rpc('permissions_for', { p_user: row.id });
  if (perms.error) throw perms.error;
  await db().from('users').update({ last_sign_in: new Date().toISOString() }).eq('id', row.id);
  return {
    id: row.id, kind: row.kind, email: row.email, display_name: row.display_name, role: row.role,
    title: row.title, department: row.department, location: row.location, manager_id: row.manager_id,
    permissions: (perms.data ?? []) as string[],
  };
}

export const atLeast = (u: PortalUser, role: Role) => u.kind === 'staff' && ROLE_RANK[u.role] >= ROLE_RANK[role];
export const can = (u: PortalUser, permission: string) => u.permissions.includes(permission);
