import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as graph from '../src/lib/graph';
import { chunkProblem, cleanFileName, cleanTags, disposition } from '../src/lib/uploads';
import { jobRow } from '../src/lib/bamboo';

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

test('request forms: checking, totals, duplicates and routing', async () => {
  const { checkForm, checkRecord, nextStep } = await import('../src/lib/forms');
  const P = '11111111-1111-4111-8111-111111111111', V = '22222222-2222-4222-8222-222222222222', DOC = '33333333-3333-4333-8333-333333333333';
  const lists = new Map([['programs', new Map([[P, 'Nutrition']])], ['vendors', new Map([[V, 'Lowes']])]]);
  const form: any = { fields: [{ key: 'program', label: 'Program', kind: 'list', list: 'programs', required: true, copies_to_lines: true }, { key: 'basis', label: 'Basis', kind: 'choice', choices: ['A', 'Other'] },
      { key: 'why', label: 'Explain', kind: 'text', required_when: { field: 'basis', equals: 'Other' } }],
    lines: { label: 'Line', min: 1, fields: [{ key: 'date', label: 'Date', kind: 'date', required: true }, { key: 'vendor', label: 'Vendor', kind: 'list', list: 'vendors', required: true },
      { key: 'program', label: 'Program', kind: 'list', list: 'programs' }, { key: 'amount', label: 'Amount', kind: 'money', required: true }, { key: 'receipt', label: 'Receipt', kind: 'file', required: true }] },
    total: { sum: 'lines.amount' }, dedupe: ['lines.vendor', 'lines.date', 'lines.amount'] };
  const line = (o = {}) => ({ date: '2026-12-01', vendor: V, amount: '$1,045.10', receipt: DOC, ...o });

  const good = checkForm(form, { fields: { program: P, extra: 'ignored' }, lines: [line(), line({ amount: 0.1, receipt: DOC.replace('3', '4') })] }, lists, 'u1');
  assert.deepEqual(good.problems, []);
  assert.equal(good.total, 1045.2, 'money adds up in cents, not floating point');
  assert.deepEqual(good.data.lines[0].program, { id: P, label: 'Nutrition' }, 'header value copied to the line, stored with its label');
  assert.equal('extra' in good.data.fields, false, 'fields the form does not define are dropped');
  assert.deepEqual(good.dedupeKeys, [`${V}|2026-12-01|1045.1`, `${V}|2026-12-01|0.1`]);
  assert.equal(good.files.length, 2);

  const msgs = (d: unknown) => checkForm(form, d, lists, 'u1').problems.map(p => p.message);
  assert.deepEqual(msgs(null), ['Program is needed.', 'Add at least one line.']);
  assert.ok(msgs({ fields: { program: P, basis: 'Other' }, lines: [line()] }).includes('Explain is needed.'));
  assert.ok(msgs({ fields: { program: P, basis: 'Nope' }, lines: [line()] }).includes('Pick one of the choices for Basis.'));
  assert.ok(msgs({ fields: { program: P }, lines: [line({ date: '2026-02-30' })] }).includes('Line 1: Date is not a real date.'));
  assert.ok(msgs({ fields: { program: P }, lines: [line({ amount: 1.005 })] }).includes('Line 1: Amount can have at most two decimal places.'));
  assert.ok(msgs({ fields: { program: P }, lines: [line({ vendor: P })] }).includes('Line 1: Pick Vendor from the list.'), 'an id from a different list is refused');
  assert.ok(msgs({ fields: { program: P }, lines: [line({ receipt: '../../etc' })] }).some(m => /did not attach/.test(m)));
  assert.ok(msgs({ fields: { program: P }, lines: [line(), line()] }).includes('The same file is attached twice.'));
  assert.ok(msgs({ fields: { program: P }, lines: Array.from({ length: 61 }, () => line()) }).some(m => /more than 60/.test(m)));

  const time: any = { fields: [{ key: 'time_in', label: 'In', kind: 'datetime', required: true }, { key: 'time_out', label: 'Out', kind: 'datetime', required: true }, { key: 'hours', label: 'Hours', kind: 'calculated', formula: 'hours_between(time_in,time_out)' }],
    rules: [{ check: 'time_out > time_in', message: 'Out after in.' }, { check: 'hours <= 16', message: 'Too long.' }], dedupe: ['submitter', 'time_in'] };
  const t = checkForm(time, { fields: { time_in: '2026-12-03T08:00', time_out: '2026-12-03T16:30', hours: 99 } }, new Map(), 'u1');
  assert.equal(t.data.fields.hours, 8.5, 'hours are worked out by the portal, never taken from the browser');
  assert.deepEqual(t.dedupeKeys, ['u1|2026-12-03t08:00']);
  assert.deepEqual(checkForm(time, { fields: { time_in: '2026-12-03T17:00', time_out: '2026-12-03T08:00' } }, new Map(), 'u1').problems.map(p => p.message), ['Out after in.']);
  assert.deepEqual(checkForm(time, { fields: { time_in: '2026-12-03T08:00', time_out: '2026-12-04T08:00' } }, new Map(), 'u1').problems.map(p => p.message), ['Too long.']);

  const step = (position: number, condition: any = null): any => ({ position, name: `S${position}`, kind: 'approve', approver: 'manager', condition, on_reject: 'to_submitter', record_fields: null });
  const steps = [step(1), step(2, { field: 'total', op: '>', value: 500 }), step(3)];
  assert.equal(nextStep(steps, 0, { total: 10 })!.position, 1);
  assert.equal(nextStep(steps, 1, { total: 10 })!.position, 3, 'a step whose condition is not met is skipped');
  assert.equal(nextStep(steps, 1, { total: 900 })!.position, 2);
  assert.equal(nextStep(steps, 3, { total: 900 }), null);

  const rf: any = [{ key: 'reference', label: 'Reference', required: true }, { key: 'paid_on', label: 'Date paid', kind: 'date', required: true }];
  assert.deepEqual(checkRecord(rf, { reference: ' ', paid_on: 'soon' }).problems, ['Reference is needed.', 'Date paid is not a real date.']);
  assert.deepEqual(checkRecord(rf, { reference: 'Check 2051', paid_on: '2026-12-05' }), { problems: [], data: { reference: 'Check 2051', paid_on: '2026-12-05' } });
});

