-- The portal must never be left with nobody able to manage it. The database itself refuses any
-- change that would remove, demote or switch off the last active Admin, whatever asked for it.
create function keep_one_admin() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.kind = 'staff' and old.role = 'admin' and old.active
     and (tg_op = 'DELETE' or new.role <> 'admin' or not new.active or new.kind <> 'staff')
     and not exists (select 1 from users where id <> old.id and kind = 'staff' and role = 'admin' and active) then
    raise exception 'The portal needs at least one Admin.' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger users_keep_one_admin before update or delete on users for each row execute function keep_one_admin();

do $$ begin
  revoke execute on function keep_one_admin() from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function keep_one_admin() from anon, authenticated; end if;
end $$;
