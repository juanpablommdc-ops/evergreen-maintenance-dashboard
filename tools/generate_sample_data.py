#!/usr/bin/env python3
"""
generate_sample_data.py
=======================

Builds a SYNTHETIC export of AppFolio's "Work Order" report, shaped like
Evergreen's real report (column list checked Dec 7, 2026), so the dashboard
can be demonstrated and tested without touching any real data.

Everything in the output is invented:
  * Property names are made-up numbers on "Sample" avenues.
  * People are fictional names.
  * Vendors are generic trade names with a "(Sample)" suffix.
  * Resident columns (Primary Resident, email, phone, Requesting Resident)
    are present as HEADERS ONLY and always left blank.
  * No phone numbers, emails, access codes or real addresses anywhere.

What it mimics from Evergreen's real report:
  * The full list of 79 column headers, in the same order.
  * "Created At" is DATE ONLY (mm/dd/yyyy); "Scheduled Start" has a time.
  * "Work Order Type" is Resident, Internal or Unit Turn.
  * Urgency is mostly marked in the Job Description with "(U)" / "(N)";
    the Priority column says "Urgent" on very few rows.
  * Most rows list more than one name in "Assigned User".
  * Rows are grouped by property, with a group heading row before each
    property (the real CSV's group-row format is NOT verified; this is the
    common shape: the heading in the first cell, everything else blank).
  * It does NOT contain photo, vendor-acceptance or assignment-date columns,
    because Evergreen's report doesn't have them.
  * Unlike the report's default filter, it includes ALL statuses (Work Done
    and Completed too), which is how the dashboard should be fed.

Outputs (both written to ../sample-data/):
  1. sample-work-orders.csv  - upload it through the dashboard like a real export
  2. sample-data.js          - the same CSV as a JS string for "Load sample data"
                               (the page's CSP blocks fetch(), even same-site)

Generated relative to a FIXED "as of" moment (SAMPLE_AS_OF) so the demo and the
tests are deterministic.

Usage:
    python3 tools/generate_sample_data.py
"""

import csv
import io
import json
import random
from datetime import datetime, timedelta
from pathlib import Path

# ---------------------------------------------------------------------------
# Fixed settings
# ---------------------------------------------------------------------------
SAMPLE_AS_OF = datetime(2026, 12, 7, 9, 0)   # Pacific wall-clock
RNG = random.Random(20261207)                 # seeded: identical output every run
N_WORK_ORDERS = 150

# Fictional people. Evergreen's SOP assigns each work order to the
# Maintenance Manager AND the property's PM, so "Assigned User" usually holds
# two names. The dashboard's "Not a PM" box is pre-filled with these for
# the sample.
MAINTENANCE_MANAGER = "Riley Park"
COORDINATOR = "Morgan Lee"
PMS = ["Avery Chen", "Jordan Blake", "Sam Ortiz", "Taylor Reed", "Casey Moore"]

STREETS = ["Alder", "Birch", "Cedar", "Dogwood", "Elm", "Fir", "Hemlock", "Juniper",
           "Larch", "Maple", "Oak", "Pine", "Spruce", "Willow", "Yew"]

VENDORS = {
    "Plumbing": ["Northline Plumbing (Sample)", "Riverbend Rooter (Sample)"],
    "HVAC": ["Summit Heating & Air (Sample)"],
    "Electrical": ["Brightwire Electric (Sample)"],
    "Appliance": ["Valley Appliance Repair (Sample)"],
    "General": ["Handy Crew Maintenance (Sample)", "Fixit Pros (Sample)"],
    "Roofing": ["Topline Roofing (Sample)"],
}

# (short job description, trade, how likely staff tag it urgent)
JOBS = [
    ("Toilet Clogged", "Plumbing", 0.3), ("Kitchen Sink Leak", "Plumbing", 0.3),
    ("No Hot Water", "Plumbing", 0.9), ("Water Heater Leak", "Plumbing", 0.9),
    ("No Heat", "HVAC", 0.95), ("Furnace Noise", "HVAC", 0.2),
    ("Thermostat Blank", "HVAC", 0.4), ("Outlet Not Working", "Electrical", 0.1),
    ("Breaker Tripping", "Electrical", 0.6), ("Dishwasher Not Draining", "Appliance", 0.05),
    ("Fridge Not Cooling", "Appliance", 0.8), ("Dryer Not Heating", "Appliance", 0.05),
    ("Gate Off Hinges", "General", 0.0), ("Closet Door Off Track", "General", 0.0),
    ("Smoke Alarm Chirping", "General", 0.3), ("Window Won't Lock", "General", 0.3),
    ("Gutter Overflowing", "Roofing", 0.05), ("Roof Leak", "Roofing", 0.8),
]

