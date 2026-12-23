// The portal's connection to a person's Google Drive, used only to bring old files over.
// Read-only: the one permission asked for is drive.readonly, so the portal cannot change,
// move or delete anything in Google.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const DRIVE = 'https://www.googleapis.com/drive/v3';
export const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const FIELDS = 'id,name,mimeType,size,createdTime,modifiedTime,sha256Checksum,trashed,owners(emailAddress),capabilities(canDownload)';

export class GoogleError extends Error {
  constructor(public status: number, public reason: string, message: string) { super(message); }
  /** Google is busy or rate-limiting. The same request will work later. */
  get temporary(): boolean { return this.status === 429 || this.status >= 500 || /rateLimitExceeded/i.test(this.reason); }
  /** The person's permission has ended (it was removed, or the seven-day test window ran out). */
  get signedOut(): boolean { return this.status === 401 || this.reason === 'invalid_grant'; }
}

const setting = (name: string) => { const v = process.env[name]; if (!v) throw new Error(`${name} must be set in the API settings.`); return v; };
/** The import only shows up once all four settings are in place. */
export const ready = () => ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'IMPORT_TOKEN_KEY'].every(n => !!process.env[n]);

// --- Keeping the Google key scrambled while it sits in the database ---

function key(): Buffer {
  const k = Buffer.from(setting('IMPORT_TOKEN_KEY'), 'base64');
  if (k.length !== 32) throw new Error('IMPORT_TOKEN_KEY must be 32 random bytes in base64.');
  return k;
}
export function seal(plain: string): string {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}
export function unseal(sealed: string): string {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('Stored Google key is not readable.');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}

// --- Signing in to Google ---

export function newState(): { state: string; hash: string } {
  const state = randomBytes(32).toString('base64url');
  return { state, hash: hashState(state) };
}
export const hashState = (state: string) => createHash('sha256').update(state).digest('hex');

export function consentUrl(state: string): string {
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: setting('GOOGLE_CLIENT_ID'), redirect_uri: setting('GOOGLE_REDIRECT_URI'), response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'false', state,
  });
}

async function tokenCall(params: Record<string, string>): Promise<any> {
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: setting('GOOGLE_CLIENT_ID'), client_secret: setting('GOOGLE_CLIENT_SECRET'), ...params }) });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new GoogleError(res.status, String(body.error ?? 'token'), 'Google did not accept the sign-in.');
  return body;
}

/** Finishes a sign-in. Returns the long-lived key (to store, sealed) and the account's address. */
export async function finishSignIn(code: string): Promise<{ refreshToken: string; email: string }> {
  const t = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: setting('GOOGLE_REDIRECT_URI') });
  if (!String(t.scope ?? '').split(' ').includes(SCOPE)) throw new GoogleError(403, 'scope', 'Permission to read Google Drive was not given.');
  if (!t.refresh_token) throw new GoogleError(400, 'no_refresh', 'Google did not give lasting permission.');
  const about = await api(t.access_token, `${DRIVE}/about?fields=user(emailAddress)`);
  const email = String(((await about.json()) as any)?.user?.emailAddress ?? '').toLowerCase();
  if (!email) throw new GoogleError(502, 'about', 'Google did not say which account this is.');
  return { refreshToken: t.refresh_token, email };
}

const live = new Map<string, { token: string; until: number }>();
/** A short-lived key for one account, reused until it is about to run out. */
export async function accessToken(accountId: string, sealedRefresh: string): Promise<string> {
  const have = live.get(accountId);
  if (have && have.until > Date.now() + 60_000) return have.token;
  const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: unseal(sealedRefresh) });
  live.set(accountId, { token: t.access_token, until: Date.now() + Number(t.expires_in ?? 3600) * 1000 });
  return t.access_token;
}
export function forget(accountId: string): void { live.delete(accountId); }

/** Tells Google to cancel the portal's permission for this account. */
export async function revoke(sealedRefresh: string): Promise<void> {
  await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: unseal(sealedRefresh) }) }).catch(() => undefined);
}

async function api(token: string, url: string, headers: Record<string, string> = {}): Promise<Response> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, ...headers } });
  if (!res.ok) {
    const body: any = await res.json().catch(() => ({}));
    throw new GoogleError(res.status, String(body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? 'google'), String(body?.error?.message ?? 'Google Drive request failed.'));
  }
  return res;
}

// --- Reading Drive ---

export interface GFile {
  id: string; name: string; mimeType: string; isFolder: boolean; size: number | null; sha256: string | null;
  created: string | null; modified: string | null; owner: string | null; trashed: boolean; canDownload: boolean;
}
const shape = (f: any): GFile => ({
  id: String(f.id), name: String(f.name ?? 'Untitled'), mimeType: String(f.mimeType ?? ''), isFolder: f.mimeType === FOLDER,
  size: f.size == null ? null : Number(f.size), sha256: typeof f.sha256Checksum === 'string' ? f.sha256Checksum.toLowerCase() : null,
  created: f.createdTime ?? null, modified: f.modifiedTime ?? null, owner: f.owners?.[0]?.emailAddress ?? null,
  trashed: !!f.trashed, canDownload: f.capabilities?.canDownload !== false,
});

