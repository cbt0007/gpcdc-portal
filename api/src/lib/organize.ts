import { db } from './db';

// Where a file belongs when nobody has filed it by hand.
// 1. If it came from a folder somewhere else (a Google Drive import), it goes into the same folders here.
// 2. Otherwise it is split by date: the date written in its name, else the date it was first created.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ok = (y: number, m: number, d: number) => y >= 2000 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

/** The date written in a file name, if there is one. A range such as 120824-122124 gives its end date. */
export function dateInName(name: string): { year: number; month: number } | null {
  const base = name.replace(/\.[A-Za-z0-9]{1,6}$/, '');
  let m = /(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})/.exec(base);                       // 2025-03-14
  if (m && ok(+m[1], +m[2], +m[3])) return { year: +m[1], month: +m[2] };
  m = /(\d{1,2})[-_.\/](\d{1,2})[-_.\/](\d{4})(?!\d)/.exec(base);                 // 03-14-2025
  if (m && ok(+m[3], +m[1], +m[2])) return { year: +m[3], month: +m[1] };
  const six = [...base.matchAll(/(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)/g)];          // 031425, or 030125-031425
  for (const s of six.reverse()) if (ok(2000 + +s[3], +s[1], +s[2])) return { year: 2000 + +s[3], month: +s[1] };
  m = new RegExp(`(${MONTHS.join('|')})[a-z]*[ ,_-]+(\\d{4})`, 'i').exec(base);   // March 2025
  if (m) return { year: +m[2], month: MONTHS.findIndex(x => x.toLowerCase() === m![1].toLowerCase()) + 1 };
  return null;
}

const clean = (s: string) => s.replace(/[\u0000-\u001f\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/** The folders a file should sit in, outermost first. An empty list means "leave it at the top". */
export function targetPath(doc: { name: string; source_path?: string | null; source_created?: string | null }): string[] {
  const from = (doc.source_path ?? '').split('/').map(clean).filter(Boolean).slice(0, 8);
  if (from.length) return from;
  const named = dateInName(doc.name);
  const made = doc.source_created ? new Date(doc.source_created) : null;
  const when = named ?? (made && !isNaN(+made) ? { year: made.getUTCFullYear(), month: made.getUTCMonth() + 1 } : null);
  return when ? [String(when.year), `${String(when.month).padStart(2, '0')} ${MONTHS[when.month - 1]}`] : [];
}

/** Finds the folder at this path inside a category, making any that are missing. Returns null for the top. */
export async function ensurePath(categoryId: string, parts: string[], userId: string, cache = new Map<string, string>()): Promise<string | null> {
  let parent: string | null = null;
  for (const name of parts) {
    const key = `${categoryId}|${parent ?? ''}|${name.toLowerCase()}`;
    let id: string | undefined = cache.get(key);
    if (!id) {
      const find = () => { const q = db().from('folders').select('id').eq('category_id', categoryId).ilike('name', name.replace(/[%_\\]/g, '\\$&')); return (parent ? q.eq('parent_id', parent) : q.is('parent_id', null)).limit(1); };
      const got: any = await find(); if (got.error) throw got.error;
      id = got.data[0]?.id;
      if (!id) {
        const made: any = await db().from('folders').insert({ category_id: categoryId, parent_id: parent, name, created_by: userId }).select('id').single();
        if (made.error?.code === '23505') { const again: any = await find(); id = again.data?.[0]?.id; }
        else if (made.error) throw made.error; else id = made.data.id;
      }
      if (!id) throw new Error('A folder could not be made.');
      cache.set(key, id);
    }
    parent = id;
  }
  return parent;
}
