-- Bringing old files over from Google Drive.
-- A person connects a Google account, picks files and folders, and the portal copies them into
-- its own storage. Nothing in Google is changed or deleted. Every file gets a row here saying
-- where it came from, who brought it over and when, whether or not the copy worked.

-- Where a document came from outside the portal (for Google: the file's id there),
-- so the same file is never brought over twice.
alter table documents add column source_ref text;
alter table documents add column source_path text;          -- the folder it sat in at the source
create unique index documents_source_ref_idx on documents (source, source_ref) where source_ref is not null and status <> 'retired';

-- A Google account someone has connected. The key that lets the portal read it is stored
-- scrambled, is used by the API only, and is never sent to a browser.
create table google_accounts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  email         text not null,
  refresh_token text not null,
  connected_at  timestamptz not null default now(),
  unique (user_id, email)
);

-- A sign-in to Google that has been started and not finished. One use, ten minutes.
create table google_oauth_states (
  state_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table import_jobs (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references users(id) on delete cascade,
  source_account  text not null,                       -- the Google address. Kept after the account is disconnected.
  category_id     uuid not null references categories(id) on delete restrict,
  tags            text[] not null default '{}',
  status          text not null default 'running' check (status in ('running','done','stopped')),
  stop_reason     text,
  busy_until      timestamptz,                         -- one worker at a time
  created_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index import_jobs_user_idx on import_jobs(user_id, created_at desc);

create table import_items (
  id           uuid primary key default gen_random_uuid(),
  job_id       uuid not null references import_jobs(id) on delete cascade,
  kind         text not null default 'pick' check (kind in ('pick','folder','file')),
  google_id    text not null,
  name         text,
  path         text not null default '',
  mime_type    text,
  size_bytes   bigint,
  sha256       text,
  source_created  timestamptz,
  source_modified timestamptz,
  source_owner    text,
  status       text not null default 'waiting' check (status in ('waiting','working','done','skipped','failed')),
  note         text,                                   -- why it was skipped or failed, in plain words
  page_token   text,                                   -- folders: where the listing has got to
  upload_url   text,                                   -- files: the storage upload session (API only)
  upload_expires timestamptz,
  next_byte    bigint not null default 0,
  tries        int not null default 0,                 -- times Google or storage was too busy to take it
  document_id  uuid references documents(id) on delete set null,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz,
  unique (job_id, google_id)
);
create index import_items_next_idx on import_items(job_id, status, created_at);

-- Search now also finds a file by the folder it came from and the account it came from.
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
            and position(w in lower(coalesce(d.source_path, ''))) = 0
            and position(w in lower(coalesce(d.source_account, ''))) = 0
            and not exists (select 1 from unnest(d.tags) as t where position(w in lower(t)) > 0)))
    and can_see_document(p_user, d.id)
  order by d.created_at desc limit 500 $$;

-- How a job is going, counted in the database.
create function import_progress(p_job uuid)
returns table (waiting bigint, working bigint, done bigint, skipped bigint, failed bigint, bytes_done bigint)
language sql stable set search_path = public, pg_temp as $$
  select count(*) filter (where status = 'waiting'), count(*) filter (where status = 'working'),
         count(*) filter (where status = 'done' and kind = 'file'), count(*) filter (where status = 'skipped'),
         count(*) filter (where status = 'failed'),
         coalesce(sum(size_bytes) filter (where status = 'done' and kind = 'file'), 0)::bigint
  from import_items where job_id = p_job $$;

-- Takes the job for one worker for a short while. Returns false if another worker has it.
create function import_claim(p_job uuid, p_user uuid, p_seconds int) returns boolean
language plpgsql set search_path = public, pg_temp as $$
begin
  update import_jobs set busy_until = now() + make_interval(secs => p_seconds)
   where id = p_job and user_id = p_user and status = 'running' and (busy_until is null or busy_until < now());
  return found;
end $$;

alter table google_accounts enable row level security;
alter table google_oauth_states enable row level security;
alter table import_jobs enable row level security;
alter table import_items enable row level security;

do $$ declare t text; fn text; begin
  foreach t in array array['google_accounts', 'google_oauth_states', 'import_jobs', 'import_items'] loop
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon, authenticated', t); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant all on %I to service_role', t); end if;
  end loop;
  foreach fn in array array['documents_for(uuid, uuid, text)', 'import_progress(uuid)', 'import_claim(uuid, uuid, int)'] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon, authenticated', fn); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', fn); end if;
  end loop;
end $$;
