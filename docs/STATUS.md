# Status

Last updated: December 22, 2026

## Built and checked

| Piece | State | How it was checked |
| --- | --- | --- |
| Database schema: people, roles, add-on permissions, managed lists, categories, documents, processes, workflows, submissions, announcements, notifications, sync issues, audit log | Done | Run on a local PostgreSQL 16; visibility rules tested with sample staff, a manager chain and an outside board account |
| Starting data: seven programs, starting categories, five add-on permissions, four workflows, five processes (the four forms plus profile change) | Done | Loaded on the same test database |
| Database live in the CDC's Supabase project (migrations 0001 to 0004) | Done | 23 tables, all locked; the API's service key can read and write; the public and signed-in keys can read nothing and call nothing |
| API: sign-in check on every request, role and permission lookup, first sign-in profile, bootstrap Admin | Written, compiles | Not yet run against the real tenant or Supabase project |
| API endpoints: me, announcements (list, post, acknowledge, remove), categories, documents (list, search) | Written, compiles | Same |
| Web app: Microsoft sign-in, Home with announcements and posting, Documents browse and search, Profile, installable | Written, builds | Same |
| Deploy workflow for Azure Static Web Apps | Written | Not yet run |

## Not built yet (Phase 1)

- Category reordering
- Email as a backup for notifications; password-reset email for outside accounts
- OneDrive folder sync

Built since this list was first written: admin screens, outside accounts, notifications, Google Drive import (each has its own section below).

## Later phases

- Phase 2: process and workflow builder screens, submitting and approving, reminders, retention,
  reports, BambooHR and Entra sync, staff offboarding
- Phase 3: AI search and analysis, payroll report import
- Phase 4: church install

## Known decisions baked in

- Payroll permissions are given to no role by default, Admins included.
- New announcements default to Staff only.
- Imported files sit in an Admin-only holding area until filed.
- A rejection cannot be saved without a reason.

## File storage (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| Upload to OneDrive in pieces through the API, with progress, retry and cancel | Built | Upload logic run against a stand-in for OneDrive: a 6.4 MB file in three pieces arrived byte for byte. Not yet run against the real OneDrive. |
| Many files at once (bulk upload), one after another | Built | Web app builds. Not yet clicked through against live services. |
| "Already in the portal" warning before uploading the same file twice | Built | Same |
| Open or download a file, permission-checked, written to the audit log | Built | Same |
| Who can upload where: Submitter and above, into categories they can see; add-on areas (Board, Payroll) take uploads from Admins who hold that add-on | Built | Run on a test database for all five roles, an outside user and a switched-off account |
| Storage use for Admins, with the 80% warning | API built | No screen yet; arrives with the admin screens |
| Database changes `0005` to `0012` | Live in Supabase | 28 tables, all locked |
| Large files: sent in pieces, up to 2 GB each by default (`MAX_UPLOAD_MB`). If the connection drops, "Carry on" picks up from the last piece that arrived. | Built | Piece-by-piece logic run against a stand-in for OneDrive. Carry-on not yet run against live services. |
| Every file tracked: one record per file with who uploaded it, when, size, fingerprint, category and tags; every upload and every open in the audit log | Built | |
| Tags at upload: tags for the whole batch plus tags for a single file; nothing uploads until the person presses Upload | Built | Web app builds |
| Search by tag: every word typed must appear in the name, a tag or the category, any order, any letter case | Live in Supabase (`0007`) | Run on a test database, including permission limits and odd characters |
| Saved upload sets (`0006`) | Removed in `0007` | Went past what bulk upload needs. Tables and screens taken back out; nothing had been uploaded through them. |
| Google Drive import | Built, see below. Google Cloud project created by Chris 2026-12-22 under `gpcdc2000.hr@gmail.com`. Client not created yet (needs the site address). | |
| Connecting the real OneDrive (README step 8) | Not done | Needs Azure for the client secret's home |

## Admin screens (added 2026-12-22)

Admins get an Admin tab. Everyone else never sees it, and the API refuses the requests anyway.

