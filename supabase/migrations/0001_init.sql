-- GPCDC Portal, Phase 1 schema.
-- The browser never talks to this database. Only the portal API does, using the service key.
-- Row-level security is switched on for every table with no policies, so the public and
-- signed-in keys can read nothing. Permission checks live in the API and in the helper
-- functions at the bottom of this file.

create extension if not exists pgcrypto;

create type portal_role as enum ('viewer','submitter','manager','director','admin');
create type account_kind as enum ('staff','outside');
create type step_kind as enum ('approve','record');
create type approver_kind as enum ('manager','role','user');
create type submission_status as enum ('draft','in_progress','complete','rejected','cancelled');
create type step_action as enum ('submitted','approved','rejected','recorded','reassigned','failed');
create type doc_status as enum ('imported','filed','retired');
create type audience_kind as enum ('everyone','staff','role_and_above','permission','program');

-- ---------------------------------------------------------------- settings
create table org_settings (
  id            boolean primary key default true check (id),   -- single row
  org_name      text not null,
  short_name    text not null,
  tagline       text,
  color_primary text not null default '#420C41',
  color_text    text not null default '#0B1233',
  color_line    text not null default '#CBCBCB',
  storage_warn_percent int not null default 80 check (storage_warn_percent between 1 and 100),
  pending_reminder_days int not null default 2,
  timezone      text not null default 'America/Chicago',
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- people
create table users (
  id            uuid primary key default gen_random_uuid(),
  kind          account_kind not null default 'staff',
  email         text not null unique,
  display_name  text not null,
  role          portal_role not null default 'viewer',
  active        boolean not null default true,
  -- synced, read-only in the portal (owner in brackets)
  title         text,                -- BambooHR
  department    text,                -- BambooHR
  location      text,                -- BambooHR
  manager_id    uuid references users(id) on delete set null,   -- BambooHR
  employment_status text,            -- BambooHR
  entra_oid     uuid unique,         -- Entra
  bamboo_id     text unique,         -- BambooHR
  photo_item_id text,                -- Entra
  synced_at     timestamptz,
  -- portal-only
  mailing_address text,
  notify_push   boolean not null default true,
  notify_email  boolean not null default true,
  last_sign_in  timestamptz,
  created_at    timestamptz not null default now(),
  check (kind = 'staff' or (entra_oid is null and bamboo_id is null and manager_id is null))
);
create index users_manager_idx on users(manager_id);

create table permissions (                      -- add-on permissions, created by an Admin
  key         text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  name        text not null,
  description text,
  built_in    boolean not null default false,
  created_at  timestamptz not null default now()
);
create table role_permissions (
  role           portal_role not null,
  permission_key text not null references permissions(key) on delete cascade,
  primary key (role, permission_key)
);
create table user_permissions (
  user_id        uuid not null references users(id) on delete cascade,
  permission_key text not null references permissions(key) on delete cascade,
  granted_by     uuid references users(id) on delete set null,
  granted_at     timestamptz not null default now(),
  primary key (user_id, permission_key)
);

create table invites (                          -- outside users: Admin invite link, used once
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  token_hash  text not null unique,
  invited_by  uuid not null references users(id),
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  accepted_user uuid references users(id) on delete set null
);

create table push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  device     text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- managed lists
create table lists (
  key   text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  name  text not null
);
create table list_items (
  id       uuid primary key default gen_random_uuid(),
  list_key text not null references lists(key) on delete cascade,
  label    text not null,
  detail   jsonb not null default '{}',      -- e.g. vendor address, card owner, account description
  owner_id uuid references users(id) on delete set null,   -- e.g. a card assigned to a person
  active   boolean not null default true,
  sort     int not null default 0,
  unique (list_key, label)
);

-- ---------------------------------------------------------------- documents
create table categories (
  id            uuid primary key default gen_random_uuid(),
  parent_id     uuid references categories(id) on delete restrict,
  name          text not null,
  min_role      portal_role not null default 'viewer',     -- lowest staff role that can see it
  permission_key text references permissions(key) on delete set null,  -- if set, this add-on is required instead
  team_only     boolean not null default false,            -- only the owner, their manager chain, Director and Admin
  retention_months int check (retention_months > 0),
  drive_folder_id text,                                    -- OneDrive folder, kept in step by the API
  active        boolean not null default true,
  sort          int not null default 0,
  created_at    timestamptz not null default now(),
  unique (parent_id, name)
);

create table documents (
  id            uuid primary key default gen_random_uuid(),   -- links never depend on folder path
  category_id   uuid references categories(id) on delete restrict,
  name          text not null,
  status        doc_status not null default 'filed',
  drive_item_id text unique,
  size_bytes    bigint,
  mime_type     text,
  sha256        text,                                         -- duplicate detection
  tags          text[] not null default '{}',
  fields        jsonb not null default '{}',                  -- custom field values
  source        text not null default 'upload' check (source in ('upload','process','google_drive','sync','offboarding')),
  source_account text,
  uploaded_by   uuid references users(id) on delete set null,
  owner_id      uuid references users(id) on delete set null,
  submission_id uuid,
  expires_on    date,
  retain_until  date,
  created_at    timestamptz not null default now()
);
create index documents_category_idx on documents(category_id);
create index documents_sha_idx on documents(sha256);
create index documents_tags_idx on documents using gin(tags);
create index documents_expires_idx on documents(expires_on) where expires_on is not null;

create table custom_fields (
  id       uuid primary key default gen_random_uuid(),
  key      text not null unique check (key ~ '^[a-z][a-z0-9_]*$'),
  label    text not null,
  kind     text not null check (kind in ('text','number','date','choice','yes_no')),
  choices  text[],
  active   boolean not null default true
);

create table saved_views (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references users(id) on delete cascade,
  area       text not null check (area in ('documents','submissions','reports')),
  name       text not null,
  definition jsonb not null,           -- filter, columns, sort; for reports also schedule and recipients
  shared_permission text references permissions(key) on delete set null,
  shared_min_role   portal_role,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- processes and the master approval
create table workflows (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create table workflow_steps (
  id            uuid primary key default gen_random_uuid(),
  workflow_id   uuid not null references workflows(id) on delete cascade,
  position      int not null check (position > 0),
  name          text not null,
  kind          step_kind not null default 'approve',
  approver      approver_kind not null default 'manager',
  approver_role portal_role,
  approver_user uuid references users(id) on delete set null,
  condition     jsonb,                 -- e.g. {"field":"total","op":">","value":500}; null = always
  on_reject     text not null default 'to_submitter' check (on_reject in ('to_submitter','back_one_step')),
  record_fields jsonb,                 -- for 'record' steps: what the person must enter (check number, date)
  action_key    text,                  -- optional automatic action, e.g. 'bamboohr_post_clock_entry'
  unique (workflow_id, position),
  check ((approver = 'role' and approver_role is not null) or (approver = 'user' and approver_user is not null) or approver = 'manager')
);

create table processes (
  id           uuid primary key default gen_random_uuid(),
  key          text not null unique check (key ~ '^[a-z][a-z0-9_]*$'),
  name         text not null,
  description  text,
  form         jsonb not null,          -- field definitions, including repeating line items and validation rules
  filing       jsonb not null default '{}',   -- category, naming pattern, tags, retention, expiry
  workflow_id  uuid not null references workflows(id),
  submit_min_role portal_role not null default 'submitter',
  owner_id     uuid references users(id) on delete set null,   -- a Manager-built process belongs to their team
  number_prefix text,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

create sequence submission_number_seq start 1001;
create table submissions (
  id           uuid primary key default gen_random_uuid(),
  number       bigint not null unique default nextval('submission_number_seq'),
  process_id   uuid not null references processes(id),
  submitted_by uuid not null references users(id),
  status       submission_status not null default 'in_progress',
  current_step int,                      -- workflow_steps.position now waiting; null when closed
  assigned_to  uuid references users(id) on delete set null,   -- who it is waiting on
  data         jsonb not null,
  total        numeric(12,2),
  summary      text,
  dedupe_key   text,                     -- e.g. vendor|date|amount or person|time in, for the duplicate warning
  submitted_at timestamptz not null default now(),
  waiting_since timestamptz,
  closed_at    timestamptz
);
create index submissions_assigned_idx on submissions(assigned_to) where status = 'in_progress';
create index submissions_by_idx on submissions(submitted_by);
create index submissions_dedupe_idx on submissions(dedupe_key);
alter table documents add constraint documents_submission_fk foreign key (submission_id) references submissions(id) on delete set null;

create table submission_events (          -- full audit trail of who did what and when
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references submissions(id) on delete cascade,
  position      int,
  action        step_action not null,
  actor_id      uuid references users(id) on delete set null,
  comment       text,
  data          jsonb,                    -- recorded values (check number), or automatic action result
  at            timestamptz not null default now(),
  check (action <> 'rejected' or coalesce(trim(comment),'') <> '')   -- a rejection needs a reason
);
create index submission_events_sub_idx on submission_events(submission_id, at);

-- ---------------------------------------------------------------- announcements
create table announcements (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  body       text not null,
  audience   audience_kind not null default 'staff',     -- new posts default to Staff only
  audience_role portal_role,
  audience_permission text references permissions(key) on delete set null,
  audience_program text,
  pinned     boolean not null default false,
  requires_ack boolean not null default false,
  ends_on    date,
  document_id uuid references documents(id) on delete set null,
  posted_by  uuid references users(id) on delete set null,
  posted_at  timestamptz not null default now(),
  check ((audience = 'role_and_above') = (audience_role is not null)),
  check ((audience = 'permission') = (audience_permission is not null)),
  check ((audience = 'program') = (audience_program is not null))
);
create table announcement_acks (
  announcement_id uuid not null references announcements(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  at      timestamptz not null default now(),
  primary key (announcement_id, user_id)
);

-- ---------------------------------------------------------------- notifications, sync, audit
create table notifications (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null references users(id) on delete cascade,
  title     text not null,
  body      text,
  link      text,
  created_at timestamptz not null default now(),
  read_at   timestamptz
);
create index notifications_user_idx on notifications(user_id, created_at desc);

create table sync_issues (                 -- the daily check: mismatches and gaps for an Admin
  id         uuid primary key default gen_random_uuid(),
  kind       text not null,                -- 'no_manager', 'mismatch', 'write_failed'
  user_id    uuid references users(id) on delete cascade,
  detail     jsonb not null default '{}',
  found_at   timestamptz not null default now(),
  resolved_at timestamptz
);

create table audit_log (
  id        bigint generated always as identity primary key,
  actor_id  uuid references users(id) on delete set null,
  action    text not null,                 -- 'document.view', 'permission.grant', 'sign_in', ...
  entity    text,
  entity_id text,
  detail    jsonb,
  at        timestamptz not null default now()
);
create index audit_log_at_idx on audit_log(at desc);
create index audit_log_entity_idx on audit_log(entity, entity_id);

-- ---------------------------------------------------------------- permission helpers (used by the API)
create function role_rank(r portal_role) returns int language sql immutable as $$
  select array_position(enum_range(null::portal_role), r) $$;

create function has_permission(p_user uuid, p_key text) returns boolean language sql stable as $$
  select exists (select 1 from user_permissions up where up.user_id = p_user and up.permission_key = p_key)
      or exists (select 1 from users u join role_permissions rp on rp.role = u.role
                  where u.id = p_user and u.kind = 'staff' and rp.permission_key = p_key) $$;

-- true when p_boss is p_user's manager at any level
create function manages(p_boss uuid, p_user uuid) returns boolean language sql stable as $$
  with recursive chain as (
    select manager_id, 1 as depth from users where id = p_user
    union all
    select u.manager_id, c.depth + 1 from users u join chain c on u.id = c.manager_id where c.depth < 12
  ) select exists (select 1 from chain where manager_id = p_boss) $$;

create function can_see_category(p_user uuid, p_cat uuid) returns boolean language sql stable as $$
  select u.active and c.active and case
    when c.permission_key is not null then has_permission(p_user, c.permission_key)   -- add-on areas: nobody by default
    when u.kind = 'outside' then false
    else role_rank(u.role) >= role_rank(c.min_role)
  end
  from users u, categories c where u.id = p_user and c.id = p_cat $$;

create function can_see_document(p_user uuid, p_doc uuid) returns boolean language sql stable as $$
  select d.status <> 'retired'
     and (d.status <> 'imported' or u.role = 'admin')                 -- holding area is Admin-only
     and d.category_id is not null and can_see_category(p_user, d.category_id)
     and (not c.team_only or d.owner_id = p_user or u.role in ('director','admin')
          or (d.owner_id is not null and manages(p_user, d.owner_id)))
  from documents d join users u on u.id = p_user left join categories c on c.id = d.category_id
  where d.id = p_doc $$;

create function can_see_announcement(p_user uuid, p_ann uuid) returns boolean language sql stable as $$
  select (a.ends_on is null or a.ends_on >= current_date) and case a.audience
    when 'everyone' then true
    when 'staff' then u.kind = 'staff'
    when 'role_and_above' then u.kind = 'staff' and role_rank(u.role) >= role_rank(a.audience_role)
    when 'permission' then has_permission(p_user, a.audience_permission)
    when 'program' then u.kind = 'staff' and (u.location = a.audience_program or u.department = a.audience_program or u.role in ('director','admin'))
  end
  from announcements a, users u where a.id = p_ann and u.id = p_user and u.active $$;

create function can_see_submission(p_user uuid, p_sub uuid) returns boolean language sql stable as $$
  select s.submitted_by = p_user or s.assigned_to = p_user or u.role in ('director','admin')
      or (u.role = 'manager' and manages(p_user, s.submitted_by))
  from submissions s, users u where s.id = p_sub and u.id = p_user and u.active and u.kind = 'staff' $$;

-- ---------------------------------------------------------------- lock everything to the API
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
