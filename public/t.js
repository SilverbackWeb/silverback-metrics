/*!
 * Silverback Metrics tracking snippet.
 * Install: <script async src="https://APP_HOST/t.js" data-site="SITE_KEY"></script>
 *
 * - Gives each visitor a random ID (no personal info in cookies).
 * - Records first touch and last non-direct touch (UTMs, click IDs, referrer, landing page).
 * - Fills hidden form fields (sb_data, plus optional utm_* / gclid fields), and passes them into Jotform iframes.
 * - Relays mHelpDesk iframe form submissions (sent by mhd.js inside the iframe) as leads.
 * - Sends pageview, tel: click and backup form-submit beacons to /api/collect.
 */
(function () {
  "use strict";
  // The site key comes from data-site, or from ?site= on the script URL (for Tag Manager and plugins
  // that drop data-* attributes): <script async src="https://APP_HOST/t.js?site=SITE_KEY"></script>
  var script = document.currentScript;
  if (!script || !/\/t\.js(\?|$)/.test(script.src || "")) {
    var all = document.querySelectorAll('script[src*="/t.js"]');
    for (var n = all.length - 1; n >= 0; n--) if (all[n].getAttribute("data-site") || /[?&]site=/.test(all[n].src)) { script = all[n]; break; }
  }
  if (!script) return;
  var siteMatch = /[?&]site=([^&#]+)/.exec(script.src || "");
  var SITE = script.getAttribute("data-site") || (siteMatch && decodeURIComponent(siteMatch[1]));
  if (!SITE || window.__sbmLoaded) return;
  window.__sbmLoaded = true;
  var ENDPOINT = script.src.replace(/\/t\.js(\?.*)?$/, "") + "/api/collect";

  var STORE_KEY = "_sbm";
  var COOKIE_DAYS = 400;
  var SESSION_MS = 30 * 60 * 1000;
  var PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "gclid", "gbraid", "wbraid", "fbclid", "msclkid"];

  // ---------- storage helpers ----------
  function readCookie(name) {
    var m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function writeCookie(name, value) {
    var exp = new Date(Date.now() + COOKIE_DAYS * 864e5).toUTCString();
    var host = location.hostname.replace(/^www\./, "");
    var domain = /^[\d.]+$/.test(host) || host.indexOf(".") === -1 ? "" : "; domain=." + host;
    document.cookie = name + "=" + encodeURIComponent(value) + "; expires=" + exp + "; path=/; SameSite=Lax" + domain;
  }
  function load() {
    var raw = null;
    try { raw = localStorage.getItem(STORE_KEY); } catch (e) {}
    if (!raw) raw = readCookie(STORE_KEY);
    try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function save(state) {
    var raw = JSON.stringify(state);
    try { localStorage.setItem(STORE_KEY, raw); } catch (e) {}
    // Cookie keeps only what fits comfortably (IDs + touches).
    try { writeCookie(STORE_KEY, raw.length < 3500 ? raw : JSON.stringify({ vid: state.vid, sid: state.sid, sts: state.sts })); } catch (e) {}
  }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  // ---------- touch detection ----------
  function currentTouch() {
    var q = new URLSearchParams(location.search);
    var t = { ts: new Date().toISOString(), landing: location.href.split("#")[0] };
    var hasParams = false;
    for (var i = 0; i < PARAMS.length; i++) {
      var v = q.get(PARAMS[i]);
      if (v) { t[PARAMS[i]] = v.slice(0, 300); hasParams = true; }
    }
    var ref = document.referrer;
    var external = false;
    if (ref) {
      try {
        var rh = new URL(ref).hostname.replace(/^www\./, "");
        external = rh !== location.hostname.replace(/^www\./, "");
      } catch (e) {}
    }
    if (external) t.referrer = ref.slice(0, 500);
    t.direct = !hasParams && !external;
    // Return a touch only when this is a new arrival (params or outside referrer).
    return hasParams || external ? t : null;
  }

  var now = Date.now();
  var state = load() || {};
  var isNewVisitor = !state.vid;
  if (!state.vid) state.vid = uid();
  var newSession = !state.sid || !state.sts || now - state.sts > SESSION_MS;
  if (newSession) state.sid = uid();
  state.sts = now;

  var touch = currentTouch();
  if (!touch && isNewVisitor) {
    touch = { ts: new Date().toISOString(), landing: location.href.split("#")[0], direct: true };
  }
  if (touch) {
    if (!state.ft) state.ft = touch;            // first touch never changes
    if (!touch.direct || !state.lt) state.lt = touch; // last non-direct touch
  }
  save(state);

  function gaClientId() {
    var c = readCookie("_ga");
    if (!c) return null;
    var parts = c.split(".");
    return parts.length >= 4 ? parts[2] + "." + parts[3] : null;
  }

  // ---------- beacons ----------
  function send(type, data) {
    var body = JSON.stringify({
      k: SITE, type: type, vid: state.vid, sid: state.sid,
      url: location.href, title: document.title, ga: gaClientId(),
      touch: type === "pageview" ? touch : undefined,
      ft: isNewVisitor && type === "pageview" ? state.ft : undefined,
      data: data
    });
    // text/plain avoids a CORS preflight.
    var blob = new Blob([body], { type: "text/plain" });
    if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, blob)) return;
    try { fetch(ENDPOINT, { method: "POST", body: body, keepalive: true, mode: "no-cors" }); } catch (e) {}
  }

  // ---------- form filling ----------
  function attributionPayload() {
    return JSON.stringify({ v: 1, vid: state.vid, sid: state.sid, ga: gaClientId(), ft: state.ft, lt: state.lt });
  }
  var reportedField = false;
  function fillForms() {
    var payload = attributionPayload();
    var filled = 0;
    var main = document.querySelectorAll('input[name="form_fields[sb_data]"], input[name="sb_data"], input.sb-data');
    for (var i = 0; i < main.length; i++) { main[i].value = payload; filled++; }
    // Optional individual fields, e.g. Elementor hidden field with ID "utm_source".
    var src = state.lt || state.ft || {};
    for (var j = 0; j < PARAMS.length; j++) {
      var p = PARAMS[j];
      if (!src[p]) continue;
      var els = document.querySelectorAll('input[type="hidden"][name="form_fields[' + p + ']"], input[type="hidden"][name="' + p + '"]');
      for (var k = 0; k < els.length; k++) if (!els[k].value) els[k].value = src[p];
    }
    filled += fillJotforms();
    if (filled && !reportedField) { reportedField = true; send("field_found", { count: filled }); }
  }

  // Jotform embeds are iframes we can't reach into, so pass the attribution in the iframe URL instead.
  // Jotform prefills hidden fields whose unique names match (utm_source, gclid, landing_page, referrer, sb_vid).
  function fillJotforms() {
    var frames = document.querySelectorAll('iframe[src*="jotform"]');
    var src = state.lt || state.ft || {};
    var n = 0;
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      var u;
      try { u = new URL(f.src); } catch (e) { continue; }
      if (!/(^|\.)jotform\.(com|co|eu|us)$/.test(u.hostname)) continue;
      n++;
      if (u.searchParams.get("sb_vid") === state.vid) continue; // already done
      // Jotform's embed script can set the iframe URL again after we do; re-apply a few times, never loop.
      var tries = +(f.getAttribute("data-sbm-tries") || 0);
      if (tries >= 4) continue;
      f.setAttribute("data-sbm-tries", String(tries + 1));
      u.searchParams.set("sb_vid", state.vid);
      for (var j = 0; j < PARAMS.length; j++) {
        if (src[PARAMS[j]] && !u.searchParams.get(PARAMS[j])) u.searchParams.set(PARAMS[j], src[PARAMS[j]]);
      }
      if (src.landing) u.searchParams.set("landing_page", src.landing);
      if (src.referrer) u.searchParams.set("referrer", src.referrer);
      f.src = u.toString();
    }
    return n;
  }

  // ---------- listeners ----------
  function onReady(fn) {
    if (document.readyState !== "loading") fn();
    else document.addEventListener("DOMContentLoaded", fn);
  }

  onReady(function () {
    send("pageview");
    fillForms();
    if (window.MutationObserver) {
      var pending = false;
      new MutationObserver(function () {
        if (pending) return;
        pending = true;
        setTimeout(function () { pending = false; fillForms(); }, 250);
      }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    }
    // Late-built embeds (Jotform) can replace their iframe URL after load; check again shortly.
    setTimeout(fillForms, 1500);
    setTimeout(fillForms, 4000);
  });

  // Fill again right before any submit (covers forms rendered late).
  document.addEventListener("submit", function (e) {
    fillForms();
    var form = e.target;
    if (!form || form.tagName !== "FORM") return;
    // Backup copy of the submission (webhook is the source of truth).
    var fields = {};
    var els = form.elements;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.name || el.type === "password" || el.type === "file") continue;
      if ((el.type === "checkbox" || el.type === "radio") && !el.checked) continue;
      if (/card|cc-|cvv|ssn/i.test(el.name)) continue;
      fields[el.name] = String(el.value).slice(0, 2000);
    }
    send("form_submit", { form_id: form.id || form.getAttribute("name") || null, fields: fields });
  }, true);

  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
    if (a) send("tel_click", { number: a.getAttribute("href").slice(4) });
  }, true);

  // mHelpDesk request forms run in an iframe with no webhook. Our script inside it (mhd.js, pasted into the
  // form's "Analytics code" box) posts the answers here after a successful submit; we send them on as a lead.
  var mhdSeen = {};
  var mhdReady = false;
  window.addEventListener("message", function (e) {
    var host = "";
    try { host = new URL(e.origin).hostname; } catch (err) { return; }
    if (!/(^|\.)mhelpdesk\.com$/.test(host)) return;
    var d = e.data;
    if (!d || typeof d !== "object" || d.source !== "sb-mhd") return;
    if (d.type === "ready") {
      if (!mhdReady) { mhdReady = true; send("field_found", { count: 1, provider: "mhelpdesk" }); }
    } else if (d.type === "submit" && d.id && !mhdSeen[d.id]) {
      mhdSeen[d.id] = true;
      send("embed_lead", { provider: "mhelpdesk", id: String(d.id), fields: d.fields || [] });
    }
  });

  window.SilverbackMetrics = { visitorId: state.vid, attribution: function () { return JSON.parse(attributionPayload()); } };
})();
