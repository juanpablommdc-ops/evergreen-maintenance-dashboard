# Evergreen Property Management: Maintenance Dashboard (v0.2 draft)

A maintenance-only dashboard for PM one-on-ones. Upload AppFolio's **Work Order** report as a CSV, and the page shows, per property manager, what's open by priority and which work orders break Evergreen's timing rules.

- **Client:** Evergreen Property Management (Oregon), contact Cyndi Monroe
- **Built by:** ProfitCoach Data-Driven Process Design
- **Status:** draft v0.2, Dec 7, 2026
- **Data in this repo:** synthetic only. No real tenant, owner, vendor or property data, no phone numbers, no access codes.

## What changed in v0.2 (Dec 7, 2026)

Based on a read-only check of Evergreen's AppFolio Work Order report, website and brand kit:

1. **Column names** now match Evergreen's real report (79 columns). The parser maps the 15 it needs. The CSV file format itself is still unverified, because no file was downloaded.
2. **Urgency switch (proposal, pending Cyndi).** Of 79 open work orders, Priority said "Urgent" on only 2, while "(U)" appeared in the Job Description on 24. A work order now counts as urgent if Priority is Urgent **or** the description contains "(U)". This is controlled in `js/config.js › urgency`. The list shows which source flagged each one, and the notes banner counts them.
3. **Date-only Created At.** Ages are now whole calendar days. The urgent check is "not scheduled by the next day" rather than 4 hours. The 4-hour rule comes back automatically if Created At ever includes times.
4. **Work Order Type** values are Resident / Internal / Unit Turn, and the sample uses them. Multiple names in Assigned User are handled with the "Not a PM" box.
5. **New flags** (Cyndi, Oct 21 call): open more than 2 days, open more than 5 days.
6. **Photos, vendor acceptance and assignment date** are confirmed absent from the report. The "No pictures" and "Vendor acceptance > 24h" cards were removed on Dec 7 (AppFolio files also mix photos, estimates and invoices, so a photo count would be unreliable).
7. **Report filter guidance.** The default filter leaves out Work Done and Completed, and groups rows by Property. The app and this README now say to include all statuses. Group, total and blank rows are skipped.
8. **Branding** from Evergreen's brand kit: colors, Playfair Display + Inter (self-hosted). The logo is still pending: drop the file at `assets/logo.png`.
9. **Data minimisation:** the app keeps only the 15 columns it uses and discards the rest (including resident name, email and phone) as soon as the file is read.

---

## How it works (privacy)

- It's a static site: one HTML page plus CSS, JavaScript and font files. There's no server code and no database.
- The CSV is read with the browser's `FileReader` and kept **only in memory**. Columns the dashboard doesn't use are dropped immediately. Nothing goes to localStorage, cookies or any server. Closing the tab erases it.
- `index.html` sets a Content-Security-Policy with `connect-src 'self'`: the page can only call its own site (the live-data relay) and nothing else. That's also why the fonts are self-hosted rather than loaded from Google Fonts.
- **Live data:** on the Cloudflare deployment, **Load live data** calls `/api/work-orders` (`functions/api/work-orders.js`), which holds the AppFolio keys, sits behind a login and returns only the 15 fields the dashboard uses. Setup: [SETUP-LIVE-DATA.md](SETUP-LIVE-DATA.md).
- CSV text is untrusted, so it's never inserted as HTML. Everything is rendered with `textContent`.
- "Download this list (CSV)" exports only the dashboard's own fields (no resident data).

## Run it

- Open `index.html` in a modern browser (works from disk, no build step), or run `python3 -m http.server` in this folder.
- Click **Load sample data** to try it with fictional data.

## Exporting from AppFolio (tell users this)

1. Open the **Work Order** report.
2. **Set the Status filter to include all statuses.** The default leaves out Work Done and Completed, and without them the on-time closure rates show "—".
3. Keep at least: Work Order Number, Property Name, Unit, Priority, Work Order Type, Job Description, Status, Vendor, Assigned User, Created At, Scheduled Start, Estimated On, Work Done On, Completed On. Other columns are ignored. Resident name, email and phone can be turned off.
4. Export as CSV and upload. Grouping by Property is fine.

