-- Add or remove tags on many documents in one go. An Admin can tag anything they can see; everyone else
-- only the files they added. Returns how many changed and how many were skipped.
create or replace function tag_documents(p_user uuid, p_ids uuid[], p_add text[], p_remove text[])
returns table (changed int, skipped int)
language plpgsql set search_path = public, pg_temp as $$
declare is_admin boolean;
begin
  select (u.kind = 'staff' and u.role = 'admin' and u.active) into is_admin from users u where u.id = p_user;
  return query
  with allowed as (
    select d.id, d.tags from documents d
    where d.id = any(p_ids) and can_see_document(p_user, d.id) and (coalesce(is_admin, false) or d.uploaded_by = p_user)),
  calc as (
    select a.id, a.tags as old,
      coalesce((select array_agg(q.t order by q.ord) from (
        select u.t, u.ord from (
          select z.t, z.ord from unnest(a.tags) with ordinality as z(t, ord) where lower(z.t) <> all(p_remove)
          union all
          select z.t, 1000 + z.ord from unnest(p_add) with ordinality as z(t, ord)
          where not exists (select 1 from unnest(a.tags) e where lower(e) = lower(z.t))
        ) u order by u.ord limit 12) q), '{}') as new
    from allowed a),
  upd as (
    update documents d set tags = c.new from calc c where d.id = c.id and c.new is distinct from c.old returning 1)
  select (select count(*)::int from upd), coalesce(array_length(p_ids, 1), 0) - (select count(*)::int from allowed);
end $$;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function tag_documents(uuid, uuid[], text[], text[]) from public, anon, authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function tag_documents(uuid, uuid[], text[], text[]) to service_role; end if;
end $$;
