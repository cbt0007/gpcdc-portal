import { CHUNK_SIZE, CHUNK_UNIT } from './graph';

/** Largest single file the portal accepts. Change with the MAX_UPLOAD_MB setting. */
export const maxUploadBytes = () => Number(process.env.MAX_UPLOAD_MB || 250) * 1024 * 1024;

/**
 * Checks one piece of an upload before it is passed on to storage.
 * Returns a plain-language problem, or null when the piece is fine.
 */
export function chunkProblem(start: number, length: number, nextByte: number, total: number): string | null {
  if (!Number.isInteger(start) || start < 0) return 'The upload position was not readable.';
  if (start !== nextByte) return `This piece is out of order. The upload continues from byte ${nextByte}.`;
  if (length <= 0) return 'This piece of the file was empty.';
  if (length > CHUNK_SIZE) return 'This piece of the file is too large.';
  if (start + length > total) return 'This piece runs past the end of the file.';
  const isLast = start + length === total;
  if (!isLast && length % CHUNK_UNIT !== 0) return 'This piece of the file is the wrong size.';
  return null;
}

/** Tags come in as free text. Keep them short, unique and tidy. */
export function cleanTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>(), out: string[] = [];
  for (const t of input) {
    const tag = String(t ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (tag && !seen.has(tag.toLowerCase())) { seen.add(tag.toLowerCase()); out.push(tag); }
    if (out.length === 12) break;
  }
  return out;
}

/** Filenames are shown to people, so strip path parts and control characters but keep the name they chose. */
export function cleanFileName(input: unknown): string {
  const base = String(input ?? '').split(/[\\/]/).pop() ?? '';
  return base.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
}

const INLINE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain']);
/** Only a short list of safe types open in the browser. Everything else downloads, so an uploaded web page can never run inside the portal. */
export function disposition(mime: string | null, name: string): { type: string; header: string } {
  const type = mime && INLINE.has(mime) ? mime : 'application/octet-stream';
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return { type, header: `${type === 'application/octet-stream' ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}` };
}

// ---------------------------------------------------------------- upload sets

export interface Slot { id: string; label: string; match_words: string[] }

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/**
 * Works out which slot each picked file belongs to, from the words in its name.
 * A slot fits when all of its match words appear in the file name. If two slots fit, the one with
 * more matching words wins. A tie, or two files wanting the same slot, is left for the person to choose.
 */
export function matchSlots(names: string[], slots: Slot[]): (string | null)[] {
  const pick = names.map(name => {
    const have = new Set(words(name));
    let best: { id: string; score: number } | null = null, tie = false;
    for (const s of slots) {
      const need = s.match_words.flatMap(words);
      if (!need.length || !need.every(w => have.has(w))) continue;
      if (!best || need.length > best.score) { best = { id: s.id, score: need.length }; tie = false; }
      else if (need.length === best.score) tie = true;
    }
    return best && !tie ? best : null;
  });
  const count = new Map<string, number>();
  for (const p of pick) if (p) count.set(p.id, (count.get(p.id) ?? 0) + 1);
  return pick.map(p => (p && count.get(p.id) === 1 ? p.id : null));
}

/** The period is typed by a person and ends up in file names and tags. */
export function cleanPeriod(input: unknown): string {
  return String(input ?? '').replace(/[\u0000-\u001f"*:<>?/\\|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** "Payroll Summary, General 2026-12-19.pdf": the slot's pattern, with the picked file's own extension kept. */
export function slotFileName(pattern: string, label: string, period: string, originalName: string): string {
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(originalName)?.[0] ?? '';
  const base = (pattern || '{label} {period}').replace(/\{label\}/g, label).replace(/\{period\}/g, period).replace(/\s+/g, ' ').trim();
  return cleanFileName(`${base || label}${ext.toLowerCase()}`);
}
