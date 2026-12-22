-- 1. Upload sets are removed. Bulk upload only has to do two things: carry large files, and keep a
--    record of every file. Saved sets with slots and name matching went past that, so they are taken
--    back out. Nothing had been uploaded through them.
drop index if exists documents_run_slot_idx;
alter table documents drop column if exists upload_run_id, drop column if exists upload_slot_id;
alter table uploads   drop column if exists run_id, drop column if exists slot_id;
drop function if exists upload_sets_for(uuid);
drop function if exists can_manage_upload_set(uuid, uuid);
drop function if exists can_use_upload_set(uuid, uuid);
drop table if exists upload_set_runs;
drop table if exists upload_set_slots;
drop table if exists upload_sets;

-- 2. Every upload keeps who sent it and when it started, so a bulk upload can be followed file by file.
alter table uploads add column if not exists last_piece_at timestamptz;

-- 3. Search that finds things by tag. Every word typed has to appear somewhere in the document's
--    name, its tags or its category, in any order and any letter case. "payroll dec" finds a file
--    tagged "Payroll" and "December 2026".
create or replace function documents_for(p_user uuid, p_category uuid default null, p_search text default null)
returns table (id uuid, name text, category_id uuid, category_name text, tags text[], size_bytes bigint,
               uploaded_by_name text, created_at timestamptz, expires_on date)
language sql stable set search_path = public, pg_temp as $$
  select d.id, d.name, d.category_id, c.name, d.tags, d.size_bytes, u.display_name, d.created_at, d.expires_on
  from documents d join categories c on c.id = d.category_id left join users u on u.id = d.uploaded_by
  where (p_category is null or d.category_id = p_category)
    and (p_search is null or not exists (
          select 1 from unnest(regexp_split_to_array(lower(btrim(p_search)), '\s+')) as w
          where w <> ''
            and position(w in lower(d.name)) = 0
            and position(w in lower(c.name)) = 0
            and not exists (select 1 from unnest(d.tags) as t where position(w in lower(t)) > 0)))
    and can_see_document(p_user, d.id)
  order by d.created_at desc limit 500 $$;