test('step builder: what an Admin may save', async () => {
  const { cleanSteps } = await import('../src/lib/forms');
  const U = '11111111-1111-4111-8111-111111111111';
  const ok = cleanSteps([
    { name: '  Manager   approval ', kind: 'approve', approver: 'manager', on_reject: 'back_one_step' },
    { name: 'Director approval', kind: 'approve', approver: 'role', approver_role: 'director', condition: { op: '>', value: '500' }, on_reject: 'back_one_step', record_fields: [{ label: 'ignored' }] },
    { name: 'Paid', kind: 'record', approver: 'user', approver_user: U, record_fields: [{ label: 'Check number' }, { label: 'Date paid', kind: 'date' }, { label: 'Check number' }], action_key: 'drop_tables' },
  ], true).steps!;
  assert.deepEqual(ok.map(s => s.name), ['Manager approval', 'Director approval', 'Paid']);
  assert.equal(ok[0].on_reject, 'to_submitter', 'the first step has nowhere to go back to');
  assert.deepEqual(ok[1].condition, { field: 'total', op: '>', value: 500 });
  assert.equal(ok[1].on_reject, 'back_one_step'); assert.equal(ok[1].record_fields, null, 'an approval step asks for nothing extra');
  assert.deepEqual(ok[2].record_fields, [{ key: 'check_number', label: 'Check number', required: true }, { key: 'date_paid', label: 'Date paid', kind: 'date', required: true }, { key: 'check_number_2', label: 'Check number', required: true }]);
  assert.equal(ok[2].action_key, null, 'only known automatic actions are kept'); assert.equal(ok[2].approver_user, U);
  const bad = (steps: unknown, total = true) => cleanSteps(steps, total).problem ?? '';
  assert.match(bad([]), /at least one step/);
  assert.match(bad(Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, kind: 'approve', approver: 'manager' }))), /more than 12/);
  assert.match(bad([{ name: '', kind: 'approve', approver: 'manager' }]), /needs a name/);
  assert.match(bad([{ name: 'A', kind: 'approve', approver: 'manager' }, { name: 'a', kind: 'approve', approver: 'manager' }]), /both called/);
  assert.match(bad([{ name: 'A', kind: 'approve', approver: 'role', approver_role: 'viewer' }]), /choose a role/);
  assert.match(bad([{ name: 'A', kind: 'approve', approver: 'user', approver_user: 'someone' }]), /choose a person/);
  assert.match(bad([{ name: 'A', kind: 'approve', approver: 'manager', condition: { op: '>', value: 5 } }], false), /no total/);
  assert.match(bad([{ name: 'A', kind: 'approve', approver: 'manager', condition: { op: 'or 1=1', value: 5 } }]), /not complete/);
  assert.match(bad([{ name: 'A', kind: 'approve', approver: 'manager', condition: { op: '>', value: 5 } }]), /has to apply to every request/);
});

