/*
 * dates.js
 * ========
 * Date handling is the part most likely to be quietly wrong, so it lives in
 * its own file.
 *
 * The problem: AppFolio exports wall-clock values like "11/18/2026 02:31 PM"
 * with no time zone. The browser viewing the dashboard could be anywhere
 * (Cyndi in Oregon, our team in Central America). If we let the browser
 * interpret the value in ITS zone, every age would be off by hours.
 *
 * The fix: always interpret CSV values as Pacific time (config.timeZone),
 * convert to an absolute instant (milliseconds since 1970 UTC), and do all
 * arithmetic on instants. Display goes back through Intl in Pacific time.
 */
(function () {
  "use strict";

  window.EPM = window.EPM || {};
  const cfg = () => window.EPM.config;

  const HOUR = 3600 * 1000;
  const DAY = 24 * HOUR;

  /**
   * Offset (in ms) between UTC and the configured zone at a given instant.
   * Uses Intl to read what the wall clock shows in that zone, then compares.
   */
  function zoneOffsetMs(instantMs, timeZone) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit"
    }).formatToParts(new Date(instantMs));
    const get = t => Number(parts.find(p => p.type === t).value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return asUtc - instantMs;
  }

  /**
   * Convert a wall-clock time in the configured zone to an absolute instant.
   * Two passes handle the daylight-saving boundary correctly.
   */
  function zonedToInstant(y, mo, d, h, mi) {
    const tz = cfg().timeZone;
    const naive = Date.UTC(y, mo - 1, d, h, mi);
    let guess = naive - zoneOffsetMs(naive, tz);
    guess = naive - zoneOffsetMs(guess, tz);
    return guess;
  }

  /**
   * Parse one CSV date/time cell.
   * Accepts:  11/18/2026            11/18/2026 2:31 PM      11/18/2026 14:31
   *           2026-11-18            2026-11-18 14:31        2026-11-18T14:31:00
   *           11/18/26 (2-digit year)
   * @returns {{ms:number, hasTime:boolean} | null}  null when blank/unreadable
   */
  function parseCell(value) {
    if (!value) return null;
    const s = String(value).trim();
    if (!s) return null;

    // Full ISO timestamp WITH a zone ("...Z" or "...-08:00"), as an API may
    // send: that is an exact instant, so no Pacific guessing is needed.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
      const t = Date.parse(s);
      if (!isNaN(t)) return { ms: t, hasTime: true };
    }

    let y, mo, d, rest;
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(.*)$/); // US style
    if (m) {
      mo = +m[1]; d = +m[2]; y = +m[3]; rest = m[4];
      if (y < 100) y += 2000;
    } else {
      m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/); // ISO style
      if (!m) return null;
      y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4];
    }

    // Optional time part: "2:31 PM", "14:31", "T14:31:00", "02:31:05 pm"
    const t = (rest || "").trim().replace(/^T/i, "")
      .match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*([AaPp][Mm])?/);
    if (t) {
      let h = +t[1];
      const mi = +t[2];
      const ampm = t[3] ? t[3].toUpperCase() : null;
      if (ampm === "PM" && h < 12) h += 12;
      if (ampm === "AM" && h === 12) h = 0;
      return { ms: zonedToInstant(y, mo, d, h, mi), hasTime: true };
    }
    // Date only: assume the configured hour (noon by default).
    return { ms: zonedToInstant(y, mo, d, cfg().dateOnlyAssumedHour, 0), hasTime: false };
  }

  /** Parse "YYYY-MM-DDTHH:MM" from the "as of" input as Pacific time. */
  function parseLocalInput(value) {
    const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return null;
    return zonedToInstant(+m[1], +m[2], +m[3], +m[4], +m[5]);
  }

  /** Format an instant for the "as of" <input type="datetime-local">. */
  function toLocalInput(ms) {
    const p = partsInZone(ms);
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }

  function partsInZone(ms) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: cfg().timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    }).formatToParts(new Date(ms));
    const o = {};
    parts.forEach(p => { o[p.type] = p.value; });
    return o;
  }

  /** Human display: "Dec 4, 9:00 AM" (with time) or "Dec 4" (date-only). */
  function display(cell) {
    if (!cell) return "";
    const opts = { timeZone: cfg().timeZone, month: "short", day: "numeric" };
    if (cell.hasTime) { opts.hour = "numeric"; opts.minute = "2-digit"; }
    return new Intl.DateTimeFormat("en-US", opts).format(new Date(cell.ms));
  }

  /** "5h", "3.2d" - compact age labels for tables. */
  function ageLabel(ms) {
    if (ms == null || isNaN(ms)) return "";
    if (ms < 0) return "0h";
    if (ms < 2 * DAY) return `${Math.round(ms / HOUR)}h`;
    return `${(ms / DAY).toFixed(1)}d`;
  }

  /**
   * Whole calendar days between a cell's date and the "as of" moment,
   * both read as Pacific dates. Created Dec 4, as of Dec 7 (any hour) = 3.
   * Used whenever a column has no time of day, so a date-only value is
   * never presented with false hour-level precision.
   */
  function calendarDays(cell, asOfMs) {
    const a = partsInZone(asOfMs);
    const c = partsInZone(cell.ms);
    const toDay = p => Date.UTC(+p.year, +p.month - 1, +p.day);
    return Math.round((toDay(a) - toDay(c)) / DAY);
  }

  /**
   * Age of a date cell in DAYS, honest about precision:
   *   - with a time of day -> exact elapsed days (fractional)
   *   - date only          -> whole calendar days (integer)
   */
  function ageDays(cell, asOfMs) {
    if (!cell) return null;
    return cell.hasTime ? (asOfMs - cell.ms) / DAY : calendarDays(cell, asOfMs);
  }

  /** Label for an age: "5h"/"3.2d" when timed, "3d"/"today" when date-only. */
  function ageText(cell, asOfMs) {
    if (!cell) return "";
    if (cell.hasTime) return ageLabel(asOfMs - cell.ms);
    const d = calendarDays(cell, asOfMs);
    return d <= 0 ? "today" : `${d}d`;
  }

  window.EPM.dates = { HOUR, DAY, parseCell, parseLocalInput, toLocalInput, display, ageLabel,
    calendarDays, ageDays, ageText };
})();
