-- File storage: uploads in progress, and who may upload where.
-- A document row is only created once the whole file has reached OneDrive, so a half-finished
-- upload never shows up in anyone's document list.

create table uploads (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  category_id uuid not null references categories(id) on delete cascade,
  name        text not null,
  size_bytes  bigint not null check (size_bytes > 0),
  mime_type   text,
  sha256      text,
  tags        text[] not null default '{}',
  expires_on  date,
  upload_url  text not null,              -- the OneDrive upload session. Held by the API only, never sent to the browser.
  next_byte   bigint not null default 0,  -- how much has arrived so far
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index uploads_user_idx on uploads(user_id);
alter table uploads enable row level security;

-- Who may add files to a category:
--   staff only, Submitter or above, and only into categories they can already see.
--   Areas gated by an add-on permission (Board, Payroll) take uploads from Admins only:
--   being allowed to view payroll is not the same as being allowed to file it.
create function can_upload_to_category(p_user uuid, p_cat uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and u.kind = 'staff' and c.active
       and role_rank(u.role) >= role_rank('submitter')
       and can_see_category(p_user, p_cat)
       and (c.permission_key is null or u.role = 'admin')
    from users u, categories c where u.id = p_user and c.id = p_cat), false) $$;

-- The category list now also says whether this person can upload into each one.
drop function categories_for(uuid);
create function categories_for(p_user uuid)
returns table (id uuid, parent_id uuid, name text, restricted boolean, document_count bigint, can_upload boolean)
language sql stable set search_path = public, pg_temp as $$
  select c.id, c.parent_id, c.name, (c.permission_key is not null or c.team_only),
         (select count(*) from documents d where d.category_id = c.id and can_see_document(p_user, d.id)),
         can_upload_to_category(p_user, c.id)
  from categories c where can_see_category(p_user, c.id)
  order by c.sort, c.name $$;

-- Same lock as everything else: the API's service key only.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on uploads to service_role;
    grant execute on function can_upload_to_category(uuid, uuid), categories_for(uuid) to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on uploads from anon, authenticated;
    revoke execute on function can_upload_to_category(uuid, uuid), categories_for(uuid) from public, anon, authenticated;
  else
    revoke execute on function can_upload_to_category(uuid, uuid), categories_for(uuid) from public;
  end if;
end $$;