| Piece | Status | Checked how |
| --- | --- | --- |
| People: role, add-on permissions per person, switch an account off or on | Built | Clicked through in a phone-sized browser against a stand-in for the API |
| The last Admin cannot be demoted, switched off or removed | Built, live in Supabase (`0008`) | Refused by the database itself on a test database: demote, switch off and delete all blocked until a second Admin exists |
| Permissions: make a new add-on, choose which roles get one automatically | Built | Clicked through |
| Categories: add, rename, who can see it, own-files-only, keep-for months, switch off | Built | Clicked through |
| Lists: add items, switch items off (programs, vendors, account codes, expense categories, cards, timesheet reasons) | Built | Clicked through, including adding the same item twice |
| Storage: how full the OneDrive is, with the 80% warning | Built | Clicked through with a stand-in at 83% |
| Activity: the 200 most recent actions, including every upload and every file opened | Built | Clicked through |
| Upload screen | Checked | The click-through found and fixed a bug where picked files vanished from the list before they could be uploaded. Four files run: one large, one with a dropped connection carried on from 82%, one duplicate, one small. |

Not in the admin screens yet: editing organization settings (name, colors, warning level), reordering categories, building processes and workflows.

## Outside accounts (added 2026-12-22)

For board members, the accounting firm and anyone else without a CDC work account.

| Piece | Status | Checked how |
| --- | --- | --- |
| Admin makes an invite link for one email (Admin, People). Shown once, works once, no expiry. A new invite replaces an unused one. | Built | Clicked through in a phone-sized browser against a stand-in for the API |
| The person opens the link, sets their own name and password (12 characters or more), and is signed in | Built | Clicked through: used or cancelled link refused, mismatched passwords caught before anything is sent, good link accepted |
| The account starts with no access. An Admin ticks its add-on permissions under People. | Built | Outside account lands on Home with Home, Documents and Profile only |
| Outside sign-in with email and password, checked by the portal API. The browser never talks to the sign-in service. | Built | Wrong password refused with one message for every kind of miss; right password signs in; stays signed in after a reload; the password is not kept on the device |
| Forgotten password: an Admin sends a new invite link, which sets a new password on the same account | Built | Logic only |
| Outside accounts are matched by sign-in id, not email; staff emails cannot be invited; one open invite per email | Live in Supabase (`0009`) | Run on a test database |
| Against the real sign-in service (Supabase Auth) | Not checked | Needs the deployed API and its service key |

One setting to change in Supabase before going live: Authentication, Sign In / Providers, turn off "Allow new users to sign up". The portal creates outside accounts itself, so nobody should be able to register on their own. A self-registered sign-in would have no portal account behind it and would be refused anyway; this closes the door properly.

## Notifications (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| "New for you" on Home: every notification is listed in the portal, with Mark all as read | Built | Clicked through in a phone-sized browser against a stand-in for the API |
| Push to phones and computers, switched on per device under Profile, with Send a test | Built | Sending logic tested with a stand-in push service: delivered, device gone (forgotten), service busy (kept). Service worker tested: shows the notice, opens the right page on tap. Not yet sent to a real phone. |
| iPhone and iPad: Profile explains Add to Home Screen first | Built | Wording only; needs a real iPhone |
| New announcement notifies the people it is for, and only them | Built | Audience run on a test database |
| After an upload: "Tell people who can see <category>" | Built | Audience run on a test database: a Board notice reaches only people with the Board add-on |
| A notification can only open a page inside the portal | Built | Tested: an outside link is replaced with the Home page |
| Email as a backup when push is off | Not built | Needs the portal mailbox connected (Azure) |
| Approval notifications | Not built | Arrive with processes and approvals (Phase 2) |
| Database change `0010` | Live in Supabase | |

## Google Drive import (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| Connect a Google account, read-only. The Google key is stored scrambled and never sent to a browser | Built | Run end to end against stand-ins for Google and OneDrive with a real database: forged, reused and late returns from Google refused |
| Browse My Drive and Shared with me, tick files and folders, or everything | Built | Same run, plus clicked through at phone size |
| Copy in pieces through the portal, any size up to the upload limit, carrying on after a stop or a dropped connection | Built | Same run, one unit of work per request: an 8 MB file sent in 3 pieces across separate requests, stopped halfway and resumed, matched byte for byte |
| Google Docs, Sheets and Slides arrive as Word, Excel and PowerPoint; Drawings as PDF | Built | Same run (Docs). Sheets, Slides and Drawings use the same path and were not run separately |
| Every file tracked: Google account, folder, original dates, owner, who brought it over, when. Tagged with the account and the person's tags | Built | Same run |
| Search finds imported files by Google folder and account as well as name and tag | Built | Same run |
| Nothing copied twice: same Google file, or same content already in the portal, is skipped | Built | Same run: importing all of My Drive after a partial import copied nothing new |
| Files that cannot be copied are listed with a plain reason (forms, shortcuts, empty, download turned off, gone, too large) | Built | Same run |
| Google busy: waits and retries, sets a file aside after five tries. Google permission ended: stops, says to reconnect, Carry on finishes | Built | Same run |
| Filing follows the upload rule for the chosen category. One person cannot see or drive another person's account or import | Built | Same run |
| Disconnect cancels the permission at Google and deletes the stored key | Built | Same run |
| Against real Google and real OneDrive | Not checked | Needs the live site, the Google client and the four settings |
| Database change `0011` | Live in Supabase | |