/** Google's ids are letters, digits, dash and underscore. Anything else never reaches a request. */
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(id);

export async function getFile(token: string, id: string): Promise<GFile> {
  return shape(await (await api(token, `${DRIVE}/files/${id}?supportsAllDrives=true&fields=${encodeURIComponent(FIELDS)}`)).json());
}

/** One page of what is inside a folder. "root" is My Drive; "shared" is Shared with me. */
export async function listFolder(token: string, folderId: string, pageToken?: string | null, pageSize = 200): Promise<{ files: GFile[]; next: string | null }> {
  const q = folderId === 'shared' ? 'sharedWithMe = true and trashed = false' : `'${folderId}' in parents and trashed = false`;
  const s = new URLSearchParams({ q, pageSize: String(pageSize), orderBy: 'folder,name', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    fields: `nextPageToken,files(${FIELDS})` });
  if (pageToken) s.set('pageToken', pageToken);
  const body: any = await (await api(token, `${DRIVE}/files?${s}`)).json();
  return { files: (body.files ?? []).map(shape), next: body.nextPageToken ?? null };
}

/** Bytes start..end (inclusive) of a stored file. */
export async function downloadRange(token: string, id: string, start: number, end: number): Promise<Uint8Array> {
  const res = await api(token, `${DRIVE}/files/${id}?alt=media&supportsAllDrives=true`, { Range: `bytes=${start}-${end}` });
  const bytes = new Uint8Array(await res.arrayBuffer());
  // A server that ignores Range sends the whole file from the top. Take the part asked for.
  return res.status === 206 ? bytes : bytes.subarray(start, end + 1);
}

/** A Google Doc, Sheet or Slides file has no file behind it until Google converts it. */
export async function exportFile(token: string, id: string, mime: string): Promise<Uint8Array> {
  return new Uint8Array(await (await api(token, `${DRIVE}/files/${id}/export?mimeType=${encodeURIComponent(mime)}`)).arrayBuffer());
}

// --- Deciding what to do with one file ---

const CONVERT: Record<string, { mime: string; ext: string }> = {
  'application/vnd.google-apps.document': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: '.docx' },
  'application/vnd.google-apps.spreadsheet': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: '.xlsx' },
  'application/vnd.google-apps.presentation': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: '.pptx' },
  'application/vnd.google-apps.drawing': { mime: 'application/pdf', ext: '.pdf' },
};

export type Plan =
  | { action: 'copy'; name: string; mime: string }
  | { action: 'convert'; name: string; mime: string }
  | { action: 'skip'; note: string }
  | { action: 'fail'; note: string };

/** What the portal does with a file, and the plain-language reason when it does not copy it. */
export function planFor(f: GFile, maxBytes: number): Plan {
  if (f.trashed) return { action: 'skip', note: 'In the Google Drive trash.' };
  if (f.mimeType === SHORTCUT) return { action: 'skip', note: 'A shortcut to a file kept somewhere else. Import the original.' };
  if (f.mimeType.startsWith('application/vnd.google-apps.')) {
    const to = CONVERT[f.mimeType];
    if (!to) return { action: 'skip', note: 'A Google form, site or map. These only exist inside Google and cannot be copied out.' };
    if (!f.canDownload) return { action: 'fail', note: 'Its owner has turned off downloading.' };
    return { action: 'convert', mime: to.mime, name: f.name.toLowerCase().endsWith(to.ext) ? f.name : `${f.name}${to.ext}` };
  }
  if (!f.canDownload) return { action: 'fail', note: 'Its owner has turned off downloading.' };
  if (!f.size) return { action: 'skip', note: 'An empty file.' };
  if (f.size > maxBytes) return { action: 'fail', note: `Larger than the portal's limit of ${Math.round(maxBytes / 1048576)} MB.` };
  return { action: 'copy', name: f.name, mime: f.mimeType || 'application/octet-stream' };
}

/** Why Google refused one file, in plain words. */
export function refusal(e: GoogleError): string {
  if (e.status === 404) return 'No longer in Google Drive, or this account cannot open it.';
  if (/exportSizeLimitExceeded/i.test(e.reason)) return 'Too large for Google to convert. Download it from Google as a file, then upload it.';
  if (/cannotDownloadAbusiveFile/i.test(e.reason)) return 'Google has flagged this file as unsafe and will not release it.';
  if (e.status === 403) return 'Google would not release this file to this account.';
  return 'Google could not provide this file.';
}

/** For tests. */
export function resetTokens(): void { live.clear(); }
