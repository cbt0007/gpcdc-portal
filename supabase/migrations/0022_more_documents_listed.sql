-- The list is now searched, grouped and sorted on the device, so it needs every file a person may see, not the first 500.
create or replace function documents_for(p_user uuid, p_category uuid default null, p_search text default null)
returns table (id uuid, name text, category_id uuid, category_name text, tags text[], size_bytes bigint,
               uploaded_by_name text, created_at timestamptz, expires_on date)
language sql stable set search_path = public, pg_temp as $$
  select d.id, d.name, d.category_id, c.name, d.tags, d.size_bytes, u.display_name, d.created_at, d.expires_on
  from documents d join categories c on c.id = d.category_id left join users u on u.id = d.uploaded_by
  where (p_category is null or d.category_id = p_category)
    and (p_search is null or not exists (
          select 1 from unnest(regexp_split_to_array(lower(btrim(p_search)), '\s+')) as w
          where w <> ''
            and position(w in lower(d.name)) = 0
            and position(w in lower(c.name)) = 0
            and not exists (select 1 from unnest(d.tags) as t where position(w in lower(t)) > 0)))
    and can_see_document(p_user, d.id)
  order by d.created_at desc limit 5000 $$;
