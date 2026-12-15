/*
 * indicators.js
 * =============
 * The business logic. No DOM code here, so it can be tested in Node
 * (see tests/run-tests.js) and read top-to-bottom as a spec.
 *
 * Pipeline:
 *   1. mapColumns(headers)        -> which CSV header feeds which field
 *   2. normalize(records, map)    -> clean work-order objects with parsed
 *                                    dates and the urgency decision
 *   3. evaluate(workOrders, opts) -> flags per work order + summaries per PM
 *
 * AGES. Evergreen's "Created At" is date only. Every age is computed with
 * dates.ageDays(): exact elapsed days when a time of day exists, whole
 * calendar days when it doesn't. "Older than 2 days" therefore means
 * "created 3 or more calendar days ago" on Evergreen's data.
 */
(function () {
  "use strict";

  window.EPM = window.EPM || {};
  const cfg = () => window.EPM.config;
  const D = () => window.EPM.dates;

  /** Lowercase + collapse whitespace, for forgiving comparisons. */
  // Underscores count as spaces so API field names ("work_order_number") match
  // the CSV headers ("Work Order Number") with the same column list.
  const norm = s => String(s || "").toLowerCase().replace(/[_\s]+/g, " ").trim();

  /** Is `value` one of the strings in `list` (forgiving comparison)? */
  const isOneOf = (value, list) => list.some(x => norm(x) === norm(value));

  /* ======================================================================
   * 1. Column mapping
   * ====================================================================== */

  /**
   * Match the CSV's headers to our internal fields.
   * @param {string[]} headers - header row from the uploaded CSV
   * @returns {{map:Object, report:Object[]}}
   *   map:    { fieldKey: "Exact CSV header" } for every field found
   *   report: one entry per expected field, for the "Column check" panel
   */
  function mapColumns(headers) {
    const byNorm = {};
    headers.forEach(h => { if (byNorm[norm(h)] === undefined) byNorm[norm(h)] = h; });

    const map = {};
    const report = cfg().columns.map(col => {
      const hit = col.headers.find(h => byNorm[norm(h)] !== undefined);
      if (hit) map[col.key] = byNorm[norm(hit)];
      return {
        key: col.key,
        expected: col.headers[0],
        foundAs: hit ? byNorm[norm(hit)] : null,
        required: col.required,
        standard: col.standard
      };
    });
    return { map, report };
  }

  /* ======================================================================
   * 2. Normalisation
   * ====================================================================== */

  /** "U", "urgent", "Urgent" -> "Urgent". Anything else -> "Unknown". */
  function normalizePriority(v) {
    const s = norm(v);
    if (s === "urgent" || s === "u" || s === "emergency") return "Urgent";
    if (s === "normal" || s === "n") return "Normal";
    if (s === "low" || s === "l") return "Low";
    return "Unknown";
  }

  /**
   * Decide urgency from the enabled sources in config.urgency.
   * Returns the list of sources that say "urgent" (empty = not urgent):
   *   "Priority"  -> the Priority column is Urgent
   *   "(U) tag"   -> the Job Description contains the tag
   */
  function urgencySources(priorityField, description) {
    const u = cfg().urgency;
    const out = [];
    if (u.usePriorityField && priorityField === "Urgent") out.push("Priority");
    if (u.useDescriptionTag && u.descriptionTag &&
        String(description || "").toLowerCase().includes(u.descriptionTag.toLowerCase())) {
      out.push(`${u.descriptionTag} tag`);
    }
    return out;
  }

  /**
   * Pick the PM out of the "Assigned User" cell.
   * Most of Evergreen's work orders list more than one assigned user
   * (their SOP assigns the Maintenance Manager AND the property's PM).
   * Names in `notAPm` are skipped; the first remaining name is the PM.
   */
  function pickPm(cell, notAPm) {
    const skip = (notAPm || []).map(norm).filter(Boolean);
    const names = String(cell || "").split(/[,;|]/).map(s => s.trim()).filter(Boolean);
    const pm = names.find(n => !skip.includes(norm(n)));
    return pm || "No PM listed";
  }

  /**
   * Which of the configured PM portfolios a work order belongs to
   * (config.pmGroups, Dec 11, 2026). Looks for each PM's match words in the
   * property's portfolio name; when there is no portfolio data, in the
   * Assigned User cell instead. Returns the PM's name, or otherLabel.
   * Without config.pmGroups it falls back to pickPm (first assigned user).
   */
  function groupPm(portfolio, assignedUser, notAPm) {
    const g = cfg().pmGroups;
    if (!g || !g.pms || !g.pms.length) return pickPm(assignedUser, notAPm);
    const hay = norm(portfolio) || norm(assignedUser);
    const hit = g.pms.find(pm => pm.match.some(w => hay.includes(norm(w))));
    return hit ? hit.name : g.otherLabel;
  }

  /** "Urgent" stays Urgent; Normal, Low and Unknown share the Non-urgent
   * bucket and its 7-day target (Dec 11, 2026). */
  const bucketOf = priority => (priority === "Urgent" ? "Urgent" : "NonUrgent");

  /**
   * Is this CSV row a real work order, or report furniture?
   * AppFolio's default view groups rows by Property, and exports can carry
   * group heading rows, subtotal rows or blank lines. A real work order row
   * has (a) a Work Order Number containing a digit, (b) a Status, and
   * (c) doesn't start with "Total". The exact shape of group rows in
   * Evergreen's CSV is NOT verified yet (no file downloaded); this rule
   * covers the common shapes: a heading in the first cell with the rest
   * empty, or a "Total"/"Property: X" line.
   */
  function isWorkOrderRow(rec, map) {
    const n = String(map.woNumber ? rec[map.woNumber] : "").trim();
    const status = String(map.status ? rec[map.status] : "").trim();
    if (!n || !status) return false;
    if (!/\d/.test(n)) return false;
    if (/^(total|subtotal|grand total)\b/i.test(n)) return false;
    return true;
  }

  /**
   * Turn raw CSV records into clean work-order objects.
   * @returns {{workOrders:Object[], skippedRows:number}}
   */
  function normalize(records, map, notAPm) {
    const get = (rec, key) => (map[key] ? rec[map[key]] : "");
    const dateKeys = ["createdAt", "scheduledStart", "estimatedOn", "workDoneOn",
      "completedOn", "canceledOn", "vendorAssignedAt", "vendorAcceptedAt"];

    const rows = records.filter(r => isWorkOrderRow(r, map));
    const workOrders = rows.map(r => {
      const priorityField = normalizePriority(get(r, "priority"));
      const job = get(r, "job");
      const urgentBy = urgencySources(priorityField, get(r, cfg().urgency.descriptionColumn));
      // Effective priority used by every rule: urgent if any enabled source
      // says so. If the Priority column says Urgent but that source is
      // switched off (and no tag), it falls back to Normal.
      const priority = urgentBy.length ? "Urgent" : (priorityField === "Urgent" ? "Normal" : priorityField);

      const wo = {
        woNumber: get(r, "woNumber"),
        serviceRequestId: get(r, "serviceRequestId"),
        workOrderId: get(r, "workOrderId"),
        property: get(r, "property"),
        unit: get(r, "unit"),
        priorityField,          // what the Priority column says
        priority,               // what the dashboard uses
        bucket: bucketOf(priority), // Urgent | NonUrgent (targets, tiles)
        urgentBy,               // why it's urgent (for display)
        type: get(r, "type"),
        job,
        status: get(r, "status"),
        vendor: get(r, "vendor"),
        assignedUser: get(r, "assignedUser"),
        portfolio: get(r, "portfolio"),
        pm: groupPm(get(r, "portfolio"), get(r, "assignedUser"), notAPm),
        // null when the column is absent, so "no data" never reads as zero
        photoCount: map.photoCount ? parsePhotoCount(get(r, "photoCount")) : null
      };
      dateKeys.forEach(k => { wo[k] = D().parseCell(get(r, k)); });
      return wo;
    });
    return { workOrders, skippedRows: records.length - rows.length };
  }

  /** "3" -> 3, "Yes" -> 1, "No"/"" -> 0. */
  function parsePhotoCount(v) {
    const s = norm(v);
    if (s === "" || s === "no" || s === "false") return 0;
    if (s === "yes" || s === "true") return 1;
    const n = parseInt(s, 10);
    return isNaN(n) ? 0 : n;
  }

  /* ======================================================================
   * 3. Indicator rules
   * ======================================================================
   * Each rule receives (wo, ctx) and returns either
   *   null               -> not flagged
   *   { detail: "..." }  -> flagged, with a short reason for the table
   * ctx = { asOf (ms), t (thresholds), isOpen(wo), ... , age(cell) }
   * ctx.age(cell) = days old, exact if timed, whole calendar days if not.
   */
  const RULES = {
    // Cyndi, Oct 21 call
    openOver2: (wo, ctx) => openOlderThan(wo, ctx, ctx.t.openAgeShortDays),
    openOver5: (wo, ctx) => openOlderThan(wo, ctx, ctx.t.openAgeLongDays),

    // Cyndi, Nov 18 call. Normal + Low merged into Non-urgent (Dec 11).
    urgentLate: (wo, ctx) => lateRule(wo, ctx, "Urgent"),
    nonUrgentLate: (wo, ctx) => lateRule(wo, ctx, "NonUrgent"),

    // Jessica: Urgent and not scheduled.
    //   Created At WITH time  -> 4+ hours since creation
    //   Created At date only  -> created on an earlier calendar day
    // (Evergreen's report is date only, so the second branch applies.)
    urgentNotScheduled(wo, ctx) {
      if (wo.priority !== "Urgent" || !ctx.isOpen(wo) || wo.scheduledStart || !wo.createdAt) return null;
      if (wo.createdAt.hasTime) {
        const hrs = (ctx.asOf - wo.createdAt.ms) / D().HOUR;
        if (hrs < ctx.t.urgentNotScheduledHours) return null;
        return { detail: `${D().ageLabel(ctx.asOf - wo.createdAt.ms)} without a scheduled date` };
      }
      const days = ctx.age(wo.createdAt);
      if (days < ctx.t.urgentNotScheduledDateOnlyDays) return null;
      return { detail: `created ${days}d ago (date only), no scheduled date` };
    },

    // Jessica: New and still unassigned for 3+ days
    newUnassigned(wo, ctx) {
      if (!isOneOf(wo.status, ["New"]) || wo.vendor || !wo.createdAt) return null;
      const days = ctx.age(wo.createdAt);
      if (days < ctx.t.newUnassignedDays) return null;
      return { detail: `New for ${fmtDays(days)}, no vendor` };
    },

    // Jessica: Assigned but not scheduled for 7+ days. Evergreen's report
    // has no assignment date, so this counts from creation (stated in the
    // detail text) unless a Vendor Assigned At column is ever added.
    assignedNotScheduled(wo, ctx) {
      if (!ctx.isOpen(wo) || !wo.vendor || wo.scheduledStart) return null;
      if (isOneOf(wo.status, ["Estimate Requested", "Estimated", "Waiting"])) return null;
      const from = wo.vendorAssignedAt || wo.createdAt;
      if (!from) return null;
      const days = ctx.age(from);
      if (days < ctx.t.assignedNotScheduledDays) return null;
      return { detail: `${fmtDays(days)} since ${wo.vendorAssignedAt ? "assigned" : "created"}, no scheduled date` };
    },

    // Cyndi: scheduled date passed but still open
    scheduledPassed(wo, ctx) {
      if (!ctx.isOpen(wo) || !wo.scheduledStart) return null;
      const days = ctx.age(wo.scheduledStart);
      if (days < ctx.t.scheduledPassedDays) return null;
      return { detail: `Scheduled ${D().display(wo.scheduledStart)}, still ${wo.status}` };
    },

    // Cyndi: vendor must accept within 24 hours (needs non-standard columns)
    vendorAcceptLate(wo, ctx) {
      if (!wo.vendorAssignedAt || !ctx.isRecent(wo)) return null;
      const limit = ctx.t.vendorAcceptHours * D().HOUR;
      if (wo.vendorAcceptedAt) {
        const took = wo.vendorAcceptedAt.ms - wo.vendorAssignedAt.ms;
        return took > limit ? { detail: `Accepted after ${D().ageLabel(took)}` } : null;
      }
      if (!ctx.isOpen(wo)) return null;
      const waiting = ctx.asOf - wo.vendorAssignedAt.ms;
      return waiting > limit ? { detail: `Not accepted, ${D().ageLabel(waiting)} since assigned` } : null;
    },

    // Cyndi + New WO Steps doc: every work order needs a picture
    // (needs a non-standard column)
    missingPhotos(wo, ctx) {
      if (wo.photoCount === null || !ctx.isRecent(wo)) return null;
      if (isOneOf(wo.status, ["New"]) || ctx.isCanceled(wo)) return null;
      return wo.photoCount === 0 ? { detail: "0 pictures" } : null;
    },

    // PROPOSAL: stuck in Waiting
    waitingStuck(wo, ctx) {
      if (!isOneOf(wo.status, ["Waiting"]) || !wo.createdAt) return null;
      const days = ctx.age(wo.createdAt);
      if (days < ctx.t.waitingDays) return null;
      return { detail: `Waiting, ${fmtDays(days)} since created` };
    },

    // PROPOSAL: Work Done but never moved to Completed
    workDoneNotCompleted(wo, ctx) {
      if (!isOneOf(wo.status, ["Work Done"]) || !wo.workDoneOn) return null;
      if (ctx.age(wo.workDoneOn) < ctx.t.workDoneNotCompletedDays) return null;
      return { detail: `Work Done ${D().display(wo.workDoneOn)}, not Completed` };
    },

    // PROPOSAL: estimate sent, owner hasn't approved
    estimateWaiting(wo, ctx) {
      if (!isOneOf(wo.status, ["Estimated"]) || !wo.estimatedOn) return null;
      if (ctx.age(wo.estimatedOn) < ctx.t.estimateNoOwnerReplyDays) return null;
      return { detail: `Estimate since ${D().display(wo.estimatedOn)}` };
    }
  };

  /** "3d" for whole days, "3.4d" for fractional. */
  function fmtDays(d) { return Number.isInteger(d) ? `${d}d` : `${d.toFixed(1)}d`; }

  /** Open > N days, any priority (Cyndi, Oct 21). Strictly more than N. */
  function openOlderThan(wo, ctx, n) {
    if (!ctx.isOpen(wo) || !wo.createdAt) return null;
    const days = ctx.age(wo.createdAt);
    return days > n ? { detail: `open ${fmtDays(days)}` } : null;
  }

  /** Closure targets: OPEN work order in this bucket older than target. */
  function lateRule(wo, ctx, bucket) {
    if (wo.bucket !== bucket || !ctx.isOpen(wo) || !wo.createdAt) return null;
    const target = ctx.t.closeTargetDays[bucket];
    const days = ctx.age(wo.createdAt);
    if (days <= target) return null;
    return { detail: `${fmtDays(days)} old, target ${target}d` };
  }

  /* ======================================================================
   * 4. Evaluate everything
   * ====================================================================== */

  /**
   * @param {Object[]} workOrders - normalize(...).workOrders
   * @param {Object} opts
   *   asOf             - instant (ms) to measure ages against
   *   includeUnitTurns - boolean
   *   columnMap        - from mapColumns(), to know which indicators can run
   */
  function evaluate(workOrders, opts) {
    const t = cfg().thresholds;
    const st = cfg().statuses;
    const asOf = opts.asOf;

    const ctx = {
      asOf, t,
      age: cell => D().ageDays(cell, asOf),
      isOpen: wo => isOneOf(wo.status, st.open),
      isDone: wo => isOneOf(wo.status, st.done),
      isCanceled: wo => isOneOf(wo.status, st.canceled),
      isRecent: wo => wo.createdAt && D().ageDays(wo.createdAt, asOf) <= t.recentWindowDays
    };

    const scoped = workOrders.filter(wo =>
      opts.includeUnitTurns || !isOneOf(wo.type, cfg().unitTurnTypes));

    const available = {};
    cfg().indicators.forEach(ind => {
      available[ind.id] = ind.needs.every(k => opts.columnMap[k]);
    });

    scoped.forEach(wo => {
      wo.flags = [];
      cfg().indicators.forEach(ind => {
        if (!available[ind.id]) return;
        const hit = RULES[ind.id](wo, ctx);
        if (hit) wo.flags.push({ id: ind.id, detail: hit.detail });
      });
      wo.isOpen = ctx.isOpen(wo);
      wo.ageDays = wo.createdAt ? ctx.age(wo.createdAt) : null;
      wo.ageText = wo.createdAt ? D().ageText(wo.createdAt, asOf) : "";
    });

    const totals = {};
    cfg().indicators.forEach(ind => { totals[ind.id] = 0; });
    scoped.forEach(wo => wo.flags.forEach(f => { totals[f.id]++; }));

    // Per-PM summary
    const pmMap = {};
    scoped.forEach(wo => {
      const row = pmMap[wo.pm] || (pmMap[wo.pm] = newPmRow(wo.pm));
      if (wo.isOpen) {
        row.open[wo.bucket]++; row.openTotal++;
        const st = canonicalStatus(wo.status);
        row.byStatus[st] = (row.byStatus[st] || 0) + 1;
      }
      wo.flags.forEach(f => { row.flags[f.id]++; });
      if (wo.flags.length) row.flagged++;
    });
    // With PM groups configured, every configured PM gets a row (even with
    // nothing open) in config order, and the "other" group goes last.
    const g = cfg().pmGroups;
    let byPm;
    if (g && g.pms && g.pms.length) {
      byPm = g.pms.map(p => pmMap[p.name] || newPmRow(p.name));
      if (pmMap[g.otherLabel]) byPm.push(pmMap[g.otherLabel]);
    } else {
      byPm = Object.values(pmMap).sort((a, b) => b.flagged - a.flagged || a.pm.localeCompare(b.pm));
    }

    // Precision of Created At: true only if most rows carry a time of day.
    const created = scoped.map(w => w.createdAt).filter(Boolean);
    const createdHasTime = created.length > 0 && created.filter(c => c.hasTime).length > created.length / 2;

    // Where did urgency come from (open work orders only)?
    const tag = `${cfg().urgency.descriptionTag} tag`;
    const urgency = { priorityOnly: 0, tagOnly: 0, both: 0 };
    scoped.forEach(wo => {
      if (!wo.isOpen || wo.priority !== "Urgent") return;
      const p = wo.urgentBy.includes("Priority"), g = wo.urgentBy.includes(tag);
      if (p && g) urgency.both++; else if (p) urgency.priorityOnly++; else if (g) urgency.tagOnly++;
    });

    return {
      workOrders: scoped,
      excludedUnitTurns: workOrders.length - scoped.length,
      available, totals, byPm, createdHasTime, urgency,
      doneRows: scoped.filter(ctx.isDone).length,
      openByPriority: countOpenByPriority(scoped),
      closure: closureStats(scoped, ctx),
      speedToRepair: speedToRepair(workOrders, ctx)
    };
  }

  function newPmRow(pm) {
    return {
      pm, open: { Urgent: 0, NonUrgent: 0 }, openTotal: 0, byStatus: {},
      flags: Object.fromEntries(cfg().indicators.map(i => [i.id, 0])), flagged: 0
    };
  }

  /** The configured spelling of a status ("scheduled" -> "Scheduled"). */
  function canonicalStatus(s) {
    const st = cfg().statuses;
    return [...st.open, ...st.done, ...st.canceled].find(x => norm(x) === norm(s)) || String(s || "Unknown");
  }

  function countOpenByPriority(wos) {
    const c = { Urgent: 0, NonUrgent: 0 };
    wos.forEach(wo => { if (wo.isOpen) c[wo.bucket]++; });
    return c;
  }

  /** Days from Created At to the work being done (Work Done On, else
   * Completed On). Exact when both have times, else calendar days. */
  function repairDays(wo) {
    const end = wo.workDoneOn || wo.completedOn;
    if (!end || !wo.createdAt) return null;
    const d = (end.hasTime && wo.createdAt.hasTime)
      ? (end.ms - wo.createdAt.ms) / D().DAY
      : D().calendarDays(wo.createdAt, end.ms);
    return d < 0 ? null : d;
  }

  /**
   * PMOP Speed to Repair (config.speedToRepair). Uses ALL work orders
   * passed in, minus unit turns and canceled ones, whatever the "include
   * unit turns" toggle says: the standard excludes turnover work.
   * Returns { current, rolling } where each is
   *   { n, avg, median } over work done in the last N days (null if n = 0).
   */
  function speedToRepair(wos, ctx) {
    const c = cfg().speedToRepair;
    if (!c) return null;
    const durations = [];
    wos.forEach(wo => {
      if (isOneOf(wo.type, cfg().unitTurnTypes) || ctx.isCanceled(wo) || !ctx.isDone(wo)) return;
      const end = wo.workDoneOn || wo.completedOn;
      const d = repairDays(wo);
      if (d === null) return;
      durations.push({ d, ago: ctx.age(end) });
    });
    const stats = days => {
      const xs = durations.filter(x => x.ago >= 0 && x.ago <= days).map(x => x.d).sort((a, b) => a - b);
      if (!xs.length) return { n: 0, avg: null, median: null, days };
      const mid = Math.floor(xs.length / 2);
      const median = xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
      return { n: xs.length, avg: xs.reduce((a, b) => a + b, 0) / xs.length, median, days };
    };
    return { current: stats(c.currentDays), rolling: stats(c.rollingDays),
      pmopMedianDays: c.pmopMedianDays, pmopTopQuartileDays: c.pmopTopQuartileDays };
  }

  /**
   * On-time closure rate per priority over the lookback window.
   * "Closed" = Work Done On, falling back to Completed On.
   * Duration is in exact days when both dates have times, otherwise in
   * whole calendar days between the two dates.
   * Needs Work Done / Completed rows in the file: AppFolio's default report
   * filter leaves them out (the app warns about it).
   */
  function closureStats(wos, ctx) {
    const out = {};
    ["Urgent", "NonUrgent"].forEach(p => {
      const target = ctx.t.closeTargetDays[p];
      let closed = 0, onTime = 0;
      wos.forEach(wo => {
        if (wo.bucket !== p || !ctx.isDone(wo) || !wo.createdAt) return;
        const end = wo.workDoneOn || wo.completedOn;
        if (!end) return;
        const ago = ctx.age(end);
        if (ago < 0 || ago > ctx.t.closureLookbackDays) return;
        closed++;
        const took = (end.hasTime && wo.createdAt.hasTime)
          ? (end.ms - wo.createdAt.ms) / D().DAY
          : D().calendarDays(wo.createdAt, end.ms);
        if (took <= target) onTime++;
      });
      out[p] = { closed, onTime, rate: closed ? onTime / closed : null, targetDays: target };
    });
    return out;
  }

  window.EPM.indicators = { mapColumns, normalize, evaluate, pickPm, groupPm, normalizePriority,
    urgencySources, isWorkOrderRow, RULES };
})();