test('questions builder: what an Admin may save', async () => {
  const { cleanFields, lockedKeys } = await import('../src/lib/forms');
  const form: any = { fields: [{ key: 'time_in', label: 'Time in', kind: 'datetime', required: true }, { key: 'time_out', label: 'Time out', kind: 'datetime', required: true },
      { key: 'hours', label: 'Hours', kind: 'calculated', formula: 'hours_between(time_in,time_out)' }, { key: 'basis', label: 'Basis', kind: 'choice', choices: ['A', 'Other'] },
      { key: 'why', label: 'Explain', kind: 'text', required_when: { field: 'basis', equals: 'Other' } }, { key: 'notes', label: 'Notes', kind: 'long_text' },
      { key: 'location', label: 'Location', kind: 'list', list: 'programs', default_from_profile: 'location' }],
    lines: { label: 'Line', fields: [{ key: 'amount', label: 'Amount', kind: 'money' }, { key: 'vendor', label: 'Vendor', kind: 'list', list: 'vendors' }, { key: 'memo', label: 'Memo', kind: 'text' }] },
    rules: [{ check: 'time_out > time_in', message: 'x' }, { check: 'hours <= 16', message: 'y' }], total: { sum: 'lines.amount' }, dedupe: ['submitter', 'time_in', 'lines.vendor'] };
  const L = lockedKeys(form);
  assert.deepEqual([...L.fields].sort(), ['basis', 'hours', 'time_in', 'time_out']); assert.deepEqual([...L.lines].sort(), ['amount', 'vendor']);
  const lists = ['programs', 'vendors'];
  const send = (f: unknown) => cleanFields(f, form.fields, L.fields, lists, 'The form');
  const all = form.fields.map((f: any) => ({ ...f }));

  const r = send([...all.slice(0, 5), { key: 'location', label: 'Work site', kind: 'list', list: 'vendors', required: true }, { label: 'Mileage driven?', kind: 'number' },
    { label: 'Trip type', kind: 'choice', choices: [' Local ', 'Local', '', 'Out of town'] }, { key: 'time_in', label: 'dup' }].slice(0, 8)).fields!;
  assert.deepEqual(r.map(f => f.key), ['time_in', 'time_out', 'hours', 'basis', 'why', 'location', 'mileage_driven', 'trip_type'], 'old questions keep their keys, new ones get one from their wording; Notes was removed');
  assert.deepEqual(r[5], { key: 'location', label: 'Work site', kind: 'list', list: 'vendors', default_from_profile: 'location', required: true }, 'special behaviour survives an edit');
  assert.deepEqual(r[7].choices, ['Local', 'Out of town']);
  const sneaky = send([{ key: 'time_in', label: 'Clock in', kind: 'text', required: false }, ...all.slice(1)]).fields!;
  assert.deepEqual([sneaky[0].kind, sneaky[0].label, sneaky[0].required], ['datetime', 'Clock in', false], 'a question a rule depends on can be reworded or made optional, not retyped');
  assert.equal(send([{ ...all[2], label: 'Total hours', kind: 'text', formula: 'evil()' }, ...all.filter((_: any, i: number) => i !== 2)]).fields![0].formula, 'hours_between(time_in,time_out)');

  assert.match(send(all.filter((f: any) => f.key !== 'time_in')).problem!, /"Time in" cannot be removed/);
  assert.match(send(all.filter((f: any) => f.key !== 'basis')).problem!, /"Basis" cannot be removed/);
  assert.match(send([]).problem!, /at least one question/);
  assert.match(send([...all, { label: '', kind: 'text' }]).problem!, /needs its wording/);
  assert.match(send([...all, { label: 'X', kind: 'script' }]).problem!, /what kind of answer/);
  assert.match(send([...all, { label: 'X', kind: 'choice', choices: ['only one'] }]).problem!, /at least two choices/);
  assert.match(send([...all, { label: 'X', kind: 'list', list: 'users' }]).problem!, /which list/);
  assert.match(send([...all, all[5]]).problem!, /listed twice/);
  assert.match(cleanFields(form.lines.fields.slice(1), form.lines.fields, L.lines, lists, 'Each line').problem!, /"Amount" cannot be removed/);
  const k = send([...all, { label: '2026 budget code', kind: 'text' }, { label: 'Notes', kind: 'text' }]).fields!;
  assert.deepEqual(k.slice(-2).map(f => f.key), ['q_2026_budget_code', 'notes_2'], 'keys always start with a letter and never collide');
});

