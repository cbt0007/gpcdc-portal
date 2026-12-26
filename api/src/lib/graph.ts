// The portal's connection to its OneDrive, through Microsoft Graph.
// The app signs in as itself (no user) with a permission that covers one drive only:
// Sites.Selected, granted "write" on the portal account's OneDrive. It cannot see anyone else's files.

const GRAPH = 'https://graph.microsoft.com/v1.0';

/** OneDrive takes upload pieces in multiples of 320 KiB. Ten of them is about 3.1 MB per request. */
export const CHUNK_UNIT = 320 * 1024;
export const CHUNK_SIZE = 10 * CHUNK_UNIT;

export class GraphError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

function setting(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} must be set in the API settings.`);
  return v;
}
const drive = () => `${GRAPH}/drives/${setting('GRAPH_DRIVE_ID')}`;
const rootName = () => process.env.GRAPH_ROOT_FOLDER || 'Portal';

let cached: { token: string; until: number } | undefined;

async function token(): Promise<string> {
  if (cached && cached.until > Date.now() + 60_000) return cached.token;
  const res = await fetch(`https://login.microsoftonline.com/${setting('ENTRA_TENANT_ID')}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: setting('ENTRA_CLIENT_ID'),
      client_secret: setting('GRAPH_CLIENT_SECRET'), scope: 'https://graph.microsoft.com/.default',
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new GraphError(res.status, body.error ?? 'token', 'The portal could not sign in to its storage.');
  cached = { token: body.access_token, until: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
  return cached.token;
}

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await token()}`, ...(init.headers ?? {}) } });
  if (!res.ok && res.status !== 404 && res.status !== 409) {
    const body: any = await res.json().catch(() => ({}));
    throw new GraphError(res.status, body?.error?.code ?? 'graph', body?.error?.message ?? 'Storage request failed.');
  }
  return res;
}
const json = { 'Content-Type': 'application/json' };

/** OneDrive does not allow these in names: " * : < > ? / \ |, a trailing dot or space, or a leading space. */
export function safeName(name: string): string {
  const cleaned = name.replace(/["*:<>?/\\|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return (cleaned || 'file').slice(0, 200);
}

async function childFolder(parentPath: string, parentRef: string, name: string): Promise<string> {
  const made = await call(`${parentRef}/children`, { method: 'POST', headers: json,
    body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }) });
  if (made.ok) return ((await made.json()) as any).id;
  // 409: it is already there. Look it up.
  const found = await call(`${drive()}/root:/${parentPath ? `${encodePath(parentPath)}/` : ''}${encodeURIComponent(name)}`);
  if (!found.ok) throw new GraphError(found.status, 'folder', `The storage folder "${name}" could not be created.`);
  return ((await found.json()) as any).id;
}
const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

/** The OneDrive folder for a category, created on first use. Returns its id. */
export async function ensureCategoryFolder(categoryName: string): Promise<string> {
  const root = safeName(rootName());
  await childFolder('', `${drive()}/root`, root);
  return childFolder(root, `${drive()}/root:/${encodeURIComponent(root)}:`, safeName(categoryName));
}

/** Opens an upload session for one file. The returned address accepts the file's bytes and nothing else. */
export async function createUploadSession(folderId: string, fileName: string): Promise<{ uploadUrl: string; expiresAt: string }> {
  const res = await call(`${drive()}/items/${folderId}:/${encodeURIComponent(safeName(fileName))}:/createUploadSession`, {
    method: 'POST', headers: json, body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }),
  });
  if (!res.ok) throw new GraphError(res.status, 'session', 'The upload could not be started.');
  const body: any = await res.json();
  return { uploadUrl: body.uploadUrl, expiresAt: body.expirationDateTime };
}

export interface StoredFile { id: string; name: string; size: number }

/** Sends one piece of a file. Returns the stored file once the last piece has arrived, otherwise where to continue from. */
export async function putChunk(uploadUrl: string, bytes: Uint8Array, start: number, total: number): Promise<{ file?: StoredFile; nextByte: number }> {
  const end = start + bytes.byteLength - 1;
  // No sign-in header here: the session address is its own permission, and sending a token to it is refused.
  const res = await fetch(uploadUrl, { method: 'PUT', body: bytes as unknown as BodyInit,
    headers: { 'Content-Length': String(bytes.byteLength), 'Content-Range': `bytes ${start}-${end}/${total}` } });
  const body: any = await res.json().catch(() => ({}));
  if (res.status === 200 || res.status === 201) return { file: { id: body.id, name: body.name, size: Number(body.size ?? total) }, nextByte: total };
  if (res.status === 202) {
    const next = String(body.nextExpectedRanges?.[0] ?? `${end + 1}-`).split('-')[0];
    return { nextByte: Number(next) };
  }
  throw new GraphError(res.status, body?.error?.code ?? 'upload', body?.error?.message ?? 'A piece of the file did not arrive.');
}

export async function cancelUpload(uploadUrl: string): Promise<void> {
  await fetch(uploadUrl, { method: 'DELETE' }).catch(() => undefined);
}

/** Reads a stored file's content. */
export async function download(itemId: string): Promise<Uint8Array> {
  const res = await call(`${drive()}/items/${itemId}/content`);
  if (!res.ok) throw new GraphError(res.status, 'missing', 'The file is no longer in storage.');
  return new Uint8Array(await res.arrayBuffer());
}

export async function deleteItem(itemId: string): Promise<void> {
  await call(`${drive()}/items/${itemId}`, { method: 'DELETE' });
}

/** How full the storage account is. */
export async function quota(): Promise<{ used: number; total: number; remaining: number }> {
  const res = await call(`${drive()}?$select=quota`);
  if (!res.ok) throw new GraphError(res.status, 'quota', 'Storage use could not be read.');
  const q: any = ((await res.json()) as any).quota ?? {};
  return { used: Number(q.used ?? 0), total: Number(q.total ?? 0), remaining: Number(q.remaining ?? 0) };
}

/** For tests. */
export function resetTokenCache(): void { cached = undefined; }

export interface DirectoryAccount { oid: string; email: string; name: string; enabled: boolean }

/**
 * Every member account in the organization's Microsoft directory, so an Admin can connect a BambooHR
 * person to the right one. Needs the app permission User.Read.All; without it this throws a 403 GraphError.
 */
export async function directoryAccounts(): Promise<DirectoryAccount[]> {
  const out: DirectoryAccount[] = [];
  let url: string | undefined = `${GRAPH}/users?$select=id,displayName,mail,userPrincipalName,accountEnabled,userType&$top=999`;
  for (let page = 0; url && page < 20; page++) {
    const body: any = await (await call(url)).json();
    for (const u of body.value ?? []) {
      if (String(u.userType ?? 'Member') !== 'Member') continue;
      const email = String(u.mail ?? u.userPrincipalName ?? '').toLowerCase();
      if (u.id && email) out.push({ oid: String(u.id), email, name: String(u.displayName ?? email), enabled: u.accountEnabled !== false });
    }
    url = body['@odata.nextLink'];
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
