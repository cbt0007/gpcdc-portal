-- Outside accounts (board members, the accounting firm) are tied to their sign-in by its id,
-- not just by email, so a changed or reused email address can never pick up someone else's access.
alter table users add column auth_user_id uuid unique;
alter table users drop constraint if exists users_check;
alter table users add constraint users_kind_check check (
  (kind = 'staff' and auth_user_id is null)
  or (kind = 'outside' and entra_oid is null and bamboo_id is null and manager_id is null));

-- One open invite per email at a time. Sending a new one replaces the old link.
create unique index invites_open_email_idx on invites (lower(email)) where accepted_at is null;
