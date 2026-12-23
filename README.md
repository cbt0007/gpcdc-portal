# Greater Peace CDC Portal

Back-office portal for Greater Peace Community Development Corporation. Staff sign in with their
Microsoft work account. It installs on phones from the browser, with no app store.

| Folder | What it is |
| --- | --- |
| `web/` | The portal people see. React, built with Vite, installable as a web app. |
| `api/` | The portal's API (Azure Functions, built into Azure Static Web Apps). Every request is checked here. |
| `supabase/migrations/` | The database. Run these in order in the Supabase SQL editor. |
| `docs/` | Status and setup notes. |

The browser never talks to the database or to OneDrive. Only the API does, and it checks the
person's role and permissions first. See `docs/STATUS.md` for what is built and what comes next.

## One-time setup

Do these in order. Nothing here needs anyone's approval but the tenant admin's.

### 1. Database (Supabase)
1. Open the CDC's Supabase project, then the SQL editor.
2. Run the files in `supabase/migrations/` in number order, `0001` through `0017`.
3. Under Authentication, Sign In / Providers, turn off **Allow new users to sign up**. The portal creates
   outside accounts itself from Admin invites; nobody registers on their own.
4. From the project's API settings, copy the **project URL** and the **service role key**.
   The service role key goes only into the API settings in step 4. Never put it in `web/`.

### 2. Microsoft sign-in (Entra)
1. In the Entra admin center, register a new application named `GPCDC Portal`, single tenant.
2. Add a **Single-page application** redirect URI for each address the portal runs at:
   the Azure address from step 3, the final subdomain, and `http://localhost:5173` for local work.
3. Copy the **tenant ID** and the **application (client) ID**.

No client secret is needed for sign-in. Permissions for OneDrive and Entra profile sync are added
later, when those phases are built.

### 3. Hosting (Azure Static Web Apps)
1. Create a Static Web App in the CDC's Azure subscription. For the deployment source choose **Other**,
   so this repo's own workflow is used.
2. Copy the Static Web App's **deployment token**.
3. In this GitHub repo, under Settings, Secrets and variables, Actions:
   - Secret `AZURE_STATIC_WEB_APPS_API_TOKEN`: the deployment token
   - Variable `ENTRA_TENANT_ID`: the tenant ID
   - Variable `ENTRA_CLIENT_ID`: the client ID

### 4. API settings
In the Static Web App, under Environment variables, add:

| Name | Value |
| --- | --- |
| `ENTRA_TENANT_ID` | the tenant ID |
| `ENTRA_CLIENT_ID` | the client ID |
| `SUPABASE_URL` | the Supabase project URL |
| `SUPABASE_SERVICE_KEY` | the Supabase service role key |
| `BOOTSTRAP_ADMIN_EMAIL` | the work email of the first Admin |
| `GRAPH_CLIENT_SECRET` | the client secret from step 8 |
| `GRAPH_DRIVE_ID` | the drive ID from step 8 |
| `BAMBOOHR_SUBDOMAIN` | `gpcdc` |
| `BAMBOOHR_API_KEY` | the Portal Integration account's API key |

With both BambooHR values in place: Admin, BambooHR shows Connected and a **Sync now** button, and the last step of a Timesheet Adjustment offers **Post to BambooHR**. Without them the portal still works; managers are set by hand and timesheet adjustments are entered in BambooHR by hand.

### 5. First sign-in
Push to `main` (or run the Deploy portal workflow). Open the site and sign in with the bootstrap
Admin's account. That account becomes the first Admin. Everyone else who signs in starts as a
Viewer until an Admin gives them a role.

### 6. Subdomain (DNS)
The portal's address is `portal.greaterpeacecdc.org`. One DNS record at GoDaddy does it. It can only be
added once the Static Web App exists, because the record points at the address Azure gives the app.

1. Azure portal, the Static Web App, **Overview**: copy its URL (something like `name-123.azurestaticapps.net`).
2. GoDaddy, greaterpeacecdc.org, **DNS**, Add record:
   - Type `CNAME`, Name `portal`, Value the address from step 1 (no `https://`, no trailing slash), TTL default.
3. Azure portal, the Static Web App, **Custom domains**, **+ Add**, **Custom domain on other DNS**:
   enter `portal.greaterpeacecdc.org`, hostname record type **CNAME**, Add. Azure checks the record and
   issues the HTTPS certificate itself, free, and renews it.
4. If validation sits at "Validating" for more than an hour, check whether the domain has any `CAA` records at
   GoDaddy. If it does, add one more: Type `CAA`, Name `@`, Value `0 issue "digicert.com"`. Azure's certificates
   come from DigiCert and a CAA list that leaves it out blocks them. A domain with no CAA records needs nothing.
5. Then use the new address everywhere it is named:
   - Entra app registration: add `https://portal.greaterpeacecdc.org` as a redirect URI (step 2).
   - Google client redirect and `GOOGLE_REDIRECT_URI` (step 10).

Nothing else in DNS changes. The existing website, email (MX, SPF) and Microsoft 365 records are not touched,
and portal email is sent through the Microsoft 365 mailbox, so it needs no mail records of its own.

### 7. Portal account, mailbox and aliases
The portal's files live in one dedicated account's OneDrive, and the same account's mailbox sends
portal email. Do this when the account is created (Microsoft 365 Business Basic license).

1. Create the user. Suggested: `portal@greaterpeacecdc.org`, display name `Greater Peace CDC Portal`.
   Plain user, no admin roles, MFA on. Keep the license assigned: the files and mailbox depend on it.
