-- Starting data for Greater Peace CDC. Everything here can be changed later in the Admin screen.
insert into org_settings (org_name, short_name, tagline)
values ('Greater Peace Community Development Corporation', 'Greater Peace CDC', 'Building Stronger Communities Together');

insert into permissions (key, name, description, built_in) values
  ('view_payroll_summary', 'View payroll summary', 'Payroll Summary reports: totals only', true),
  ('view_payroll_detail',  'View payroll detail',  'Cash Requirement and Payroll Register: per-employee pay, hours and tax', true),
  ('post_announcements',   'Post announcements',   'Post to the Home page', true),
  ('board_member',         'Board member',         'Board documents and board-only announcements', true),
  ('accounting_firm',      'Accounting firm',      'Finance records shared with the outside accounting firm', true);
insert into role_permissions (role, permission_key) values ('director','post_announcements'), ('admin','post_announcements');
-- Payroll permissions are given to no role on purpose. They are switched on per person, Admins included.

insert into lists (key, name) values
  ('programs','Departments and programs'), ('vendors','Vendors'), ('account_codes','Account codes'),
  ('expense_categories','Expense categories'), ('cards','Organization cards (last four digits only)'),
  ('timesheet_reasons','Timesheet adjustment reasons');
insert into list_items (list_key, label, sort) values
  ('programs','Greater Peace Community Development Corporation',1),
  ('programs','At-Risk STEM After-School Program',2),
  ('programs','Summer Educational Enrichment Program',3),
  ('programs','Youth Leadership Academy',4),
  ('programs','Child Nutrition Program',5),
  ('programs','Greater Peace Child Development Center',6),
  ('programs','Office of School Readiness (OSR)',7),
  ('timesheet_reasons','Failed to Clock In/Out',1), ('timesheet_reasons','OSR Substitution',2),
  ('timesheet_reasons','BambooHR Error',3), ('timesheet_reasons','New Employee',4),
  ('timesheet_reasons','Unpaid Timeoff',5), ('timesheet_reasons','Flex time',6);

-- Starting categories: one per program plus shared ones. Reshape freely.
insert into categories (name, sort) select label, sort from list_items where list_key = 'programs';
insert into categories (name, min_role, sort) values ('HR','manager',20), ('Finance','director',21);
insert into categories (name, permission_key, sort) values
  ('Board', 'board_member', 22),
  ('Payroll summaries', 'view_payroll_summary', 23),
  ('Payroll detail', 'view_payroll_detail', 24);
insert into categories (name, min_role, team_only, sort) values ('Receipts and request records','submitter',true,25);
insert into categories (name, min_role, sort) values ('Imported','admin',99);

-- Workflows. Steps are laid out; who approves by name is filled in later through the builder.
insert into workflows (name) values ('Manager approval, then payment'), ('Director approval, then payment'), ('Manager approval, then post to BambooHR'), ('Director approval');
insert into workflow_steps (workflow_id, position, name, kind, approver, approver_role, record_fields, action_key)
select w.id, s.position, s.name, s.kind::step_kind, s.approver::approver_kind, s.approver_role::portal_role, s.record_fields::jsonb, s.action_key
from workflows w join (values
  ('Manager approval, then payment', 1, 'Manager approval', 'approve', 'manager', null, null, null),
  ('Manager approval, then payment', 2, 'Payment recorded', 'record', 'role', 'admin', '[{"key":"reference","label":"Check number or payment reference","required":true},{"key":"paid_on","label":"Date paid","kind":"date","required":true}]', null),
  ('Director approval, then payment', 1, 'Director approval', 'approve', 'role', 'director', null, null),
  ('Director approval, then payment', 2, 'Payment recorded', 'record', 'role', 'admin', '[{"key":"reference","label":"Check number or payment reference","required":true},{"key":"paid_on","label":"Date paid","kind":"date","required":true}]', null),
  ('Manager approval, then post to BambooHR', 1, 'Manager approval', 'approve', 'manager', null, null, null),
  ('Manager approval, then post to BambooHR', 2, 'Posted to BambooHR', 'record', 'role', 'admin', null, 'bamboohr_post_clock_entry'),
  ('Director approval', 1, 'Director approval', 'approve', 'role', 'director', null, null)
) as s(wf, position, name, kind, approver, approver_role, record_fields, action_key) on s.wf = w.name;

