import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

// Encrypts a temporary password before it is stored. The key never touches the database: it is
// TEMP_PASSWORD_KEY (32 random bytes, base64) if set, otherwise derived from the portal's Microsoft secret.
function key(): Buffer {
  const own = process.env.TEMP_PASSWORD_KEY;
  if (own) { const k = Buffer.from(own, 'base64'); if (k.length !== 32) throw new Error('TEMP_PASSWORD_KEY must be 32 random bytes in base64.'); return k; }
  const base = process.env.GRAPH_CLIENT_SECRET;
  if (!base) throw new Error('GRAPH_CLIENT_SECRET must be set in the API settings.');
  return Buffer.from(hkdfSync('sha256', base, 'gpcdc-portal', 'temp-passwords', 32));
}

export function seal(plain: string): string {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map(b => b.toString('base64')).join('.');
}

export function open(sealed: string): string {
  const [iv, tag, body] = sealed.split('.').map(p => Buffer.from(p, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

/** Has the person set their own password since the temporary one was issued? A minute's slack covers Microsoft's own clock. */
export const replaced = (issuedAt: string, lastChanged: string | null) => !!lastChanged && new Date(lastChanged).getTime() > new Date(issuedAt).getTime() + 60_000;