## Tests

```bash
node tests/run-tests.js          # 39 unit tests: CSV, Pacific time, calendar-day ages, urgency, PM groups, Speed to Repair, every rule
node tests/relay-tests.mjs       # 15 tests: AppFolio relay (incl. portfolio join) against a fake AppFolio
python3 tests/check_sample.py    # independent Python re-implementation; must match the JS totals exactly
python3 tools/generate_sample_data.py   # regenerate the synthetic sample (seeded, reproducible)
```

---

## Data plan

**Source.** v1 uses a CSV upload of the Work Order report, which works on every AppFolio plan. API access needs Plus (read-only) or Max (read/write). Evergreen's plan is still unconfirmed.

**Columns used** (real names in Evergreen's report, checked Dec 7, 2026):

| Field | Header | Required | Notes |
|---|---|---|---|
| Work order number | Work Order Number | ✅ | rows without a digit here, or without a Status, are skipped (group/total rows) |
| Priority | Priority | ✅ | Urgent / Normal / Low; rarely "Urgent" in practice |
| Status | Status | ✅ | |
| Created | Created At | ✅ | **date only** (mm/dd/yyyy) |
| Job | Job Description | | holds the "(U)" / "(N)" urgency tags |
| Type | Work Order Type | | Resident / Internal / Unit Turn |
| Property / unit | Property Name, Unit | | display |
| Vendor | Vendor | | assigned yes/no |
| Assigned user(s) | Assigned User | | usually several names; see "Not a PM" |
| Scheduled | Scheduled Start | | **includes a time** |
| Estimated | Estimated On | | proposal P3 |
| Work done / completed / canceled | Work Done On, Completed On, Canceled On | | closure rates, P2 |
| *Photos, vendor assigned/accepted* | *not in the report* | | cards removed Dec 7 |

Unverified: whether the CSV adds title lines, and the exact format of group rows. The parser handles title lines above the header and any row with no Status, and the in-app Column check panel reports what it found.

**Time.** All CSV values are read as Pacific. Date-only columns count in whole calendar days: created Dec 4, viewed Dec 7 = 3 days. "Older than N days" means strictly more than N. Scheduled Start has a time, so "scheduled date passed" is exact.

## Indicators

**Clean view vs walkthrough (Dec 11, 2026).** The live site opens the clean view: data loads automatically, and only flag cards with something to act on are shown. Add `?walkthrough=1` to the address to show the prototype explanations (rule text and sources on each card, the notes banner, all cards, CSV/sample buttons, As-of / Not-a-PM controls, column check).

**PM portfolios.** The relay adds each property's portfolio from AppFolio's Property Directory report (one field, joined on property_id). Work orders are grouped by `config.pmGroups`; without portfolio data, Assigned User names are matched instead.

All thresholds are in `js/config.js › thresholds`. "Urgent" follows `config.urgency` (Priority **or** "(U)" tag, as a proposal). Open statuses: New, Estimate Requested, Estimated, Assigned, Scheduled, Waiting. Unit Turn is excluded by default (toggle).

| ID | Indicator | Source | Rule (date-only Created At) | Threshold |
|---|---|---|---|---|
| A | Open by PM portfolio (Viviana, Ruben, Sammy) and status | Cyndi; Jessica Dec 11 | count of open work orders, urgent, and per status | none |
| S | **Speed to Repair** (PMOP) | ProfitCoach 2024 PM Ops Standards | average days Created → Work Done (else Completed), unit turns and canceled excluded; last 30 days vs last 182 days | PMOP median 6 days, top 25% 3 days |
| — | Open more than 2 days | Cyndi, Oct 21 | any open WO, age > threshold. *Walkthrough mode only since Dec 11* | 2 days |
| — | Open more than 5 days | Cyndi, Oct 21 | any open WO, age > threshold. *Walkthrough mode only since Dec 11* | 5 days |
| B | Urgent past target | Cyndi, Nov 18 | open urgent, age > target; plus on-time % closed in the last 30 days | 2 days |
| C | Non-urgent past target | Cyndi, Nov 18; Normal + Low merged Dec 11 | open normal or low, age > target | 7 days |
| E | Urgent, not scheduled | Jessica | **date only:** open urgent, no Scheduled Start, created on an earlier day. With times it would be 4 hours | 1 day (4h if timed) |
| F | New & unassigned | Jessica | status New, no vendor, age ≥ threshold | 3 days |
| D | Assigned, not scheduled | Jessica | vendor set, no Scheduled Start, age since **creation** ≥ threshold (no assignment date in the report) | 7 days |
| G | Scheduled date passed | Cyndi | open, Scheduled Start ≥ 1 day ago | 1 day |
| I | Vendor acceptance > 24h | Cyndi | **Removed Dec 7**: no column in the report | 24 hours |
| H | No pictures | Cyndi | **Removed Dec 7**: no column in the report | n/a |
| P1 | *Proposal:* Waiting too long | C&P Text | status Waiting, age ≥ threshold | 3 days |
| P2 | *Proposal:* Work Done, not Completed | Daily Tasks Cheat Sheet | status Work Done, Work Done On ≥ threshold ago | 60 days |
| P3 | *Proposal:* estimate waiting on owner | C&P Text | status Estimated, Estimated On ≥ threshold ago | 1 day |

## Branding

From Evergreen's brand kit: primary/headers `#007046`, dark/borders `#005535`, accent/buttons `#F48320`, secondary accent `#21C1ED`, card tints `#E6F4EE`, body text `#1A1A1A`. Headlines are Playfair Display; body and UI are Inter. Both are self-hosted in `/fonts` under the SIL Open Font License.

Two accessibility adjustments (WCAG contrast):
- Orange buttons use dark text, because white on `#F48320` is 2.6:1.
- Cyan `#21C1ED` is used only for focus rings and selected borders, because as text on white it's 2.1:1.

Status red, amber and green are kept separate from the brand colors, so orange never reads as a warning.

**Logo pending:** save Evergreen's logo as `assets/logo.png`. It replaces the dashed placeholder automatically, with no code change.

## Hosting

Recommendation unchanged: **Netlify Free + a private repo under a GitHub account Evergreen owns.** Commercial use is allowed on the free tier, but private *organization* repos need Pro. The alternative is Cloudflare Pages + Access, if a login screen or an org-owned repo is required. Vercel Hobby is non-commercial only, and GitHub Pages is public-repo-only on free. **Nothing has been created or deployed.**

Steps, after approval: create the private repo and push this folder → Netlify *Import from Git*, no build command, publish directory `/` → optional custom subdomain → transfer the repo to Evergreen.

## Assumptions

1. **Urgency** = Priority "Urgent" OR "(U)" in Job Description *(proposal, pending Cyndi)*. "(N)" isn't used to downgrade anything.
2. "Closed within 2/7 days" uses Work Done On, falling back to Completed On, measured from Created At in calendar days.
3. Low target is 14 days, from the New Work Order Steps doc.
4. Unit Turn work orders are hidden by default.
5. "Assigned, not scheduled" counts from creation, because the report has no assignment date.
6. The PM is the first name in Assigned User that isn't listed in "Not a PM".
7. Group rows are any row with no Status, or a Work Order Number without a digit.

## Open questions

1. Cyndi: confirm the "(U)" tag rule, or should staff start using the Priority field?
2. Cyndi: confirm the 2-day and 5-day open flags apply to every priority (that's how they're built).
3. Who should go in "Not a PM" (Maintenance Manager, coordinators)? Can it be pre-filled?
4. Is "closed" Work Done or Completed? Calendar or business days?
5. Pictures and vendor acceptance were removed from v1. Bring them back only if a data source appears (for example a Realm-X flow writing a custom field).
6. A real CSV export (header + a few rows with resident columns turned off) to confirm the file format and group rows.
7. AppFolio plan (for any future API version).
8. Logo file.
9. Which proposals (P1–P3) to keep.
