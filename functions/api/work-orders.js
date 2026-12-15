/*
 * functions/api/work-orders.js
 * ============================
 * The private relay between the dashboard and AppFolio's Reports API v2.
 * Runs on Cloudflare Pages Functions (served at /api/work-orders on the same
 * site as the dashboard, so the page never talks to AppFolio directly).
 *
 * WHY A RELAY?
 *   The AppFolio Client ID and Secret can run ANY report on Evergreen's
 *   account (financial, tenant ledgers...). They must never reach the browser
 *   or the repo. They live only in Cloudflare's encrypted environment
 *   variables, and this file is the only code that reads them.
 *
 * WHAT IT DOES
 *   1. Refuses the request unless it came through Cloudflare Access (the
 *      login screen), so live data can't be read by an anonymous visitor even
 *      if Access is misconfigured. Turn this off ONLY for local testing.
 *   2. Calls the Work Order report with EVERY status and EVERY type, and a
 *      wide "Created On" window. The API's defaults would silently drop
 *      Waiting / Work Done / Completed work orders and anything created more
 *      than 3 months ago.
 *   3. Follows next_page_url (POST, no filters) until all pages are read.
 *   4. Keeps ONLY the 15 fields the dashboard uses. Resident name, email,
 *      phone, amounts, instructions etc. are dropped here, server side, and
 *      never sent to the browser.
 *
 * ENVIRONMENT VARIABLES (Cloudflare Pages > Settings > Variables and Secrets)
 *   APPFOLIO_CLIENT_ID      (secret)  Reports API Client ID
 *   APPFOLIO_CLIENT_SECRET  (secret)  Reports API Client Secret
 *   APPFOLIO_DATABASE       (text)    AppFolio subdomain, e.g. "egprop"
 *                                     -> https://egprop.appfolio.com
 *   LOOKBACK_DAYS           (text, optional) Created On window, default 730
 *   REQUIRE_ACCESS          (text, optional) "false" disables the Access
 *                                     check. Never set this in production.
 *
 * UNVERIFIED until the first live call (Dec 8, 2026):
 *   - Base URL https://<database>.appfolio.com/api/v2/reports/work_order.json
 *     and HTTP Basic auth with Client ID / Secret (what AppFolio's docs and
 *     third-party connectors describe; not yet tested against Evergreen).
 *   - The exact field names in the JSON response. We ASK for snake_case names
 *     (work_order_number...). If AppFolio rejects that column list, we retry
 *     without it and filter the full rows here instead, so either way only
 *     the whitelisted fields leave this function.
 */

/* Fields the dashboard uses. Keys are the snake_case names we request; the
 * dashboard maps them to its fields the same way it maps CSV headers
 * (js/config.js > columns; underscores are treated as spaces). */
export const FIELDS = [
  "work_order_number", "property_id", "property_name", "unit_name", "priority", "work_order_type",
  "job_description", "status", "vendor", "assigned_user", "created_at",
  "scheduled_start", "estimated_on", "work_completed_on", "completed_on", "canceled_on",
  // Dec 15, 2026: AppFolio IDs only, so the dashboard can link each work
  // order to its page in AppFolio (/maintenance/service_requests/<sr>/work_orders/<wo>).
  "service_request_id", "work_order_id"
];
// Names checked against Evergreen's live API on Dec 9, 2026. The API differs
// from the CSV export in two places: "Unit" is unit_name and "Work Done On"
// is work_completed_on. js/config.js already accepts both spellings.

/* Every status in the API's enum (see AppFolio docs, Work Order report):
 * 0 New, 1 Estimate Requested, 2 Estimated, 9 Assigned, 11 Assigned by
 * AppFolio, 3 Scheduled, 6 Waiting, 8 Work Done, 12 Ready to Bill,
 * 4 Completed, 5 Canceled, 7 Completed No Need To Bill. */
export const ALL_STATUSES = ["0", "1", "2", "9", "11", "3", "6", "8", "12", "4", "5", "7"];
export const ALL_TYPES = ["unit_turn", "tenant_requested", "internal"];

const MAX_PAGES = 20;          // 20 x 5,000 rows: far beyond Evergreen's volume
const REQUEST_TIMEOUT_S = 120; // AppFolio caps report SQL time at 180 s

