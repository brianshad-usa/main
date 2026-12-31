/*
 * contact-form.js — the one handler for every Pro Link Systems lead form (LEAD FORMS v5, 2026-12-15).
 * -----------------------------------------------------------------------------
 * Standing policy (owner, 2026-12-15; CONVENTIONS.md "Lead capture first"): every legitimate visitor must be able
 * to send an inquiry with one press of Send and the least possible friction. So this script has NO robot check that
 * can stop or delay a submission, no honeypot, no timer, no waiting for any third-party script, and it never depends
 * on analytics, advertising, cookies or consent to send. Tested in tests/contact-form-client.test.mjs (+ the browser
 * matrix in the release notes).
 * v5.3 (2026-12-18, live with Turnstile OFF; a production widget needs the owner's approval): an optional, FAIL-OPEN
 * Cloudflare Turnstile check (see "Cloudflare Turnstile" below). It is off unless the server returns a site key; it
 * shows nothing, is never waited for, and a submission without a token is accepted exactly the same way.
 * v5.4 (2026-12-18, owner's approval sections 4 and 6):
 *   - the same first-interaction request (?cfg=1, same-origin) also brings a server-signed "pass", sent back with the
 *     form as form_pass. It decides ONLY whether the visitor may get a confirmation email; a submission without one
 *     (no JavaScript, a blocked request, an old page) is accepted, stored and delivered exactly the same way, and it
 *     is never waited for.
 *   - every success panel shows the owner's standard wording, the reference prominently, and the page's own phone
 *     button; it mentions a confirmation email only when one was actually sent.
 * v5.6 (2026-12-20, owner's approval of 2026-12-19): Turnstile ON with a dedicated Invisible widget. Still fail-open and
 *   never waited for: the server sends verified submissions to info@ at once and lists unverified ones in a 15-minute
 *   review digest (never refused). Each submission adds ts_state/ts_err (what the widget was doing: telemetry for the
 *   server's outage detection, never a condition). Nothing changes for the visitor.
 *
 * Forms it handles: action="/api/contact" (every lead form since v5), data-lead-form, or an old cached page's
 * .cf-turnstile widget. Listens for "submit" on document in the capture phase.
 *
 *   - Only one rule: a way to reply — a plausible email address, or a phone number with 7+ digits (any format).
 *     Otherwise the email field shows an inline message (no browser alerts anywhere) and focus moves to it.
 *     Name and everything else are optional.
 *   - One press: the button shows the spinner and further presses are ignored while sending. Each form gets a
 *     random submission_id, reused for every retry, so /api/contact never records the same inquiry twice.
 *   - Network trouble: up to 3 automatic retries (1.5 s, 4 s, 9 s); offline: waits for the connection (up to
 *     2 minutes) and sends then. The fields are never cleared on an error.
 *   - A reply that isn't JSON (a proxy or Cloudflare error page): the form is sent the classic way (a normal
 *     POST to /api/contact, which answers with a thank-you page), with the attribution fields added.
 *   - Success is shown only when /api/contact confirms it stored the message ({received:true}). Every visitor sees
 *     the standard wording and their reference (53 of the 56 success panels have no slot for it, so a line is added
 *     under the message). A panel mentions a confirmation email only when the reply says one was actually sent
 *     ({confirmation:true}); the three panels with an inbox step swap it via data-noconfirm otherwise.
 *   - Ads conversions (Google Ads, Microsoft UET) and GA4 generate_lead fire only for a countable lead
 *     ({success:true}: not suspected spam, not a test, not staging) and only on prolinksystems.com, with the
 *     reference as Google's transaction_id (one conversion per inquiry). Nothing personal is ever sent to Google:
 *     no enhanced-conversions user_data, and the form is emptied before the conversion tags run.
 *   - Without JavaScript, or if this file doesn't load, the form still posts to /api/contact.
 *   - Monitoring without personal data: POST /api/contact?beacon=1 counts form starts and errors (event + page),
 *     independent of cookie consent; GA4 events (form_submit_attempt, form_error, generate_lead,
 *     form_received_not_counted) only on prolinksystems.com and only where analytics is allowed (consent.js).
 *   - First-touch attribution (landing page, referrer, UTMs, click ids) in sessionStorage pls_first_touch, also on
 *     the form-less ad pages that load this file; click ids only while advertising measurement is allowed
 *     (consent.js: off for Global Privacy Control, a saved opt-out and the EEA until accepted).
 */
