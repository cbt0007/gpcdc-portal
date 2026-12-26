import { PublicClientApplication, InteractionRequiredAuthError } from '@azure/msal-browser';

const tenant = import.meta.env.VITE_ENTRA_TENANT_ID as string | undefined;
const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined;
export const configured = Boolean(tenant && clientId);

// Staff sign in with their Microsoft work account. Single tenant: only the CDC's own accounts are accepted.
const msal = configured
  ? new PublicClientApplication({
      auth: { clientId: clientId!, authority: `https://login.microsoftonline.com/${tenant}`, redirectUri: window.location.origin },
      cache: { cacheLocation: 'localStorage' },   // stays signed in when the installed app is reopened
    })
  : null;

const scopes = ['openid', 'profile', 'email'];
let ready: Promise<void> | null = null;

async function init() {
  if (!msal) return;
  ready ??= (async () => {
    await msal.initialize();
    const result = await msal.handleRedirectPromise();
    if (result?.account) msal.setActiveAccount(result.account);
    if (!msal.getActiveAccount() && msal.getAllAccounts().length) msal.setActiveAccount(msal.getAllAccounts()[0]);
  })();
  await ready;
}

// Outside accounts (board members, the accounting firm) sign in with email and password through the portal's own API.
// Their sign-in is kept on this device so the installed app stays signed in.
interface OutsideSession { access_token: string; refresh_token: string; expires_at: number }
const KEY = 'portal.outside';
function readOutside(): OutsideSession | null {
  try { const s = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return s?.access_token && s?.refresh_token ? s : null; } catch { return null; }
}
function writeOutside(s: OutsideSession | null) {
  try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* private browsing: stays signed in for this visit only */ }
  memory = s;
}
let memory: OutsideSession | null = readOutside();
export const isOutside = () => Boolean(memory);

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? 'The portal could not be reached. Check your connection and try again.');
  return out;
}
export async function outsideSignIn(email: string, password: string): Promise<void> { writeOutside(await post('outside/sign-in', { email, password })); }
export async function acceptInvite(token: string, display_name: string, password: string): Promise<string> { return (await post('outside/accept', { token, display_name, password })).email; }
export async function readInvite(token: string): Promise<{ email: string; display_name: string | null; returning: boolean }> {
  const res = await fetch(`/api/outside/invite?token=${encodeURIComponent(token)}`);
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? 'The invite could not be checked. Check your connection and try again.');
  return out;
}
let refreshing: Promise<void> | null = null;
async function outsideToken(): Promise<string> {
  if (!memory) throw new Error('Not signed in');
  if (memory.expires_at * 1000 - Date.now() < 60_000) {
    refreshing ??= post('outside/refresh', { refresh_token: memory.refresh_token }).then(writeOutside, () => writeOutside(null)).finally(() => { refreshing = null; });
    await refreshing;
    if (!memory) throw new Error('Not signed in');
  }
  return memory.access_token;
}

export async function isSignedIn(): Promise<boolean> { if (memory) return true; await init(); return Boolean(msal?.getActiveAccount()); }
export async function signIn(): Promise<void> { await init(); await msal!.loginRedirect({ scopes, prompt: 'select_account' }); }
export async function signOut(): Promise<void> { if (memory) { writeOutside(null); location.assign('/'); return; } await init(); await msal!.logoutRedirect(); }

/** The ID token proves who the person is. The API checks it on every request. */
export async function getToken(): Promise<string> {
  if (memory) return outsideToken();
  await init();
  const account = msal!.getActiveAccount();
  if (!account) throw new Error('Not signed in');
  try {
    // The cache can hand back an ID token that has already run out (it lasts an hour) while its access token is
    // still good. The API checks the ID token, so ask Microsoft for a fresh one when it is close to the end.
    let r = await msal!.acquireTokenSilent({ scopes, account });
    const exp = Number((r.idTokenClaims as { exp?: number } | undefined)?.exp ?? 0);
    if (exp * 1000 - Date.now() < 120_000) r = await msal!.acquireTokenSilent({ scopes, account, forceRefresh: true });
    return r.idToken;
  }
  catch (e) {
    if (e instanceof InteractionRequiredAuthError) { await msal!.acquireTokenRedirect({ scopes, account }); }
    throw e;
  }
}

/** The headers every API request carries: who is calling, and which kind of account. */
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await getToken();
  return memory ? { 'X-Portal-Token': `Bearer ${token}`, 'X-Portal-Account': 'outside' } : { 'X-Portal-Token': `Bearer ${token}` };
}
