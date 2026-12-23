import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as graph from '../src/lib/graph';
import { chunkProblem, cleanFileName, cleanTags, disposition } from '../src/lib/uploads';

const U = graph.CHUNK_UNIT, C = graph.CHUNK_SIZE;

test('chunk checks', () => {
  assert.equal(chunkProblem(0, C, 0, C * 3), null);
  assert.equal(chunkProblem(C * 2, 500, C * 2, C * 2 + 500), null, 'last piece can be any size');
  assert.equal(chunkProblem(0, 500, 0, 500), null, 'a small file is one piece');
  assert.match(chunkProblem(C, C, 0, C * 3)!, /out of order/);
  assert.match(chunkProblem(0, C + U, 0, C * 3)!, /too large/);
  assert.match(chunkProblem(0, U + 1, 0, C * 3)!, /wrong size/);
  assert.match(chunkProblem(0, U * 2, 0, U)!, /past the end/);
  assert.match(chunkProblem(0, 0, 0, 10)!, /empty/);
  assert.match(chunkProblem(NaN, 10, 0, 10)!, /not readable/);
});

test('names, tags and how files are served', () => {
  assert.equal(cleanFileName('C:\\Users\\x\\Payroll Summary.pdf'), 'Payroll Summary.pdf');
  assert.equal(cleanFileName('../../etc/passwd'), 'passwd');
  assert.equal(graph.safeName('Q4: Budget/Plan?.xlsx '), 'Q4- Budget-Plan-.xlsx');
  assert.equal(graph.safeName('...'), 'file');
  assert.deepEqual(cleanTags([' Payroll ', 'payroll', '', 'Dec  2026', 7]), ['Payroll', 'Dec 2026', '7']);
  assert.equal(disposition('application/pdf', 'a.pdf').header.startsWith('inline'), true);
  const html = disposition('text/html', 'page.html');
  assert.equal(html.type, 'application/octet-stream');
  assert.equal(html.header.startsWith('attachment'), true, 'a web page must download, never open inside the portal');
  assert.match(disposition(null, 'Résumé "final".pdf').header, /filename="R_sum_ _final_.pdf"; filename\*=UTF-8''R%C3%A9sum%C3%A9/);
});

/** A stand-in for Microsoft Graph and OneDrive that behaves like the real thing for uploads. */
function fakeOneDrive() {
  const calls: { method: string; url: string; headers: Record<string, string>; size: number }[] = [];
  const received: Uint8Array[] = [];
  const folders = new Map<string, string>();
  let total = 0;
  const reply = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input), method = init.method ?? 'GET', headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const body: Uint8Array | undefined = init.body instanceof Uint8Array ? init.body : undefined;
    calls.push({ method, url, headers, size: body?.byteLength ?? 0 });
    if (url.includes('/oauth2/v2.0/token')) return reply(200, { access_token: 'app-token', expires_in: 3600 });
    if (url.startsWith('https://upload.example/')) {
      assert.equal(headers.authorization, undefined, 'the sign-in token must never be sent to the upload address');
      if (method === 'DELETE') return reply(204, null);
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range'])!;
      assert.equal(Number(m[2]) - Number(m[1]) + 1, body!.byteLength, 'Content-Range matches the bytes sent');
      received.push(body!); total += body!.byteLength;
      return total === Number(m[3]) ? reply(201, { id: 'ITEM1', name: 'report.pdf', size: total }) : reply(202, { nextExpectedRanges: [`${total}-`] });
    }
    assert.equal(headers.authorization, 'Bearer app-token');
    if (method === 'POST' && url.endsWith('/children')) {
      const name = JSON.parse(init.body).name;
      if (folders.has(name)) return reply(409, { error: { code: 'nameAlreadyExists' } });
      folders.set(name, `F-${name}`); return reply(201, { id: `F-${name}` });
    }
    if (method === 'POST' && url.endsWith(':/createUploadSession')) return reply(200, { uploadUrl: 'https://upload.example/session1', expirationDateTime: '2030-01-01T00:00:00Z' });
    if (method === 'GET' && url.includes('/root:/')) { const name = decodeURIComponent(url.split('/').pop()!); return folders.has(name) ? reply(200, { id: folders.get(name) }) : reply(404, {}); }
    if (method === 'GET' && url.endsWith('/content')) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    if (method === 'GET' && url.includes('$select=quota')) return reply(200, { quota: { used: 250, total: 1000, remaining: 750 } });
    if (method === 'DELETE') return reply(204, null);
    return reply(500, { error: { code: 'unexpected', message: `${method} ${url}` } });
  }) as typeof fetch;
  return { calls, received, folders };
}