test('saved views hold settings only', async () => {
  const { cleanView } = await import('../src/functions/documents');
  const C = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(cleanView({ name: '  December   payroll ', definition: { category: C, q: ' payroll ', sort: 'name', dir: 'asc', documents: ['x'], owner_id: 'someone' } }),
    { name: 'December payroll', definition: { category: C, q: 'payroll', sort: 'name', dir: 'asc' } });
  assert.deepEqual(cleanView({ name: 'x', definition: { category: "' or 1=1", sort: 'drop table', dir: 'sideways' } }), { name: 'x', definition: { category: '', q: '', sort: 'created_at', dir: 'desc' } });
  assert.equal(cleanView({ name: '   ' }), 'Give the view a name.');
  assert.equal((cleanView({ name: 'n'.repeat(200) }) as any).name.length, 60);
});

test('organization settings: names, readable colors, sensible thresholds', async () => {
  const { cleanSettings, contrastOnWhite } = await import('../src/lib/branding');
  assert.equal(contrastOnWhite('#000000'), 21); assert.equal(contrastOnWhite('#FFFFFF'), 1); assert.ok(contrastOnWhite('#420C41') > 14);
  assert.deepEqual(cleanSettings({ org_name: '  Greater Peace  MBC ', short_name: 'GPMBC', tagline: '', color_primary: '#1b3a6b', color_text: '#111111', storage_warn_percent: 85, pending_reminder_days: 3, id: false, timezone: 'x' }).change,
    { org_name: 'Greater Peace MBC', short_name: 'GPMBC', tagline: null, color_primary: '#1B3A6B', color_text: '#111111', storage_warn_percent: 85, pending_reminder_days: 3 });
  const bad = (x: unknown) => cleanSettings(x).problem ?? '';
  assert.match(bad({ color_primary: '#FFD400' }), /too light: white text/);
  assert.match(bad({ color_text: '#888888' }), /too light to read/);
  assert.match(bad({ color_primary: 'red; background:url(x)' }), /six-digit color code/);
  assert.match(bad({ short_name: ' ' }), /cannot be blank/); assert.match(bad({ org_name: '' }), /needs a name/);
  assert.match(bad({ storage_warn_percent: 10 }), /from 50 to 99/); assert.match(bad({ pending_reminder_days: 2.5 }), /whole number/);
  assert.match(bad({ timezone: 'x' }), /Nothing to change/);
});

