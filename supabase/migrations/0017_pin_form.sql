-- A request keeps the questions it was sent with, the same way it keeps its steps.
-- When an Admin changes a form's questions, old requests still read correctly.
alter table submissions add column form jsonb;
update submissions s set form = p.form from processes p where p.id = s.process_id;