# Longer, resident-style notes (fictional) so the 2-line "Show more" view in
# the work order list has something to show. Picked by row number, NOT by
# RNG, so adding them doesn't change any other generated value or total.
DETAILS = {
    "Toilet Clogged": "Resident says plunger did not help and water is close to the rim. Only one bathroom in the unit. Please bring an auger.",
    "Kitchen Sink Leak": "Slow drip under the sink, cabinet floor is wet and starting to swell. Resident put a bowl under it. Pictures requested by text.",
    "No Hot Water": "No hot water since last night. Pilot light appears to be out. Resident has two small children; please call before arriving.",
    "Water Heater Leak": "Water pooling around the base of the water heater in the garage closet. Resident shut off the supply valve. Check pan and drain line.",
    "No Heat": "Furnace runs but blows cold air. Thermostat set to 70, house is 58. Resident tried new batteries. Dog in unit, will be crated.",
    "Furnace Noise": "Loud rattling when the furnace starts, then a squeal for about a minute. Started after the last filter change.",
    "Thermostat Blank": "Thermostat screen is blank even with new batteries. Heat is not coming on. Resident works nights, mornings are best.",
    "Outlet Not Working": "Two outlets in the living room stopped working. GFCI in the bathroom was reset with no change.",
    "Breaker Tripping": "Kitchen breaker trips when the microwave and toaster run together. Has happened 4 times this week.",
    "Dishwasher Not Draining": "Standing water in the bottom after every cycle. Resident cleaned the filter. Some smell.",
    "Fridge Not Cooling": "Fridge is warm, freezer still cold. Resident moved food to a cooler. Coils may need cleaning or the fan may be out.",
    "Dryer Not Heating": "Dryer spins but clothes come out wet after two cycles. Vent was cleaned in the spring.",
    "Gate Off Hinges": "Back yard gate came off the top hinge in the wind. Resident propped it closed. Dog in the yard, please secure.",
    "Closet Door Off Track": "Bedroom closet sliding door fell off the bottom track. Resident leaned it against the wall.",
    "Smoke Alarm Chirping": "Hallway smoke alarm chirping every 30 seconds. Resident cannot reach it, ceiling is 10 ft.",
    "Window Won't Lock": "Ground-floor bedroom window latch is broken and won't lock. Resident concerned about security.",
    "Gutter Overflowing": "Front gutter overflows during heavy rain and water splashes against the foundation by the porch.",
    "Roof Leak": "Water stain on the bedroom ceiling is growing and dripping during rain. Resident put a bucket down. Attic access is in the closet.",
}

# Evergreen's report columns, in order (checked Dec 7, 2026).
HEADERS = [
    "Work Order Number", "Job Description", "Status", "Vendor", "Created At",
    "Estimate Req On", "Estimated On", "Scheduled Start", "Completed On", "Property",
    "Property Name", "Property ID", "Property Address", "Property Street Address 1",
    "Property Street Address 2", "Property City", "Property State", "Property Zip",
    "Unit Address", "Unit Street Address 1", "Unit Street Address 2", "Unit City",
    "Unit State", "Unit Zip", "Priority", "Work Order Type", "Service Request Number",
    "Service Request Description", "Home Warranty Expiration", "Instructions",
    "Vendor ID", "Unit ID", "Unit", "Occupancy ID", "Primary Resident",
    "Primary Resident Email", "Primary Resident Phone Number", "Created By",
    "Assigned User", "Estimate Amount", "Estimate Approval Status",
    "Estimate Approved On", "Estimate Approval Last Requested On",
    "Scheduled Start Sort", "Scheduled End", "Work Done On", "Last Billed On",
    "Canceled On", "Amount", "Invoice", "Unit Turn ID", "Corporate Charge Amount",
    "Corporate Charge ID", "Discount Amount", "Discount Bill ID", "Markup Amount",
    "Markup Bill ID", "Tenant Total Charge Amount", "Tenant Charge ID(s)",
    "Vendor Bill Amount", "Vendor Bill ID", "Vendor Charge Amount", "Vendor Charge ID",
    "Inspection ID", "Inspection Date", "Work Order ID", "Service Request ID",
    "Recurring", "Resident Requested", "Requesting Resident", "Maintenance Limit",
    "Status Notes", "Next Followup Date", "Vendor Trade", "Unit Turn Category",
    "Work Order Issue", "Survey ID", "Vendor Portal Invoices", "AI Resolved",
]
assert len(HEADERS) == 79

TARGET_DAYS = {"U": 2, "N": 7, "L": 14}