test('BambooHR: clock entries, the sync plan, and what is sent', async () => {
  const b = await import('../src/lib/bamboo');
  assert.deepEqual(b.clockEntries('17', '2026-12-03T08:00', '2026-12-03T16:30', ' Portal TSA-1007:  Failed to Clock In/Out '), [{ employeeId: 17, date: '2026-12-03', start: '08:00', end: '16:30', note: 'Portal TSA-1007: Failed to Clock In/Out' }]);
  assert.deepEqual(b.clockEntries('17', '2026-12-31T22:00', '2027-01-01T06:00', 'n').map(e => `${e.date} ${e.start}-${e.end}`), ['2026-12-31 22:00-23:59', '2027-01-01 00:00-06:00'], 'a shift past midnight becomes two entries, across a year end too');
  assert.equal(b.clockEntries('17', '2026-12-03T22:00', '2026-12-04T00:00', 'n').length, 1);
  assert.throws(() => b.clockEntries('17', '2026-12-03T09:00', '2026-12-03T08:00', 'n'), /after time in/);
  assert.throws(() => b.clockEntries('17', '2026-12-03T09:00', '2026-12-06T08:00', 'n'), /more than two days/);
  assert.throws(() => b.clockEntries('abc', '2026-12-03T08:00', '2026-12-03T09:00', 'n'), /could not be read/);
  assert.match(b.reason(new b.BambooError(409, 'x')), /overlaps/); assert.match(b.reason(new b.BambooError(401, 'x')), /key/); assert.match(b.reason(new b.BambooError(503, 'x')), /error 503/);

  // BambooHR holds personal emails, so nothing is matched by email: only people an Admin has connected (bamboo_id) are synced.
  const P = (id: string, email: string, more = {}) => ({ id, email, active: true, bamboo_id: null, title: null, department: null, location: null, manager_id: null, ...more });
  const E = (id: string, more = {}) => ({ id, email: `home${id}@gmail.example`, name: `Person ${id}`, title: 'Teacher', department: 'Center', location: 'Opelika', supervisorId: null, active: true, ...more });
  const plan = b.planSync(
    [P('a', 'ann@x.org', { bamboo_id: '1' }), P('s', 'sam@x.org', { bamboo_id: '2', manager_id: 'old', title: 'Teacher', department: 'Center', location: 'Opelika' }), P('n', 'new@x.org', { bamboo_id: '3', manager_id: 'a' }),
     P('g', 'gone@x.org', { bamboo_id: '4' }), P('x', 'home5@gmail.example'), P('off', 'off@x.org', { active: false }), P('m', 'missing@x.org', { bamboo_id: '99' })],
    [E('1', { title: 'Director' }), E('2', { supervisorId: '1' }), E('3', { supervisorId: '7' }), E('4', { active: false }), E('5'), E('7', { name: 'Boss B' })]);
  assert.equal(plan.matched, 4);
  assert.deepEqual(plan.updates.find(u => u.id === 'a')!.change, { title: 'Director', department: 'Center', location: 'Opelika' });
  assert.deepEqual(plan.updates.find(u => u.id === 's')!.change, { manager_id: 'a' }, 'only what differs is written; the manager is the supervisor\'s connected account');
  assert.equal('manager_id' in plan.updates.find(u => u.id === 'n')!.change, false, 'a manager who is not connected yet leaves the current one alone');
  assert.equal('active' in plan.updates.find(u => u.id === 'g')!.change, false, 'a sync never switches anyone off');
  assert.equal(plan.updates.some(u => u.id === 'x'), false, 'an account with the same email as a BambooHR record is still not matched until an Admin connects it');
  assert.equal(plan.issues.find(i => i.kind === 'manager_not_connected')!.detail.manager, 'Boss B');
  assert.deepEqual(plan.issues.map(i => `${i.kind}:${i.user_id}`).sort(), ['gone_from_bamboohr:m', 'left_bamboohr:g', 'manager_not_connected:n', 'not_connected:x']);

  // The Microsoft address is initials plus the employee number, padded to four digits.
  assert.equal(b.suggestedAddress({ firstName: 'Christopher', middleName: 'B', lastName: 'Turner', employeeNumber: '7' }, 'x.org'), 'cbt0007@x.org');
  assert.equal(b.suggestedAddress({ firstName: 'Ann', middleName: null, lastName: "O'Neal", employeeNumber: '745' }, 'x.org'), 'ao0745@x.org');
  assert.equal(b.suggestedAddress({ firstName: 'Ann', lastName: 'Lee', employeeNumber: null }, 'x.org'), null, 'no employee number, no suggestion');
  assert.equal(b.suggestedAddress({ firstName: null, lastName: 'Lee', employeeNumber: '5' }, 'x.org'), null);

  Object.assign(process.env, { BAMBOOHR_SUBDOMAIN: 'gpcdc', BAMBOOHR_API_KEY: 'k3y' });
  const seen: any[] = [];
  globalThis.fetch = (async (url: any, init: any) => { seen.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return String(url).includes('/reports/custom') ? new Response(JSON.stringify({ employees: [{ id: 9, displayName: 'Ann T', homeEmail: 'ANN@gmail.example', jobTitle: 'Director', department: null, location: '', supervisorEId: 4, status: 'Inactive' }] }))
      : new Response(JSON.stringify({ detail: 'Conflicting entries exist', fields: { 'entries[0]': 'Conflicting entry exists' } }), { status: 409 }); }) as typeof fetch;
  assert.deepEqual(await b.employees(), [{ id: '9', email: 'ann@gmail.example', name: 'Ann T', title: 'Director', department: null, location: null, supervisorId: '4', active: false, firstName: null, middleName: null, lastName: null, employeeNumber: null }]);
  await assert.rejects(b.postClockEntries(b.clockEntries('9', '2026-12-03T08:00', '2026-12-03T09:00', 'n')), (e: any) => e.status === 409);
  assert.equal(seen[0].url, 'https://gpcdc.bamboohr.com/api/v1/reports/custom?format=json&onlyCurrent=true'); assert.equal(seen[1].url, 'https://gpcdc.bamboohr.com/api/v1/time_tracking/clock_entries/store');
  assert.equal(seen[0].auth, `Basic ${Buffer.from('k3y:x').toString('base64')}`); assert.deepEqual(seen[1].body.entries[0], { employeeId: 9, date: '2026-12-03', start: '08:00', end: '09:00', note: 'n' });
  process.env.BAMBOOHR_SUBDOMAIN = 'evil.example/x'; await assert.rejects(b.employees(), /BAMBOOHR_SUBDOMAIN/);
  delete process.env.BAMBOOHR_SUBDOMAIN; delete process.env.BAMBOOHR_API_KEY; assert.equal(b.ready(), false);
});

