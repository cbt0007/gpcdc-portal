-- Staff offboarding: one request per person leaving. After approval it walks an Admin through the
-- steps in order. Each step has to be marked done before the next one opens, so the license cannot
-- be removed before the mailbox and files have been dealt with.
insert into workflows (name) values ('Offboarding');
insert into workflow_steps (workflow_id, position, name, kind, approver, approver_role, record_fields)
select w.id, s.position, s.name, s.kind::step_kind, 'role', s.role::portal_role, s.fields::jsonb
from workflows w, (values
  (1, 'Director approval', 'approve', 'director', null),
  (2, 'Ended in BambooHR', 'record', 'admin', '[{"key":"ended_on","label":"Termination date entered in BambooHR","kind":"date","required":true}]'),
  (3, 'Sign-in blocked', 'record', 'admin', '[{"key":"blocked_on","label":"Date sign-in was blocked in Microsoft 365","kind":"date","required":true}]'),
  (4, 'Mailbox converted to shared', 'record', 'admin', '[{"key":"mailbox_access","label":"Who has access to the shared mailbox","required":true}]'),
  (5, 'OneDrive files copied', 'record', 'admin', '[{"key":"files_copied_to","label":"Where the files were copied","required":true}]'),
  (6, 'License removed', 'record', 'admin', '[{"key":"license_removed_on","label":"Date the license was removed","kind":"date","required":true}]')
) as s(position, name, kind, role, fields)
where w.name = 'Offboarding';

insert into processes (key, name, description, number_prefix, workflow_id, submit_min_role, form, filing)
select 'staff_offboarding', 'Staff offboarding', 'Someone is leaving: close out their accounts in the right order', 'OFF', w.id, 'manager',
  '{"fields":[
     {"key":"person","label":"Who is leaving","kind":"text","required":true},
     {"key":"work_email","label":"Their work email","kind":"text","required":true},
     {"key":"last_day","label":"Last working day","kind":"date","required":true},
     {"key":"program","label":"Department or program","kind":"list","list":"programs","required":true},
     {"key":"mailbox","label":"What should happen to their mailbox","kind":"choice","choices":["Convert to a shared mailbox","Forward to someone, then close","Close it"],"required":true},
     {"key":"mailbox_to","label":"Who should get access or the forwarded mail","kind":"text","required_when":{"field":"mailbox","equals":"Convert to a shared mailbox"}},
     {"key":"files_to","label":"Who should get their OneDrive files","kind":"text","required":true},
     {"key":"equipment","label":"Equipment and keys to collect","kind":"long_text"},
     {"key":"notes","label":"Anything else","kind":"long_text"}],
    "dedupe":["work_email"]}'::jsonb,
  '{"tags":["Offboarding"]}'::jsonb
from workflows w where w.name = 'Offboarding';
