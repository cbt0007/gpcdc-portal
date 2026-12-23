import { createHash, randomBytes } from 'node:crypto';

/** A new invite: the secret that goes in the link, and the fingerprint of it that is stored. The secret itself is never saved. */
export function newInviteToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashInviteToken(token) };
}
export const hashInviteToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function cleanEmail(input: unknown): string | null {
  const e = String(input ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254 ? e : null;
}

/** Returns what is wrong with a new password in plain words, or null if it is fine. Length matters more than symbols. */
export function passwordProblem(password: unknown, email: string): string | null {
  const p = String(password ?? '');
  if (p.length < 12) return 'Use at least 12 characters. A few words together works well.';
  if (p.length > 200) return 'That password is too long.';
  if (new Set(p).size < 5) return 'That password repeats the same characters too much.';
  const local = email.split('@')[0];
  if (local.length >= 4 && p.toLowerCase().includes(local)) return 'Do not use your email address in your password.';
  if (/^(password|letmein|qwerty|welcome|123456)/i.test(p)) return 'That password is too easy to guess.';
  return null;
}