def fmt_dt(d):
    """Date + time: 12/04/2026 02:30 PM (used for Scheduled Start)."""
    return d.strftime("%m/%d/%Y %I:%M %p") if d else ""


def fmt_d(d):
    """Date only: 12/04/2026 (Created At and the '... On' columns)."""
    return d.strftime("%m/%d/%Y") if d else ""


def hours(h):
    return timedelta(hours=h)


def build_properties():
    props = []
    for i in range(25):
        props.append({
            "id": 500 + i,
            "name": f"{100 + (i * 37) % 900} {STREETS[i % len(STREETS)]} Sample Ave",
            "units": ["A", "B"] if i % 3 == 0 else [""],
            "pm": PMS[i % len(PMS)],
        })
    return props


def blank_row():
    return {h: "" for h in HEADERS}


def simulate(props):
    """
    Walk each work order through a simplified lifecycle with random delays,
    some deliberately long, so every dashboard flag has something to catch:
        created -> vendor assigned -> visit scheduled -> work done -> completed
    """
    rows = []
    for i in range(N_WORK_ORDERS):
        prop = RNG.choice(props)
        job, trade, urgent_odds = RNG.choice(JOBS)

        # Urgency the way Evergreen records it: a "(U)" or "(N)" tag in the
        # description most of the time; the Priority column almost never
        # says Urgent.
        is_urgent = RNG.random() < urgent_odds
        tag_roll = RNG.random()
        if is_urgent:
            tag = "(U) " if tag_roll < 0.9 else ""
        else:
            tag = "(N) " if tag_roll < 0.6 else ""
        priority = "Urgent" if (is_urgent and RNG.random() < 0.08) else RNG.choice(["Normal"] * 6 + ["Low"])
        level = "U" if is_urgent else ("L" if priority == "Low" else "N")

        wo_type = RNG.choices(["Resident", "Internal", "Unit Turn"], [0.74, 0.16, 0.10])[0]

        age_h = RNG.choice([
            RNG.uniform(1, 30), RNG.uniform(10, 80), RNG.uniform(24, 24 * 20),
            RNG.uniform(24 * 8, 24 * 45), RNG.uniform(24 * 30, 24 * 60)])
        created = SAMPLE_AS_OF - hours(age_h)

        status, vendor = "New", ""
        scheduled = estimated = work_done = completed = canceled = None

        if RNG.random() < 0.05 and age_h > 24:
            canceled = created + hours(RNG.uniform(2, 48))
            status = "Canceled"
        elif RNG.random() < 0.06:
            status = "Waiting"
        else:
            assign_delay = RNG.uniform(0.2, 10) if level == "U" else RNG.choice(
                [RNG.uniform(1, 24), RNG.uniform(4, 40), RNG.uniform(80, 160)])
            t = created + hours(assign_delay)
            use_estimate = level != "U" and RNG.random() < 0.12
            if t <= SAMPLE_AS_OF:
                vendor = RNG.choice(VENDORS[trade])
                status = "Assigned"
                if use_estimate:
                    t_est = t + hours(RNG.uniform(24, 96))
                    status = "Estimate Requested"
                    t = None
                    if t_est <= SAMPLE_AS_OF:
                        estimated, status = t_est, "Estimated"
                        if RNG.random() < 0.5:
                            t = t_est + hours(RNG.uniform(12, 48))
                            status = "Assigned"
                if t and t <= SAMPLE_AS_OF and status == "Assigned":
                    entry = (RNG.choice([RNG.uniform(1, 6), RNG.uniform(4, 40)]) if level == "U"
                             else RNG.choice([RNG.uniform(2, 24), RNG.uniform(8, 96), RNG.uniform(180, 280)]))
                    t_entry = t + hours(entry)
                    if t_entry <= SAMPLE_AS_OF:
                        lead = RNG.uniform(2, 30) if level == "U" else RNG.uniform(20, 24 * 6)
                        scheduled = (t_entry + hours(lead)).replace(minute=0, second=0, microsecond=0)
                        status = "Scheduled"
                        if scheduled <= SAMPLE_AS_OF and RNG.random() < 0.82:
                            wd = scheduled + hours(RNG.uniform(1, 30))
                            if wd <= SAMPLE_AS_OF:
                                work_done, status = wd, "Work Done"
                                if RNG.random() < 0.8:
                                    comp = wd + hours(RNG.uniform(12, 24 * 8))
                                    if comp <= SAMPLE_AS_OF:
                                        completed, status = comp, "Completed"

        r = blank_row()
        others = [MAINTENANCE_MANAGER] + ([COORDINATOR] if RNG.random() < 0.3 else [])
        r.update({
            "Work Order Number": f"{2000 + i}-1",
            # 2 of every 3 rows get the longer note (deterministic, no RNG)
            "Job Description": f"{tag}{job}" + (f" - {DETAILS[job]}" if i % 3 else ""),
            "Status": status,
            "Vendor": vendor,
            "Created At": fmt_d(created),
            "Estimated On": fmt_d(estimated),
            "Scheduled Start": fmt_dt(scheduled),
            "Completed On": fmt_d(completed),
            "Property": prop["name"],
            "Property Name": prop["name"],
            "Property ID": str(prop["id"]),
            "Priority": priority,
            "Work Order Type": wo_type,
            "Unit": RNG.choice(prop["units"]),
            "Created By": MAINTENANCE_MANAGER,
            "Assigned User": ", ".join(others + [prop["pm"]]),
            "Work Done On": fmt_d(work_done),
            "Canceled On": fmt_d(canceled),
            "Work Order ID": str(9000 + i),
            "Resident Requested": "Yes" if wo_type == "Resident" else "No",
            "Vendor Trade": trade,
            "Work Order Issue": job,
        })
        rows.append((created, prop["name"], r))

    # Deterministic edge cases so specific flags always have hits.
    edge = [
        # status,  vendor,                             age_days, job,                       priority
        ("New", "", 4, "(N) Closet Door Off Track", "Low"),
        ("New", "", 6, "(N) Window Won't Lock", "Normal"),
        ("Assigned", "Handy Crew Maintenance (Sample)", 9, "(N) Window Won't Lock", "Normal"),
        ("Assigned", "Fixit Pros (Sample)", 12, "Closet Door Off Track", "Low"),
        ("New", "", 1, "(U) No Heat", "Normal"),                  # urgent via tag only
        ("Assigned", "Summit Heating & Air (Sample)", 2, "No Heat", "Urgent"),  # via Priority only
        ("Work Done", "Fixit Pros (Sample)", 70, "(N) Bath Fan Noisy", "Normal"),
    ]
    for k, (st, vend, age_d, job, prio) in enumerate(edge):
        prop = props[(k * 5 + 2) % len(props)]
        created = SAMPLE_AS_OF - timedelta(days=age_d)
        r = blank_row()
        r.update({
            "Work Order Number": f"{2500 + k}-1", "Job Description": job, "Status": st,
            "Vendor": vend, "Created At": fmt_d(created), "Property": prop["name"],
            "Property Name": prop["name"], "Property ID": str(prop["id"]), "Priority": prio,
            "Work Order Type": "Resident", "Created By": MAINTENANCE_MANAGER,
            "Assigned User": f"{MAINTENANCE_MANAGER}, {prop['pm']}" if vend else prop["pm"],
            "Work Order ID": str(9500 + k), "Resident Requested": "Yes",
        })
        if st == "Work Done":
            r["Scheduled Start"] = fmt_dt((created + timedelta(days=2)).replace(hour=9, minute=0))
            r["Work Done On"] = fmt_d(created + timedelta(days=2))
        rows.append((created, prop["name"], r))
    return rows


