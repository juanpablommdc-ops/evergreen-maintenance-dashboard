/*
 * app.js
 * ======
 * Everything the user sees: reading the file, wiring the controls, and
 * drawing the tiles, flag cards, PM table and work order list.
 *
 * SECURITY NOTE: the CSV is untrusted input (anyone can type anything into a
 * job description). We NEVER put CSV text into innerHTML. All text goes
 * through textContent via the el() helper below, so a value like
 * "<script>..." shows up as plain text instead of running.
 *
 * DATA NOTE: the parsed data lives only in the `state` object in memory.
 * Nothing is written to localStorage, cookies, IndexedDB or the network.
 */
(function () {
  "use strict";

  const { config: cfg, csv, dates: D, indicators: IND } = window.EPM;
  const $ = id => document.getElementById(id);

  /*
   * Walkthrough mode (Dec 11, 2026). The delivered dashboard is the clean
   * view. Add ?walkthrough=1 to the address to bring back everything the
   * prototype used to explain itself: rule descriptions and source chips on
   * the flag cards, the notes banner, cards with nothing to show, the CSV /
   * sample buttons, the "As of" and "Not a PM" controls and the column
   * check. Elements with class "proto" are hidden unless body has class
   * "walkthrough" (css/styles.css).
   */
  const WALKTHROUGH = new URLSearchParams(location.search).has("walkthrough");
  document.body.classList.toggle("walkthrough", WALKTHROUGH);

  /* ----------------------------------------------------------------------
   * In-memory state (gone when the tab closes)
   * -------------------------------------------------------------------- */
  const state = {
    fileName: "",
    isSample: false,
    headers: [],
    records: [],
    columnMap: {},
    columnReport: [],
    notAPm: [],
    asOf: Date.now(),
    includeUnitTurns: false,
    pm: "",            // "" = all PMs
    selectedFlag: "",  // indicator id the list is filtered to ("" = any flag)
    showAll: false,    // show every work order, not just flagged ones
    query: "",         // work order search text
    fetchedAt: 0,      // when live data was last loaded (ms), for "Updated X min ago"
    appfolioBase: ""   // e.g. https://egprop.appfolio.com (live data only), for work order links
  };

  /** Tiny DOM helper: el("td", {className: "num"}, "text or node", ...) */
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === "dataset") Object.assign(node.dataset, v);
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) node[k] = v;
    });
    children.flat().forEach(c => {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    });
    return node;
  }

  /*
   * clampText: shows long text (e.g. Job Description) as 2 lines with a
   * "Show more" / "Show less" toggle. Text still goes in as textContent
   * (via el), never as HTML. The button is hidden after render when the
   * text already fits (see renderList).
   */
  function clampText(text) {
    if (!text) return el("span", { className: "sub" }, "—");
    const box = el("div", { className: "clamp", title: text }, text);
    const btn = el("button", {
      type: "button", className: "clamp-toggle",
      onclick: () => {
        const open = box.classList.toggle("open");
        btn.textContent = open ? "Show less" : "Show more";
        btn.setAttribute("aria-expanded", String(open));
      }
    }, "Show more");
    btn.setAttribute("aria-expanded", "false");
    return [box, btn];
  }

  /*
   * Work order list: friendlier flag chips (Dec 7).
   * - Short plain-language labels instead of "Title: detail" sentences.
   *   The full title, detail and rule stay in the tooltip (hover).
   * - Colour by severity: red = act now, amber = overdue, grey = check in.
   * - Redundant "open N days" chips are hidden when a more specific one
   *   already says it (display only; card counts are not affected).
   * - At most 3 chips per row; the rest sit behind "+N more".
   */
  const FLAG_LOOK = {
    urgentLate:           { label: "Urgent overdue",       sev: "high" },
    urgentNotScheduled:   { label: "Urgent, not scheduled", sev: "high" },
    scheduledPassed:      { label: "Missed visit date",    sev: "high" },
    nonUrgentLate:        { label: "Past 7-day target",    sev: "med" },
    openOver5:            { label: "Open 5+ days",         sev: "med" },
    openOver2:            { label: "Open 2+ days",         sev: "med" },
    newUnassigned:        { label: "No vendor yet",        sev: "med" },
    assignedNotScheduled: { label: "Vendor, no date",      sev: "med" },
    waitingStuck:         { label: "Waiting",              sev: "low" },
    workDoneNotCompleted: { label: "Done, not closed",     sev: "low" },
    estimateWaiting:      { label: "Owner approval",       sev: "low" }
  };
  const SEV_ORDER = { high: 0, med: 1, low: 2 };
  const MAX_CHIPS = 3; // two rows of chips; "+N" holds the rest (rare)

  function flagChips(flags) {
    if (!flags.length) return el("span", { className: "sub" }, "—");
    const ids = new Set(flags.map(f => f.id));
    const pastTarget = ["urgentLate", "nonUrgentLate"].some(id => ids.has(id));
    const shown = flags
      .filter(f => !(f.id === "openOver2" && (ids.has("openOver5") || pastTarget)))
      .filter(f => !(f.id === "openOver5" && pastTarget))
      .map(f => ({ f, look: FLAG_LOOK[f.id] || { label: indTitle(indicatorById[f.id]), sev: "med" } }))
      .sort((a, b) => SEV_ORDER[a.look.sev] - SEV_ORDER[b.look.sev]);

    const chip = ({ f, look }) => el("span", {
      className: `flag-chip sev-${look.sev}`,
      title: `${indTitle(indicatorById[f.id])}: ${f.detail}\n${indRule(indicatorById[f.id])}`
    }, el("span", { className: "dot" }), look.label);

    const wrap = el("div", { className: "chips" }, shown.slice(0, MAX_CHIPS).map(chip));
    const extra = shown.slice(MAX_CHIPS);
    if (extra.length) {
      // Extra chips are in the page but hidden (print shows them all).
      const hidden = extra.map(x => { const c = chip(x); c.classList.add("extra"); return c; });
      const more = el("button", {
        type: "button", className: "chip-more",
        title: extra.map(x => x.look.label).join(", "),
        onclick: () => { hidden.forEach(c => c.classList.remove("extra")); wrap.classList.add("open"); more.remove(); }
      }, `+${extra.length}`);
      more.setAttribute("aria-label", `Show ${extra.length} more flag${extra.length > 1 ? "s" : ""}: ${extra.map(x => x.look.label).join(", ")}`);
      wrap.append(...hidden, more);
    }
    return wrap;
  }

  const indicatorById = Object.fromEntries(cfg.indicators.map(i => [i.id, i]));

  /* Logo: index.html points at assets/logo.png. If the file exists it is
   * shown; if not, nothing is (no placeholder). Done here because the CSP
   * forbids inline onload/onerror. */
  (function showLogoIfPresent() {
    const img = $("logo-img");
    const swap = () => { img.hidden = false; };
    if (img.complete && img.naturalWidth) swap();
    else img.addEventListener("load", swap);
  })();

  /* ======================================================================
   * Loading data
   * ====================================================================== */

  /** Parse CSV text and (re)build the whole dashboard. */
  function loadCsvText(text, opts) {
    const parsed = csv.toRecords(csv.parseCsv(text));
    loadRecords(parsed.headers, parsed.records, opts);
  }

  /** Build the dashboard from rows that are already objects keyed by header
   * (CSV) or by API field name (live data). Both go through the same column
   * mapping, so every rule behaves identically on either source. */
  function loadRecords(headers, rawRecords, { fileName, sourceLabel, isSample, asOf, notAPm, notices }) {
    const parsed = { records: rawRecords };
    const { map, report } = IND.mapColumns(headers);

    // Data minimisation: keep ONLY the columns the dashboard uses. Everything
    // else in Evergreen's report (resident name, email, phone, amounts,
    // instructions...) is discarded here and never reaches the page.
    const keep = Object.values(map);
    const records = parsed.records.map(r => {
      const slim = {};
      keep.forEach(h => { slim[h] = r[h]; });
      return slim;
    });

    Object.assign(state, {
      fileName, isSample, headers, records,
      columnMap: map, columnReport: report,
      notAPm: notAPm || [],
      notices: notices || [],
      sourceLabel: sourceLabel || `· Source: ${fileName}`,
      asOf: asOf || roundToMinute(Date.now()),
      pm: "", selectedFlag: "", showAll: false, query: ""
    });
    $("search-input").value = "";

    // Enable and pre-fill controls
    ["pm-select", "asof-input", "notpm-input", "turns-input", "print-btn"].forEach(id => { $(id).disabled = false; });
    $("asof-input").value = D.toLocalInput(state.asOf);
    $("notpm-input").value = state.notAPm.join(", ");
    $("turns-input").checked = state.includeUnitTurns;
    $("showall-input").checked = false;

    $("empty-state").hidden = true;
    $("dashboard").hidden = false;
    render();
  }

  function roundToMinute(ms) { return Math.floor(ms / 60000) * 60000; }

  $("file-input").addEventListener("change", e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    // FileReader reads the file locally; nothing leaves the machine.
    const reader = new FileReader();
    state.fetchedAt = 0; state.appfolioBase = "";
    reader.onload = () => loadCsvText(String(reader.result), { fileName: file.name, isSample: false });
    reader.onerror = () => alert("Sorry, that file couldn't be read.");
    reader.readAsText(file);
    e.target.value = ""; // allow re-uploading the same file name
  });

  /* ----------------------------------------------------------------------
   * Live data from AppFolio
   * ----------------------------------------------------------------------
   * Calls our own relay at /api/work-orders (functions/api/work-orders.js),
   * which holds the AppFolio keys and returns only the 15 fields we use.
   * Works only where the relay is deployed (Cloudflare Pages, behind the
   * login). On a static copy of the site the button explains that instead.
   * Nothing is stored: the rows live in memory like an uploaded CSV. */
  async function loadLive({ quiet } = {}) {
    const btn = $("live-btn");
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Loading…";
    $("loading-msg").textContent = "Loading live data from AppFolio…";
    try {
      const res = await fetch("api/work-orders", { credentials: "same-origin", cache: "no-store" });
      const type = res.headers.get("content-type") || "";
      if (!type.includes("application/json")) {
        throw new Error("Live data isn't available on this copy of the dashboard.");
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error + (data.detail ? ` (${data.detail})` : ""));
      const rows = data.rows || [];
      // Header list = every field name seen in any row.
      const headers = [...new Set(rows.flatMap(r => Object.keys(r)))];
      const when = new Date(data.fetchedAt);
      const notices = [];
      if (data.truncated) notices.push("AppFolio returned more rows than the page limit, so the oldest work orders may be missing.");
      state.fetchedAt = when.getTime();
      state.appfolioBase = /^https:\/\/[a-z0-9-]+\.appfolio\.com$/.test(data.appfolioBase || "") ? data.appfolioBase : "";
      if (data.portfolioError) notices.push(`Portfolio data couldn't be loaded (${data.portfolioError}), so work orders are grouped by Assigned User instead.`);
      loadRecords(headers, rows, {
        fileName: `Live from AppFolio · ${D.display({ ms: when.getTime(), hasTime: true })} Pacific`,
        sourceLabel: `· Updated ${D.display({ ms: when.getTime(), hasTime: true })} Pacific`,
        isSample: false, notices
      });
    } catch (e) {
      const msg = "Couldn't load live data. " + (e && e.message || e);
      $("loading-msg").textContent = msg;
      if (!quiet) alert(msg);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
  $("live-btn").addEventListener("click", () => loadLive());
  // The live site loads its data on open; nothing to click.
  if (/^https?:$/.test(location.protocol)) loadLive({ quiet: true });

  $("sample-btn").addEventListener("click", () => {
    state.fetchedAt = 0; state.appfolioBase = "";
    const s = window.EPM_SAMPLE;
    loadCsvText(s.csv, {
      fileName: "sample-work-orders.csv (synthetic)",
      isSample: true,
      asOf: D.parseLocalInput(s.asOf), // fixed moment so the demo is stable
      notAPm: s.notAPm
    });
  });

  /* ======================================================================
   * Controls
   * ====================================================================== */
  $("pm-select").addEventListener("change", e => { state.pm = e.target.value; render(); });
  $("asof-input").addEventListener("change", e => {
    const ms = D.parseLocalInput(e.target.value);
    if (ms) { state.asOf = ms; render(); }
  });
  $("notpm-input").addEventListener("change", e => {
    state.notAPm = e.target.value.split(",").map(s => s.trim()).filter(Boolean);
    state.pm = "";
    render();
  });
  $("turns-input").addEventListener("change", e => { state.includeUnitTurns = e.target.checked; render(); });
  $("showall-input").addEventListener("change", e => { state.showAll = e.target.checked; renderList(lastView); });
  $("print-btn").addEventListener("click", () => window.print());

  /* Work order search (Dec 15, 2026): matches WO #, property, unit, job,
   * vendor, status and PM. While searching, every work order in scope is
   * searched, not only the flagged ones (a flag card filter still applies). */
  let searchTimer = null;
  $("search-input").addEventListener("input", e => {
    clearTimeout(searchTimer);
    // Waits until typing pauses, and skips the redraw when the words did not change.
    searchTimer = setTimeout(() => {
      const q = e.target.value.trim();
      if (q === state.query) return;
      state.query = q; renderList(lastView);
    }, 250);
  });
  $("search-input").addEventListener("keydown", e => {
    if (e.key === "Escape" && e.target.value) { e.target.value = ""; state.query = ""; renderList(lastView); }
  });

  /* "Updated 2 min ago" next to Refresh (live data only). */
  function renderUpdatedAgo() {
    const span = $("updated-ago");
    document.body.classList.toggle("has-live", !!state.fetchedAt);
    if (!state.fetchedAt) { span.textContent = state.sourceLabel ? "Sample / CSV data" : "Not loaded"; return; }
    const mins = Math.floor((Date.now() - state.fetchedAt) / 60000);
    span.textContent = mins < 1 ? "Updated just now"
      : mins < 60 ? `Updated ${mins} min ago`
      : `Updated ${Math.floor(mins / 60)} h ${mins % 60} min ago`;
    span.title = `Loaded from AppFolio at ${new Date(state.fetchedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }
  setInterval(renderUpdatedAgo, 30000);
  $("download-btn").addEventListener("click", () => downloadList(lastView));

  /* ======================================================================
   * Render
   * ====================================================================== */
  let lastView = null; // the evaluated data for the current PM scope
  let createdHasTime = true; // false for Evergreen's date-only Created At

  /** Indicator title/rule, switching to date-only wording when needed. */
  const indTitle = ind => (!createdHasTime && ind.titleDateOnly) || ind.title;
  const indRule = ind => (!createdHasTime && ind.ruleDateOnly) || ind.rule;

  function render() {
    // Fatal: a required column is missing -> explain and stop.
    const missingRequired = state.columnReport.filter(c => c.required && !c.foundAs);
    if (missingRequired.length) {
      renderBanner([`This file is missing required column(s): ${missingRequired.map(c => `"${c.expected}"`).join(", ")}. ` +
        "Check that you exported AppFolio's Work Order report with those columns turned on."], true);
      $("tiles").replaceChildren(); $("flag-cards").replaceChildren();
      $("pm-table").replaceChildren(); $("wo-table").replaceChildren();
      renderColumns([]);
      return;
    }

    // Normalise once per render (cheap: a few thousand rows at most).
    const { workOrders: all, skippedRows } = IND.normalize(state.records, state.columnMap, state.notAPm);
    state.skippedRows = skippedRows;
    const opts = { asOf: state.asOf, includeUnitTurns: state.includeUnitTurns, columnMap: state.columnMap };

    // Pass 1: everyone -> the PM table and the PM dropdown.
    const everyone = IND.evaluate(all, opts);
    renderPmSelect(everyone.byPm);

    // Pass 2: only the selected PM -> tiles, flag cards, list.
    const scoped = state.pm ? all.filter(wo => wo.pm === state.pm) : all;
    const view = IND.evaluate(scoped, opts);
    lastView = view;

    // Indicator wording depends on whether Created At has times.
    createdHasTime = everyone.createdHasTime;
    renderBanner(WALKTHROUGH ? buildWarnings(all, everyone) : importantWarnings(everyone));
    $("scope-label").textContent = `· ${state.pm || "All PMs"} · as of ${D.display({ ms: state.asOf, hasTime: true })}`;
    $("source-label").textContent = state.sourceLabel;
    renderTiles(view);
    renderFlagCards(view);
    renderPmTable(everyone);
    renderList(view);
    renderColumns(all);
    renderUpdatedAgo();
  }

  /** Clean view: only notes that change how the numbers should be read. */
  function importantWarnings(ev) {
    const w = [...(state.notices || [])];
    if (!ev.doneRows) w.push("This data has no Work Done or Completed work orders, so closure rates and Speed to Repair can't be calculated.");
    return w;
  }

  /** Non-fatal warnings shown in the yellow banner (walkthrough mode). */
  function buildWarnings(all, ev) {
    const w = [...(state.notices || [])];
    if (state.isSample) {
      w.push("You're looking at SAMPLE data: fictional properties, people and vendors. \"As of\" is fixed to the moment the sample was generated.");
    }
    if (!ev.createdHasTime) {
      w.push("\"Created At\" is date only, so ages are whole calendar days. The urgent check is \"not scheduled by the next day\", not a 4-hour measurement.");
    }
    // Urgency proposal: say where "urgent" came from.
    const u = cfg.urgency;
    if (u.useDescriptionTag) {
      const c = ev.urgency;
      w.push(`Proposal, pending Cyndi: a work order counts as urgent if Priority is "Urgent"` +
        `${u.usePriorityField ? " OR" : " is ignored and only"} the Job Description contains "${u.descriptionTag}". ` +
        `Open urgent now: ${c.tagOnly} from the tag only, ${c.priorityOnly} from Priority only, ${c.both} from both.`);
    }
    if (!ev.doneRows) {
      w.push("This file has no Work Done or Completed work orders, so the closure rates can't be calculated. " +
        "AppFolio's default Work Order report leaves those statuses out: set the Status filter to include all statuses and export again.");
    }
    if (state.skippedRows) w.push(`${state.skippedRows} row(s) that aren't work orders (group headings, totals, blank lines) were ignored.`);
    const unreadable = all.filter(wo => !wo.createdAt).length;
    if (unreadable) w.push(`${unreadable} work order(s) have no readable creation date and are skipped by age-based rules.`);
    if (ev.excludedUnitTurns) w.push(`${ev.excludedUnitTurns} Unit Turn work order(s) are hidden (PMs handle turns by hand). Tick "Include unit turns" to show them.`);
    const unknownPrio = all.filter(wo => wo.priority === "Unknown").length;
    if (unknownPrio) w.push(`${unknownPrio} work order(s) have no recognised priority (Urgent/Normal/Low); they count as non-urgent.`);
    const g = cfg.pmGroups;
    if (g) {
      const other = all.filter(wo => wo.pm === g.otherLabel).length;
      w.push(`Work orders are grouped by ${state.columnMap.portfolio ? "the property's portfolio" : "Assigned User (this data has no portfolio column)"}: ` +
        `${g.pms.map(p => p.name).join(", ")}. ${other} work order(s) match none of them and are listed as "${g.otherLabel}".`);
    }
    // Most of Evergreen's work orders list more than one Assigned User. If
    // nobody is marked "Not a PM", the first name (often the Maintenance
    // Manager) would swallow every work order.
    const multi = all.filter(wo => /[,;|]/.test(wo.assignedUser)).length;
    if (!cfg.pmGroups && !state.notAPm.length && all.length && multi / all.length > 0.5) {
      w.push("Most work orders list more than one assigned user. Type the Maintenance Manager's name (and anyone else who isn't a PM) in \"Not a PM\" so work orders group under the property's PM.");
    }
    const nonStd = state.columnReport.filter(c => !c.standard && c.foundAs).map(c => c.foundAs);
    if (nonStd.length) w.push(`Using non-standard column(s): ${nonStd.join(", ")}. Confirm where these come from before relying on them.`);
    return w;
  }

  function renderBanner(lines, isError) {
    const b = $("banner");
    if (!lines.length) { b.hidden = true; return; }
    b.hidden = false;
    b.style.background = isError ? "var(--crit-soft)" : "";
    b.replaceChildren(el("strong", {}, isError ? "Can't build the dashboard" : "Notes about this data"),
      el("ul", {}, lines.map(l => el("li", {}, l))));
  }

  function renderPmSelect(byPm) {
    const sel = $("pm-select");
    // PM groups keep their configured order; otherwise alphabetical.
    const names = byPm.map(r => r.pm);
    if (!cfg.pmGroups) names.sort((a, b) => a.localeCompare(b));
    if (state.pm && !names.includes(state.pm)) state.pm = "";
    // replaceChildren() does not flatten arrays, so spread the options in.
    sel.replaceChildren(el("option", { value: "" }, "All PMs"),
      ...names.map(n => el("option", { value: n, selected: n === state.pm }, n)));
  }

  /* ---------- Hero tiles ---------- */
  const BUCKET_LABEL = { Urgent: "Urgent", NonUrgent: "Non-urgent" };
  const fmt1 = d => (d === null ? "—" : d < 10 ? d.toFixed(1) : String(Math.round(d)));

  function renderTiles(view) {
    const o = view.openByPriority;
    const tiles = [
      el("div", { className: "tile" },
        el("div", { className: "tile-label" }, "Open work orders"),
        el("div", { className: "tile-value" }, o.Urgent + o.NonUrgent),
        el("div", { className: "prio-split" },
          el("span", { className: "prio-Urgent" }, el("b", {}, o.Urgent), " urgent"),
          el("span", {}, el("b", {}, o.NonUrgent), " non-urgent")))
    ];

    tiles.push(speedTile(view.speedToRepair, !view.doneRows));

    // On-time closure: urgent (2 days) and non-urgent (7 days)
    ["Urgent", "NonUrgent"].forEach(p => {
      const c = view.closure[p];
      const noDone = !view.doneRows;
      const pct = noDone ? "—" : c.rate === null ? "n/a" : `${Math.round(c.rate * 100)}%`;
      tiles.push(el("div", { className: "tile" },
        el("div", { className: "tile-label" }, `${BUCKET_LABEL[p]} closed within ${c.targetDays} day${c.targetDays > 1 ? "s" : ""}`),
        el("div", { className: "tile-value" }, pct),
        el("div", { className: "tile-sub" },
          noDone ? "Needs Work Done / Completed work orders" :
          c.closed ? `${c.onTime} of ${c.closed} closed in the last ${cfg.thresholds.closureLookbackDays} days` :
            `None closed in the last ${cfg.thresholds.closureLookbackDays} days`)));
    });
    $("tiles").replaceChildren(...tiles);
  }

  /** PMOP Speed to Repair: average days, created -> work done. */
  function speedTile(s, noDone) {
    const box = el("div", { className: "tile tile-pmop" },
      el("div", { className: "tile-label" }, "Speed to Repair ", el("span", { className: "pmop-tag" }, "PMOP")));
    if (!s || noDone || !s.current.n) {
      box.append(el("div", { className: "tile-value" }, "—"),
        el("div", { className: "tile-sub" }, noDone ? "Needs Work Done / Completed work orders"
          : `No work done in the last ${s ? s.current.days : 30} days`));
      return box;
    }
    const avg = s.current.avg;
    const band = avg <= s.pmopTopQuartileDays ? { cls: "good", text: "Top 25%" }
      : avg <= s.pmopMedianDays ? { cls: "warn", text: "Better than median" }
      : { cls: "crit", text: "Behind median" };
    const r = s.rolling;
    const diff = r.n && r.avg !== null ? avg - r.avg : null;
    const trend = diff === null ? "" : Math.abs(diff) < 0.05 ? " · same pace now"
      : ` · now ${fmt1(Math.abs(diff))} days ${diff > 0 ? "slower" : "faster"}`;
    box.title = `Days from Created to Work Done (or Completed), unit turns excluded.
` +
      `Last ${s.current.days} days: average ${fmt1(avg)}, median ${fmt1(s.current.median)}, ${s.current.n} work orders.
` +
      (r.n ? `Last ${r.days} days: average ${fmt1(r.avg)}, median ${fmt1(r.median)}, ${r.n} work orders.
` : "") +
      `PMOP 2024 standard: median ${s.pmopMedianDays} days, top 25% ${s.pmopTopQuartileDays} days.`;
    box.append(
      el("div", { className: "tile-value" }, `${fmt1(avg)} `, el("span", { className: "tile-unit" }, "days avg")),
      el("div", { className: "tile-sub" },
        el("span", { className: `band band-${band.cls}` }, band.text),
        ` · last ${s.current.days} days (${s.current.n})`),
      el("div", { className: "tile-sub" },
        r.n ? `6-month avg ${fmt1(r.avg)} days${trend}` : "No 6-month history"),
      el("div", { className: "tile-sub" }, `PMOP median ${s.pmopMedianDays} days · top 25% ${s.pmopTopQuartileDays} days`));
    return box;
  }

  /* ---------- Flag cards ----------
   * Grouped by how soon someone should act (Dec 15, 2026), using the same
   * severity as the chips in the list: "Act now" (red, larger cards),
   * "Overdue" (amber) and "Check in" (gray). Within a group the biggest
   * count comes first. */
  const FLAG_GROUPS = [
    { sev: "high", label: "Act now",  state: "Act now" },
    { sev: "med",  label: "Overdue",  state: "Overdue" },
    { sev: "low",  label: "Check in", state: "Check in" }
  ];

  function renderFlagCards(view) {
    // Clean view: only cards with something to act on (Dec 11, 2026).
    const shown = cfg.indicators.filter(ind => WALKTHROUGH ||
      (!ind.walkthroughOnly && view.available[ind.id] && view.totals[ind.id]));
    if (!shown.length) {
      $("flag-cards").replaceChildren(el("p", { className: "all-clear" }, "✓ Nothing flagged right now."));
      return;
    }
    const sevOf = ind => (FLAG_LOOK[ind.id] || { sev: "med" }).sev;
    const card = (ind, group) => {
      const available = view.available[ind.id];
      const n = view.totals[ind.id];
      const cls = ["flag-card", `sev-${group.sev}`, !available ? "no-data" : n ? "has-hits" : "no-hits",
        state.selectedFlag === ind.id ? "selected" : ""].join(" ");
      // The group heading already says Act now / Overdue / Check in.
      const stateText = !available ? "Needs data" : n ? "" : "✓ All clear";
      const btn = el("button", {
        type: "button", className: cls, disabled: !available,
        title: available ? "Show these work orders" : missingFor(ind),
        onclick: () => {
          state.selectedFlag = state.selectedFlag === ind.id ? "" : ind.id;
          renderFlagCards(view); renderList(view);
          $("list-h").scrollIntoView({ behavior: "smooth", block: "start" });
        }
      },
        el("div", { className: "flag-top" },
          el("span", { className: "flag-count" }, available ? n : "—"),
          // Group name on the card itself (shown in the two-column layout, where
          // the group headings are hidden so both columns' cards start level).
          stateText ? el("span", { className: "flag-state" }, stateText)
            : el("span", { className: "flag-sev-tag" }, group.label)),
        el("div", { className: "flag-title" }, indTitle(ind)),
        el("div", { className: "flag-rule proto" }, available ? indRule(ind) : missingFor(ind)),
        el("div", { className: "proto" }, el("span", { className: `chip src-${ind.source}` }, ind.source)));
      btn.setAttribute("aria-pressed", String(state.selectedFlag === ind.id));
      return btn;
    };
    const groups = FLAG_GROUPS.map(g => {
      const inds = shown.filter(ind => sevOf(ind) === g.sev)
        .sort((a, b) => (view.totals[b.id] || 0) - (view.totals[a.id] || 0));
      if (!inds.length) return null;
      const grp = el("div", { className: `flag-group flag-group-${g.sev}` },
        el("h3", { className: "flag-group-label" }, g.label),
        el("div", { className: "flag-grid" }, inds.map(ind => card(ind, g))));
      grp.dataset.count = inds.length;
      return grp;
    }).filter(Boolean);
    // Wide screens: all cards in one row, each group as wide as its card count.
    // (CSSOM style changes are allowed by the page's style-src CSP.)
    const box = $("flag-cards");
    box.style.setProperty("--flag-cols", groups.map(g => `${g.dataset.count}fr`).join(" "));
    groups.forEach(g => g.querySelector(".flag-grid").style.setProperty("--n", g.dataset.count));
    box.replaceChildren(...groups);
  }

  /** Explain which columns an unavailable indicator is waiting for. */
  function missingFor(ind) {
    const missing = ind.needs.filter(k => !state.columnMap[k]);
    const names = missing.map(k => cfg.columns.find(c => c.key === k).headers[0]);
    return `Needs column(s) not in this file: ${names.join(", ")}`;
  }

  /* ---------- PM table ----------
   * A snapshot per PM portfolio (Dec 11, 2026): open count, urgent count,
   * and open work orders by status. Status columns appear only when some
   * PM has a work order in that status. Click a name to focus on that PM. */
  function renderPmTable(ev) {
    const statuses = cfg.statuses.open.filter(st => ev.byPm.some(r => r.byStatus[st]));
    const head = el("thead", {}, el("tr", {},
      el("th", {}, "Property manager"),
      el("th", { className: "num" }, "Open"),
      el("th", { className: "num" }, "Urgent"),
      statuses.map(st => el("th", { className: "num" }, st))));

    const body = el("tbody", {}, ev.byPm.map(r => el("tr", { className: state.pm === r.pm ? "row-selected" : "" },
      el("td", {}, el("button", {
        type: "button", className: "linkish",
        onclick: () => { state.pm = state.pm === r.pm ? "" : r.pm; state.selectedFlag = ""; render(); }
      }, r.pm)),
      el("td", { className: "num strong" }, r.openTotal),
      el("td", { className: `num ${r.open.Urgent ? "cell-urgent" : "cell-zero"}` }, r.open.Urgent || "·"),
      statuses.map(st => el("td", { className: `num ${r.byStatus[st] ? "" : "cell-zero"}` }, r.byStatus[st] || "·")))));
    $("pm-table").replaceChildren(head, body);
  }

  /* ---------- Work order list ---------- */
  /** Status as a small colored pill (Dec 15, 2026). */
  function statusPill(status) {
    if (!status) return el("span", { className: "sub" }, "—");
    const key = String(status).toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
    return el("span", { className: `status-pill status-${key}` }, status);
  }

  const PRIORITY_RANK = { Urgent: 0, Normal: 1, Low: 2, Unknown: 3 }; // sort only

  /** Which rows the list shows given the current filters, sorted worst-first. */
  function listRows(view) {
    let rows = view.workOrders;
    if (state.selectedFlag) rows = rows.filter(wo => wo.flags.some(f => f.id === state.selectedFlag));
    else if (!state.showAll && !state.query) rows = rows.filter(wo => wo.flags.length);
    if (state.query) {
      const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
      rows = rows.filter(wo => {
        let hay = haystack.get(wo);
        if (hay === undefined) {
          hay = [wo.woNumber, wo.property, wo.unit, wo.job, wo.vendor, wo.status, wo.pm]
            .map(v => String(v || "")).join(" ").toLowerCase();
          haystack.set(wo, hay);
        }
        return words.every(w => hay.includes(w));
      });
    }
    return rows.slice().sort((a, b) =>
      b.flags.length - a.flags.length ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      (b.ageDays || 0) - (a.ageDays || 0));
  }

  const haystack = new WeakMap(); // search text per work order, built once

  const rowCache = { view: null, showPm: null, base: null, rows: new Map() };

  /* Rows are drawn 100 at a time (Dec 15, 2026). Drawing thousands of table
   * rows at once froze the whole page for about a second while searching or
   * with "Show all"; "Show more rows" adds the next 100. Printing draws all. */
  const PAGE_SIZE = 100;
  const listPage = { key: null, limit: PAGE_SIZE };

  function arrowIcon() {
    const span = el("span", { className: "ext" }, " ↗");
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  /** One work order row. Cells carry data-label for the phone card layout. */
  function buildRow(wo, showPm) {
    const otherLabel = cfg.pmGroups && cfg.pmGroups.otherLabel;
    const td = (label, props, ...kids) => {
      const c = el("td", props, ...kids); c.dataset.label = label; return c;
    };
    const link = state.appfolioBase && wo.serviceRequestId && wo.workOrderId
      ? el("a", {
          className: "wo-link", target: "_blank", rel: "noopener noreferrer",
          href: `${state.appfolioBase}/maintenance/service_requests/${encodeURIComponent(wo.serviceRequestId)}/work_orders/${encodeURIComponent(wo.workOrderId)}`,
          title: "Open in AppFolio (new tab)"
        }, wo.woNumber, arrowIcon())
      : wo.woNumber;
    return el("tr", {},
      td("WO #", { className: "nowrap wo-cell" }, link),
      td("Property", { className: "prop-cell", title: [wo.property, wo.unit && `Unit ${wo.unit}`].filter(Boolean).join(" · ") },
        el("div", { className: "two-lines" }, wo.property || "—", wo.unit ? el("span", { className: "sub nowrap" }, ` · Unit ${wo.unit}`) : null)),
      td("Job", { className: "job-cell" }, el("div", { className: "job-inline" }, clampText(wo.job))),
      td("Priority", {
        className: `prio prio-${wo.priority}`,
        title: wo.priority === "Urgent" ? `Urgent because of ${wo.urgentBy.join(" + ")}` : ""
      }, wo.priority),
      td("Status", {}, statusPill(wo.status)),
      td("Vendor", { className: "vendor-cell", title: wo.vendor || "" }, wo.vendor ? el("div", { className: "two-lines" }, wo.vendor) : el("span", { className: "sub" }, "none")),
      showPm ? td("PM", { className: "nowrap pm-cell" }, wo.pm === otherLabel ? el("span", { className: "sub", title: otherLabel }, "—") : wo.pm) : null,
      td("Scheduled", { className: "nowrap" }, wo.scheduledStart ? D.display(wo.scheduledStart) : el("span", { className: "sub" }, "—")),
      // Created date lives in the Age tooltip (and the CSV download) to keep rows on one line.
      td("Age", { className: "num nowrap", title: `Created ${D.display(wo.createdAt)}` }, wo.isOpen ? wo.ageText : el("span", { className: "sub" }, "closed")),
      td("Flags", { className: "flags-cell" }, flagChips(wo.flags)));
  }

  function renderList(view) {
    if (!view) return;
    // Filter pill
    const pill = $("active-filter");
    pill.replaceChildren();
    if (state.selectedFlag) {
      pill.appendChild(el("span", { className: "filter-pill" },
        `Showing: ${indTitle(indicatorById[state.selectedFlag])}`,
        el("button", { type: "button", title: "Clear filter", onclick: () => { state.selectedFlag = ""; renderFlagCards(view); renderList(view); } }, "×")));
    }
    $("showall-input").disabled = !!state.selectedFlag || !!state.query;

    const rows = listRows(view);
    const pageKey = [view, state.query, state.selectedFlag, state.showAll, state.pm].join("|");
    if (listPage.key !== pageKey) { listPage.key = pageKey; listPage.limit = PAGE_SIZE; }
    const shown = rows.slice(0, listPage.limit);
    // One line per work order (Dec 15, 2026): the PM column is left out when
    // one PM is selected; "via (U) tag" moved into the Priority tooltip.
    const showPm = !state.pm;
    const cols = ["WO #", "Property / unit", "Job", "Priority", "Status", "Vendor", showPm ? "PM" : null, "Scheduled", "Age", "Flags"]
      .filter(Boolean);
    const head = el("thead", {}, el("tr", {},
      cols.map(h => el("th", { className: h === "Age" ? "num" : "", scope: "col" }, h))));

    // Rows are built once per data view and reused (search used to rebuild
    // and re-measure every row on each keystroke, which made typing stutter).
    const cacheKey = view;
    if (rowCache.view !== cacheKey || rowCache.showPm !== showPm || rowCache.base !== state.appfolioBase) {
      rowCache.view = cacheKey; rowCache.showPm = showPm; rowCache.base = state.appfolioBase;
      rowCache.rows = new Map();
    }
    const fresh = [];
    const trs = shown.map(wo => {
      let tr = rowCache.rows.get(wo);
      if (!tr) { tr = buildRow(wo, showPm); rowCache.rows.set(wo, tr); fresh.push(tr); }
      return tr;
    });

    const emptyText = state.query ? `No work orders match "${state.query}".` : "Nothing to show. 🎉";
    const body = el("tbody", {}, trs.length ? trs : [el("tr", {}, el("td", { colSpan: cols.length, className: "sub" }, emptyText))]);

    const left = rows.length - shown.length;
    if (left > 0) {
      const next = Math.min(PAGE_SIZE, left);
      body.appendChild(el("tr", { className: "more-row" }, el("td", { colSpan: cols.length },
        el("span", { className: "sub" }, `Showing ${shown.length} of ${rows.length}. `),
        el("button", { type: "button", className: "btn", onclick: () => { listPage.limit += PAGE_SIZE; renderList(view); } },
          `Show ${next} more`))));
    }
    $("wo-table").replaceChildren(head, body);
    // Only offer "Show more" where the clamped text is actually cut off.
    // Measured once per new row, all reads before any writes (no layout thrash).
    if (fresh.length) requestAnimationFrame(() => {
      const boxes = fresh.map(tr => tr.querySelector(".clamp")).filter(Boolean);
      const fits = boxes.map(box => box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1);
      boxes.forEach((box, i) => { const btn = box.nextElementSibling; if (btn && fits[i]) btn.hidden = true; });
    });
    $("list-h").textContent = state.query ? `Search results (${rows.length})`
      : state.selectedFlag || !state.showAll
      ? `Work orders needing attention (${rows.length})`
      : `All work orders in scope (${rows.length})`;
  }

  // Print / PDF shows the whole list, not only the rows drawn so far.
  window.addEventListener("beforeprint", () => {
    if (!lastView || listPage.limit >= Infinity) return;
    listPage.limit = Infinity; renderList(lastView);
  });

  /** Build a CSV of the current list in the browser and download it. */
  function downloadList(view) {
    if (!view) return;
    const rows = listRows(view);
    const header = ["Work Order Number", "Property", "Unit", "Job", "Priority", "Urgent because", "Status", "Vendor", "PM", "Created", "Scheduled Start", "Flags"];
    const q = v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const lines = [header.map(q).join(",")].concat(rows.map(wo => [
      wo.woNumber, wo.property, wo.unit, wo.job, wo.priority, wo.urgentBy.join(" + "), wo.status, wo.vendor, wo.pm,
      D.display(wo.createdAt), D.display(wo.scheduledStart),
      wo.flags.map(f => `${indTitle(indicatorById[f.id])}: ${f.detail}`).join(" | ")
    ].map(q).join(",")));
    // Blob + object URL: the file is created locally, no network involved.
    const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
    const a = el("a", { href: url, download: `maintenance-flags-${(state.pm || "all-pms").replace(/\s+/g, "-").toLowerCase()}.csv` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- Column check panel ---------- */
  function renderColumns(all) {
    const created = all.map(wo => wo.createdAt).filter(Boolean);
    const withTime = created.filter(c => c.hasTime).length;
    const table = el("table", { className: "data-table" },
      el("thead", {}, el("tr", {}, ["Field", "Found in your file as", "Needed for", "In Evergreen's Work Order report?"].map(h => el("th", {}, h)))),
      el("tbody", {}, state.columnReport.map(c => {
        const usedBy = cfg.indicators.filter(i => i.needs.includes(c.key)).map(indTitle);
        return el("tr", {},
          el("td", {}, c.expected, c.required ? el("span", { className: "sub" }, " (required)") : null),
          el("td", { className: c.foundAs ? "ok" : (c.required ? "missing" : "cell-na") }, c.foundAs ? `✓ ${c.foundAs}` : "✗ not found"),
          el("td", { className: "sub" }, usedBy.join(", ") || "display only"),
          el("td", { className: "sub" }, c.standard ? "Yes (column list checked Dec 7, 2026)" : "No: would need a custom field, Realm-X flow or API"));
      })));
    $("columns-body").replaceChildren(
      el("p", { className: "sub" },
        `Source: ${state.fileName} · ${all.length} work orders · ${state.skippedRows || 0} non-work-order rows ignored · ` +
        `Created At has a time of day on ${withTime} of ${created.length} rows · Only the columns below are kept; all others are discarded on load.`),
      table);
  }
})();
