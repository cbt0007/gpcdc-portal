import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as graph from '../src/lib/graph';
import { chunkProblem, cleanFileName, cleanPeriod, cleanTags, disposition, matchSlots, slotFileName } from '../src/lib/uploads';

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

test('upload sets: files find their slots by name', () => {
  const slots = [
    { id: 'sumG', label: 'Payroll Summary, General', match_words: ['summary', 'general'] },
    { id: 'sumO', label: 'Payroll Summary, OSR', match_words: ['summary', 'osr'] },
    { id: 'sumY', label: 'Payroll Summary, YTD', match_words: ['summary', 'ytd'] },
    { id: 'regG', label: 'Payroll Register, General', match_words: ['register', 'general'] },
    { id: 'regO', label: 'Payroll Register, OSR', match_words: ['register', 'osr'] },
    { id: 'cash', label: 'Cash Requirement, YTD', match_words: ['cash', 'requirement'] },
  ];
  const picked = ['Payroll_Summary_for_Period-General.pdf', 'Payroll Summary for Period (OSR).pdf', 'payroll-summary-YTD.PDF',
    'Payroll Register for Period General 12-19.pdf', 'PayrollRegister_OSR.pdf', 'Cash Requirement for Period YTD.pdf', 'scan0001.pdf'];
  assert.deepEqual(matchSlots(picked, slots), ['sumG', 'sumO', 'sumY', 'regG', null, 'cash', null],
    'a name with no spaces between words ("PayrollRegister") and an unrelated scan are left for the person to place');
  assert.deepEqual(matchSlots(['Summary General.pdf', 'Summary General (1).pdf'], slots), [null, null], 'two files for one slot: the person decides');
  assert.deepEqual(matchSlots(['Summary General OSR.pdf'], slots), [null], 'a name that fits two slots equally is not guessed');
  assert.deepEqual(matchSlots(['osr summary'], [{ id: 'a', label: 'a', match_words: ['summary'] }, { id: 'b', label: 'b', match_words: ['summary', 'osr'] }]), ['b'], 'the more specific slot wins');
  assert.deepEqual(matchSlots(['anything.pdf'], [{ id: 'a', label: 'a', match_words: [] }]), [null], 'a slot with no match words never grabs a file');

  assert.equal(slotFileName('{label} {period}', 'Payroll Summary, General', '2026-12-19', 'export (3).PDF'), 'Payroll Summary, General 2026-12-19.pdf');
  assert.equal(slotFileName('', 'CACFP monthly file', '2026-12', 'backup'), 'CACFP monthly file 2026-12');
  assert.equal(cleanPeriod(' 12/06/2026 – 12/19/2026 '), '12-06-2026 – 12-19-2026');
  assert.equal(cleanPeriod(null), '');
});