def main():
    rows = simulate(build_properties())

    # Group by property, newest first inside each group, with a heading row
    # before each group (mimics the report's default "group by Property").
    rows.sort(key=lambda x: (x[1], -x[0].timestamp()))
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(HEADERS)
    current = None
    count = 0
    for _, prop_name, r in rows:
        if prop_name != current:
            current = prop_name
            w.writerow([f"-> {prop_name}"] + [""] * (len(HEADERS) - 1))
        w.writerow([r[h] for h in HEADERS])
        count += 1
    csv_text = buf.getvalue()

    out = Path(__file__).resolve().parent.parent / "sample-data"
    out.mkdir(exist_ok=True)
    (out / "sample-work-orders.csv").write_text(csv_text, encoding="utf-8")
    js = (
        "/*\n"
        " * sample-data.js - GENERATED by tools/generate_sample_data.py. Do not edit.\n"
        " * 100% synthetic: fictional properties, people and vendors; resident\n"
        " * columns are blank. Embedded as a string because the page's CSP blocks fetch().\n"
        " */\n"
        "window.EPM_SAMPLE = {\n"
        f"  asOf: {json.dumps(SAMPLE_AS_OF.strftime('%Y-%m-%dT%H:%M'))},\n"
        f"  notAPm: {json.dumps([MAINTENANCE_MANAGER, COORDINATOR])},\n"
        f"  csv: {json.dumps(csv_text)}\n"
        "};\n"
    )
    (out / "sample-data.js").write_text(js, encoding="utf-8")
    print(f"Wrote {count} synthetic work orders (+ group rows) to {out}")


if __name__ == "__main__":
    main()
