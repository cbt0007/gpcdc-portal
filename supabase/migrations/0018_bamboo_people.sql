-- Everyone in BambooHR, current and former, as of the last sync.
-- BambooHR accounts are opened with a personal email, so they cannot be matched to Microsoft
-- accounts by email. An Admin connects each person once (users.bamboo_id); after that a sync
-- keeps the connected person's title, department, location and manager in step.
create table bamboo_people (
  bamboo_id            text primary key,
  name                 text not null,
  email                text,                 -- whatever BambooHR holds, shown to Admins only to tell people apart
  title                text,
  department           text,
  location             text,
  supervisor_bamboo_id text,
  active               boolean not null default true,
  synced_at            timestamptz not null default now()
);
alter table bamboo_people enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on bamboo_people from anon, authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant all on bamboo_people to service_role; end if;
end $$;
