/*
 * config.js
 * =========
 * EVERYTHING a non-developer is likely to want to change lives in this file:
 *   - the time zone the business runs on,
 *   - how "urgent" is decided (Priority field and/or "(U)" in the description),
 *   - every threshold (hours / days) behind every flag,
 *   - which AppFolio statuses count as "open" vs "done",
 *   - which CSV column headers we recognise for each field,
 *   - the list of indicators, their wording and where each rule came from.
 *
 * The other scripts read from window.EPM.config and never hard-code a number.
 *
 * Load order (see index.html): config.js -> csv.js -> dates.js ->
 * indicators.js -> sample-data.js -> app.js. All files attach themselves to
 * one global object, window.EPM, so the app works as plain <script> tags
 * (no build step, no modules, opens fine from a static host or from disk).
 *
 * CHANGE LOG
 *   v0.3 (Dec 11, 2026) - review with Jessica: PM view by the 3 portfolios
 *        (Viviana, Ruben, Sammy); Normal + Low merged into "Non-urgent"
 *        (7-day target); PMOP Speed to Repair benchmark; prototype notes
 *        only in walkthrough mode (?walkthrough=1).
 *   v0.2 (Dec 7, 2026) - column names checked against Evergreen's real Work
 *        Order report; urgency switch; open > 2 / > 5 days flags; date-only
 *        Created At handling; Work Order Type values Resident / Internal /
 *        Unit Turn; Evergreen branding.
 *   v0.1 (Dec 4, 2026) - first draft.
 */
