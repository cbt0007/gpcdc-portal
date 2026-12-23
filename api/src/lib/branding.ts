// Checking organization settings before they are saved. Colors are checked for readability,
// because the main color sits behind white text on every screen.

const lum = (hex: string) => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
/** How strongly a color stands out against white, from 1 (invisible) to 21 (black). */
export const contrastOnWhite = (hex: string) => Math.round((1.05 / (lum(hex) + 0.05)) * 100) / 100;

export interface Settings { org_name: string; short_name: string; tagline: string | null; color_primary: string; color_text: string; storage_warn_percent: number; pending_reminder_days: number }

export function cleanSettings(input: unknown): { change?: Partial<Settings>; problem?: string } {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>, change: Partial<Settings> = {};
  const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  if (b.org_name !== undefined) { const v = text(b.org_name, 120); if (!v) return { problem: 'The organization needs a name.' }; change.org_name = v; }
  if (b.short_name !== undefined) { const v = text(b.short_name, 30); if (!v) return { problem: 'The short name is what shows at the top of every screen. It cannot be blank.' }; change.short_name = v; }
  if (b.tagline !== undefined) change.tagline = text(b.tagline, 160) || null;
  for (const [key, label, min] of [['color_primary', 'The main color', 4.5], ['color_text', 'The text color', 7]] as const) {
    if (b[key] === undefined) continue;
    const v = String(b[key]).trim().toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(v)) return { problem: `${label} has to be a six-digit color code, like #420C41.` };
    if (contrastOnWhite(v) < min) return { problem: key === 'color_primary' ? 'That main color is too light: white text on it would be hard to read. Pick a darker one.' : 'That text color is too light to read on a white page. Pick a darker one.' };
    change[key] = v;
  }
  for (const [key, label, lo, hi] of [['storage_warn_percent', 'The storage warning', 50, 99], ['pending_reminder_days', 'The waiting flag', 1, 30]] as const) {
    if (b[key] === undefined) continue;
    const n = Number(b[key]);
    if (!Number.isInteger(n) || n < lo || n > hi) return { problem: `${label} has to be a whole number from ${lo} to ${hi}.` };
    change[key] = n;
  }
  if (!Object.keys(change).length) return { problem: 'Nothing to change.' };
  return { change };
}
