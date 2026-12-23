-- Who approves what, as set by Greater Peace CDC on 2026-12-22:
--   * An Admin can approve anything, including their own request.
--   * The Executive Director can approve anyone's request except their own.
--   * The Executive Director's own requests are approved by a Board Approver.
--   * Everyone else: the step's usual approver (the sender's manager, or a role), never their own.
-- Executive Director and Board Approver are add-on permissions, so they are given to a person
-- under Admin, People. A Board Approver is normally an outside account.

insert into permissions (key, name, description, built_in) values
  ('executive_director', 'Executive Director', 'Can approve anyone''s request except their own. Their own requests go to a Board Approver.', true),
  ('board_approver',     'Board Approver',     'Approves the Executive Director''s own requests.', true)
on conflict (key) do nothing;

-- Is this request waiting on this person in the ordinary way? Used for "Waiting on me" and for notifications.
-- (An Admin can act on any request, but is only told about the ones that are actually theirs.)
create function is_routed_to(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and s.status = 'in_progress' and case
      -- Approving the Executive Director's own request: Board Approvers only.
      when ws.kind = 'approve' and has_permission(s.submitted_by, 'executive_director')
        then s.submitted_by <> p_user and has_permission(p_user, 'board_approver')
      else
        -- The Executive Director can approve anyone else's.
        (ws.kind = 'approve' and s.submitted_by <> p_user and has_permission(p_user, 'executive_director'))
        -- The step's usual approver.
        or (u.kind = 'staff'
            and not (ws.kind = 'approve' and s.submitted_by = p_user)
            and case when s.assigned_to is not null then s.assigned_to = p_user
                     when ws.approver = 'role' then role_rank(u.role) >= role_rank(ws.approver_role)
                     else role_rank(u.role) >= role_rank('director') end)
      end
    from submissions s
    join processes p on p.id = s.process_id
    join workflow_steps ws on ws.workflow_id = p.workflow_id and ws.position = s.current_step
    cross join users u
    where s.id = p_sub and u.id = p_user), false) $$;

create or replace function can_act_on(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select is_routed_to(p_user, p_sub)
      or exists (select 1 from users u join submissions s on s.id = p_sub
                 where u.id = p_user and u.active and u.kind = 'staff' and u.role = 'admin' and s.status = 'in_progress') $$;

-- A Board Approver is not staff, so "staff only" comes off the outer check. Each way in still names who it is for.
create or replace function can_see_submission(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and (
         s.submitted_by = p_user
      or (u.kind = 'staff' and u.role in ('director', 'admin'))
      or (u.kind = 'staff' and u.role = 'manager' and manages(p_user, s.submitted_by))
      or has_permission(p_user, 'executive_director')
      or can_act_on(p_user, p_sub)
      or exists (select 1 from submission_events e where e.submission_id = s.id and e.actor_id = p_user))
    from submissions s cross join users u
    where s.id = p_sub and u.id = p_user), false) $$;

create or replace function step_audience(p_sub uuid) returns setof uuid
language sql stable set search_path = public, pg_temp as $$
  select u.id from users u where u.active and is_routed_to(u.id, p_sub) $$;

-- Who a request is waiting on, in words.
create function waiting_on_label(p_sub uuid) returns text
language sql stable set search_path = public, pg_temp as $$
  select case when s.status <> 'in_progress' then null
              when ws.kind = 'approve' and has_permission(s.submitted_by, 'executive_director') then 'A Board Approver'
              when au.id is not null then au.display_name
              when ws.approver = 'role' then initcap(ws.approver_role::text) || 's'
              else 'A Director or Admin (no manager on file)' end
  from submissions s
  join processes p on p.id = s.process_id
  left join users au on au.id = s.assigned_to
  left join workflow_steps ws on ws.workflow_id = p.workflow_id and ws.position = s.current_step
  where s.id = p_sub $$;

create or replace function submissions_for(p_user uuid, p_box text)
returns table (id uuid, label text, process_name text, status submission_status, summary text, total numeric,
               submitted_by_name text, submitted_at timestamptz, waiting_since timestamptz, step_name text, waiting_on text, can_act boolean)
language sql stable set search_path = public, pg_temp as $$
  select s.id, coalesce(p.number_prefix || '-', '') || s.number, p.name, s.status, s.summary, s.total,
         su.display_name, s.submitted_at, s.waiting_since, ws.name, waiting_on_label(s.id), can_act_on(p_user, s.id)
  from submissions s
  join processes p on p.id = s.process_id
  join users su on su.id = s.submitted_by
  left join workflow_steps ws on ws.workflow_id = p.workflow_id and ws.position = s.current_step
  where case p_box
          when 'mine' then s.submitted_by = p_user
          when 'waiting' then s.status = 'in_progress' and is_routed_to(p_user, s.id)
          when 'open' then s.status = 'in_progress' and can_see_submission(p_user, s.id)
          else false end
  order by case when p_box = 'mine' then s.submitted_at end desc, s.waiting_since asc nulls last
  limit 200 $$;

-- A receipt attached to a request can be opened by whoever can open the request (so a Board Approver sees what they are approving).
create or replace function can_see_document(p_user uuid, p_doc uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select d.status <> 'retired' and (
       (d.submission_id is not null and can_see_submission(p_user, d.submission_id))
    or ((d.status <> 'imported' or u.role = 'admin')
        and d.category_id is not null and can_see_category(p_user, d.category_id)
        and (not c.team_only or d.owner_id = p_user or u.role in ('director','admin')
             or (d.owner_id is not null and manages(p_user, d.owner_id)))))
  from documents d join users u on u.id = p_user left join categories c on c.id = d.category_id
  where d.id = p_doc $$;

do $$ declare fn text; begin
  foreach fn in array array['is_routed_to(uuid, uuid)', 'waiting_on_label(uuid)', 'can_act_on(uuid, uuid)', 'can_see_submission(uuid, uuid)',
                            'step_audience(uuid)', 'submissions_for(uuid, text)', 'can_see_document(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon, authenticated', fn); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', fn); end if;
  end loop;
end $$;
