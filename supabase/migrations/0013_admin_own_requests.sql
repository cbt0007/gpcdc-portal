-- An Admin may approve their own request. Everyone else still cannot approve their own.
-- The step still has to be one the Admin could act on anyway (assigned to them, or waiting on their role).
create or replace function can_act_on(p_user uuid, p_sub uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select u.active and u.kind = 'staff' and s.status = 'in_progress'
       and not (ws.kind = 'approve' and s.submitted_by = p_user and u.role <> 'admin')
       and case when s.assigned_to is not null then s.assigned_to = p_user
                when ws.approver = 'role' then role_rank(u.role) >= role_rank(ws.approver_role)
                else role_rank(u.role) >= role_rank('director') end
    from submissions s
    join processes p on p.id = s.process_id
    join workflow_steps ws on ws.workflow_id = p.workflow_id and ws.position = s.current_step
    cross join users u
    where s.id = p_sub and u.id = p_user), false) $$;
