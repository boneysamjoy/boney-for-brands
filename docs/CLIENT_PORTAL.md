# Consulting portal

Company/brand upgrade review branch: `feature/company-brand-dashboards`. Entry point: `/consulting-portal`.
The existing working preview remains on `feature/client-consulting-portal` until migration 003 can be applied and the upgrade reviewed.
The existing home page and Airtable onboarding portal are retained.

## Company and brand dashboards

After login, everyone starts at **Choose your dashboard**, with brand cards grouped under companies.
Brand buttons stay visible inside each dashboard. A permitted but unpublished brand opens an empty
state rather than showing another brand's data. Admin setup asks for company name, brand count and
brand names. Additional brands can be added later with **Add brand**.

This upgrade uses migration `003_companies_and_brands.sql` after 001 and 002. It backfills companies
from existing business names while preserving dashboards and individual-brand access. It does not
create real brands or widen user access automatically.

Migration 003 is currently **pending in the live Mumbai project**. It has passed local database tests.
Before updating the working preview, apply 003 once, then deploy this upgrade. Add MyShake to Global
Healthfit through **Add brand**; do not copy Neuherbs' hours, terms or monthly content into it.
Existing test-brand permissions remain unchanged until explicitly assigned to the second brand.

Access can be granted for **This brand only** or **All brands in this company, including future brands**.
These are separate grants: removing one does not remove the other. Only permitted brands appear in
client accounts. New brand content remains private until its monthly dashboard is published.

## What is included

1. Engagement Overview: client representative, company, brand, consultant, period, days, hours and working arrangement.
2. Monthly Ongoing Tasks: editable list grouped by consultation area; carries forward from the engagement.
3. Additional Tasks: individual monthly activities and optional outputs.
4. Notes: separate notes for each month.
5. Monthly Calendar: multiple activities per day, times in IST, location/mode and details.

One admin can manage multiple clients. Clients can read only their own published monthly snapshots.
Changing a draft does not change a previously published dashboard. Publishing captures the overview,
ongoing activities, additional tasks, notes and calendar together. A withdrawal hides a published month.
Changing overview/ongoing activities affects the working engagement, while earlier publications remain unchanged.
There is no automatic rollover of additional tasks, notes or calendar entries.

## Preview setup status

- 8 December 2026: migrations 001 and 002 are applied successfully to the Mumbai project. **Do not rerun them there.**
- The owner portal account has administrator access.
- `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are saved in Vercel for **Preview only**.
- Production environment settings and the production Git branch are unchanged.
- Deployed sign-in and real-account isolation checks are still pending.

## Setup checklist for a new installation (guided with Boney)

1. The Mumbai project `murkhefdctuntiriyaak` already has the initial schema (`001_initial_schema.sql`). **Do not run 001 again there.**
2. The owner account has already been added and approved as an administrator. No owner email, UUID or password is embedded in this repository.
3. With approval, run `supabase/migrations/002_dashboard_operations.sql` once in that project's SQL Editor.
   It adds atomic draft saves, draft loading, revision checks and client-account linking.
4. In the Vercel project's **Preview** environment variables, set `SUPABASE_URL` to the Mumbai project URL
   and `SUPABASE_PUBLISHABLE_KEY` to that project's public publishable key (or legacy anon key).
   Do not use a service-role key, secret key or database password. Production settings wait for launch approval.
5. Redeploy the branch preview. Sign in at its `/consulting-portal` page with the separately created portal password.
6. Add a disposable test client and month. Exercise save, publish, notes, calendar and withdrawal.
7. Create two disposable confirmed client accounts and link each to a different test client.
   Verify that each sees only its own published months, never admin drafts. Verify revocation.
8. Obtain approval before merging or changing the public site's navigation.

GitHub pushes may automatically create Vercel **preview** deployments. This branch does not change the production branch.

## Setting up a real client's access

- In Supabase Authentication → Users, create the client's account with a confirmed email.
  Prefer an invite/password-setting flow once the final site URL and email delivery have been configured.
  Account provisioning is an administrator setup step in this first version; this portal does not send emails.
- Open the saved client in the portal, select **Client access**, enter that account's email and confirm
  **Grant view-only access**. This permits reading all published months for that client only.
- **Remove access** revokes that client membership. It does not delete the person's auth account.
- Admin privileges can only be assigned separately through the project database, never by ordinary signup.
- Password recovery emails and self-service account provisioning are not included in this version.
  The login page directs users to contact Boney for account help.

## Architecture

Plain HTML/CSS/JavaScript → same-origin Node.js Vercel API → Supabase Auth/PostgreSQL.
No production dependencies or build step. The API uses native fetch. Tokens are stored in HttpOnly,
SameSite=Strict cookies; Secure is enabled on Vercel. Tokens are never returned to browser JavaScript.
The API verifies Supabase users on each request and runs database calls under the user's JWT and RLS.
All POST requests require matching Origin/Host and JSON. Responses disable private-data caching.
Supabase handles password-login rate limits; add a Vercel firewall rate limit before broader exposure if needed.
No client data or credentials are stored in GitHub. The code alone does not grant client access.

## Local verification

`npm test` runs API authorization, origin protection, token refresh, validation and error-handling tests.
Database and UI test scripts are documented within `tests/` and use disposable local data only.
Real deployed account isolation must also be verified before production approval.

Atomic saves replace the draft's task and calendar rows in one transaction. Revisions reject stale tabs
instead of overwriting another save. Re-open/reload the dashboard after a conflict. There is no realtime
editing or edit history in this version. Drafts save explicitly; unsaved navigation prompts before discarding.
