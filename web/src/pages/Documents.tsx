import { useEffect, useState } from 'react';
import { api, ApiError, Category, Doc } from '../api';

export default function Documents() {
  const [cats, setCats] = useState<Category[]>([]);
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { api.categories().then(r => setCats(r.categories)).catch(e => setError(e instanceof ApiError ? e.message : 'Categories could not be loaded.')); }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      api.documents(cat || undefined, q.trim() || undefined).then(r => { setDocs(r.documents); setError(''); })
        .catch(e => setError(e instanceof ApiError ? e.message : 'Documents could not be loaded.'));
    }, 250);
    return () => clearTimeout(t);
  }, [cat, q]);

  return (
    <>
      <h1>Documents</h1>
      <div className="form bare">
        <label htmlFor="d-q">Search</label>
        <input id="d-q" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Name or tag" />
      </div>
      <div className="chips">
        <button className={`chip ${cat === '' ? 'on' : ''}`} onClick={() => setCat('')}>All</button>
        {cats.map(c => <button key={c.id} className={`chip ${cat === c.id ? 'on' : ''}`} onClick={() => setCat(c.id)}>{c.name} ({c.document_count})</button>)}
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {docs === null && !error && <p className="note">Loading…</p>}
      {docs?.length === 0 && <div className="card note">No documents here yet.</div>}
      <div className="list">
        {docs?.map(d => (
          <div key={d.id} className="row">
            <div className="m"><b>{d.name}</b>
              <small>{[d.category_name, new Date(d.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), d.uploaded_by_name].filter(Boolean).join(' · ')}</small>
              <div className="chips">{d.tags.map(t => <span key={t} className="pill">{t}</span>)}{d.expires_on && <span className="pill warn">Expires {d.expires_on}</span>}</div>
            </div>
          </div>
        ))}
      </div>
      <p className="note">Uploading and opening files arrives when the storage account is connected.</p>
    </>
  );
}
