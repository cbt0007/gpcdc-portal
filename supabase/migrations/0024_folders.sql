-- Folders inside a category, nested as deep as needed. The category still decides who can see a file;
-- folders are for keeping things in order. A file with no folder sits at the top of its category.
create table folders (
  id          uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  parent_id   uuid references folders(id) on delete cascade,
  name        text not null check (length(btrim(name)) between 1 and 80),
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index folders_name_idx on folders (category_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
alter table folders enable row level security;
alter table documents add column folder_id uuid references folders(id) on delete set null;
create index documents_folder_idx on documents(folder_id);
alter table uploads add column folder_id uuid references folders(id) on delete set null;

drop function documents_for(uuid, uuid, text);
create function documents_for(p_user uuid, p_category uuid default null, p_search text default null)
returns table (id uuid, name text, category_id uuid, category_name text, tags text[], size_bytes bigint,
               uploaded_by_name text, created_at timestamptz, expires_on date, folder_id uuid)
language sql stable set search_path = public, pg_temp as $$
  select d.id, d.name, d.category_id, c.name, d.tags, d.size_bytes, u.display_name, d.created_at, d.expires_on, d.folder_id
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

-- Move many files at once. An Admin can move anything they can see, to any category. Everyone else can
-- move the files they added, within the same category.
create function move_documents(p_user uuid, p_ids uuid[], p_category uuid, p_folder uuid)
returns table (moved int, skipped int)
language plpgsql set search_path = public, pg_temp as $$
declare is_admin boolean;
begin
  select (u.kind = 'staff' and u.role = 'admin' and u.active) into is_admin from users u where u.id = p_user;
  if p_folder is not null and not exists (select 1 from folders f where f.id = p_folder and f.category_id = p_category) then
    raise exception 'That folder is not in that category.';
  end if;
  return query
  with allowed as (
    select d.id from documents d
    where d.id = any(p_ids) and can_see_document(p_user, d.id)
      and (coalesce(is_admin, false) or (d.uploaded_by = p_user and d.category_id = p_category))),
  upd as (
    update documents d set category_id = p_category, folder_id = p_folder from allowed a
    where d.id = a.id and (d.category_id <> p_category or d.folder_id is distinct from p_folder) returning 1)
  select (select count(*)::int from upd), coalesce(array_length(p_ids, 1), 0) - (select count(*)::int from allowed);
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on folders from anon, authenticated;
    revoke all on function documents_for(uuid, uuid, text), move_documents(uuid, uuid[], uuid, uuid) from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on folders to service_role;
    grant execute on function documents_for(uuid, uuid, text), move_documents(uuid, uuid[], uuid, uuid) to service_role;
  end if;
end $$;
