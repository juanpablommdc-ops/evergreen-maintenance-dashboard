/*
 * relay-tests.mjs
 * ===============
 * Tests for the AppFolio relay (functions/api/work-orders.js) with a fake
 * AppFolio. No network, no real keys.      node tests/relay-tests.mjs
 */
import assert from "node:assert";
import { onRequestGet, fetchAllRows, buildBody, slimRow, normKey, ALL_STATUSES, FIELDS, pickPortfolioKey }
  from "../functions/api/work-orders.js";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ok  ", name); }
  catch (e) { console.error("  FAIL", name, "\n      ", e.message); process.exitCode = 1; }
}
const env = { APPFOLIO_CLIENT_ID: "id", APPFOLIO_CLIENT_SECRET: "secret", APPFOLIO_DATABASE: "demo" };
const ok = data => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
const accessReq = () => new Request("https://x/api/work-orders", { headers: { "cf-access-jwt-assertion": "jwt" } });

console.log("Relay");

await test("request asks for every status, every type, created-on window, our columns", () => {
  const b = buildBody({ lookbackDays: 730, now: new Date("2026-12-08T12:00:00Z"), withColumns: true });
  assert.deepStrictEqual(b.work_order_statuses, ALL_STATUSES);
  assert.strictEqual(ALL_STATUSES.length, 12);
  assert.deepStrictEqual(b.work_order_types, ["unit_turn", "tenant_requested", "internal"]);
  assert.strictEqual(b.status_date, "0");
  assert.strictEqual(b.status_date_range_from, "2024-12-08");
  assert.strictEqual(b.status_date_range_to, "2026-12-09");
  assert.deepStrictEqual(b.columns, FIELDS);
});

await test("resident contact details and other fields are stripped", () => {
  const r = slimRow({ work_order_number: "1-1", primary_resident: "X", primary_resident_email: "x@y",
    primary_resident_phone_number: "555", "Job Description": "(U) leak", amount: 10, vendor: null });
  assert.deepStrictEqual(r, { work_order_number: "1-1", "Job Description": "(U) leak", vendor: "" });
});

await test("normKey matches snake_case, Title Case and camelCase", () => {
  assert.strictEqual(normKey("work_order_number"), "work order number");
  assert.strictEqual(normKey("Work Order Number"), "work order number");
  assert.strictEqual(normKey("workOrderNumber"), "work order number");
});

await test("Basic auth, POST to the work_order report, pages followed on the same host", async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return ok({ results: [{ work_order_number: "1", primary_resident: "X" }], next_page_url: "/api/v2/reports/work_order.json?metadata_id=abc&page=1" });
    return ok({ results: [{ work_order_number: "2" }], next_page_url: null });
  };
  const r = await fetchAllRows(env, { fetchImpl: fake });
  assert.deepStrictEqual(r.rows, [{ work_order_number: "1" }, { work_order_number: "2" }]);
  assert.strictEqual(calls[0].url, "https://demo.appfolio.com/api/v2/reports/work_order.json");
  assert.strictEqual(calls[0].init.method, "POST");
  assert.strictEqual(calls[0].init.headers.authorization, "Basic " + btoa("id:secret"));
  assert.strictEqual(calls[1].url, "https://demo.appfolio.com/api/v2/reports/work_order.json?metadata_id=abc&page=1");
  assert.strictEqual(calls[1].init.method, "POST");
  assert.strictEqual(calls[1].init.body, "{}");
});

await test("relative next_page_url resolves under /api/v2/reports/", async () => {
  const calls = [];
  const fake = async (url) => { calls.push(url);
    return calls.length === 1 ? ok({ results: [], next_page_url: "/work_order.json?metadata_id=x&page=1" }) : ok({ results: [] }); };
  await fetchAllRows(env, { fetchImpl: fake });
  assert.strictEqual(calls[1], "https://demo.appfolio.com/api/v2/reports/work_order.json?metadata_id=x&page=1");
});

await test("never follows a next_page_url on another host (keys stay with AppFolio)", async () => {
  const fake = async () => ok({ results: [], next_page_url: "https://evil.example/steal" });
  const r = await fetchAllRows(env, { fetchImpl: fake });
  assert.ok(r.error);
});

await test("refuses requests that skipped the Cloudflare Access login", async () => {
  const res = await onRequestGet({ request: new Request("https://x/api/work-orders"), env });
  assert.strictEqual(res.status, 403);
});

