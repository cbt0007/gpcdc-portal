import { app } from '@azure/functions';
import { HttpError } from '../lib/auth';
import { db } from '../lib/db';
import * as graph from '../lib/graph';
import { secured } from '../lib/http';

// Profile photos. The photo is the person's Microsoft one, so the portal, Outlook and Teams always match.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function account(id: string | undefined): Promise<{ id: string; entra_oid: string | null; display_name: string }> {
  if (!id || !UUID.test(id)) throw new HttpError(404, 'Not found.');
  const r = await db().from('users').select('id, entra_oid, display_name').eq('id', id).maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) throw new HttpError(404, 'That person was not found.');
  return r.data;
}

app.http('people-photo', { methods: ['GET'], authLevel: 'anonymous', route: 'people/{id}/photo', handler: secured(async (req, _user, ctx) => {
  const who = await account(req.params.id);
  if (!who.entra_oid) throw new HttpError(404, 'No photo.');
  let bytes: Uint8Array | null;
  try { bytes = await graph.photo(who.entra_oid); } catch (e) { ctx.warn(e); bytes = null; }
  if (!bytes) throw new HttpError(404, 'No photo.');
  return { status: 200, body: bytes, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=900' } };
}) });

// PUT /api/people/{id}/photo: a person changes their own photo; an Admin can change anyone's. The body is the picture itself.
app.http('people-photo-set', { methods: ['PUT'], authLevel: 'anonymous', route: 'people/{id}/photo', handler: secured(async (req, user, ctx) => {
  const who = await account(req.params.id);
  if (who.id !== user.id && !(user.kind === 'staff' && user.role === 'admin')) throw new HttpError(403, 'You can only change your own photo.');
  if (!who.entra_oid) throw new HttpError(400, 'Photos are kept on the Microsoft account, and this account does not have one.');
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length < 100) throw new HttpError(400, 'That picture was empty.');
  if (bytes.length > 4 * 1048576) throw new HttpError(413, 'That picture is too large. Use one under 4 MB.');
  // Go by what the file really is, not what it says it is.
  const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'image/png' : null;
  if (!type) throw new HttpError(400, 'Use a JPG or PNG picture.');
  try { await graph.setPhoto(who.entra_oid, bytes, type); }
  catch (e) { ctx.error(e); throw new HttpError(502, 'Microsoft did not take the photo. Try again in a minute.'); }
  await db().from('audit_log').insert({ actor_id: user.id, action: 'user.photo', entity: 'user', entity_id: who.id, detail: { bytes: bytes.length } });
  return { ok: true };
}) });