test('upload, download and quota against a stand-in for OneDrive', async () => {
  Object.assign(process.env, { ENTRA_TENANT_ID: 'tenant', ENTRA_CLIENT_ID: 'client', GRAPH_CLIENT_SECRET: 'secret', GRAPH_DRIVE_ID: 'DRIVE' });
  graph.resetTokenCache();
  const od = fakeOneDrive();

  const folder = await graph.ensureCategoryFolder('HR: Handbooks');
  assert.equal(folder, 'F-HR- Handbooks');
  assert.equal(await graph.ensureCategoryFolder('HR: Handbooks'), folder, 'asking twice finds the same folder');
  assert.deepEqual([...od.folders.keys()], ['Portal', 'HR- Handbooks']);

  const session = await graph.createUploadSession(folder, 'report.pdf');
  const file = new Uint8Array(C * 2 + 1234).map((_, i) => i % 251);
  let at = 0, stored: graph.StoredFile | undefined;
  while (!stored) {
    const piece = file.subarray(at, Math.min(at + C, file.byteLength));
    assert.equal(chunkProblem(at, piece.byteLength, at, file.byteLength), null);
    const r = await graph.putChunk(session.uploadUrl, piece, at, file.byteLength);
    stored = r.file; at = r.nextByte;
  }
  assert.deepEqual(stored, { id: 'ITEM1', name: 'report.pdf', size: file.byteLength });
  assert.equal(od.received.length, 3);
  assert.deepEqual(Buffer.concat(od.received), Buffer.from(file), 'every byte arrived, in order');

  assert.deepEqual([...await graph.download('ITEM1')], [1, 2, 3]);
  assert.deepEqual(await graph.quota(), { used: 250, total: 1000, remaining: 750 });
  assert.equal(od.calls.filter(c => c.url.includes('/oauth2/')).length, 1, 'the sign-in token is reused, not fetched per call');
});

test('invites and passwords', async () => {
  const { cleanEmail, hashInviteToken, newInviteToken, passwordProblem } = await import('../src/lib/invites');
  const a = newInviteToken(), b = newInviteToken();
  assert.notEqual(a.token, b.token);
  assert.equal(a.token.length, 43, '32 random bytes');
  assert.equal(hashInviteToken(a.token), a.hash);
  assert.notEqual(a.hash, a.token, 'only the fingerprint is stored');
  assert.equal(cleanEmail('  Board.Member@Example.COM '), 'board.member@example.com');
  assert.equal(cleanEmail('not an email'), null);
  assert.equal(cleanEmail('a@b'), null);
  assert.equal(passwordProblem('correct horse battery', 'x@example.com'), null);
  assert.match(passwordProblem('short', 'x@example.com')!, /12 characters/);
  assert.match(passwordProblem('aaaaaaaaaaaaaa', 'x@example.com')!, /repeats/);
  assert.match(passwordProblem('boardmember-2026!', 'boardmember@example.com')!, /email address/);
  assert.match(passwordProblem('Password12345', 'x@example.com')!, /easy to guess/);
});