## Requests and approvals (Phase 2, added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| Five forms from their definitions: Daily Expense Report, Request for Expense Reimbursement, Request for Payment, Timesheet Adjustment Request, Profile change request | Built | Each sent end to end through the real API against a real database |
| Form checking on the server: required fields, real dates, money to the cent, list choices, "explain if Other", time-out after time-in, 16-hour limit, hours and totals worked out by the portal | Built | Unit tests plus the end-to-end run |
| Receipts and invoices attached from the phone, tied to the request and tagged with its number | Built | End-to-end run; clicked through at phone size |
| "This looks the same as EXP-1001" warning before a duplicate is sent | Built | End-to-end run |
| One approval process for every form. Rules set 2026-12-22: an Admin can approve anything, their own included (logged as `request.approved_own`); the Executive Director can approve anyone's but their own; the Executive Director's own go to a Board Approver; everyone else goes to the step's usual approver and never approves their own | Built | End-to-end run through the real API: for a staff request, the Executive Director's request and an Admin's request, who could act, who was refused and who was notified |
| Executive Director and Board Approver are add-on permissions given under Admin, People. A Board Approver can be an outside account: they get a Requests tab with only what is waiting on them, and can open the receipts on those requests | Built | Same run |
| Record steps (check number and date paid) | Built | End-to-end run |
| Send back with a reason, cancel, Admin "hand to someone else" for stuck requests | Built | End-to-end run |
| Lists: Waiting on me, Sent by me, All open (with who each one is waiting on and for how many days) | Built | End-to-end run; clicked through |
| Notifications at every hand-off, with no amounts in the text | Built | End-to-end run checked who was and was not notified |
| Posting an approved timesheet adjustment to BambooHR | Built, see BambooHR below | |
| Writing an approved profile change to BambooHR | Not built | Same |
| A PDF copy of each finished request, filed in Documents with its receipts: what was sent, the total, the attachments and the full trail, on Letter paper | Built | Sample rendered and read; end-to-end run against stand-in storage and a real database, including storage being down at the moment of completion and the retry button |
| Staff offboarding: Director approval, then five close-out steps an Admin marks done in order (BambooHR, sign-in blocked, mailbox to shared, OneDrive copied, license removed last) | Built | End-to-end run: steps only open one at a time, each needs its detail, license removal cannot be recorded early. The steps are a checklist: the Admin still does each one in Microsoft 365 and BambooHR by hand |
| Admin, People: set each person's manager. Admin, Lists: tie a card to one person | Built | End-to-end run through the API (self, loops and outside accounts refused). Clicked through at phone size |
| Admin, Forms: for each form, who can send it, switch it on or off, and a step builder (add, remove, reorder; approval or task; goes to the sender's manager, a role or a named person; only above or below an amount; what to enter at a task step; where a sent-back request goes) | Built | End-to-end run through the API: a request sent before a change finished on its old steps, new requests used the new ones, the amount rule skipped and applied correctly. Clicked through at phone size |
| Admin, Forms: questions builder (add, remove, reorder, reword; short or long answer, date, date and time, number, dollar amount, choices, pick from a list, file or photo; required or not), for the form and for its repeating lines | Built | End-to-end run through the API; clicked through at phone size |
| A question another part of the form depends on (a total, a rule, the duplicate check, a worked-out value) can be reworded but not removed or retyped | Built | Unit tests and the end-to-end run |
| New form: an Admin names it; it starts switched off with one question and one approval step, gets its own number prefix, and is built out with the two builders | Built | End-to-end run: created, built, switched on, sent, approved |
| A request keeps the questions it was sent with, so changing a form never garbles old requests | Built | End-to-end run |
| Adding a repeating-lines section, a total, or an automatic rule to a form from the screen | Not built | The six built-in forms have theirs; a new form is header questions only |
| Managers building forms for their own team | Not built | Admin-only for now |
| Vendors, expense categories, account codes and cards | Empty | An Admin adds them under Admin, Lists. Daily Expense and Request for Payment cannot be sent until they exist. |
| Database changes `0012` to `0017` | Live in Supabase | |

## Computer layout (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| From 960 px wide: plum side menu with the signed-in person at the foot, wider page, lists in columns, form line items in columns, a request's details beside its approve box and history | Built | Every screen captured at 1440, 1024 and 960 px wide with nothing running off the side; side menu stays put while the page scrolls |
| Phone layout unchanged below 960 px | Built | The phone click-throughs rerun after the change |

## Documents table and saved views (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| Documents as a table on a computer (name, category, tags, added, size, added by); click a heading to sort, again to reverse. The same list as cards with a Sort by menu on a phone | Built | Clicked through at both sizes |
| Saved views: a person's own shortcut to a category, a search and a sort order. Same name replaces; up to 30; only the owner sees or deletes them | Built | Run through the API against a real database; clicked through at both sizes |
| Sharing a view with a role or group | Not built | Views are personal for now |

## Organization settings (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| Admin, Settings: organization name, short name, tagline, main color, text color, storage warning level, days before a waiting request is flagged | Built | Run through the API against a real database; clicked through on a computer: the whole portal took a new name and color on save |
| A main color too light for white text, or a text color too light for a white page, is refused | Built | Unit tests; clicked through |
| Logo, app icon, sign-in screen art and web address | Part of the install | These are files and settings in the build. A second install (the church) supplies its own |

## BambooHR (added 2026-12-22)

| Piece | Status | Checked how |
| --- | --- | --- |
| Admin, BambooHR: Sync now copies title, department, location and manager into the portal, matching people by work email. Nobody is switched off and nothing is changed in BambooHR | Built | Run end to end against a stand-in for BambooHR with a real database |
| After a sync, a list of what needs a person: no match in BambooHR, manager not in the portal yet, inactive in BambooHR but still on in the portal | Built | Same run |
| Timesheet Adjustment, last step: Post to BambooHR adds the approved time to the person's timesheet (two entries for an overnight shift). If BambooHR refuses, the request stays put and says why. "I entered it by hand" is the way round | Built | Same run: refusal, retry, overnight, by hand, person not linked |
| Without the BambooHR key the portal behaves as before | Built | Same run |
| Against the real BambooHR | Not checked | Needs the key in Azure. The employee list uses BambooHR's custom report call, which BambooHR says it will retire in favour of Datasets; the field names (including the manager's email) need confirming on the first live sync |
| A sync on a schedule | Not built | Sync is a button. Azure Static Web Apps cannot run a timer on its own |
| Writing an approved profile change back to BambooHR | Not built | Title, department and manager are dated job records in BambooHR, not simple fields |
| Starting or ending an employee in BambooHR from the portal; checking a new hire finished their BambooHR setup | Not built | |
| Payroll reports | Not available | BambooHR's API does not offer the six payroll reports; they are uploaded |