insert into processes (key, name, description, number_prefix, workflow_id, form, filing)
select p.key, p.name, p.description, p.prefix, w.id, p.form::jsonb, p.filing::jsonb
from (values
  ('daily_expense', 'Daily Expense Report', 'Purchases made on an organization card', 'EXP', 'Manager approval, then payment',
   '{"fields":[{"key":"program","label":"Department or program","kind":"list","list":"programs","required":true,"copies_to_lines":true},{"key":"notes","label":"Comments","kind":"long_text"}],"lines":{"label":"Line","min":1,"fields":[{"key":"date","label":"Date","kind":"date","required":true},{"key":"description","label":"Description","kind":"text","required":true},{"key":"vendor","label":"Vendor","kind":"list","list":"vendors","required":true},{"key":"program","label":"Department or program","kind":"list","list":"programs"},{"key":"category","label":"Expense category","kind":"list","list":"expense_categories","required":true},{"key":"card","label":"Card","kind":"list","list":"cards","own_only":true,"required":true},{"key":"amount","label":"Amount","kind":"money","required":true},{"key":"receipt","label":"Receipt","kind":"file","required":true}]},"total":{"sum":"lines.amount"},"dedupe":["lines.vendor","lines.date","lines.amount"]}',
   '{"category":"Receipts and request records","name":"{number} Daily Expense {submitter} {date}","tags":["Expense"]}'),
  ('expense_reimbursement', 'Request for Expense Reimbursement', 'Purchases an employee paid for personally', 'RMB', 'Director approval, then payment',
   '{"fields":[{"key":"program","label":"Department or program","kind":"list","list":"programs","required":true},{"key":"reason","label":"Reason for purchase","kind":"long_text","required":true},{"key":"basis","label":"Basis","kind":"choice","choices":["Pre-approved by the Executive Director","Emergency purchase","Other"],"required":true},{"key":"basis_other","label":"Explain","kind":"text","required_when":{"field":"basis","equals":"Other"}}],"lines":{"label":"Item","min":1,"fields":[{"key":"description","label":"What was bought","kind":"text","required":true},{"key":"amount","label":"Amount","kind":"money","required":true},{"key":"receipt","label":"Receipt","kind":"file","required":true}]},"total":{"sum":"lines.amount"},"uses_profile":["mailing_address"]}',
   '{"category":"Receipts and request records","name":"{number} Reimbursement {submitter} {date}","tags":["Reimbursement"]}'),
  ('payment_request', 'Request for Payment', 'Paying a vendor', 'PAY', 'Director approval, then payment',
   '{"fields":[{"key":"vendor","label":"Pay to","kind":"list","list":"vendors","required":true},{"key":"account","label":"Account code and description","kind":"list","list":"account_codes","required":true},{"key":"payment_type","label":"Payment type","kind":"choice","choices":["Cash","Check","Credit card"],"required":true},{"key":"purpose","label":"What this purchase is for","kind":"text","required":true},{"key":"delivery","label":"Delivery","kind":"choice","choices":["Requestor to pick up check","Check to be mailed","Waiting to be billed"],"required":true},{"key":"invoice","label":"Invoice or quote","kind":"file","required":true}],"lines":{"label":"Item","min":1,"fields":[{"key":"quantity","label":"Quantity","kind":"number","required":true},{"key":"description","label":"Description","kind":"text","required":true},{"key":"unit_price","label":"Unit price","kind":"money","required":true}]},"total":{"sum_product":["lines.quantity","lines.unit_price"]},"number_label":"Voucher"}',
   '{"category":"Receipts and request records","name":"{number} Payment {vendor} {date}","tags":["Payment"]}'),
  ('timesheet_adjustment', 'Timesheet Adjustment Request', 'Correcting a missed or wrong clock-in or clock-out', 'TSA', 'Manager approval, then post to BambooHR',
   '{"fields":[{"key":"location","label":"Location","kind":"list","list":"programs","default_from_profile":"location","required":true},{"key":"time_in","label":"Time in","kind":"datetime","required":true},{"key":"time_out","label":"Time out","kind":"datetime","required":true},{"key":"hours","label":"Hours","kind":"calculated","formula":"hours_between(time_in,time_out)"},{"key":"reason","label":"Reason for adjustment","kind":"list","list":"timesheet_reasons","required":true},{"key":"comments","label":"Comments","kind":"long_text"}],"rules":[{"check":"time_out > time_in","message":"Time out has to be after time in."},{"check":"hours <= 16","message":"That is more than 16 hours. Check the dates."}],"dedupe":["submitter","time_in"],"shows_pay_period":true}',
   '{"tags":["Timesheet"]}'),
  ('profile_change', 'Profile change request', 'Correcting a detail on your employee record', 'PRF', 'Director approval',
   '{"fields":[{"key":"field","label":"What needs changing","kind":"choice","choices":["Name","Title","Department","Location","Manager","Other"],"required":true},{"key":"new_value","label":"What it should be","kind":"text","required":true},{"key":"why","label":"Reason","kind":"long_text"}]}',
   '{}')
) as p(key, name, description, prefix, wf, form, filing) join workflows w on w.name = p.wf;
