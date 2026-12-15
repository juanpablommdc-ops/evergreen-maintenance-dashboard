/*
 * run-tests.js
 * ============
 * Plain Node test runner (no npm install needed):   node tests/run-tests.js
 *
 * Loads the same browser scripts into a sandbox with a fake `window`, then
 * checks the parts most likely to break: CSV parsing, Pacific-time dates,
 * date-only ages, urgency sources, group-row tolerance, PM detection and
 * every indicator rule on hand-made cases. Finally it writes the indicator
 * totals for the synthetic sample to tests/.js-totals.json so the
 * independent Python check (tests/check_sample.py) can compare.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const plain = v => JSON.parse(JSON.stringify(v)); // vm objects come from another realm

const root = path.join(__dirname, "..");
function load() {
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  ["js/config.js", "js/csv.js", "js/dates.js", "js/indicators.js", "sample-data/sample-data.js"]
    .forEach(f => vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f }));
  return sandbox.window;
}
const W = load();
const { csv, dates: D, indicators: IND, config: CFG } = W.EPM;

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  ", name); }
  catch (e) { console.error("  FAIL", name, "\n      ", e.message); process.exitCode = 1; }
}

console.log("CSV parsing");
test("quoted commas, escaped quotes, embedded newline, BOM", () => {
  const rows = csv.parseCsv('﻿A,B,C\r\n"x, y","say ""hi""","line1\nline2"\r\n');
  assert.deepStrictEqual(plain(rows), [["A", "B", "C"], ["x, y", 'say "hi"', "line1\nline2"]]);
});
test("skips report title lines above the header", () => {
  const { headers, records } = csv.toRecords(csv.parseCsv("Work Order\nProperty Visibility: Active\nWork Order Number,Status\n1-1,New\n"));
  assert.deepStrictEqual(plain(headers), ["Work Order Number", "Status"]);
  assert.strictEqual(records[0].Status, "New");
});

console.log("Column mapping (Evergreen's real header list)");
const REAL_HEADERS = fs.readFileSync(path.join(root, "sample-data/sample-work-orders.csv"), "utf8").split(/\r?\n/)[0].split(",");
test("all 79 real headers present in the sample", () => assert.strictEqual(REAL_HEADERS.length, 79));
test("every standard field maps; photo/acceptance columns don't", () => {
  const { map } = IND.mapColumns(REAL_HEADERS);
  ["woNumber", "property", "unit", "priority", "type", "job", "status", "vendor", "assignedUser",
    "createdAt", "scheduledStart", "estimatedOn", "workDoneOn", "completedOn", "canceledOn"]
    .forEach(k => assert.ok(map[k], `missing ${k}`));
  assert.strictEqual(map.property, "Property Name");
  assert.strictEqual(map.job, "Job Description");
  ["photoCount", "vendorAssignedAt", "vendorAcceptedAt"].forEach(k => assert.ok(!map[k], `${k} should be absent`));
});

console.log("Dates (Pacific)");
test("PST: 12/04/2026 09:00 AM = 17:00 UTC", () =>
  assert.strictEqual(new Date(D.parseCell("12/04/2026 09:00 AM").ms).toISOString(), "2026-12-04T17:00:00.000Z"));
test("PDT: 07/01/2026 2:30 PM = 21:30 UTC", () =>
  assert.strictEqual(new Date(D.parseCell("07/01/2026 2:30 PM").ms).toISOString(), "2026-07-01T21:30:00.000Z"));
test("12 AM / 12 PM edge cases", () => {
  assert.strictEqual(new Date(D.parseCell("12/04/2026 12:00 AM").ms).toISOString(), "2026-12-04T08:00:00.000Z");
  assert.strictEqual(new Date(D.parseCell("12/04/2026 12:15 PM").ms).toISOString(), "2026-12-04T20:15:00.000Z");
});
test("date-only -> hasTime false", () => assert.strictEqual(D.parseCell("12/04/2026").hasTime, false));
test("date-only age = whole calendar days, any hour of the as-of day", () => {
  const c = D.parseCell("12/04/2026");
  assert.strictEqual(D.ageDays(c, D.parseCell("12/07/2026 12:05 AM").ms), 3);
  assert.strictEqual(D.ageDays(c, D.parseCell("12/07/2026 11:55 PM").ms), 3);
  assert.strictEqual(D.ageText(D.parseCell("12/07/2026"), D.parseCell("12/07/2026 09:00 AM").ms), "today");
});
test("calendar days across the DST change (Nov 1)", () =>
  assert.strictEqual(D.ageDays(D.parseCell("10/31/2026"), D.parseCell("11/02/2026 09:00 AM").ms), 2));
test("blank and garbage -> null", () => {
  assert.strictEqual(D.parseCell(""), null);
  assert.strictEqual(D.parseCell("n/a"), null);
});

console.log("PM detection");
test("skips names in Not-a-PM list", () => {
  assert.strictEqual(IND.pickPm("Riley Park, Morgan Lee, Avery Chen", ["riley park", "Morgan Lee"]), "Avery Chen");
  assert.strictEqual(IND.pickPm("", []), "No PM listed");
});

console.log("PM portfolio groups (Dec 11)");
test("portfolio name decides the PM; spelling variants match", () => {
  assert.strictEqual(IND.groupPm("Viviana Rosales PM", "Ted Pescador", []), "Viviana");
  assert.strictEqual(IND.groupPm("Bibiana Rosales PM", "", []), "Viviana");
  assert.strictEqual(IND.groupPm("RUBEN portfolio", "Sammy X", []), "Ruben"); // portfolio wins over assigned user
  assert.strictEqual(IND.groupPm("Commercial", "Sammy X", []), "Not in a PM portfolio");
});
test("no portfolio -> Assigned User is searched instead", () => {
  assert.strictEqual(IND.groupPm("", "Ted Pescador, Sammy Lee", []), "Sammy");
  assert.strictEqual(IND.groupPm("", "Roland Miro", []), "Not in a PM portfolio");
});
test("PM rows: all 3 PMs always listed in order, other group last, open by status", () => {
  const headers = ["work_order_number", "priority", "status", "created_at", "portfolio", "job_description"];
  const recs = [
    { work_order_number: "1-1", priority: "Normal", status: "Scheduled", created_at: "2026-12-01", portfolio: "Sammy PM", job_description: "(U) leak" },
    { work_order_number: "2-1", priority: "Normal", status: "New", created_at: "2026-12-01", portfolio: "Sammy PM", job_description: "" },
    { work_order_number: "3-1", priority: "Normal", status: "Completed", created_at: "2026-12-01", portfolio: "Other", job_description: "" }
  ];
  const { map } = IND.mapColumns(headers);
  const ev = IND.evaluate(IND.normalize(recs, map, []).workOrders, { asOf: D.parseCell("12/07/2026 09:00 AM").ms, columnMap: map });
  assert.deepStrictEqual(plain(ev.byPm.map(r => r.pm)), ["Viviana", "Ruben", "Sammy", "Not in a PM portfolio"]);
  const sammy = ev.byPm[2];
  assert.strictEqual(sammy.openTotal, 2);
  assert.deepStrictEqual(plain(sammy.open), { Urgent: 1, NonUrgent: 1 });
  assert.deepStrictEqual(plain(sammy.byStatus), { Scheduled: 1, New: 1 });
  assert.strictEqual(ev.byPm[3].openTotal, 0);
});

console.log("Speed to Repair (PMOP)");
test("created -> work done, unit turns and canceled excluded, 30-day and 182-day windows", () => {
  const headers = ["work_order_number", "priority", "status", "created_at", "work_completed_on", "completed_on", "work_order_type"];
  const recs = [
    { work_order_number: "1", priority: "Normal", status: "Completed", created_at: "2026-12-01", work_completed_on: "2026-12-03", completed_on: "2026-12-05", work_order_type: "Resident" }, // 2d, done 4d ago
    { work_order_number: "2", priority: "Normal", status: "Work Done", created_at: "2026-11-20", work_completed_on: "2026-11-30", completed_on: "", work_order_type: "Internal" }, // 10d, 7d ago
    { work_order_number: "3", priority: "Normal", status: "Completed", created_at: "2026-08-01", work_completed_on: "", completed_on: "2026-08-07", work_order_type: "Resident" }, // 6d, ~4 months ago
    { work_order_number: "4", priority: "Normal", status: "Completed", created_at: "2026-12-01", work_completed_on: "2026-12-02", completed_on: "", work_order_type: "Unit Turn" }, // excluded
    { work_order_number: "5", priority: "Normal", status: "Canceled", created_at: "2026-12-01", work_completed_on: "2026-12-02", completed_on: "", work_order_type: "Resident" }, // excluded
    { work_order_number: "6", priority: "Normal", status: "Scheduled", created_at: "2026-12-01", work_completed_on: "", completed_on: "", work_order_type: "Resident" } // open
  ];
  const { map } = IND.mapColumns(headers);
  const ev = IND.evaluate(IND.normalize(recs, map, []).workOrders, { asOf: D.parseCell("12/07/2026 09:00 AM").ms, columnMap: map });
  const s = plain(ev.speedToRepair);
  assert.deepStrictEqual([s.current.n, s.current.avg, s.current.median], [2, 6, 6]);
  assert.deepStrictEqual([s.rolling.n, s.rolling.avg, s.rolling.median], [3, 6, 6]);
  assert.strictEqual(s.pmopTopQuartileDays, 3);
});

console.log("Urgency sources (proposal)");
test("Priority only / (U) tag only / both / neither", () => {
  assert.deepStrictEqual(plain(IND.urgencySources("Urgent", "No Heat")), ["Priority"]);
  assert.deepStrictEqual(plain(IND.urgencySources("Normal", "(U) No Heat")), ["(U) tag"]);
  assert.deepStrictEqual(plain(IND.urgencySources("Urgent", "(u) no heat")), ["Priority", "(U) tag"]);
  assert.deepStrictEqual(plain(IND.urgencySources("Normal", "(N) Toilet Clogged")), []);
});
test("switching the tag off falls back to Priority only", () => {
  const W2 = load();
  W2.EPM.config.urgency.useDescriptionTag = false;
  assert.deepStrictEqual(plain(W2.EPM.indicators.urgencySources("Normal", "(U) No Heat")), []);
  assert.deepStrictEqual(plain(W2.EPM.indicators.urgencySources("Urgent", "No Heat")), ["Priority"]);
});

console.log("Group rows");
test("group headings, totals and blank lines are skipped", () => {
  const text = "Work Order Number,Status,Priority,Created At\n" +
    "-> 101 Alder Sample Ave,,,\n2001-1,New,Normal,12/01/2026\n" +
    "Property: 102 Birch,,,\n2002-1,Assigned,Normal,12/02/2026\nTotal,,,\n,,,\n";
  const { headers, records } = csv.toRecords(csv.parseCsv(text));
  const { map } = IND.mapColumns(headers);
  const out = IND.normalize(records, map, []);
  assert.deepStrictEqual(plain(out.workOrders.map(w => w.woNumber)), ["2001-1", "2002-1"]);
  assert.strictEqual(out.skippedRows, 3);
});

console.log("Indicator rules, date-only Created At (Evergreen's case)");
const AS_OF = D.parseCell("12/07/2026 09:00 AM").ms;
const HEAD = ["Work Order Number", "Priority", "Job Description", "Status", "Vendor", "Created At",
  "Scheduled Start", "Work Done On", "Estimated On", "Assigned User", "Work Order Type"];
function run(rows, opts = {}) {
  const text = [HEAD.join(",")].concat(rows.map(r => r.map(v => `"${v}"`).join(","))).join("\n");
  const { headers, records } = csv.toRecords(csv.parseCsv(text));
  const { map } = IND.mapColumns(headers);
  const { workOrders } = IND.normalize(records, map, []);
  const ev = IND.evaluate(workOrders, { asOf: AS_OF, includeUnitTurns: !!opts.turns, columnMap: map });
  const ids = id => plain(ev.workOrders.filter(w => w.flags.some(f => f.id === id)).map(w => w.woNumber)).sort();
  ids.ev = ev;
  return ids;
}
//  WO   Prio      Job                 Status       Vendor Created      Sched                 WorkDone      Est          Assigned  Type
const R = run([
  ["1", "Normal", "(U) No Heat",       "Assigned",  "V", "12/04/2026", "",                   "", "",           "A", "Resident"],  // urgent via tag, 3d
  ["2", "Urgent", "No Heat",           "New",       "",  "12/07/2026", "",                   "", "",           "A", "Resident"],  // urgent via Priority, today
  ["3", "Normal", "(U) Water Leak",    "New",       "",  "12/06/2026", "",                   "", "",           "A", "Resident"],  // urgent tag, 1d, unscheduled
  ["4", "Normal", "(N) Toilet",        "New",       "",  "12/03/2026", "",                   "", "",           "A", "Resident"],  // 4d New no vendor
  ["5", "Normal", "(N) Furnace",       "Assigned",  "V", "11/28/2026", "",                   "", "",           "A", "Resident"],  // 9d
  ["6", "Normal", "Outlet",            "Scheduled", "V", "12/01/2026", "12/05/2026 09:00 AM", "", "",          "A", "Internal"],  // sched passed
  ["7", "Normal", "Outlet",            "Scheduled", "V", "12/05/2026", "12/06/2026 10:00 AM", "", "",          "A", "Internal"],  // <1 day
  ["8", "Low",    "Gate",              "Waiting",   "",  "12/02/2026", "",                   "", "",           "A", "Resident"],  // waiting 5d
  ["9", "Low",    "Fan",               "Work Done", "V", "09/01/2026", "09/03/2026 09:00 AM", "09/03/2026", "", "A", "Internal"],  // done 60+d
  ["10", "Normal", "Bid",              "Estimated", "V", "11/25/2026", "",                   "", "12/04/2026", "A", "Internal"],  // estimate 3d
  ["11", "Normal", "Turn",             "Assigned",  "V", "11/01/2026", "",                   "", "",           "A", "Unit Turn"], // hidden
  ["12", "Normal", "(N) Blinds",       "Scheduled", "V", "12/05/2026", "12/09/2026 09:00 AM", "", "",          "A", "Resident"]   // 2d: not >2
]);
test("open > 2 days (strictly more, calendar days)", () => assert.deepStrictEqual(R("openOver2"), ["1", "10", "4", "5", "6", "8"]));
test("open > 5 days", () => assert.deepStrictEqual(R("openOver5"), ["10", "5", "6"]));
test("urgent past 2 days uses the (U) tag", () => assert.deepStrictEqual(R("urgentLate"), ["1"]));
test("non-urgent (normal + low) past 7 days, unit turn excluded", () => assert.deepStrictEqual(R("nonUrgentLate"), ["10", "5"]));
test("a Low work order uses the 7-day non-urgent target (Dec 11 merge)", () => {
  const Rl = run([["20", "Low", "Gate", "Assigned", "V", "11/29/2026", "", "", "", "A", "Resident"]]); // 8d
  assert.deepStrictEqual(Rl("nonUrgentLate"), ["20"]);
  assert.deepStrictEqual(plain(Rl.ev.openByPriority), { Urgent: 0, NonUrgent: 1 });
});
test("urgent not scheduled: date-only = created an earlier day", () => assert.deepStrictEqual(R("urgentNotScheduled"), ["1", "3"]));
test("New & unassigned 3+ days", () => assert.deepStrictEqual(R("newUnassigned"), ["4"]));
test("Assigned not scheduled 7+ days, counted from creation", () => assert.deepStrictEqual(R("assignedNotScheduled"), ["5"]));
test("Scheduled passed, still open", () => assert.deepStrictEqual(R("scheduledPassed"), ["6"]));
test("Waiting 3+ days (proposal)", () => assert.deepStrictEqual(R("waitingStuck"), ["8"]));
test("Work Done not Completed 60+ days (proposal)", () => assert.deepStrictEqual(R("workDoneNotCompleted"), ["9"]));
test("Estimate waiting 1+ day (proposal)", () => assert.deepStrictEqual(R("estimateWaiting"), ["10"]));
test("evaluate reports date-only Created At", () => assert.strictEqual(R.ev.createdHasTime, false));
test("urgency counts by source", () => assert.deepStrictEqual(plain(R.ev.urgency), { priorityOnly: 1, tagOnly: 2, both: 0 }));
// Dec 7, 2026: photo and vendor-acceptance cards removed (no data in the report)
test("photo / acceptance cards are not shown", () => {
  assert.ok(!("missingPhotos" in R.ev.available), "missingPhotos card should be gone");
  assert.ok(!("vendorAcceptLate" in R.ev.available), "vendorAcceptLate card should be gone");
});
test("Unit Turn included when toggled", () => {
  const Rt = run([["11", "Normal", "Turn", "Assigned", "V", "11/01/2026", "", "", "", "A", "Unit Turn"]], { turns: true });
  assert.deepStrictEqual(Rt("nonUrgentLate"), ["11"]);
});
test("no done rows -> doneRows 0 (app shows 'export all statuses')", () => assert.strictEqual(
  run([["1", "Normal", "x", "New", "", "12/01/2026", "", "", "", "A", "Resident"]]).ev.doneRows, 0));

console.log("Indicator rules, timed Created At (if AppFolio ever adds times)");
test("urgent not scheduled uses 4 hours when Created At has a time", () => {
  const Rh = run([
    ["1", "Urgent", "x", "New", "", "12/07/2026 06:00 AM", "", "", "", "A", "Resident"],  // 3h
    ["2", "Urgent", "x", "New", "", "12/07/2026 04:30 AM", "", "", "", "A", "Resident"]   // 4.5h
  ]);
  assert.deepStrictEqual(Rh("urgentNotScheduled"), ["2"]);
  assert.strictEqual(Rh.ev.createdHasTime, true);
});

console.log("Live API rows");
test("snake_case API fields map to the same columns as the CSV headers", () => {
  const apiFields = ["work_order_number", "property_name", "unit_name", "priority", "work_order_type",
    "job_description", "status", "vendor", "assigned_user", "created_at", "scheduled_start",
    "estimated_on", "work_completed_on", "completed_on", "canceled_on", "portfolio",
    "service_request_id", "work_order_id"];
  const { map, report } = IND.mapColumns(apiFields);
  plain(report).filter(c => c.standard).forEach(c => assert.ok(c.foundAs, "unmapped: " + c.key));
  assert.strictEqual(map.woNumber, "work_order_number");
  assert.strictEqual(map.createdAt, "created_at");
  assert.strictEqual(map.workOrderId, "work_order_id");
  assert.strictEqual(map.serviceRequestId, "service_request_id");
});
test("AppFolio IDs are carried onto each work order (for links)", () => {
  const headers = ["work_order_number", "priority", "status", "created_at", "service_request_id", "work_order_id"];
  const { map } = IND.mapColumns(headers);
  const { workOrders } = IND.normalize([{ work_order_number: "19119-2", priority: "Normal", status: "New",
    created_at: "2026-12-15", service_request_id: "19199", work_order_id: "20843" }], map, []);
  assert.strictEqual(workOrders[0].serviceRequestId, "19199");
  assert.strictEqual(workOrders[0].workOrderId, "20843");
});
test("API-shaped rows (ISO dates, zoned timestamps) evaluate like CSV rows", () => {
  const headers = ["work_order_number", "priority", "status", "created_at", "scheduled_start", "job_description", "vendor"];
  const recs = [
    { work_order_number: "101-1", priority: "Normal", status: "New", created_at: "2026-12-01", scheduled_start: "", job_description: "(U) no heat", vendor: "" },
    { work_order_number: "102-1", priority: "Normal", status: "Scheduled", created_at: "2026-12-07", scheduled_start: "2026-12-08T17:00:00Z", job_description: "(N) faucet", vendor: "V" }
  ];
  const { map } = IND.mapColumns(headers);
  const { workOrders } = IND.normalize(recs, map, []);
  assert.strictEqual(workOrders.length, 2);
  assert.strictEqual(workOrders[0].createdAt.hasTime, false);
  assert.strictEqual(workOrders[0].priority, "Urgent");
  assert.strictEqual(workOrders[1].scheduledStart.hasTime, true);
  assert.strictEqual(D.display(workOrders[1].scheduledStart), "Dec 8, 9:00 AM"); // 17:00 UTC = 9 AM Pacific
});

console.log("Sample data totals");
const S = W.EPM_SAMPLE;
const parsed = csv.toRecords(csv.parseCsv(S.csv));
const mapped = IND.mapColumns(parsed.headers);
const norm = IND.normalize(parsed.records, mapped.map, S.notAPm);
const ev = IND.evaluate(norm.workOrders, { asOf: D.parseLocalInput(S.asOf), includeUnitTurns: false, columnMap: mapped.map });
const summary = plain({ totals: ev.totals, open: ev.openByPriority, closure: ev.closure, urgency: ev.urgency,
  speedToRepair: ev.speedToRepair,
  skippedRows: norm.skippedRows, workOrders: norm.workOrders.length, pms: [...new Set(ev.workOrders.map(w => w.pm))].sort() });
console.log(JSON.stringify(summary));
fs.writeFileSync(path.join(__dirname, ".js-totals.json"), JSON.stringify(summary));

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
