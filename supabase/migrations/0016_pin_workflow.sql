-- A request keeps the approval steps it was sent under. When an Admin changes a form's steps,
-- requests already in progress finish on the old steps and new requests use the new ones.
alter table submissions add column workflow_id uuid references workflows(id);
update submissions s set workflow_id = p.workflow_id from processes p where p.id = s.process_id;

create or replace function is_routed_to(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and s.status = 'in_progress' and case
      when ws.kind = 'approve' and has_permission(s.submitted_by, 'executive_director')
        then s.submitted_by <> p_user and has_permission(p_user, 'board_approver')
      else
        (ws.kind = 'approve' and s.submitted_by <> p_user and has_permission(p_user, 'executive_director'))
        or (u.kind = 'staff'
            and not (ws.kind = 'approve' and s.submitted_by = p_user)
            and case when s.assigned_to is not null then s.assigned_to = p_user
                     when ws.approver = 'role' then role_rank(u.role) >= role_rank(ws.approver_role)
                     else role_rank(u.role) >= role_rank('director') end)
      end
    from submissions s
    join processes p on p.id = s.process_id
    join workflow_steps ws on ws.workflow_id = coalesce(s.workflow_id, p.workflow_id) and ws.position = s.current_step
    cross join users u
    where s.id = p_sub and u.id = p_user), false) $$;

create or replace function waiting_on_label(p_sub uuid) returns text
language sql stable set search_path = public, pg_temp as $$
  select case when s.status <> 'in_progress' then null
              when ws.kind = 'approve' and has_permission(s.submitted_by, 'executive_director') then 'A Board Approver'
              when au.id is not null then au.display_name
              when ws.approver = 'role' then initcap(ws.approver_role::text) || 's'
              else 'A Director or Admin (no manager on file)' end
  from submissions s
  join processes p on p.id = s.process_id
  left join users au on au.id = s.assigned_to
  left join workflow_steps ws on ws.workflow_id = coalesce(s.workflow_id, p.workflow_id) and ws.position = s.current_step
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
  left join workflow_steps ws on ws.workflow_id = coalesce(s.workflow_id, p.workflow_id) and ws.position = s.current_step
  where case p_box
          when 'mine' then s.submitted_by = p_user
          when 'waiting' then s.status = 'in_progress' and is_routed_to(p_user, s.id)
          when 'open' then s.status = 'in_progress' and can_see_submission(p_user, s.id)
          else false end
  order by case when p_box = 'mine' then s.submitted_at end desc, s.waiting_since asc nulls last
  limit 200 $$;
