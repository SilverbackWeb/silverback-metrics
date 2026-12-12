/*!
 * Silverback Metrics: mHelpDesk request form relay.
 * Paste into the mHelpDesk embed's "Analytics code" box (Settings > Website integration > Advanced options):
 *   <script src="https://APP_HOST/mhd.js" data-origin="https://CLIENT-SITE.com"></script>
 *
 * Runs inside the mHelpDesk iframe. mHelpDesk loads this code with the form itself (not only after a submit), and
 * submits the form with an AJAX postback, so this script:
 * - tells the parent page it is installed ("ready"),
 * - copies the answers when Submit is clicked,
 * - and only after the postback comes back without the form (the request was accepted) posts the answers to the
 *   client's own site, where t.js turns them into a lead with the visitor's source.
 * Messages go only to the data-origin site (and its www / non-www twin).
 */
(function () {
  "use strict";
  if (window.__sbMhd) { window.__sbMhd.check(); return; }

  var script = document.currentScript;
  if (!script || !/\/mhd\.js(\?|$)/.test(script.src || "")) script = document.querySelector('script[src*="/mhd.js"]');
  var raw = (script && script.getAttribute("data-origin")) || "";
  var targets = [];
  raw.split(/[\s,]+/).forEach(function (o) {
    var u;
    try { u = new URL(o); } catch (e) { return; }
    if (u.protocol !== "https:" && u.hostname !== "localhost") return;
    var bare = u.hostname.replace(/^www\./, "");
    [bare, "www." + bare].forEach(function (h) {
      var t = u.protocol + "//" + h + (u.port ? ":" + u.port : "");
      if (targets.indexOf(t) === -1) targets.push(t);
    });
  });
  if (!targets.length || window.parent === window) return;

  var KEY = "sbMhdPending";
  var MAX_AGE = 10 * 60 * 1000;
  var pending = null;
  var sent = {};

  function post(msg) {
    msg.source = "sb-mhd";
    // Keep the event name the site may already listen for (e.g. a GTM listener), now only on real submits.
    if (msg.type === "submit") msg.event = "mhelpdesk_form_submit";
    for (var i = 0; i < targets.length; i++) {
      try { window.parent.postMessage(msg, targets[i]); } catch (e) {}
    }
  }

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  function formPresent() {
    return !!document.querySelector('[name$="$ctlFirstname"], [name$="$ctlEmail"], [name$="$ctlPhone"]');
  }

  function labelFor(el) {
    var l = el.id && document.querySelector('label[for="' + el.id + '"]');
    if (!l && el.closest) {
      var group = el.closest(".form-group, .control-group, tr, li");
      if (group) l = group.querySelector("label");
    }
    var text = l ? l.textContent : el.getAttribute("placeholder") || el.getAttribute("aria-label") || "";
    return text.replace(/\s+/g, " ").replace(/\s*\*\s*$/, "").trim().slice(0, 200);
  }

  function snapshot() {
    var out = [];
    var els = document.querySelectorAll("input[name], select[name], textarea[name]");
    for (var i = 0; i < els.length && out.length < 40; i++) {
      var el = els[i];
      var type = (el.type || el.tagName).toLowerCase();
      if (/^__/.test(el.name) || /hidden|password|file|submit|button|image/.test(type)) continue;
      if ((type === "checkbox" || type === "radio") && !el.checked) continue;
      var value = el.tagName === "SELECT"
        ? (el.selectedIndex >= 0 && el.value ? el.options[el.selectedIndex].text : "")
        : el.value;
      value = String(value || "").trim();
      if (!value || /card|cvv|ssn/i.test(el.name)) continue;
      out.push({ id: el.name.split("$").pop(), label: labelFor(el), type: type === "select-one" ? "select" : type, value: value.slice(0, 4000) });
    }
    return out;
  }

  function capture() {
    if (!formPresent()) return;
    var fields = snapshot();
    if (!fields.length) return;
    pending = { id: uid(), ts: Date.now(), fields: fields };
    try { sessionStorage.setItem(KEY, JSON.stringify(pending)); } catch (e) {}
  }

  function loadPending() {
    if (pending) return pending;
    try { pending = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch (e) { pending = null; }
    return pending;
  }

  // Sent once the form is gone after a Submit (mHelpDesk swaps it for the confirmation).
  function check() {
    var p = loadPending();
    if (!p || sent[p.id] || formPresent()) return;
    if (Date.now() - p.ts > MAX_AGE) { clear(); return; }
    sent[p.id] = true;
    post({ type: "submit", id: p.id, fields: p.fields });
    clear();
  }
  function clear() {
    pending = null;
    try { sessionStorage.removeItem(KEY); } catch (e) {}
  }

  window.__sbMhd = { check: check };

  // Copy the answers as Submit is pressed (before the postback replaces the form).
  document.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[id$="_cmdAdd"], a[href*="cmdAdd"], input[type="submit"], button[type="submit"]') : null;
    if (t) capture();
  }, true);
  document.addEventListener("submit", capture, true);

  // ASP.NET AJAX postbacks (the form's RadAjaxPanel): capture on start, check when it comes back.
  try {
    var prm = window.Sys && Sys.WebForms && Sys.WebForms.PageRequestManager.getInstance();
    if (prm) {
      prm.add_beginRequest(capture);
      prm.add_endRequest(function (_s, args) {
        if (args && args.get_error && args.get_error()) return;
        setTimeout(check, 50);
      });
    }
  } catch (e) {}

  // Fallback for any other way the confirmation shows up.
  if (window.MutationObserver && document.body) {
    var timer = null;
    new MutationObserver(function () {
      if (!pending || timer) return;
      timer = setTimeout(function () { timer = null; check(); }, 400);
    }).observe(document.body, { childList: true, subtree: true });
  }

  check();
  if (formPresent()) post({ type: "ready" });
})();
