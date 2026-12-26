-- The temporary password of a Microsoft account the portal created, kept (encrypted) only until the person
-- sets their own password, so an Admin can look it up again. The key is in the API settings, not in the database.
create table temp_passwords (
  user_id   uuid primary key references users(id) on delete cascade,
  cipher    text not null,
  issued_at timestamptz not null default now(),
  issued_by uuid references users(id) on delete set null
);
alter table temp_passwords enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on temp_passwords from anon, authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant all on temp_passwords to service_role; end if;
end $$;