test('PDF copy of a request: always makes a valid file, whatever was typed', async () => {
  const { answer, printable, recordName, requestPdf } = await import('../src/lib/record');
  const { PDFDocument } = await import('pdf-lib');
  assert.equal(printable('“Quote” – café… 日本\ttab'), '"Quote" - café... ?? tab');
  assert.equal(answer({ key: 'a', label: 'A', kind: 'money' }, 1045.1, 'UTC'), '$1,045.10');
  assert.equal(answer({ key: 'a', label: 'A', kind: 'date' }, '2026-12-01', 'America/Chicago'), 'Dec 1, 2026', 'a date never slips a day with the time zone');
  assert.equal(answer({ key: 'a', label: 'A', kind: 'datetime' }, '2026-12-03T08:00', 'America/Chicago'), 'Dec 3, 2026, 8:00 AM', 'a clock time prints as it was typed');
  assert.equal(answer({ key: 'a', label: 'A', kind: 'list' }, { id: 'x', label: 'Lowes' }, 'UTC'), 'Lowes');
  assert.equal(recordName('{number} Payment {vendor} {date}', { label: 'PAY-7', processName: 'x', submitter: 's', date: '2026-12-18', fields: { vendor: { label: 'Sams Club' } } }), 'PAY-7 Payment Sams Club 2026-12-18.pdf');
  assert.equal(recordName('{submitter} report', { label: 'EXP-1', processName: 'x', submitter: 'Sam', date: 'd', fields: {} }), 'EXP-1 Sam report.pdf', 'the request number is always in the name');
  const info: any = { org: 'Org', label: 'EXP-1', processName: 'Daily Expense Report', status: 'Complete', submittedBy: 'Sam', submittedAt: '2026-12-18T15:00:00Z', closedAt: '2026-12-22T19:41:00Z', total: 5, timeZone: 'America/Chicago', attachments: ['r.jpg'],
    form: { fields: [{ key: 'n', label: 'Notes', kind: 'long_text' }], lines: { label: 'Line', fields: [{ key: 'd', label: 'Description', kind: 'text' }, { key: 'a', label: 'Amount', kind: 'money' }] } },
    data: { fields: { n: '日本語 ✓ ' + 'W'.repeat(900) + '\n\nline two' }, lines: Array.from({ length: 60 }, (_, i) => ({ d: `Item ${i}`, a: i + 1 })) },
    events: [{ action: 'submitted', by: 'Sam', step: null, comment: null, data: null, at: '2026-12-18T15:00:00Z' }, { action: 'recorded', by: null, step: 'Paid', comment: 'ok “done”', data: { reference: 'Check 1', paid_on: '2026-12-22' }, at: '2026-12-22T19:41:00Z' }] };
  const bytes = await requestPdf(info);
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), '%PDF-');
  const back = await PDFDocument.load(bytes);
  assert.ok(back.getPageCount() >= 3, 'long requests run onto more pages instead of off the bottom'); assert.equal(back.getTitle(), 'EXP-1 Daily Expense Report');
  assert.deepEqual(back.getPage(0).getSize(), { width: 612, height: 792 });   // 8.5 x 11 in
});