await test("missing configuration gives a clear 500, not a crash", async () => {
  const res = await onRequestGet({ request: accessReq(), env: {} });
  assert.strictEqual(res.status, 500);
  assert.match((await res.json()).error, /not configured/);
});

await test("400 on our column list -> retries without columns, still filtered", async () => {
  const realFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return new Response("bad column", { status: 400 });
    return ok({ results: [{ "Work Order Number": "7", "Primary Resident Email": "x@y" }] });
  };
  try {
    const res = await onRequestGet({ request: accessReq(), env });
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(bodies[1].columns, undefined);
    assert.deepStrictEqual(data.rows, [{ "Work Order Number": "7" }]);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
  } finally { globalThis.fetch = realFetch; }
});

await test("bad keys (401) surface as an error, not as empty data", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unauthorized", { status: 401 });
  try {
    const res = await onRequestGet({ request: accessReq(), env });
    assert.strictEqual(res.status, 502);
    assert.match((await res.json()).error, /401/);
  } finally { globalThis.fetch = realFetch; }
});

await test("column_names=1 returns names only, never values", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ok({ results: [{ work_order_number: "1", primary_resident_email: "x@y" }] });
  try {
    const res = await onRequestGet({ request: new Request("https://x/api/work-orders?column_names=1", { headers: { "cf-access-jwt-assertion": "j" } }), env });
    const text = await res.text();
    assert.ok(!text.includes("x@y"));
    assert.deepStrictEqual(JSON.parse(text).columnNames, ["work_order_number", "primary_resident_email"]);
  } finally { globalThis.fetch = realFetch; }
});

console.log("Portfolios (Property Directory join, Dec 11)");

await test("portfolio column picked by name, never an id column", () => {
  assert.strictEqual(pickPortfolioKey(["property_id", "portfolio_id", "portfolio"]), "portfolio");
  assert.strictEqual(pickPortfolioKey(["Property ID", "Portfolio Name"]), "Portfolio Name");
  assert.strictEqual(pickPortfolioKey(["property_id", "portfolio_id"]), null);
});

await test("work orders get ONLY a portfolio field from the directory, joined on property_id", async () => {
  const realFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    if (url.includes("work_order")) return ok({ results: [
      { work_order_number: "1", property_id: "10" }, { work_order_number: "2", property_id: "99" }] });
    return ok({ results: [{ property_id: "10", portfolio: "Sammy PM", owner_name: "Secret Owner", owner_bank: "123" }] });
  };
  try {
    const res = await onRequestGet({ request: accessReq(), env });
    const text = await res.text();
    const data = JSON.parse(text);
    assert.ok(urls[1].endsWith("/api/v2/reports/property_directory.json"));
    assert.deepStrictEqual(data.rows, [
      { work_order_number: "1", property_id: "10", portfolio: "Sammy PM" },
      { work_order_number: "2", property_id: "99", portfolio: "" }]);
    assert.strictEqual(data.portfolioError, null);
    assert.ok(!text.includes("Secret Owner") && !text.includes("123\""));
  } finally { globalThis.fetch = realFetch; }
});

await test("directory failure still returns work orders, with portfolioError", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => url.includes("work_order")
    ? ok({ results: [{ work_order_number: "1", property_id: "10" }] })
    : new Response("forbidden", { status: 403 });
  try {
    const res = await onRequestGet({ request: accessReq(), env });
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(data.rows, [{ work_order_number: "1", property_id: "10" }]);
    assert.match(data.portfolioError, /403/);
  } finally { globalThis.fetch = realFetch; }
});

await test("column_names=property_directory returns directory names only", async () => {
  const realFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => { urls.push(url); return ok({ results: [{ property_id: "1", portfolio: "X PM", owner_name: "Secret" }] }); };
  try {
    const res = await onRequestGet({ request: new Request("https://x/api/work-orders?column_names=property_directory", { headers: { "cf-access-jwt-assertion": "j" } }), env });
    const text = await res.text();
    assert.ok(urls[0].endsWith("property_directory.json"));
    assert.ok(!text.includes("Secret") && !text.includes("X PM"));
    assert.deepStrictEqual(JSON.parse(text).columnNames, ["property_id", "portfolio", "owner_name"]);
  } finally { globalThis.fetch = realFetch; }
});

console.log(`\n${passed} passed`);
