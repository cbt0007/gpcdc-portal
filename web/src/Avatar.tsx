import { useEffect, useState } from 'react';
import { authHeaders } from './auth';

// A person's photo, or their initials when they have none. Photos are fetched once and kept while the portal is open.
const cache = new Map<string, Promise<string | null>>();
export function forgetPhoto(id: string) { cache.delete(id); }
function load(id: string): Promise<string | null> {
  if (!cache.has(id)) cache.set(id, (async () => {
    try { const r = await fetch(`/api/people/${id}/photo`, { headers: await authHeaders() }); return r.ok ? URL.createObjectURL(await r.blob()) : null; } catch { return null; }
  })());
  return cache.get(id)!;
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(p => p[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase() || '?';

export default function Avatar({ id, name, size = 32, version = 0 }: { id: string; name: string; size?: number; version?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let on = true; setSrc(null); load(id).then(u => { if (on) setSrc(u); }); return () => { on = false; }; }, [id, version]);
  return src
    ? <img className="avatar" src={src} alt="" width={size} height={size} style={{ width: size, height: size }} />
    : <span className="avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}>{initials(name)}</span>;
}