(function () {
  "use strict";

  window.EPM = window.EPM || {};

  window.EPM.config = {
    /* ------------------------------------------------------------------
     * Time zone
     * ------------------------------------------------------------------
     * Evergreen is in Oregon. AppFolio exports wall-clock values without a
     * zone, so every timestamp in the CSV is read as Pacific time.
     * Daylight saving is handled by the browser's Intl API.
     */
    timeZone: "America/Los_Angeles",

    /* Evergreen's "Created At" is DATE ONLY (checked Dec 7, 2026). When a
     * column has no time of day, ages are counted in whole CALENDAR DAYS
     * (Pacific): created Dec 4, viewed Dec 7 = 3 days old. Hour-based rules
     * can't be measured on such columns and switch to their date-only
     * wording (see the "urgentNotScheduled" indicator).
     * This hour is only used to place date-only values on a timeline for
     * sorting and for rules that compare two dates. */
    dateOnlyAssumedHour: 12,

    /* ------------------------------------------------------------------
     * Urgency  (PROPOSAL, pending Cyndi's confirmation)
     * ------------------------------------------------------------------
     * In Evergreen's report (Dec 7, 2026), of 79 open work orders only 2 had
     * Priority = "Urgent", but 24 had "(U)" in the Job Description
     * ("(N)" on 34, no tag on 21). Staff appear to mark urgency in the
     * description rather than the Priority field.
     *
     * A work order is treated as URGENT if ANY enabled source says so:
     *   usePriorityField    -> Priority column is "Urgent"
     *   useDescriptionTag   -> Job Description contains descriptionTag
     * Set useDescriptionTag to false to go back to the Priority field only.
     * The work order list shows which source(s) flagged each one.
     */
    urgency: {
      usePriorityField: true,
      useDescriptionTag: true,
      descriptionTag: "(U)",        // matched case-insensitively, anywhere in the text
      descriptionColumn: "job"      // internal field key (Job Description)
    },

    /* ------------------------------------------------------------------
     * Thresholds
     * ------------------------------------------------------------------
     * Source for each one is in the INDICATORS list further down.
     * Units are in the key name (Hours / Days). "Older than N days" means
     * strictly more than N days.
     */
    thresholds: {
      // Cyndi, Oct 21 call: open work orders older than 2 days / 5 days.
      openAgeShortDays: 2,
      openAgeLongDays: 5,

      // Closure targets (Cyndi, Nov 18 call: U = 24-48h, N = 7 days).
      // Dec 11 (Jessica): Low is almost never used, so Normal and Low share
      // one "Non-urgent" bucket with the 7-day target. (The 14-day Low
      // target from the New Work Order Steps doc is retired.)
      closeTargetDays: { Urgent: 2, NonUrgent: 7 },

      // Jessica's examples
      newUnassignedDays: 3,          // New and still unassigned
      assignedNotScheduledDays: 7,   // Assigned but not scheduled
      urgentNotScheduledHours: 4,    // Urgent and not scheduled - ONLY when
                                     // Created At has a time of day.
      urgentNotScheduledDateOnlyDays: 1, // ...date-only version: created on an
                                     // earlier calendar day, still unscheduled.

      // Cyndi: vendor must accept within 24 hours (no data source yet)
      vendorAcceptHours: 24,

      // Daily Tasks Cheat Sheet: verify with resident the day after the
      // scheduled date -> flag when scheduled start + 1 day has passed and
      // the work order is still open.
      scheduledPassedDays: 1,

      // PROPOSALS (not asked for; supported by Evergreen's own documents)
      waitingDays: 3,                // C&P text: 2 days for pictures + 1-day follow-up
      workDoneNotCompletedDays: 60,  // Daily Tasks "Work Done, Unbilled in 60 Days"
      estimateNoOwnerReplyDays: 1,   // C&P text asks owners to respond within 24h

      // On-time closure rate looks back this many days of closed work orders.
      closureLookbackDays: 30,

      // Photo & vendor-acceptance checks only look at recent work orders.
      recentWindowDays: 30
    },

    /* ------------------------------------------------------------------
     * Property manager groups (Dec 11, 2026, Jessica)
     * ------------------------------------------------------------------
     * Work orders are grouped under the PM whose PORTFOLIO the property is
     * in. Evergreen has 3 PM portfolios. A work order is matched to a PM
     * when the property's portfolio name contains one of the PM's match
     * words (case-insensitive). Without portfolio data (CSV uploads) the
     * Assigned User names are searched for the same words instead.
     * Anything that matches nobody is grouped as otherLabel.
     */
    pmGroups: {
      pms: [
        { name: "Viviana", match: ["viviana", "bibiana"] },
        { name: "Ruben",   match: ["ruben", "rubén"] },
        { name: "Sammy",   match: ["sammy"] }
      ],
      otherLabel: "Not in a PM portfolio"
    },

    /* ------------------------------------------------------------------
     * PMOP benchmark: Speed to Repair
     * ------------------------------------------------------------------
     * ProfitCoach 2024 PM Operations Standards, Maintenance Request:
     * "Days from Maintenance Request Submitted to Work Completed", excluding
     * make-ready / turnover work. Target: median 6 days, top 25% 3 days.
     * Here: Created At -> Work Done On (falls back to Completed On), unit
     * turns and canceled work orders excluded.
     *   currentDays  = "now": work completed in the last N days
     *   rollingDays  = comparison: work completed in the last N days
     */
    speedToRepair: {
      pmopMedianDays: 6,
      pmopTopQuartileDays: 3,
      currentDays: 30,
      rollingDays: 182
    },

    /* ------------------------------------------------------------------
     * Statuses (AppFolio work order statuses)
     * ------------------------------------------------------------------
     * Matching is case-insensitive and ignores extra spaces.
     * NOTE: AppFolio's default Work Order report filter leaves out Work Done
     * and Completed. Without them the closure rates can't be calculated;
     * the app says so when it sees no done rows.
     */
    statuses: {
      open: ["New", "Estimate Requested", "Estimated", "Assigned", "Scheduled", "Waiting"],
      done: ["Work Done", "Ready to Bill", "Completed", "Completed No Need To Bill"],
      canceled: ["Canceled", "Cancelled"]
    },

    /* Work Order Type values in Evergreen's report: Resident, Internal,
     * Unit Turn. Unit turns are excluded by default because Cyndi said PMs
     * handle turns by hand (Nov 18 call). The UI toggle overrides this. */
    workOrderTypes: ["Resident", "Internal", "Unit Turn"],
    unitTurnTypes: ["Unit Turn"],

    /* ------------------------------------------------------------------
     * Column mapping
     * ------------------------------------------------------------------
     * key      = the internal field name used by indicators.js
     * headers  = CSV header texts accepted for it (case/space-insensitive).
     *            The FIRST one is the exact name in Evergreen's report
     *            (checked Dec 7, 2026); the rest are fallbacks.
     * required = without it the dashboard can't run at all.
     * standard = present in Evergreen's Work Order report.
     *
     * Only these columns are kept in memory. Every other column in the file
     * (including Primary Resident, Primary Resident Email and Primary
     * Resident Phone Number) is dropped right after the file is read and is
     * never displayed or exported.
     */
    columns: [
      { key: "woNumber",        required: true,  standard: true,  headers: ["Work Order Number", "Work Order #", "WO Number"] },
      { key: "property",        required: false, standard: true,  headers: ["Property Name", "Property", "Property Address"] },
      { key: "unit",            required: false, standard: true,  headers: ["Unit", "Unit Name"] },
      { key: "priority",        required: true,  standard: true,  headers: ["Priority"] },
      { key: "type",            required: false, standard: true,  headers: ["Work Order Type", "Type"] },
      { key: "job",             required: false, standard: true,  headers: ["Job Description", "Description"] },
      { key: "status",          required: true,  standard: true,  headers: ["Status", "Work Order Status"] },
      { key: "vendor",          required: false, standard: true,  headers: ["Vendor", "Vendor Name"] },
      { key: "assignedUser",    required: false, standard: true,  headers: ["Assigned User", "Assigned Users", "Assigned To"] },
      { key: "createdAt",       required: true,  standard: true,  headers: ["Created At", "Created On", "Created"] },
      { key: "scheduledStart",  required: false, standard: true,  headers: ["Scheduled Start", "Scheduled Date"] },
      { key: "estimatedOn",     required: false, standard: true,  headers: ["Estimated On", "Estimate Date"] },
      { key: "workDoneOn",      required: false, standard: true,  headers: ["Work Done On", "Work Completed On"] },
      { key: "completedOn",     required: false, standard: true,  headers: ["Completed On", "Completed Date"] },
      { key: "canceledOn",      required: false, standard: true,  headers: ["Canceled On", "Cancelled On"] },
      // AppFolio IDs (live data only; Dec 15, 2026): used to link a work
      // order to its page in AppFolio. Not shown anywhere.
      { key: "serviceRequestId", required: false, standard: true, headers: ["Service Request Id", "Service Request ID"] },
      { key: "workOrderId",     required: false, standard: true,  headers: ["Work Order Id", "Work Order ID"] },
      // Added by the live-data relay from AppFolio's Property Directory
      // report (Dec 11, 2026). Not in the Work Order CSV export.
      { key: "portfolio",       required: false, standard: true,  headers: ["Portfolio", "Property Portfolio"] },
      // ---- NOT in Evergreen's report (confirmed Dec 7, 2026) -------------
      // Would need a custom field, a Realm-X flow, or the API. Kept so the
      // cards light up automatically if such a column is ever added.
      { key: "photoCount",      required: false, standard: false, headers: ["Photo Count", "Photos", "Picture Count"] },
      { key: "vendorAssignedAt",required: false, standard: false, headers: ["Vendor Assigned At", "Vendor Assigned On"] },
      { key: "vendorAcceptedAt",required: false, standard: false, headers: ["Vendor Accepted At", "Vendor Accepted On"] }
    ],

    /* ------------------------------------------------------------------
     * Indicators
     * ------------------------------------------------------------------
     * id       = used in code; the matching rule is in indicators.js RULES
     * source   = "Cyndi" (asked for on a call with Evergreen), "Jessica"
     *            (ProfitCoach lead's examples), "Doc" (Evergreen's own
     *            documents), or "Proposal" (our suggestion, to confirm)
     * needs    = column keys the rule can't run without. If one is missing
     *            the card shows "Needs data" instead of a misleading zero.
     * titleDateOnly / ruleDateOnly = wording used when Created At has no
     *            time of day (Evergreen's case).
     */
    indicators: [
      // walkthroughOnly: shown only in walkthrough mode (?walkthrough=1).
      // Dec 11 (Jessica): the open > 2 / > 5 day cards repeat the target
      // cards, so the delivered view leaves them out.
      { id: "openOver2", title: "Open more than 2 days", source: "Cyndi", walkthroughOnly: true,
        rule: "Any open work order created more than 2 days ago (Oct 21 call)",
        needs: ["createdAt", "status"] },
      { id: "openOver5", title: "Open more than 5 days", source: "Cyndi", walkthroughOnly: true,
        rule: "Any open work order created more than 5 days ago (Oct 21 call)",
        needs: ["createdAt", "status"] },
      { id: "urgentLate", title: "Urgent past 2-day target", source: "Cyndi",
        rule: "Open urgent work order created more than 2 days ago (Nov 18 call)",
        needs: ["priority", "createdAt", "status"] },
      { id: "nonUrgentLate", title: "Non-urgent, past 7-day target", source: "Cyndi",
        rule: "Open normal or low work order created more than 7 days ago (Nov 18 call; Normal and Low merged Dec 11)",
        needs: ["priority", "createdAt", "status"] },
      { id: "urgentNotScheduled", title: "Urgent, not scheduled 4h+", source: "Jessica",
        rule: "Open urgent work order with no Scheduled Start, 4+ hours after creation",
        titleDateOnly: "Urgent, not scheduled by next day",
        ruleDateOnly: "Date-only: open urgent work order created on an earlier day with no Scheduled Start. Created At has no time, so the 4-hour target can't be measured.",
        needs: ["priority", "createdAt", "status", "scheduledStart"] },
      { id: "newUnassigned", title: "New & unassigned 3+ days", source: "Jessica",
        rule: "Status New with no vendor, 3+ days after creation",
        needs: ["createdAt", "status"] },
      { id: "assignedNotScheduled", title: "Assigned, not scheduled 7+ days", source: "Jessica",
        rule: "Vendor set, no Scheduled Start, 7+ days since creation (the report has no assignment date)",
        needs: ["createdAt", "status", "vendor", "scheduledStart"] },
      { id: "scheduledPassed", title: "Scheduled date passed, not done", source: "Cyndi",
        rule: "Scheduled Start was more than 1 day ago and the work order is still open",
        needs: ["status", "scheduledStart"] },
      // Removed Dec 7, 2026 (Juan + Jessica): "Vendor acceptance > 24h" and
      // "No pictures". AppFolio's Work Order report has no photo, vendor-assigned
      // or vendor-accepted columns, and AppFolio files mix photos, estimates and
      // invoices, so a photo count would be unreliable. The rules stay in
      // indicators.js (vendorAcceptLate, missingPhotos); add the entries back
      // here if a data source appears.
      { id: "waitingStuck", title: "Waiting 3+ days", source: "Proposal",
        rule: "Status Waiting, 3+ days since creation (C&P text: 2 days for pictures + 1-day follow-up)",
        needs: ["createdAt", "status"] },
      { id: "workDoneNotCompleted", title: "Work Done, not Completed 60+ days", source: "Proposal",
        rule: "Status Work Done and Work Done On 60+ days ago (Daily Tasks Cheat Sheet)",
        needs: ["status", "workDoneOn"] },
      { id: "estimateWaiting", title: "Estimate waiting on owner 1+ day", source: "Proposal",
        rule: "Status Estimated and Estimated On 1+ day ago (C&P text: owner to respond within 24h)",
        needs: ["status", "estimatedOn"] }
    ]
  };
})();
