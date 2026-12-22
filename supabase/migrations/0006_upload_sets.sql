-- Upload sets: a saved list of files that get uploaded together on a regular basis,
-- such as the six payroll reports after each payroll run. Each slot knows where its file is
-- filed, what it is called and how it is tagged, so the person only picks the files.

create table upload_sets (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  description text,
  period_hint text,                         -- what to type for the period, e.g. "Pay period end date"
  owner_id    uuid references users(id) on delete set null,   -- null = belongs to the organization (Admins manage it)
  min_role    portal_role,                  -- if set, staff at this role or above can also use it
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table upload_set_slots (
  id           uuid primary key default gen_random_uuid(),
  set_id       uuid not null references upload_sets(id) on delete cascade,
  position     int not null check (position > 0),
  label        text not null,               -- "Payroll Summary, General"
  category_id  uuid not null references categories(id) on delete restrict,
  match_words  text[] not null default '{}',-- words in the picked file's name that point to this slot
  tags         text[] not null default '{}',
  required     boolean not null default true,
  name_pattern text not null default '{label} {period}',
  unique (set_id, position),
  unique (set_id, label)
);

create table upload_set_runs (
  id           uuid primary key default gen_random_uuid(),
  set_id       uuid not null references upload_sets(id) on delete cascade,
  run_by       uuid not null references users(id) on delete cascade,
  period_label text not null,
  started_at   timestamptz not null default now(),
  completed_at timestamptz
);
create index upload_set_runs_set_idx on upload_set_runs(set_id, started_at desc);

alter table uploads   add column run_id uuid references upload_set_runs(id) on delete cascade,
                      add column slot_id uuid references upload_set_slots(id) on delete cascade;
alter table documents add column upload_run_id uuid references upload_set_runs(id) on delete set null,
                      add column upload_slot_id uuid references upload_set_slots(id) on delete set null;
-- One file per slot per run.
create unique index documents_run_slot_idx on documents(upload_run_id, upload_slot_id) where upload_run_id is not null and status <> 'retired';

alter table upload_sets enable row level security;
alter table upload_set_slots enable row level security;
alter table upload_set_runs enable row level security;

-- Who can see and run a set: its owner, Directors and Admins, and staff at the set's minimum role.
-- Running it still checks every slot: a file only goes into a category the person may upload to.
create function can_use_upload_set(p_user uuid, p_set uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and u.kind = 'staff' and s.active
       and (s.owner_id = p_user or u.role in ('director','admin')
            or (s.min_role is not null and role_rank(u.role) >= role_rank(s.min_role)))
    from users u, upload_sets s where u.id = p_user and s.id = p_set), false) $$;

-- Who can change a set: its owner, or an Admin.
create function can_manage_upload_set(p_user uuid, p_set uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and u.kind = 'staff' and (u.role = 'admin' or (s.owner_id = p_user and role_rank(u.role) >= role_rank('manager')))
    from users u, upload_sets s where u.id = p_user and s.id = p_set), false) $$;

create function upload_sets_for(p_user uuid)
returns table (id uuid, name text, description text, period_hint text, can_manage boolean,
               last_period text, last_run_at timestamptz, last_run_by text)
language sql stable set search_path = public, pg_temp as $$
  select s.id, s.name, s.description, s.period_hint, can_manage_upload_set(p_user, s.id), r.period_label, r.completed_at, ru.display_name
  from upload_sets s
  left join lateral (select * from upload_set_runs x where x.set_id = s.id and x.completed_at is not null order by x.completed_at desc limit 1) r on true
  left join users ru on ru.id = r.run_by
  where can_use_upload_set(p_user, s.id)
  order by s.name $$;

do $$ declare fn text; begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on upload_sets, upload_set_slots, upload_set_runs to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on upload_sets, upload_set_slots, upload_set_runs from anon, authenticated;
  end if;
  foreach fn in array array['can_use_upload_set(uuid, uuid)', 'can_manage_upload_set(uuid, uuid)', 'upload_sets_for(uuid)'] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon, authenticated', fn); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', fn); end if;
  end loop;
end $$;

-- Starting sets. Change or remove them in the portal.
insert into upload_sets (name, description, period_hint) values
  ('Payroll run', 'The six BambooHR payroll reports, filed after each payroll.', 'Pay period end date, for example 2026-12-19'),
  ('CACFP monthly backup', 'Backup copy of the monthly CACFP file. Stored only; nothing is read from it.', 'Month, for example 2026-12');

insert into upload_set_slots (set_id, position, label, category_id, match_words, tags)
select s.id, v.position, v.label, c.id, v.words, v.tags
from (values
  ('Payroll run', 1, 'Payroll Summary, General',  'Payroll summaries', array['summary','general'],  array['Payroll','Summary','General']),
  ('Payroll run', 2, 'Payroll Summary, OSR',      'Payroll summaries', array['summary','osr'],      array['Payroll','Summary','OSR']),
  ('Payroll run', 3, 'Payroll Summary, YTD',      'Payroll summaries', array['summary','ytd'],      array['Payroll','Summary','YTD']),
  ('Payroll run', 4, 'Payroll Register, General', 'Payroll detail',    array['register','general'], array['Payroll','Register','General']),
  ('Payroll run', 5, 'Payroll Register, OSR',     'Payroll detail',    array['register','osr'],     array['Payroll','Register','OSR']),
  ('Payroll run', 6, 'Cash Requirement, YTD',     'Payroll detail',    array['cash','requirement'], array['Payroll','Cash Requirement','YTD']),
  ('CACFP monthly backup', 1, 'CACFP monthly file', 'Child Nutrition Program', array['cacfp'],      array['CACFP','Backup'])
) as v(set_name, position, label, category, words, tags)
join upload_sets s on s.name = v.set_name
join categories c on c.name = v.category and c.parent_id is null;
