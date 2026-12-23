// The PDF copy of a finished request: what was asked, what was answered, and everything that happened to it.
// Plain black text on white, built to be printed or handed to an auditor.
import { PDFDocument, PDFFont, PDFPage, rgb, StandardFonts } from 'pdf-lib';
import { Field, FormDef } from './forms';

export interface RecordInfo {
  org: string; label: string; processName: string; status: string; submittedBy: string; submittedAt: string; closedAt: string | null;
  form: FormDef; data: { fields: Record<string, any>; lines: Record<string, any>[] }; total: number | null;
  events: { action: string; by: string | null; step: string | null; comment: string | null; data: Record<string, any> | null; at: string }[];
  attachments: string[]; timeZone: string;
}

const DID: Record<string, string> = { submitted: 'Sent', approved: 'Approved', rejected: 'Sent back', recorded: 'Recorded', reassigned: 'Reassigned', cancelled: 'Cancelled', failed: 'Problem' };
const money = (n: unknown) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The built-in PDF fonts only cover Western European characters. Anything else is swapped out so the file can always be made. */
export const printable = (s: unknown) => String(s ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...')
  .replace(/[\t\r]/g, ' ').replace(/[^\n\x20-\x7E\u00A1-\u00FF]/g, '?');

export function answer(f: Field, v: any, tz: string): string {
  if (v == null || v === '') return '';
  if (f.kind === 'file') return '(attached)';
  if (f.kind === 'money') return money(v);
  if (f.kind === 'date') return new Date(`${v}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  if (f.kind === 'datetime') return new Date(`${v}:00Z`).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  return typeof v === 'object' ? String(v.label ?? '') : String(v);
}
const stamp = (iso: string, tz: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz, timeZoneName: 'short' });

export async function requestPdf(r: RecordInfo): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${r.label} ${r.processName}`); pdf.setAuthor(r.org); pdf.setCreator('Portal'); pdf.setCreationDate(new Date(r.closedAt ?? r.submittedAt));
  const regular = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 54, LABEL = 170, ink = rgb(0.04, 0.07, 0.2), grey = rgb(0.4, 0.4, 0.45);   // US Letter, 0.75 in margins
  let page: PDFPage = pdf.addPage([W, H]), y = H - M;
  const room = (need: number) => { if (y - need < M + 18) { page = pdf.addPage([W, H]); y = H - M; } };
  const wrap = (text: string, font: PDFFont, size: number, width: number): string[] => {
    const out: string[] = [];
    for (const para of printable(text).split('\n')) {
      let line = '';
      for (let word of para.split(' ')) {
        while (font.widthOfTextAtSize(word, size) > width) {     // one very long word: break it
          let n = word.length; while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
          if (line) { out.push(line); line = ''; } out.push(word.slice(0, n)); word = word.slice(n);
        }
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = word; } else line = next;
      }
      out.push(line);
    }
    return out;
  };
  const text = (s: string, x: number, font = regular, size = 10.5, color = ink, width = W - M - x) => {
    for (const l of wrap(s, font, size, width)) { room(size + 4); page.drawText(l, { x, y: y - size, size, font, color }); y -= size + 4; }
  };
  const heading = (s: string) => { y -= 10; room(40); text(s.toUpperCase(), M, bold, 9, grey); page.drawLine({ start: { x: M, y: y + 1 }, end: { x: W - M, y: y + 1 }, thickness: 0.6, color: grey }); y -= 6; };
  const pair = (label: string, value: string) => {
    if (!value) return;
    const ll = wrap(label, regular, 10, LABEL - 10), vl = wrap(value, regular, 10.5, W - 2 * M - LABEL);
    room(Math.max(ll.length, vl.length) * 14.5);
    const top = y;
    ll.forEach((l, i) => page.drawText(l, { x: M, y: top - 10 - i * 14.5, size: 10, font: regular, color: grey }));
    vl.forEach((l, i) => page.drawText(l, { x: M + LABEL, y: top - 10.5 - i * 14.5, size: 10.5, font: regular, color: ink }));
    y -= Math.max(ll.length, vl.length) * 14.5 + 2;
  };

  text(r.org, M, regular, 10, grey);
  text(`${r.label}  ${r.processName}`, M, bold, 17); y -= 4;
  pair('Status', r.status);
  pair('Sent by', r.submittedBy);
  pair('Sent', stamp(r.submittedAt, r.timeZone));
  if (r.closedAt) pair('Closed', stamp(r.closedAt, r.timeZone));

  heading('What was sent');
  for (const f of r.form.fields) pair(f.label, answer(f, r.data.fields[f.key], r.timeZone));
  if (r.form.lines) r.data.lines.forEach((l, i) => {
    y -= 6; room(30); text(`${r.form.lines!.label} ${i + 1}`, M, bold, 10.5);
    for (const f of r.form.lines!.fields) pair(f.label, answer(f, l[f.key], r.timeZone));
  });
  if (r.total != null) { y -= 6; room(20); text(`Total  ${money(r.total)}`, M, bold, 12); }

  if (r.attachments.length) { heading('Attachments kept with this request'); for (const a of r.attachments) text(a, M); }

  heading('What happened');
  for (const e of r.events) {
    room(30);
    text(`${DID[e.action] ?? e.action}${e.step ? `: ${e.step}` : ''}`, M, bold, 10.5);
    text([e.by, stamp(e.at, r.timeZone)].filter(Boolean).join('  ·  '), M, regular, 9.5, grey);
    if (e.comment) text(`"${e.comment}"`, M + 12);
    if (e.data) text(Object.values(e.data).map(v => typeof v === 'object' && v ? v.label : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? answer({ key: '', label: '', kind: 'date' }, v, r.timeZone) : String(v)).join('  ·  '), M + 12);
    y -= 5;
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(printable(`${r.label}  ·  page ${i + 1} of ${pages.length}  ·  made by the portal from its own records`), { x: M, y: M - 24, size: 8, font: regular, color: grey }));
  return pdf.save();
}

/** The file name for a record, from the form's filing pattern. */
export function recordName(pattern: string | undefined, parts: { label: string; processName: string; submitter: string; date: string; fields: Record<string, any> }): string {
  const base = (pattern ?? '{number} {process}').replace(/\{(\w+)\}/g, (_, k) => k === 'number' ? parts.label : k === 'process' ? parts.processName : k === 'submitter' ? parts.submitter : k === 'date' ? parts.date
    : typeof parts.fields[k] === 'object' && parts.fields[k] ? String(parts.fields[k].label ?? '') : String(parts.fields[k] ?? ''));
  const clean = base.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || parts.label;
  return `${clean.includes(parts.label) ? clean : `${parts.label} ${clean}`}.pdf`;
}
