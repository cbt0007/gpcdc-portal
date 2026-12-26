-- Shortcut buttons on the Home page. The first four are the portal's main jobs; an Admin can add, rename, reorder or remove any of them.
create table home_shortcuts (
  id         uuid primary key default gen_random_uuid(),
  label      text not null check (length(label) between 1 and 40),
  kind       text not null check (kind in ('page', 'link')),
  target     text not null check (length(target) between 1 and 500),   -- a portal page, or an https address
  audience   text not null default 'staff' check (audience in ('everyone', 'staff', 'manager', 'director', 'admin')),
  position   int not null default 0,
  created_at timestamptz not null default now()
);
insert into home_shortcuts (label, kind, target, audience, position) values
  ('Start a request',   'page', 'requests:new',     'staff',    1),
  ('Waiting on me',     'page', 'requests',         'staff',    2),
  ('Upload a document', 'page', 'documents:upload', 'staff',    3),
  ('Find a document',   'page', 'documents',        'everyone', 4);

alter table home_shortcuts enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on home_shortcuts from anon, authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant all on home_shortcuts to service_role; end if;
end $$;