2. Add aliases to the mailbox (Exchange admin center, Recipients, Mailboxes, the account,
   Manage email address types). Suggested: `billing@`, `receipts@`, `payroll@`, `it@`, `noreply@`.
3. Turn on sending as an alias for the organization. Exchange admin center, Settings, Mail flow,
   **Turn on sending from aliases**. PowerShell: `Set-OrganizationConfig -SendFromAliasEnabled $true`.
   This applies to every mailbox in the tenant. Allow time for it to take effect.
4. Forward by alias. A normal "sent to" inbox rule cannot tell aliases apart, and neither can the
   mail flow condition **The recipient address includes**: Microsoft documents that it only matches
   a mailbox's primary address. Use a mail flow rule (Exchange admin center, Mail flow, Rules) with:
   - Apply this rule if: **Any recipient**, **address includes any of these words**, the full alias
     (for example `billing@greaterpeacecdc.org`). This checks the To, Cc and Bcc fields as typed.
   - Do the following: **Add recipients**, **to the Bcc box**, the person who should get a copy.
     Use Bcc, not Redirect: an "any recipient" rule acts on every recipient of the message.
   A new rule is created turned off. Turn it on from the Rules page; allow 30 minutes or more.
5. Check: send a test to each alias, confirm it arrives and forwards, then reply and confirm the
   reply goes out from the alias.
6. When the portal's email sending is built, confirm it can send as `noreply@` through Microsoft
   Graph. If it cannot, it sends as the primary address.

### 8. File storage (the portal account's OneDrive)
The API reaches one OneDrive and nothing else. It signs in as the app, with a permission that is
empty until a specific site is granted to it.

1. In the `GPCDC Portal` app registration, API permissions, add Microsoft Graph, **Application
   permissions**, `Sites.Selected`. Grant admin consent. Do not add `Files.ReadWrite.All` or
   `Sites.ReadWrite.All`: either one opens every user's files and cancels the restriction.
2. Certificates & secrets, new client secret. Copy the value straight into the Static Web App
   setting `GRAPH_CLIENT_SECRET`. Note the expiry date; the portal stops reaching storage when it lapses.
3. Find the portal account's OneDrive. In Graph Explorer (signed in as a tenant admin):
   `GET https://graph.microsoft.com/v1.0/users/portal@greaterpeacecdc.org/drive?$select=id,webUrl,sharePointIds`
   Keep `id` (this is `GRAPH_DRIVE_ID`) and `sharePointIds.siteId`.
4. Grant the app write access to that one site. In Graph Explorer, with `Sites.FullControl.All` consented
   for the admin: `POST https://graph.microsoft.com/v1.0/sites/{siteId}/permissions` with body
   `{"roles":["write"],"grantedToIdentities":[{"application":{"id":"<client ID>","displayName":"GPCDC Portal"}}]}`
5. Check: an Admin opens the portal, uploads a file under Documents and opens it again. The file
   appears in the portal account's OneDrive under `Portal/<category name>/`.

Files only move through the API. The browser sends each file in pieces of about 3 MB to the API,
which passes them to OneDrive; opening a file works the same way in reverse, after a permission
check, and every open is written to the audit log.

### 9. Notifications to phones
1. On any computer with Node installed, run `npx web-push generate-vapid-keys`. It prints a public
   key and a private key. This is done once; changing the keys later signs every device out of notifications.
2. In the Static Web App's environment variables add `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`
   and `VAPID_SUBJECT` = `mailto:portal@greaterpeacecdc.org`. The private key is a secret.
3. Each person turns notifications on for their own device under Profile. On an iPhone or iPad the
   portal has to be added to the Home Screen first (Share, Add to Home Screen); the Profile page says so.
4. Check: Profile, Turn on notifications, Send a test.

Without the keys the portal still works: new items show under "New for you" on Home, and nothing buzzes.

### 10. Google Drive import (one-time move of old files)
In Google Cloud (done 2026-12-22): a project owned by a CDC-controlled Google account, Google Drive API
enabled, audience External in **Testing**, the old accounts listed as test users, scope `drive.readonly`.

Still to do once the site has its address:
1. In the Google Cloud project, create an OAuth client of type **Web application** with the redirect
   `https://portal.greaterpeacecdc.org/api/import/google/callback`.
2. In the Static Web App's environment variables add:
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from that client. The secret is a secret.
   - `GOOGLE_REDIRECT_URI` = the redirect above, exactly.
   - `IMPORT_TOKEN_KEY` = the output of `openssl rand -base64 32`. Also a secret. It scrambles the Google
     keys the portal stores; if it is changed, connected Google accounts have to be connected again.
3. Check: Documents, Bring from Google Drive, Connect a Google account.

Until all four settings are present, the button says the import has not been set up. Testing mode ends
each Google connection after seven days and shows an "unverified app" warning; the portal tells the
person to choose Continue, and an import that loses its connection stops and waits for Carry on.

## Working locally

```
cd api && cp local.settings.example.json local.settings.json   # fill in the values
npm install && npm run build && npm start                       # needs Azure Functions Core Tools

cd web && cp .env.example .env.local                             # fill in the two IDs
npm install && npm run dev                                       # http://localhost:5173
```

## Installing for the church later

Nothing in the code names the CDC. The organization name, tagline and colors are in the
`org_settings` table, the logo and icons are in `web/public/`, and the tenant, database and
admin are settings. A second install is a second Supabase project, a second app registration
and a second Static Web App pointed at the same code.
