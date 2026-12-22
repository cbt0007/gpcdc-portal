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

export async function isSignedIn(): Promise<boolean> { await init(); return Boolean(msal?.getActiveAccount()); }
export async function signIn(): Promise<void> { await init(); await msal!.loginRedirect({ scopes, prompt: 'select_account' }); }
export async function signOut(): Promise<void> { await init(); await msal!.logoutRedirect(); }

/** The ID token proves who the person is. The API checks it on every request. */
export async function getToken(): Promise<string> {
  await init();
  const account = msal!.getActiveAccount();
  if (!account) throw new Error('Not signed in');
  try { return (await msal!.acquireTokenSilent({ scopes, account })).idToken; }
  catch (e) {
    if (e instanceof InteractionRequiredAuthError) { await msal!.acquireTokenRedirect({ scopes, account }); }
    throw e;
  }
}
