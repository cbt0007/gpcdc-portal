-- Requests: a person fills in a form, it goes through its approval steps, and everyone
-- involved can see where it is. The rules for who may act and who may look live here,
-- next to the data, so every screen and every notification uses the same ones.

-- A sender taking a request back is its own kind of event.
alter type step_action add value if not exists 'cancelled';

-- For the "this looks like one you already sent" warning. One entry per line item.
alter table submissions add column dedupe_keys text[] not null default '{}';
create index submissions_dedupe_keys_idx on submissions using gin(dedupe_keys);

-- May this person act on the step this request is waiting at?
--   Nobody approves their own request.
--   Assigned to a person: only that person.
--   Waiting on a role: anyone at that role or above.
--   Waiting on "the submitter's manager" when no manager is on file: a Director or Admin.
create function can_act_on(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and u.kind = 'staff' and s.status = 'in_progress'
       and not (ws.kind = 'approve' and s.submitted_by = p_user)
       and case when s.assigned_to is not null then s.assigned_to = p_user
                when ws.approver = 'role' then role_rank(u.role) >= role_rank(ws.approver_role)
                else role_rank(u.role) >= role_rank('director') end
    from submissions s
    join processes p on p.id = s.process_id
    join workflow_steps ws on ws.workflow_id = p.workflow_id and ws.position = s.current_step
    cross join users u
    where s.id = p_sub and u.id = p_user), false) $$;

-- May this person open this request? The person who sent it, whoever it is waiting on,
-- anyone who has already acted on it, a Manager for their own team, and Directors and Admins.
-- (Replaces the first version, which did not know about steps that wait on a role.)
create or replace function can_see_submission(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and u.kind = 'staff' and (
         s.submitted_by = p_user
      or u.role in ('director', 'admin')
      or (u.role = 'manager' and manages(p_user, s.submitted_by))
      or can_act_on(p_user, p_sub)
      or exists (select 1 from submission_events e where e.submission_id = s.id and e.actor_id = p_user))
    from submissions s cross join users u
    where s.id = p_sub and u.id = p_user), false) $$;

-- Everyone who could act on the current step. These are the people who get notified.
create function step_audience(p_sub uuid) returns setof uuid
language sql stable set search_path = public, pg_temp as $$
  select u.id from users u where u.active and u.kind = 'staff' and can_act_on(u.id, p_sub) $$;

-- The lists on the Requests screen: 'mine', 'waiting' (on me), 'open' (everything in progress I may see).
create function submissions_for(p_user uuid, p_box text)
returns table (id uuid, label text, process_name text, status submission_status, summary text, total numeric,
               submitted_by_name text, submitted_at timestamptz, waiting_since timestamptz, step_name text, waiting_on text, can_act boolean)
language sql stable set search_path = public, pg_temp as $$
  select s.id, coalesce(p.number_prefix || '-', '') || s.number, p.name, s.status, s.summary, s.total,
         su.display_name, s.submitted_at, s.waiting_since, ws.name,
         case when s.status <> 'in_progress' then null
              when au.id is not null then au.display_name
              when ws.approver = 'role' then initcap(ws.approver_role::text) || 's'
              else 'A Director or Admin (no manager on file)' end,
         can_act_on(p_user, s.id)
  from submissions s
  join processes p on p.id = s.process_id
  join users su on su.id = s.submitted_by
  left join users au on au.id = s.assigned_to
  left join workflow_steps ws on ws.workflow_id = p.workflow_id and ws.position = s.current_step
  where case p_box
          when 'mine' then s.submitted_by = p_user
          when 'waiting' then s.status = 'in_progress' and can_act_on(p_user, s.id)
          when 'open' then s.status = 'in_progress' and can_see_submission(p_user, s.id)
          else false end
  order by case when p_box = 'mine' then s.submitted_at end desc, s.waiting_since asc nulls last
  limit 200 $$;

do $$ declare fn text; begin
  foreach fn in array array['can_act_on(uuid, uuid)', 'can_see_submission(uuid, uuid)', 'step_audience(uuid)', 'submissions_for(uuid, text)'] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon, authenticated', fn); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', fn); end if;
  end loop;
end $$;