test('temporary passwords meet Microsoft\'s rules and differ each time', async () => {
  const g = await import('../src/lib/graph');
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const p = g.tempPassword();
    assert.equal(p.length, 16);
    assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[0-9]/); assert.match(p, /[!#%+\-=?]/);
    assert.doesNotMatch(p, /[O0Il1o]/, 'no look-alike characters');
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});

test('a BambooHR job change carries the current row forward and only replaces what changed', () => {
  const rows = [
    { id: 1, date: '2024-01-01', location: 'Center', division: 'CDC', department: 'Childcare', jobTitle: 'Aide', reportsTo: 'Pat Lee' },
    { id: 2, date: '2026-03-01', location: 'Center', division: 'CDC', department: 'Childcare', jobTitle: 'Teacher', reportsTo: 'Pat Lee' },
    { id: 3, date: '2027-06-01', location: 'STEM', division: 'CDC', department: 'STEM', jobTitle: 'Lead', reportsTo: 'Sam Roe' } ];   // scheduled, not current yet
  const a = jobRow(rows, { title: 'Lead Teacher' }, '2026-12-26');
  assert.equal(a.rowId, null);
  assert.deepEqual(a.body, { date: '2026-12-26', location: 'Center', division: 'CDC', department: 'Childcare', jobTitle: 'Lead Teacher', reportsTo: 'Pat Lee' });
  const b = jobRow(rows, { reportsTo: 'Ann Day', department: null }, '2026-03-01');   // second change the same day edits that row
  assert.equal(b.rowId, '2');
  assert.equal(b.body.reportsTo, 'Ann Day'); assert.equal(b.body.department, ''); assert.equal(b.body.jobTitle, 'Teacher');
  assert.deepEqual(jobRow([], { location: 'STEM' }, '2026-12-26').body, { date: '2026-12-26', location: 'STEM' });
});

test('a stored temporary password reads back, and is treated as gone once the person sets their own', async () => {
  const box = await import('../src/lib/secretbox');
  process.env.GRAPH_CLIENT_SECRET = 'test-secret';
  const sealed = box.seal('Tmp-Pass#2026xyz');
  assert.ok(!sealed.includes('Tmp-Pass'));
  assert.equal(box.open(sealed), 'Tmp-Pass#2026xyz');
  const parts = sealed.split('.'); parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  assert.throws(() => box.open(parts.join('.')));   // a changed value is refused, not misread
  assert.equal(box.replaced('2026-12-26T06:00:00Z', '2026-12-26T06:00:20Z'), false);   // Microsoft stamping the creation itself
  assert.equal(box.replaced('2026-12-26T06:00:00Z', '2026-12-27T09:00:00Z'), true);
  assert.equal(box.replaced('2026-12-26T06:00:00Z', null), false);
});

test('a loose file is filed where it sat at the source, or by the date in its name, or the date it was made', async () => {
  const { dateInName, targetPath } = await import('../src/lib/organize');
  assert.deepEqual(targetPath({ name: 'Cash Requirement for Period - YTD.pdf', source_path: 'GPCDC Payroll Summary/2023/Pay Day - 063023' }), ['GPCDC Payroll Summary', '2023', 'Pay Day - 063023']);
  assert.deepEqual(dateInName('Payroll Register for Period - 120824-122124 - General.pdf'), { year: 2024, month: 12 });   // a range gives its end
  assert.deepEqual(dateInName('After Thanksgiving - Payroll Register for Period - 112924 - General.pdf'), { year: 2024, month: 11 });
  assert.deepEqual(dateInName('Invoice 2025-03-14.pdf'), { year: 2025, month: 3 });
  assert.deepEqual(dateInName('Board minutes March 2025.docx'), { year: 2025, month: 3 });
  assert.equal(dateInName('Form990Package_2024.pdf'), null);            // a year alone is not a date
  assert.equal(dateInName('Check 451399.pdf'), null);                   // 45/13/99 is not a date
  assert.deepEqual(targetPath({ name: 'Additional Pay - 062225-070525.pdf' }), ['2025', '07 July']);
  assert.deepEqual(targetPath({ name: 'Cash Requirement for Period - YTD.pdf', source_created: '2024-05-31T15:00:00Z' }), ['2024', '05 May']);
  assert.deepEqual(targetPath({ name: 'Notes.txt' }), []);
});
