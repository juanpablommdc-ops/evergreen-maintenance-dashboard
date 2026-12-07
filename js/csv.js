/*
 * csv.js
 * ======
 * A small, dependency-free CSV parser.
 *
 * Why not a library? The page has a strict Content-Security-Policy that
 * blocks every network request, including CDNs. Writing ~60 lines here keeps
 * the whole app self-contained and auditable: nothing in this project can send
 * the uploaded work orders anywhere.
 *
 * Handles everything AppFolio's CSV exports use:
 *   - commas inside quoted fields       "Riley Park, Avery Chen"
 *   - escaped quotes ("")               "Tenant said ""urgent"""
 *   - line breaks inside quoted fields  (multi-line notes / instructions)
 *   - \r\n, \n or \r line endings
 *   - a UTF-8 byte-order mark at the start of the file (Excel adds one)
 */
(function () {
  "use strict";

  window.EPM = window.EPM || {};

  /**
   * Parse CSV text into an array of rows, each row an array of strings.
   * Runs character by character with a tiny state machine.
   * @param {string} text - raw file contents
   * @returns {string[][]}
   */
  function parseCsv(text) {
    // Strip the byte-order mark Excel puts at the start of UTF-8 files.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (inQuotes) {
        if (ch === '"') {
          // A doubled quote inside quotes is a literal quote character.
          if (text[i + 1] === '"') { field += '"'; i++; }
          else { inQuotes = false; } // closing quote
        } else {
          field += ch; // anything (including commas/newlines) is literal here
        }
        continue;
      }

      if (ch === '"') { inQuotes = true; }
      else if (ch === ",") { row.push(field); field = ""; }
      else if (ch === "\n" || ch === "\r") {
        // Treat \r\n as a single line break.
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field); rows.push(row);
        row = []; field = "";
      } else { field += ch; }
    }

    // Last line has no trailing newline in many exports.
    if (field !== "" || row.length) { row.push(field); rows.push(row); }

    // Drop completely empty lines (AppFolio sometimes adds a blank line or
    // a "Total" row at the bottom - the latter is filtered in indicators.js).
    return rows.filter(r => r.some(c => c.trim() !== ""));
  }

  /**
   * Turn parsed rows into objects keyed by header text.
   * AppFolio report exports can start with a few title lines (report name,
   * filters) before the real header row. We take the first row (within the
   * first 10) that contains at least TWO header names we recognise from
   * config.columns - a title like "Work Order Report" only ever matches one.
   * @returns {{headers: string[], records: Object[]}}
   */
  function toRecords(rows) {
    if (!rows.length) return { headers: [], records: [] };
    const norm = s => String(s).toLowerCase().replace(/\s+/g, " ").trim();
    const known = new Set();
    ((window.EPM.config && window.EPM.config.columns) || [])
      .forEach(c => c.headers.forEach(h => known.add(norm(h))));

    let headerIndex = 0;
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const hits = rows[i].filter(c => known.has(norm(c))).length;
      if (hits >= 2) { headerIndex = i; break; }
    }
    const headers = rows[headerIndex].map(h => h.trim());
    const records = rows.slice(headerIndex + 1).map(r => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = (r[idx] || "").trim(); });
      return obj;
    });
    return { headers, records };
  }

  window.EPM.csv = { parseCsv, toRecords };
})();
