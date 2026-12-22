-- Set-returning functions the API calls. Each one returns only what the given user may see.
create function announcements_for(p_user uuid)
returns table (id uuid, title text, body text, audience audience_kind, pinned boolean, requires_ack boolean,
               posted_at timestamptz, posted_by_name text, acknowledged boolean)
language sql stable as $$
  select a.id, a.title, a.body, a.audience, a.pinned, a.requires_ack, a.posted_at, p.display_name,
         exists (select 1 from announcement_acks k where k.announcement_id = a.id and k.user_id = p_user)
  from announcements a left join users p on p.id = a.posted_by
  where can_see_announcement(p_user, a.id)
  order by a.pinned desc, a.posted_at desc $$;

create function categories_for(p_user uuid)
returns table (id uuid, parent_id uuid, name text, restricted boolean, document_count bigint)
language sql stable as $$
  select c.id, c.parent_id, c.name, (c.permission_key is not null or c.team_only),
         (select count(*) from documents d where d.category_id = c.id and can_see_document(p_user, d.id))
  from categories c where can_see_category(p_user, c.id)
  order by c.sort, c.name $$;

create function documents_for(p_user uuid, p_category uuid default null, p_search text default null)
returns table (id uuid, name text, category_id uuid, category_name text, tags text[], size_bytes bigint,
               uploaded_by_name text, created_at timestamptz, expires_on date)
language sql stable as $$
  select d.id, d.name, d.category_id, c.name, d.tags, d.size_bytes, u.display_name, d.created_at, d.expires_on
  from documents d join categories c on c.id = d.category_id left join users u on u.id = d.uploaded_by
  where (p_category is null or d.category_id = p_category)
    and (p_search is null or d.name ilike '%' || p_search || '%' or p_search = any(d.tags))
    and can_see_document(p_user, d.id)
  order by d.created_at desc limit 500 $$;

create function permissions_for(p_user uuid) returns setof text language sql stable as $$
  select p.key from permissions p where has_permission(p_user, p.key) order by 1 $$;

-- Everything above is for the API's service key only.
revoke execute on all functions in schema public from public, anon, authenticated;