test('notifications: what is pushed, and what happens when a device has gone away', async () => {
  const { deliver, payloadFor } = await import('../src/lib/notify');
  const long = 'x'.repeat(300);
  const p = JSON.parse(payloadFor({ title: long, body: long, link: 'https://evil.example/steal' }));
  assert.equal(p.title.length, 80); assert.equal(p.body.length, 140);
  assert.equal(p.link, '/', 'a push can only open a page inside the portal');
  assert.equal(JSON.parse(payloadFor({ title: 'Hi', link: '/?category=abc' })).link, '/?category=abc');

  const subs = ['ok', 'gone404', 'gone410', 'busy'].map(id => ({ id, user_id: 'u', endpoint: `https://push.example/${id}`, p256dh: 'k', auth: 'a' }));
  const seen: string[] = [];
  const r = await deliver(subs, { title: 'T' }, async (s, payload) => {
    seen.push(s.id); assert.equal(JSON.parse(payload).title, 'T');
    if (s.id === 'gone404') throw Object.assign(new Error('x'), { statusCode: 404 });
    if (s.id === 'gone410') throw Object.assign(new Error('x'), { statusCode: 410 });
    if (s.id === 'busy') throw Object.assign(new Error('x'), { statusCode: 503 });
  });
  assert.deepEqual(seen.sort(), ['busy', 'gone404', 'gone410', 'ok']);
  assert.deepEqual(r.sent, ['ok']);
  assert.deepEqual(r.gone.sort(), ['gone404', 'gone410'], 'devices that have gone away are forgotten');
  assert.deepEqual(r.failed, ['busy'], 'a busy push service is not treated as a dead device');
});

test('Google import: what gets copied, what does not, and how the Google key is kept', async () => {
  const g = await import('../src/lib/google');
  const f = (over: Partial<import('../src/lib/google').GFile>) => ({ id: 'x', name: 'a.pdf', mimeType: 'application/pdf', isFolder: false, size: 10, sha256: null,
    created: null, modified: null, owner: null, trashed: false, canDownload: true, ...over });
  const MAX = 100;
  assert.deepEqual(g.planFor(f({}), MAX), { action: 'copy', name: 'a.pdf', mime: 'application/pdf' });
  assert.deepEqual(g.planFor(f({ name: 'Minutes', mimeType: 'application/vnd.google-apps.document', size: null }), MAX),
    { action: 'convert', name: 'Minutes.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  assert.equal((g.planFor(f({ name: 'Budget.XLSX', mimeType: 'application/vnd.google-apps.spreadsheet', size: null }), MAX) as any).name, 'Budget.XLSX', 'no doubled extension');
  assert.equal(g.planFor(f({ mimeType: 'application/vnd.google-apps.form', size: null }), MAX).action, 'skip');
  assert.equal(g.planFor(f({ mimeType: 'application/vnd.google-apps.shortcut', size: null }), MAX).action, 'skip');
  assert.equal(g.planFor(f({ trashed: true }), MAX).action, 'skip');
  assert.equal(g.planFor(f({ size: 0 }), MAX).action, 'skip');
  assert.equal(g.planFor(f({ canDownload: false }), MAX).action, 'fail');
  assert.equal(g.planFor(f({ size: 101 }), MAX).action, 'fail');

  assert.equal(g.validId('1AbC_d-9'), true);
  for (const bad of ["x' or '1'='1", '', 'a/b', 'a b', null, 5, 'x'.repeat(121)]) assert.equal(g.validId(bad), false);

  process.env.IMPORT_TOKEN_KEY = Buffer.alloc(32, 9).toString('base64');
  const sealed = g.seal('refresh-token-value');
  assert.equal(sealed.includes('refresh-token-value'), false);
  assert.notEqual(g.seal('refresh-token-value'), sealed, 'never scrambles to the same text twice');
  assert.equal(g.unseal(sealed), 'refresh-token-value');
  const parts = sealed.split('.'); parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => g.unseal(parts.join('.')), 'a tampered key is refused');
  process.env.IMPORT_TOKEN_KEY = Buffer.alloc(32, 8).toString('base64');
  assert.throws(() => g.unseal(sealed), 'unreadable without the right setting');
  process.env.IMPORT_TOKEN_KEY = 'short';
  assert.throws(() => g.seal('x'), /32 random bytes/);

  assert.equal(new g.GoogleError(403, 'userRateLimitExceeded', '').temporary, true);
  assert.equal(new g.GoogleError(403, 'forbidden', '').temporary, false);
  assert.equal(new g.GoogleError(400, 'invalid_grant', '').signedOut, true);
  assert.match(g.refusal(new g.GoogleError(403, 'exportSizeLimitExceeded', '')), /Too large for Google to convert/);
});