/** "Work Order Number", "work_order_number", "WorkOrderNumber" -> "work order number" */
export function normKey(k) {
  return String(k || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\s]+/g, " ")
    .toLowerCase()
    .trim();
}
const ALLOWED = new Set(FIELDS.map(normKey));

/** Keep only whitelisted fields; turn null/objects into plain strings. */
export function slimRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (!ALLOWED.has(normKey(k))) continue;
    out[k] = v == null ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return out;
}

/** YYYY-MM-DD for `days` before `now`, in UTC (a day of slack is harmless). */
export function isoDaysAgo(days, now = new Date()) {
  return new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
}

export function buildBody({ lookbackDays, now, withColumns }) {
  const body = {
    property_visibility: "all",          // include hidden properties' open WOs
    work_order_statuses: ALL_STATUSES,
    work_order_types: ALL_TYPES,
    status_date: "0",                    // filter dates on Created On
    status_date_range_from: isoDaysAgo(lookbackDays, now),
    status_date_range_to: isoDaysAgo(-1, now) // tomorrow: no time-zone edge loss
  };
  if (withColumns) body.columns = FIELDS;
  return body;
}

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",       // live tenant-adjacent data: never cache
      "x-content-type-options": "nosniff"
    }
  });
}

/** Fetch all pages. Returns {rows} or {error, status}.
 * report / body / slim default to the Work Order report; the Property
 * Directory call (fetchPortfolios) reuses the same paging and host checks. */
export async function fetchAllRows(env, { now = new Date(), fetchImpl = fetch, withColumns = true, namesOnly = false,
  report = "work_order", body = null, slim = slimRow } = {}) {
  const base = `https://${env.APPFOLIO_DATABASE}.appfolio.com`;
  const auth = "Basic " + btoa(`${env.APPFOLIO_CLIENT_ID}:${env.APPFOLIO_CLIENT_SECRET}`);
  const lookbackDays = Math.max(1, parseInt(env.LOOKBACK_DAYS || "730", 10) || 730);
  const headers = {
    authorization: auth,
    accept: "application/json",
    "x-request-timeout": String(REQUEST_TIMEOUT_S)
  };

  const reportUrl = `${base}/api/v2/reports/${report}.json`;
  let res = await fetchImpl(reportUrl, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body || buildBody({ lookbackDays, now, withColumns }))
  });

  const rows = [];
  for (let page = 0; ; page++) {
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).slice(0, 200);
      // Say which request failed (page number and path, never credentials)
      // so problems on later pages are easy to tell apart from the first call.
      const where = `page ${page + 1}: ${new URL(res.url || reportUrl).pathname}`;
      return { error: `AppFolio returned ${res.status}`, status: res.status,
        detail: `${where}${body ? " · " + body : ""}` };
    }
    const data = await res.json();
    // Setup aid: column NAMES only (no values), to map fields AppFolio names
    // differently from the CSV. Never returns any row data.
    if (namesOnly) return { names: Object.keys((data.results || [])[0] || {}) };
    for (const r of data.results || []) rows.push(slim(r));
    if (!data.next_page_url || page + 1 >= MAX_PAGES) {
      return { rows, truncated: Boolean(data.next_page_url) };
    }
    // next_page_url may be absolute or relative; only ever follow it on the
    // same AppFolio host, so the credentials can't be sent anywhere else.
    // A relative next_page_url ("work_order.json?..." or "/work_order.json?...")
    // is relative to the reports path, not the site root.
    const raw = String(data.next_page_url);
    const next = /^https?:/i.test(raw) || raw.startsWith("/api/")
      ? new URL(raw, base)
      : new URL(raw.replace(/^\//, ""), `${base}/api/v2/reports/`);
    if (next.origin !== base) return { error: "Unexpected next_page_url host", status: 502 };
    // AppFolio docs: POST to next_page_url, with NO filters (it reuses the
    // first run's results for 30 minutes). Content-Type is still required.
    res = await fetchImpl(next.toString(), {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: "{}"
    });
  }
}

/*
 * PORTFOLIOS (Dec 11, 2026)
 * The dashboard groups work orders by the PM portfolio of the property.
 * The Work Order report has no portfolio column, so the relay also reads
 * AppFolio's Property Directory report and adds ONE field, "portfolio", to
 * each work order, joined on property_id. Nothing else from the directory
 * (owners, addresses, bank details...) leaves this function.
 * The portfolio column is found by name: the first column whose name is
 * "portfolio" (any case/spacing), else one containing "portfolio" but not
 * "id". If the directory call fails, work orders still load without it and
 * the response says why (portfolioError).
 */