(function () {
  "use strict";
  var VERSION = "20261220v56";
  var ENDPOINT = "/api/contact";
  var PROD = /^(www\.)?prolinksystems\.com$/i;
  var FT_KEY = "pls_first_touch";
  var ATTR = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "msclkid"];
  var CLICK_IDS = ["gclid", "gbraid", "wbraid", "msclkid", "_gl"];          // + Google's linker parameter
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var RETRY_MS = [1500, 4000, 9000];
  var TIMEOUT_MS = 20000;
  var FALLBACK = "We couldn't send your message just now. Your details are still here: please press Send again, " +
    "or call 1-800-890-6133 or email info@prolinksystems.com.";
  window.plsLeadFormVersion = VERSION;

  // ---------------------------------------------------------------- attribution (first touch)
  function adsAllowed() {
    try { if (window.plsConsent) return window.plsConsent.ads() === true; } catch (e) {}
    return navigator.globalPrivacyControl !== true;   // consent.js missing: GPC still turns it off
  }

  function stripIds(u) {
    u = String(u || "");
    var h = u.indexOf("#"), tail = h < 0 ? "" : u.slice(h);
    if (h >= 0) u = u.slice(0, h);
    var i = u.indexOf("?");
    if (i < 0) return u + tail;
    var keep = u.slice(i + 1).split("&").filter(function (p) {
      return p && CLICK_IDS.indexOf(p.split("=")[0].toLowerCase()) < 0;
    });
    return u.slice(0, i) + (keep.length ? "?" + keep.join("&") : "") + tail;
  }

  function firstTouch() {
    var ft = null;
    try { ft = JSON.parse(sessionStorage.getItem(FT_KEY) || "null"); } catch (e) {}
    var changed = !ft;
    if (!ft) {
      ft = { landing_page: location.pathname + location.search, first_referrer: document.referrer || "" };
      try {
        var q = new URLSearchParams(location.search);
        ATTR.forEach(function (k) { if (q.get(k)) ft[k] = q.get(k); });
      } catch (e) {}
    }
    if (!adsAllowed()) {
      CLICK_IDS.forEach(function (k) { if (k in ft) { delete ft[k]; changed = true; } });
      ["landing_page", "first_referrer"].forEach(function (k) {
        if (ft[k] && stripIds(ft[k]) !== ft[k]) { ft[k] = stripIds(ft[k]); changed = true; }
      });
    }
    if (changed) { try { sessionStorage.setItem(FT_KEY, JSON.stringify(ft)); } catch (e) {} }
    return ft;
  }
  firstTouch();
  window.addEventListener("pls:consent", function () { firstTouch(); });

  // ---------------------------------------------------------------- monitoring (never blocks anything)
  function track(name, params) {
    if (!PROD.test(location.hostname)) return;     // previews and copies never write into the live GA4 property
    try { if (typeof window.gtag === "function") window.gtag("event", name, params || {}); } catch (e) {}
  }

  function beacon(e, page, reason) {
    try {
      var body = JSON.stringify({ e: e, p: page, r: reason || "" });
      if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT + "?beacon=1", body)) return;
      if (window.fetch) window.fetch(ENDPOINT + "?beacon=1", { method: "POST", body: body, keepalive: true }).catch(function () {});
    } catch (x) {}
  }

  // ---------------------------------------------------------------- forms
  function isLeadForm(form) {
    if (!form || form.tagName !== "FORM") return false;
    return form.getAttribute("action") === ENDPOINT || form.hasAttribute("data-lead-form") ||
      !!(form.querySelector && form.querySelector(".cf-turnstile"));
  }

  var states = [];
  function state(form) {
    for (var i = 0; i < states.length; i++) if (states[i].form === form) return states[i];
    var s = { form: form, id: newId(), sending: false, started: false, fellBack: false };
    states.push(s);
    return s;
  }

  function newId() {
    try { if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID(); } catch (e) {}
    var out = "", hex = "0123456789abcdef";
    try {
      var b = new Uint8Array(16);
      window.crypto.getRandomValues(b);
      for (var i = 0; i < b.length; i++) out += hex[b[i] >> 4] + hex[b[i] & 15];
      return out;
    } catch (e) {}
    for (var j = 0; j < 32; j++) out += hex[Math.floor(Math.random() * 16)];
    return out;
  }

  function pageOf(form) {
    var src = form.querySelector('[name="source_page"]');
    var p = (src && src.value) || location.pathname.replace(/^\//, "") || "home";
    return String(p).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "home";
  }

  function submitBtn(form) {
    return form.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
  }

  function setBusy(form, busy) {
    var btn = submitBtn(form);
    if (btn) {
      btn.disabled = !!busy;
      if (busy) btn.classList.add("loading"); else btn.classList.remove("loading");
    }
    if (busy) form.setAttribute("aria-busy", "true"); else form.removeAttribute("aria-busy");
  }

  function collect(form) {
    var data = {};
    var fd = new FormData(form);
    var it = fd.entries ? fd.entries() : null;
    var add = function (k, v) {
      if (typeof v !== "string" || Object.prototype.hasOwnProperty.call(data, k)) return;
      if (k === "botcheck" || /turnstile|captcha/i.test(k)) return;     // leftovers of old cached pages
      data[k] = v;
    };
    if (it) { for (var e = it.next(); !e.done; e = it.next()) add(e.value[0], e.value[1]); }
    else fd.forEach(function (v, k) { add(k, v); });
    return data;
  }

  function cleanEmail(s) {
    return String(s == null ? "" : s).replace(/\s+/g, "").replace(/^mailto:/i, "").replace(/^<+|>+$/g, "").replace(/[.,;:]+$/, "");
  }

  // The one rule: a way to reply. Returns null, or { el, code, msg }.
  function check(form, data) {
    var emailEl = form.querySelector('[name="email"]');
    var phoneEl = form.querySelector('[name="phone"]');
    var email = cleanEmail(data.email);
    var phoneOk = String(data.phone || "").replace(/\D/g, "").length >= 7;
    if (EMAIL.test(email) || phoneOk) return null;
    if (!email) {
      return { el: emailEl || phoneEl, code: "no-contact", msg: phoneEl
        ? "Please enter your email address or phone number so we can reply."
        : "Please enter your email address so we can reply." };
    }
    return { el: emailEl, code: "email-format", msg: "Please check your email address (for example, jane@company.com)" +
      (phoneEl ? ", or add a phone number." : ".") };
  }

  // ---------------------------------------------------------------- inline messages (no browser alerts)
  function groupOf(el) {
    for (var n = el; n && n !== document; n = n.parentNode) {
      if (n.classList && n.classList.contains("form-group")) return n;
      if (n.tagName === "FORM") break;
    }
    return el ? el.parentNode : null;
  }

  function showFieldError(form, el, msg) {
    var g = groupOf(el);
    if (!g) return;
    var span = g.querySelector(".form-error");
    if (!span) {
      span = document.createElement("span");
      span.className = "form-error";
      span.setAttribute("style", "color:#a3361f;font-size:.8rem;margin-top:6px");
      g.appendChild(span);
    }
    if (!span.id) span.id = "pls-err-" + (el.name || "field");
    span.textContent = msg;
    span.style.display = "block";                    // visible whatever the page's CSS
    span.setAttribute("data-pls-shown", "1");
    g.classList.add("has-error");
    el.setAttribute("aria-invalid", "true");
    var desc = el.getAttribute("aria-describedby") || "";
    if ((" " + desc + " ").indexOf(" " + span.id + " ") < 0) el.setAttribute("aria-describedby", (desc + " " + span.id).replace(/^\s+/, ""));
  }

  function clearFieldErrors(form) {
    var groups = form.querySelectorAll(".has-error");
    for (var i = 0; i < groups.length; i++) groups[i].classList.remove("has-error");
    var bad = form.querySelectorAll('[aria-invalid="true"]');
    for (var j = 0; j < bad.length; j++) bad[j].removeAttribute("aria-invalid");
    var shown = form.querySelectorAll("[data-pls-shown]");
    for (var k = 0; k < shown.length; k++) { shown[k].style.display = "none"; shown[k].removeAttribute("data-pls-shown"); }
  }

  function cardOf(form) {
    for (var n = form.parentNode; n && n !== document; n = n.parentNode) {
      if (n.classList && (n.classList.contains("pl-formcard") || n.classList.contains("form-card"))) return n;
    }
    return form.parentNode;
  }

  var ALERT_STYLE = { error: "margin:0 0 14px;padding:10px 12px;border:1px solid #e5a0a0;border-left:4px solid #a3361f;" +
      "background:#fdf3f1;color:#7a2716;font-size:.9rem;line-height:1.45;border-radius:6px;text-align:left",
    info: "margin:0 0 14px;padding:10px 12px;border:1px solid #9cc0ee;border-left:4px solid #0b3d6b;" +
      "background:#eef4fb;color:#123f7a;font-size:.9rem;line-height:1.45;border-radius:6px;text-align:left" };

  function alertBox(form, create) {
    var card = cardOf(form);
    var box = (card && card.querySelector(".lf-alert, .pls-form-alert")) || form.querySelector(".pls-form-alert");
    if (box || !create) return box;
    box = document.createElement("div");
    box.className = "pls-form-alert";
    box.setAttribute("role", "alert");
    box.setAttribute("aria-live", "assertive");
    var btn = submitBtn(form);
    if (btn && btn.parentNode) btn.parentNode.insertBefore(box, btn); else form.appendChild(box);
    return box;
  }

  function showAlert(form, msg, kind) {
    var box = alertBox(form, true);
    box.textContent = msg;
    box.hidden = false;
    if (box.classList.contains("pls-form-alert") || kind === "info") box.setAttribute("style", ALERT_STYLE[kind || "error"]);
    else box.removeAttribute("style");
    box.setAttribute("tabindex", "-1");
    if (kind !== "info") { try { box.focus(); } catch (e) {} }
  }

  function hideAlert(form) {
    var box = alertBox(form, false);
    if (box) { box.hidden = true; box.textContent = ""; }
  }

  // ---------------------------------------------------------------- success
  function successParts(form) {
    for (var n = form.parentNode; n && n !== document && n.querySelector; n = n.parentNode) {
      var ok = n.querySelector(".form-success");
      if (ok) return { ok: ok, body: n.querySelector(".form-body") };
    }
    return { ok: null, body: null };
  }

  // The owner's standard success wording (2026-12-18, section 6), the same on all 56 forms. The page keeps its own
  // design: pill, icon, colours, steps and phone button. "Sent" only when the reply says a confirmation went out.
  var DONE_HEADING = "Thank you for contacting Pro Link Systems.";
  var DONE_SENT = "We have received your inquiry and sent a confirmation to your email address. A member of our team will contact you within one business day.";
  var DONE_NOT_SENT = "We have received your inquiry. A member of our team will contact you within one business day.";

  // A line added to a success panel (after `after`, else before the phone button, else at the end).
  function panelLine(ok, cls, label, strong, after) {
    var p = ok.querySelector("." + cls);
    if (!p) {
      p = document.createElement("p");
      p.className = cls;
      var cta = ok.querySelector(".success-cta-phone");
      if (after && after.parentNode) after.parentNode.insertBefore(p, after.nextSibling);
      else if (cta && cta.parentNode) cta.parentNode.insertBefore(p, cta); else ok.appendChild(p);
    }
    p.textContent = label;
    if (strong) { var b = document.createElement("strong"); b.textContent = strong; p.appendChild(b); }
    return p;
  }

  function showSuccess(form, j) {
    var parts = successParts(form), ok = parts.ok;
    var sent = j.confirmation === true;
    if (ok) {
      // Heading and message: the standard wording. The first paragraph under the heading is the page's own message
      // (and, on 6 pages, its greeting); it is replaced, so no page promises a confirmation that was not sent.
      var h = ok.querySelector("h3, h2");
      if (h) h.textContent = DONE_HEADING;
      var msg = ok.querySelector(".pls-success-msg") || (h && h.nextElementSibling && h.nextElementSibling.tagName === "P" ? h.nextElementSibling : null);
      if (!msg) {
        msg = document.createElement("p");
        if (h && h.parentNode) h.parentNode.insertBefore(msg, h.nextSibling); else ok.insertBefore(msg, ok.firstChild);
      }
      msg.className = (msg.className ? msg.className + " " : "") + "pls-success-msg";
      msg.textContent = sent ? DONE_SENT : DONE_NOT_SENT;
      if (!sent) {
        // The three panels with an inbox step: swap it for "keep your reference number".
        var alt = ok.querySelectorAll("[data-noconfirm]");
        for (var i = 0; i < alt.length; i++) alt[i].innerHTML = alt[i].getAttribute("data-noconfirm");
      }
      var old = ok.querySelector(".pls-success-confirm");   // the v5.3 extra line, if a cached panel had one
      if (old) old.hidden = true;
      // The reference, prominently: the panel's own slot (3 pages), else a line right under the message.
      var refEl = ok.querySelector("[data-success-ref], #success-ref, #successRef");
      if (refEl && j.refNumber) refEl.textContent = j.refNumber;
      else if (j.refNumber) {
        var line = panelLine(ok, "pls-success-ref", "Your reference: ", j.refNumber, msg);
        line.setAttribute("style", "margin:12px 0 18px;font-size:1.05em");
        line.lastChild.setAttribute("style", "font-size:1.2em;letter-spacing:.04em;white-space:nowrap");
      }
    }
    hideAlert(form);
    if (ok) {
      if (parts.body) parts.body.classList.add("hide"); else form.hidden = true;
      ok.classList.add("show");
      try { ok.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {}
      var h = ok.querySelector("h3, h2");
      if (h) { h.setAttribute("tabindex", "-1"); try { h.focus({ preventScroll: true }); } catch (e) {} }
    } else {
      var done = document.createElement("div");
      done.className = "pls-form-done";
      done.setAttribute("role", "status");
      done.setAttribute("style", ALERT_STYLE.info);
      done.textContent = DONE_HEADING + " " + (sent ? DONE_SENT : DONE_NOT_SENT) +
        (j.refNumber ? " Your reference: " + j.refNumber + "." : "") + " If it's urgent, call 1-800-890-6133.";
      form.parentNode.insertBefore(done, form);
      form.hidden = true;
    }
  }

  function fireConversions(page, ref) {
    try {
      if (typeof window.gtag === "function") {
        window.gtag("event", "conversion", { send_to: "AW-1068497497/yYS5CNKQkbccENn0v_0D", value: 50.0, currency: "USD", transaction_id: ref });
      }
    } catch (e) {}
    try { window.uetq = window.uetq || []; window.uetq.push("event", "submit_lead_form", {}); } catch (e) {}
    track("generate_lead", { method: "contact_form", form_page: page });
  }

  // ---------------------------------------------------------------- sending
  function nativeSubmit(form, data, page) {
    var st = state(form);
    st.fellBack = true;
    beacon("fallback_native", page);
    track("form_error", { form_page: page, reason: "fallback_native" });
    Object.keys(data).forEach(function (k) {
      if (form.querySelector('[name="' + k.replace(/["\\]/g, "") + '"]')) return;
      var i = document.createElement("input");
      i.type = "hidden"; i.name = k; i.value = data[k];
      form.appendChild(i);
    });
    form.setAttribute("action", ENDPOINT);
    form.setAttribute("method", "post");
    try { HTMLFormElement.prototype.submit.call(form); } catch (e) { form.submit(); }
  }

  function failed(form, page, msg, reason) {
    state(form).sending = false;
    setBusy(form, false);
    track("form_error", { form_page: page, reason: reason });
    showAlert(form, msg || FALLBACK, "error");
  }

  function send(form, data, page, attempt) {
    var st = state(form);
    st.sending = true;
    setBusy(form, true);
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, TIMEOUT_MS);
    window.fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify(data),
      credentials: "same-origin",
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      clearTimeout(timer);
      var ct = (res.headers && res.headers.get && res.headers.get("Content-Type")) || "";
      if (ct.indexOf("application/json") < 0) return { status: res.status, json: null };
      return res.json().then(function (j) { return { status: res.status, json: j }; },
        function () { return { status: res.status, json: null }; });
    }).then(function (r) {
      reply(form, data, page, attempt, r);
    }, function () {
      clearTimeout(timer);
      networkTrouble(form, data, page, attempt);
    });
  }

  function reply(form, data, page, attempt, r) {
    var st = state(form);
    var j = r.json;
    if (j) tsReset(st);                             // the server has seen (and used up) any token
    if (j && j.received) {
      st.sending = false;
      passUsed();                                   // a deliberate second inquiry asks for a fresh pass
      if (attempt > 0) beacon("retry_success", page, String(attempt));
      var countable = j.success === true && PROD.test(location.hostname);
      try { form.reset(); } catch (e) {}           // nothing personal left on the page before any tag runs
      showSuccess(form, j);
      st.id = newId();                              // a deliberate second inquiry is a new one
      if (countable) fireConversions(page, j.refNumber);
      else track("form_received_not_counted", { form_page: page });
      setBusy(form, false);
      return;
    }
    if (!j) {
      // Not our JSON (a proxy or Cloudflare error/challenge page): send it the classic way once.
      beacon("server_error", page, "non-json-" + (r.status || "x"));
      if (!st.fellBack) return nativeSubmit(form, data, page);
      return failed(form, page, null, "server_" + (r.status || "x"));
    }
    beacon(r.status === 400 ? "validation_error" : "server_error", page, r.status === 400 ? "server" : String(r.status || "x"));
    if (r.status === 400 && j.errors && j.errors.email) {
      st.sending = false;
      setBusy(form, false);
      var el = form.querySelector('[name="email"]') || form.querySelector('[name="phone"]');
      if (el) { showFieldError(form, el, j.errors.email); try { el.focus(); } catch (e) {} }
      else showAlert(form, j.errors.email, "error");
      track("form_error", { form_page: page, reason: "validation" });
      return;
    }
    failed(form, page, j.message, "server_" + (r.status || "x"));
  }

  function networkTrouble(form, data, page, attempt) {
    var offline = navigator.onLine === false;
    beacon(offline ? "offline_wait" : "network_error", page, String(attempt));
    if (attempt >= RETRY_MS.length) {
      return failed(form, page, "We couldn't reach our server. Your details are still here: please check your connection and " +
        "press Send again, or call 1-800-890-6133 or email info@prolinksystems.com.", "network");
    }
    if (offline) {
      showAlert(form, "You appear to be offline. Your message is safe on this page and will be sent as soon as your connection returns.", "info");
      var waited = false;
      var go = function () {
        if (waited) return;
        waited = true;
        window.removeEventListener("online", go);
        showAlert(form, "Sending your message…", "info");
        send(form, data, page, attempt + 1);
      };
      window.addEventListener("online", go);
      setTimeout(go, 120000);
      return;
    }
    showAlert(form, "Connection problem — trying again…", "info");
    setTimeout(function () { send(form, data, page, attempt + 1); }, RETRY_MS[attempt]);
  }

  // ---------------------------------------------------------------- events
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!isLeadForm(form) || !window.fetch) return;   // no fetch (very old browser): the classic POST goes through
    e.preventDefault();
    e.stopImmediatePropagation();
    var st = state(form);
    if (st.sending) return;                          // a second press while sending: nothing happens twice
    var page = pageOf(form);
    var data = collect(form);
    hideAlert(form);
    clearFieldErrors(form);
    track("form_submit_attempt", { form_page: page });

    var bad = check(form, data);
    if (bad) {
      track("form_error", { form_page: page, reason: "validation" });
      beacon("validation_error", page, bad.code);
      if (bad.el) { showFieldError(form, bad.el, bad.msg); try { bad.el.focus(); } catch (x) {} }
      else showAlert(form, bad.msg, "error");
      return;
    }
    data.email = cleanEmail(data.email);

    // Attribution: this session's first touch + this form's page.
    var ft = firstTouch();
    Object.keys(ft).forEach(function (k) { if (!data[k]) data[k] = ft[k]; });
    data.source_page = data.source_page || page;
    data.page_url = location.origin + location.pathname;
    data.referrer = document.referrer || "";
    if (!adsAllowed()) {
      CLICK_IDS.forEach(function (k) { delete data[k]; });
      data.referrer = stripIds(data.referrer);
      data.ad_measurement = "off";
    }
    if (/[?&]pls_test=1(&|$)/.test(location.search)) data.test = "1";
    data.submission_id = st.id;
    data.form_version = VERSION;
    if (st.ts) data["cf-turnstile-response"] = st.ts;   // Turnstile (fail-open): only if a token is ready; never waited for
    var tsr = tsReport(st);                            // v5.6: what the widget was doing (telemetry, never a condition)
    if (tsr !== "off") data.ts_state = tsr;
    if (st.tsErr) data.ts_err = st.tsErr;
    if (cfg.pass) data.form_pass = cfg.pass;           // confirmation eligibility only: if one is ready; never waited for
    send(form, data, page, 0);
  }, true);

  // First interaction with a form: counted once (no personal data).
  function started(e) {
    var form = e.target && e.target.form;
    if (!form || !isLeadForm(form)) return;
    cfgPrepare();
    var st = state(form);
    if (st.started) return;
    st.started = true;
    beacon("form_start", pageOf(form));
  }
  document.addEventListener("focusin", started);
  document.addEventListener("input", started);

  // ---------------------------------------------------------------- Cloudflare Turnstile: FAIL-OPEN (v5.3)
  // Only when GET /api/contact?cfg=1 returns a site key (CONTACT_TURNSTILE=on on the server); otherwise nothing is
  // loaded from Cloudflare. Asked only when a visitor starts using a form (first focus or typing), so a page view
  // without a form interaction makes no extra request at all, and nothing competes with the page loading. Never waited
  // for: a token is added to the submission if one is ready, and a submission without one is accepted exactly the same
  // way (the server uses it only as a confidence signal). What the visitor sees is the widget's own Cloudflare setting
  // (an Invisible widget shows nothing; a Non-interactive one a small box, or nothing with appearance
  // "interaction-only"); it goes below the Send button, so appearing never moves the button. This script never hides a
  // working widget; only if Cloudflare ever asks for an interaction (a checkbox: a wrongly set-up widget) is it hidden,
  // and the visitor is then simply not verified.
  // v5.6: the server sorts verified submissions (sent on at once) from unverified ones (a 15-minute review digest); it
  // never refuses either. Each submission also says what the widget was doing (ts_state, ts_err: telemetry only, used
  // by the server to notice a Turnstile outage or a set-up error and then send everything individually again).
  var TS_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var ts = { state: "idle", cfg: null };            // idle | loading | ready | off | cfg-failed | load-failed

  // The page's one request to the server before sending (v5.3/v5.4): GET ?cfg=1, same-origin, on the first focus or
  // keystroke in a lead form. It returns the Turnstile site key (null while Turnstile is off) and a confirmation pass.
  // Asked again only for a fresh pass: 3 hours after the last (a pass counts for 6), after an inquiry was sent (a
  // pass is used once), or a minute after a failed request. Nothing here can stop, delay or change a submission.
  var cfg = { busy: false, next: 0, pass: "", tsDone: false };
  var PASS_REFRESH_MS = 3 * 3600 * 1000;

  function cfgPrepare() {
    if (cfg.busy || !window.fetch || Date.now() < cfg.next) return;
    cfg.busy = true;
    try {
      window.fetch(ENDPOINT + "?cfg=1", { credentials: "same-origin", cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
        cfg.busy = false;
        cfg.pass = j && typeof j.pass === "string" ? j.pass : "";
        cfg.next = Date.now() + PASS_REFRESH_MS;
        if (!cfg.tsDone) { cfg.tsDone = true; tsSetup(j && j.ts); }
      }).catch(function () {
        cfg.busy = false;
        cfg.next = Date.now() + 60000;
        if (!cfg.tsDone) { cfg.tsDone = true; ts.state = "cfg-failed"; }
      });
    } catch (e) { cfg.busy = false; cfg.next = Date.now() + 60000; }
  }

  function passUsed() { cfg.pass = ""; cfg.next = 0; }

  function tsSetup(t) {
    if (!t || !t.sitekey) { ts.state = "off"; return; }
    ts.state = "loading";
    ts.cfg = t;
    if (window.turnstile && typeof window.turnstile.render === "function") return tsReady();
    var s = document.createElement("script");
    s.src = TS_SRC;
    s.async = true;
    s.onload = tsReady;
    s.onerror = function () { ts.state = "load-failed"; };   // blocked or offline: forms work exactly as before
    (document.head || document.body || document.documentElement).appendChild(s);
  }

  function tsReady() {
    if (!window.turnstile || typeof window.turnstile.render !== "function") { ts.state = "load-failed"; return; }
    ts.state = "ready";
    var forms = document.querySelectorAll ? document.querySelectorAll("form") : [];
    for (var i = 0; i < forms.length; i++) if (isLeadForm(forms[i])) tsRender(state(forms[i]));
  }

  function tsRender(st) {
    if (ts.state !== "ready" || st.tsBox) return;
    try {
      var box = document.createElement("div");
      box.className = "pls-ts";                     // not .cf-turnstile: that class would mark an old cached page
      box.setAttribute("style", "max-width:100%;overflow:hidden");   // never wider than a phone-width form
      st.form.appendChild(box);                     // after the Send button
      st.tsBox = box;
      st.tsState = "waiting";
      st.tsId = window.turnstile.render(box, {
        sitekey: ts.cfg.sitekey, action: ts.cfg.action || "contact", appearance: ts.cfg.appearance || "interaction-only",
        size: "flexible", "response-field": false, "refresh-expired": "auto",
        callback: function (t) { st.ts = String(t || ""); st.tsState = "token"; st.tsErr = ""; },
        "expired-callback": function () { st.ts = ""; st.tsState = "expired"; },
        "error-callback": function (code) { st.ts = ""; st.tsState = "error"; st.tsErr = String(code == null ? "" : code).slice(0, 12); return true; },
        "timeout-callback": function () { st.ts = ""; st.tsState = "timeout"; },
        "unsupported-callback": function () { st.ts = ""; st.tsState = "unsupported"; },
        "before-interactive-callback": function () { st.tsState = "interactive"; box.style.display = "none"; }
      });
    } catch (e) { st.tsState = "render-failed"; }
  }

  // A token is single-use: after every reply the widget makes a fresh one (for a deliberate second inquiry).
  function tsReset(st) {
    if (!st.ts && st.tsId == null) return;
    st.ts = "";
    if (st.tsId != null) { st.tsState = "waiting"; st.tsErr = ""; }
    try { if (st.tsId != null && window.turnstile) window.turnstile.reset(st.tsId); } catch (e) {}
  }

  // What the widget was doing when this form was sent (v5.6). "off" = the server has Turnstile off (then nothing is sent).
  function tsReport(st) {
    if (st.ts) return "token";
    if (!cfg.tsDone) return cfg.busy ? "cfg-pending" : "idle";
    if (ts.state === "ready") return st.tsState || "waiting";
    return ts.state;                                // off | loading | cfg-failed | load-failed
  }

  // Once a message is showing, re-check as the visitor types (a phone number typed after an email message counts too).
  document.addEventListener("input", function (e) {
    var el = e.target, form = el && el.form;
    if (!form || !isLeadForm(form) || !form.querySelector(".has-error")) return;
    if (!check(form, collect(form))) clearFieldErrors(form);
  });
})();