## Setup progress

| Piece | Status |
| --- | --- |
| Supabase project "GPCDC Portal" (`mvxozehlwzccsvxwssej`) | Live, migrations 0001 to 0004 applied |
| GitHub repo `cbt0007/gpcdc-portal` | Code pushed |
| Entra app registration "GPCDC Portal" | Registered, single tenant, SPA redirect `http://localhost:5173`. Tenant ID `92fa1d2f-cc58-4ece-9012-922cdae62188`, client ID `a81d9269-5cbf-4169-bf1f-aafe67cf7171` |
| Azure subscription | Nonprofit grant claimed 2026-12-22, waiting on Microsoft's activation email |
| Static Web App, GitHub secrets, API settings, production redirect URI | Not started, blocked on Azure |
| Portal account `portal@greaterpeacecdc.org` (README step 7) | Created 2026-12-22. Aliases added: `billing@`, `receipts@`, `payroll@`, `it@`, `noreply@`. Sending from aliases turned on for the organization. `gpcdc.it@greaterpeacecdc.org` moved onto this mailbox as an alias on 2026-12-22; the old GPCDC IT shared mailbox was kept with its mail and is now `gpcdc.it@greaterpeacecdc.onmicrosoft.com`. Mail flow rule "Copy IT alias mail to Chris Turner" is on: mail addressed to `gpcdc.it@` is Bcc'd to `cbt0007@`. Still to do: forwarding rules for the other aliases, alias send and receive test, move old IT mail across and retire the old shared mailbox |
| Subdomain | Decided: `portal.greaterpeacecdc.org` |
| BambooHR | Non-employee user "Portal Integration" (`portal@greaterpeacecdc.org`) on custom access level `Portal Integration`. API key created 2026-12-22 and held by Chris; it goes into the Static Web App setting `BAMBOOHR_API_KEY` (with `BAMBOOHR_SUBDOMAIN` = `gpcdc`) once Azure exists. Never commit it. |
