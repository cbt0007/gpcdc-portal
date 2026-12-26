-- What the portal needs to build a Microsoft address for a BambooHR person: initials plus employee number.
alter table bamboo_people add column first_name text, add column middle_name text, add column last_name text, add column employee_number text;
