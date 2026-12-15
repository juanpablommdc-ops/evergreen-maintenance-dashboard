/*
 * theme.js
 * ========
 * Light / dark mode. Loaded in <head> so the right colors apply before the
 * page draws (no white flash). By default the dashboard follows the
 * computer's setting; the header button overrides it, and that one choice
 * ("light" or "dark") is remembered in this browser. No work order data is
 * ever stored.
 */
(function () {
  "use strict";
  var KEY = "epm-theme";
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function saved() {
    try { var v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : null; }
    catch (e) { return null; }
  }
  function current() { return saved() || (media && media.matches ? "dark" : "light"); }
  function apply(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    var btn = document.getElementById("theme-btn");
    if (btn) {
      var dark = theme === "dark";
      btn.setAttribute("aria-pressed", String(dark));
      btn.textContent = dark ? "☀" : "☾";
      btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
      btn.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
  }

  apply(current());

  // Follow the computer's setting while the person hasn't picked one.
  if (media) {
    var onChange = function () { if (!saved()) apply(current()); };
    if (media.addEventListener) media.addEventListener("change", onChange);
    else if (media.addListener) media.addListener(onChange);
  }

  document.addEventListener("DOMContentLoaded", function () {
    var btn = document.getElementById("theme-btn");
    if (!btn) return;
    apply(current());
    btn.addEventListener("click", function () {
      var next = current() === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, next); } catch (e) { /* private mode: still switches */ }
      apply(next);
    });
  });
})();
