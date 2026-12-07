#!/usr/bin/env python3
"""
check_sample.py
===============
An INDEPENDENT re-implementation of the dashboard rules in Python, written
from the indicator table in the README (not translated from the JS). It
recomputes every total for the synthetic sample and compares them with what
the JavaScript produced (tests/.js-totals.json, written by run-tests.js).

If the two disagree, one of them misreads the spec.

Usage:  node tests/run-tests.js && python3 tests/check_sample.py
"""
import csv
import json
import sys
from datetime import datetime, date, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
PT = ZoneInfo("America/Los_Angeles")
AS_OF = datetime(2026, 12, 7, 9, 0, tzinfo=PT)
NOT_A_PM = {"riley park", "morgan lee"}

OPEN = {"new", "estimate requested", "estimated", "assigned", "scheduled", "waiting"}
DONE = {"work done", "ready to bill", "completed", "completed no need to bill"}
TARGET = {"Urgent": 2, "Normal": 7, "Low": 14}


def parse(s):
    """Returns (value, has_time): a datetime (Pacific) or a date."""
    s = (s or "").strip()
    if not s:
        return None
    try:
        return datetime.strptime(s, "%m/%d/%Y %I:%M %p").replace(tzinfo=PT)
    except ValueError:
        return datetime.strptime(s, "%m/%d/%Y").date()


def age_days(v):
    """Exact days for datetimes; whole calendar days for dates."""
    if isinstance(v, datetime):
        return (AS_OF - v) / timedelta(days=1)
    return (AS_OF.date() - v).days


def is_work_order(r):
    n, st = r["Work Order Number"].strip(), r["Status"].strip()
    return bool(n and st and any(c.isdigit() for c in n) and not n.lower().startswith("total"))


raw = list(csv.DictReader(open(ROOT / "sample-data" / "sample-work-orders.csv", encoding="utf-8")))
wos = [r for r in raw if is_work_order(r)]
skipped = len(raw) - len(wos)
scoped = [r for r in wos if r["Work Order Type"] != "Unit Turn"]

tot = {k: 0 for k in ["openOver2", "openOver5", "urgentLate", "normalLate", "lowLate",
                      "urgentNotScheduled", "newUnassigned", "assignedNotScheduled", "scheduledPassed",
                      "vendorAcceptLate", "missingPhotos", "waitingStuck", "workDoneNotCompleted",
                      "estimateWaiting"]}
open_by = {"Urgent": 0, "Normal": 0, "Low": 0, "Unknown": 0}
urg = {"priorityOnly": 0, "tagOnly": 0, "both": 0}
closure = {p: [0, 0] for p in TARGET}
pms = set()

for r in scoped:
    st = r["Status"].strip().lower()
    by_prio = r["Priority"] == "Urgent"
    by_tag = "(u)" in r["Job Description"].lower()
    prio = "Urgent" if (by_prio or by_tag) else r["Priority"]
    created = parse(r["Created At"])
    sched = parse(r["Scheduled Start"])
    age = age_days(created)
    names = [n.strip() for n in r["Assigned User"].split(",") if n.strip()]
    pms.add(next((n for n in names if n.lower() not in NOT_A_PM), "No PM listed"))

    if st in OPEN:
        open_by[prio] += 1
        if prio == "Urgent":
            if by_prio and by_tag: urg["both"] += 1
            elif by_prio: urg["priorityOnly"] += 1
            else: urg["tagOnly"] += 1
        if age > 2: tot["openOver2"] += 1
        if age > 5: tot["openOver5"] += 1
        if age > TARGET[prio]:
            tot[{"Urgent": "urgentLate", "Normal": "normalLate", "Low": "lowLate"}[prio]] += 1
        if prio == "Urgent" and not sched and age >= 1:      # date-only rule
            tot["urgentNotScheduled"] += 1
        if sched and age_days(sched) >= 1:
            tot["scheduledPassed"] += 1
        if r["Vendor"] and not sched and st not in {"estimate requested", "estimated", "waiting"} and age >= 7:
            tot["assignedNotScheduled"] += 1
    if st == "new" and not r["Vendor"] and age >= 3:
        tot["newUnassigned"] += 1
    if st == "waiting" and age >= 3:
        tot["waitingStuck"] += 1
    if st == "work done" and age_days(parse(r["Work Done On"])) >= 60:
        tot["workDoneNotCompleted"] += 1
    if st == "estimated" and r["Estimated On"] and age_days(parse(r["Estimated On"])) >= 1:
        tot["estimateWaiting"] += 1
    if st in DONE:
        end = parse(r["Work Done On"]) or parse(r["Completed On"])
        if end and 0 <= age_days(end) <= 30:
            closure[prio][0] += 1
            if (end - created).days <= TARGET[prio]:
                closure[prio][1] += 1

js = json.load(open(ROOT / "tests" / ".js-totals.json"))
ok = True
def check(label, py, jsv):
    global ok
    same = py == jsv
    ok &= same
    print(f"{'ok ' if same else 'DIFF'} {label:24} python={py}  js={jsv}")

for k, v in tot.items():
    check(k, v, js["totals"][k])
for p in TARGET:
    check(f"closure {p}", closure[p], [js["closure"][p]["closed"], js["closure"][p]["onTime"]])
check("open by priority", open_by, js["open"])
check("urgent by source", urg, js["urgency"])
check("non-work-order rows", skipped, js["skippedRows"])
check("work orders", len(wos), js["workOrders"])
check("PMs", sorted(pms), js["pms"])
sys.exit(0 if ok else 1)
