-- Who should hear about something. A notification only ever goes to people who are already
-- allowed to see the thing it is about, worked out by the same rules that guard the thing itself.
create function category_audience(p_cat uuid) returns setof uuid
language sql stable set search_path = public, pg_temp as $$
  select u.id from users u where u.active and can_see_category(u.id, p_cat) $$;

create function announcement_audience(p_ann uuid) returns setof uuid
language sql stable set search_path = public, pg_temp as $$
  select u.id from users u where u.active and can_see_announcement(u.id, p_ann) $$;

-- One row per device per person. If a device is handed to someone else, the newest sign-in owns it.
alter table push_subscriptions add column if not exists last_ok_at timestamptz;

do $$ declare fn text; begin
  foreach fn in array array['category_audience(uuid)', 'announcement_audience(uuid)'] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon, authenticated', fn); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', fn); end if;
  end loop;
end $$;