export function pickPortfolioKey(names) {
  const n = names.map(k => [k, normKey(k)]);
  const exact = n.find(([, v]) => v === "portfolio" || v === "portfolio name");
  if (exact) return exact[0];
  const loose = n.find(([, v]) => v.includes("portfolio") && !/\bid\b/.test(v));
  return loose ? loose[0] : null;
}

export async function fetchPortfolios(env, opts = {}) {
  let portfolioKey = null, idKey = null;
  const slim = r => {
    const names = Object.keys(r || {});
    if (!portfolioKey) portfolioKey = pickPortfolioKey(names);
    if (!idKey) idKey = names.find(k => normKey(k) === "property id") || null;
    return { id: idKey ? String(r[idKey] ?? "") : "", portfolio: portfolioKey ? String(r[portfolioKey] ?? "") : "" };
  };
  const r = await fetchAllRows(env, { ...opts, report: "property_directory",
    body: { property_visibility: "all" }, slim });
  if (r.error) return { error: `${r.error}${r.detail ? " · " + r.detail : ""}` };
  if (!portfolioKey) return { error: "no portfolio column in the Property Directory report" };
  if (!idKey) return { error: "no property_id column in the Property Directory report" };
  const byId = {};
  for (const row of r.rows) if (row.id) byId[row.id] = row.portfolio;
  return { byId };
}

export async function onRequestGet({ request, env }) {
  // 1. Login check. Cloudflare Access adds this header to every request it
  //    lets through; a request without it skipped the login screen.
  if (env.REQUIRE_ACCESS !== "false" && !request.headers.get("cf-access-jwt-assertion")) {
    return json(403, { error: "Sign-in required. This site must sit behind Cloudflare Access." });
  }
  // Report WHICH variables are missing (names only, never values) so a
  // setup mistake is quick to spot.
  const missing = ["APPFOLIO_CLIENT_ID", "APPFOLIO_CLIENT_SECRET", "APPFOLIO_DATABASE"]
    .filter(k => !String(env[k] || "").trim());
  if (missing.length) {
    return json(500, { error: "AppFolio connection is not configured yet (missing environment variables).",
      detail: "Missing: " + missing.join(", ") });
  }

  try {
    const cn = new URL(request.url).searchParams.get("column_names");
    if (cn === "1" || cn === "property_directory") {
      const r = cn === "1"
        ? await fetchAllRows(env, { withColumns: false, namesOnly: true })
        : await fetchAllRows(env, { namesOnly: true, report: "property_directory", body: { property_visibility: "all" } });
      return r.error ? json(502, { error: r.error, detail: r.detail || "" }) : json(200, { columnNames: r.names });
    }
    let result = await fetchAllRows(env);
    // If AppFolio rejects our column names, ask for all columns and filter
    // here instead. The browser still only ever sees whitelisted fields.
    if (result.error && result.status === 400) {
      result = await fetchAllRows(env, { withColumns: false });
    }
    if (result.error) {
      // 401/403 = bad or under-privileged keys; 422 = report timed out.
      return json(502, { error: result.error, detail: result.detail || "" });
    }
    // Add each work order's portfolio (see PORTFOLIOS above).
    let portfolioError = null;
    const p = await fetchPortfolios(env).catch(e => ({ error: String(e && e.message || e).slice(0, 200) }));
    if (p.error) portfolioError = p.error;
    else {
      for (const row of result.rows) {
        const idKey = Object.keys(row).find(k => normKey(k) === "property id");
        const id = idKey ? row[idKey] : "";
        row.portfolio = (id && p.byId[id]) || "";
      }
    }
    return json(200, {
      source: "AppFolio Reports API v2 · Work Order + Property Directory (portfolio)",
      portfolioError,
      fetchedAt: new Date().toISOString(),
      // Where "open in AppFolio" links point (the database's own site; the
      // person still signs in to AppFolio as usual).
      appfolioBase: `https://${env.APPFOLIO_DATABASE}.appfolio.com`,
      count: result.rows.length,
      truncated: result.truncated,
      rows: result.rows
    });
  } catch (e) {
    return json(502, { error: "Couldn't reach AppFolio.", detail: String(e && e.message || e).slice(0, 300) });
  }
}
