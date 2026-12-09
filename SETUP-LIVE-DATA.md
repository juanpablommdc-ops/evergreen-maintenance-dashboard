# Live AppFolio data: setup

The dashboard can load work orders straight from AppFolio instead of a CSV.
The CSV upload stays as a fallback.

```
Browser (behind login) ──> /api/work-orders (Cloudflare Pages Function) ──> AppFolio Reports API v2
                            holds the keys, returns 15 fields only
```

## Why not GitHub Pages

GitHub Pages only serves files. The AppFolio keys would have to sit in the page,
where anyone could read them, and those keys can run **any** report on the
account. GitHub Pages also can't put a login in front of the site. The code stays
on GitHub; Cloudflare Pages builds the live site from this repo.

## One-time setup (about 20 minutes)

1. **Cloudflare account.** Use the account that should own the site long term
   (ideally one Evergreen owns, so nothing has to move later).
2. **Create the Pages project.** Workers & Pages → Create → Pages → Connect to Git →
   authorize GitHub → pick this repo. Build command: *none*. Build output
   directory: `/`. Production branch: `main`.
3. **Add the variables** (Settings → Variables and Secrets, Production):
   | Name | Type | Value |
   |---|---|---|
   | `APPFOLIO_CLIENT_ID` | Secret | Reports API Client ID |
   | `APPFOLIO_CLIENT_SECRET` | Secret | Reports API Client Secret |
   | `APPFOLIO_DATABASE` | Text | `egprop` |
   | `LOOKBACK_DAYS` | Text | optional, default `730` |

   Paste the keys here only. Never in the repo, a chat or an email.
4. **Turn on the login (Cloudflare Access).** Zero Trust → Access → Applications →
   Add → Self-hosted. Domain: the `*.pages.dev` address (and any custom domain).
   Policy: Allow → Emails → the approved list. Login method: one-time PIN by
   email (free, no passwords). Also tick "Enable access policy for preview
   deployments" in the Pages project settings.
5. **Redeploy** (Deployments → Retry) so the variables take effect.
6. **Test:** open the site, sign in, click **Load live data**. Open the
   **Column check** panel at the bottom: every standard column should say "found".

The relay refuses any request that didn't come through the login
(`403 Sign-in required`), so the data stays closed even if step 4 is skipped.

## What the relay asks AppFolio for

- Report: Work Order (`POST /api/v2/reports/work_order.json`), HTTP Basic auth.
- **All 12 statuses** and **all 3 types**. The API defaults leave out Waiting,
  Work Done, Ready to Bill, Completed and Canceled.
- Created On in the last `LOOKBACK_DAYS` days. The API default is 3 months, which
  would silently drop older open work orders. An open work order older than the
  window is still missed, so keep the window generous.
- Only these columns: work_order_number, property_name, unit_name, priority,
  work_order_type, job_description, status, vendor, assigned_user, created_at,
  scheduled_start, estimated_on, work_completed_on, completed_on, canceled_on.
  If AppFolio rejects those names, the relay asks for every column and strips
  the rest itself. Resident name, email and phone never reach the browser.
- Every page (`next_page_url`), only ever on the same AppFolio host.
- Responses are `Cache-Control: no-store`.

## Confirmed on the first live call (Dec 9, 2026)

- Base URL `https://egprop.appfolio.com/api/v2/reports/work_order.json`, Basic auth: works.
- Next pages: POST to `next_page_url` with no filters (a GET returns 404).
- Field names differ from the CSV in two places: `unit_name`, `work_completed_on`.
- `created_at` is date only (`YYYY-MM-DD`); `scheduled_start` is UTC (`...Z`).
- 5,960 work orders over 2 years in one call.
- `/api/work-orders?column_names=1` lists AppFolio's column names (no values),
  useful if a field ever needs remapping.

## Errors you might see

| Message | Meaning |
|---|---|
| Live data isn't available on this copy | You're on the GitHub Pages copy; use the Cloudflare address |
| Sign-in required | The request skipped Cloudflare Access |
| not configured yet | A variable from step 3 is missing; redeploy after adding it |
| AppFolio returned 401 / 403 | Wrong keys, or they're not Reports API credentials |
| Missing: APPFOLIO_... | That variable is absent or empty in Cloudflare |
| AppFolio returned 422 | The report took too long; try again |

## Local test

`node tests/relay-tests.mjs` checks the relay against a fake AppFolio (no keys, no network).
