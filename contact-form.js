/*
 * contact-form.js — the one handler for every Pro Link Systems lead form (LEAD FORMS v5, 2026-12-15).
 * -----------------------------------------------------------------------------
 * Standing policy (owner, 2026-12-15; CONVENTIONS.md "Lead capture first"): every legitimate visitor must be able
 * to send an inquiry with one press of Send and the least possible friction. So this script has NO robot check that
 * can stop or delay a submission, no honeypot, no timer, no waiting for any third-party script, and it never depends
 * on analytics, advertising, cookies or consent to send. Tested in tests/contact-form-client.test.mjs (+ the browser
 * matrix in the release notes).
 * v5.3 (STAGING, 2026-12-18; owner approval needed before it is switched on): an optional, FAIL-OPEN Cloudflare
 * Turnstile check (see "Cloudflare Turnstile" below). It is off unless the server returns a site key; it shows
 * nothing, is never waited for, and a submission without a token is accepted exactly the same way.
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
 *     their reference (2026-12-18: 53 of the 56 success panels have no slot for it, so a line is added before the
 *     phone button). A panel mentions a confirmation email only when the reply says one was actually sent
 *     ({confirmation:true}); the three panels with email wording swap it via data-noconfirm otherwise.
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
  var VERSION = "20261218ts";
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

  // A line added to a success panel that has no place for it (most pages): before the phone button, else at the end.
  function panelLine(ok, cls, label, strong) {
    var p = ok.querySelector("." + cls);
    if (!p) {
      p = document.createElement("p");
      p.className = cls;
      var cta = ok.querySelector(".success-cta-phone");
      if (cta && cta.parentNode) cta.parentNode.insertBefore(p, cta); else ok.appendChild(p);
    }
    p.textContent = label;
    if (strong) { var b = document.createElement("strong"); b.textContent = strong; p.appendChild(b); }
    return p;
  }

  function showSuccess(form, j, firstName) {
    var parts = successParts(form), ok = parts.ok;
    var scope = ok || document;
    var nameEl = scope.querySelector("[data-success-name], #success-name, #successName");
    var refEl = scope.querySelector("[data-success-ref], #success-ref, #successRef");
    if (nameEl && firstName) nameEl.textContent = firstName;
    else if (nameEl) {
      // No first name (optional since v5): "Thank you, for reaching out." / "Thank you, ." read oddly, so drop the comma.
      var before = nameEl.previousSibling;
      if (before && before.nodeType === 3) before.nodeValue = before.nodeValue.replace(/,\s*$/, nameEl.textContent ? " " : "");
    }
    if (refEl && j.refNumber) refEl.textContent = j.refNumber;
    if (j.confirmation === false && ok) {
      // No confirmation email is on its way (phone only, a test address, ...): don't tell them to look for one.
      var alt = ok.querySelectorAll("[data-noconfirm]");
      for (var i = 0; i < alt.length; i++) alt[i].innerHTML = alt[i].getAttribute("data-noconfirm");
    }
    if (ok) {
      // Every visitor sees their reference (2026-12-18: 53 of the 56 panels had no place for it). The email line
      // appears only when /api/contact says a confirmation was actually sent; those panels never mention one otherwise.
      var line = ok.querySelector(".pls-success-confirm");
      if (j.confirmation === true && !ok.querySelector("[data-noconfirm]")) {
        line = panelLine(ok, "pls-success-confirm", "We have also sent a confirmation to your email address.");
        line.hidden = false;
      } else if (line) line.hidden = true;
      if (!refEl && j.refNumber) panelLine(ok, "pls-success-ref", "Your reference: ", j.refNumber);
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
      done.textContent = "Thank you — your message has been received (Ref " + j.refNumber + "). " +
        (j.confirmation === true ? "We have also sent a confirmation to your email address. " : "") + "We'll be in touch within one business day.";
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
      if (attempt > 0) beacon("retry_success", page, String(attempt));
      var firstName = String(data.first_name || data.name || "").trim().split(/\s+/)[0];
      var countable = j.success === true && PROD.test(location.hostname);
      try { form.reset(); } catch (e) {}           // nothing personal left on the page before any tag runs
      showSuccess(form, j, firstName);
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
    send(form, data, page, 0);
  }, true);

  // First interaction with a form: counted once (no personal data).
  function started(e) {
    var form = e.target && e.target.form;
    if (!form || !isLeadForm(form)) return;
    tsPrepare();
    var st = state(form);
    if (st.started) return;
    st.started = true;
    beacon("form_start", pageOf(form));
  }
  document.addEventListener("focusin", started);
  document.addEventListener("input", started);

  // ---------------------------------------------------------------- Cloudflare Turnstile: FAIL-OPEN (v5.3)
  // Only when GET /api/contact?cfg=1 returns a site key (CONTACT_TURNSTILE=on on the server); otherwise nothing is
  // loaded from Cloudflare. Loaded when a form first comes into view or is first used. Never waited for: a token is
  // added to the submission if one is ready, and a submission without one is accepted exactly the same way (the
  // server uses it only as a confidence signal). What the visitor sees is the widget's own Cloudflare setting (an
  // Invisible widget shows nothing; a Non-interactive one a small box, or nothing with appearance "interaction-only");
  // it goes below the Send button, so appearing never moves the button. This script never hides a working widget;
  // only if Cloudflare ever asks for an interaction (a checkbox: a wrongly set-up widget) is it hidden, and the visitor
  // is then simply not verified. On view it starts only after the page has fully loaded (the ad landing pages have the
  // form in the first screen, and ~330 KB from Cloudflare must never compete with the page itself); typing into a
  // form starts it at once.
  var TS_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var ts = { state: "idle", cfg: null };            // idle | loading | ready | off | failed

  function tsPrepare() {
    if (ts.state !== "idle" || !window.fetch) return;
    ts.state = "loading";
    try {
      window.fetch(ENDPOINT + "?cfg=1", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j || !j.ts || !j.ts.sitekey) { ts.state = "off"; return; }
        ts.cfg = j.ts;
        if (window.turnstile && typeof window.turnstile.render === "function") return tsReady();
        var s = document.createElement("script");
        s.src = TS_SRC;
        s.async = true;
        s.onload = tsReady;
        s.onerror = function () { ts.state = "failed"; };   // blocked or offline: forms work exactly as before
        (document.head || document.body || document.documentElement).appendChild(s);
      }).catch(function () { ts.state = "failed"; });
    } catch (e) { ts.state = "failed"; }
  }

  function tsReady() {
    if (!window.turnstile || typeof window.turnstile.render !== "function") { ts.state = "failed"; return; }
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
      st.tsId = window.turnstile.render(box, {
        sitekey: ts.cfg.sitekey, action: ts.cfg.action || "contact", appearance: ts.cfg.appearance || "interaction-only",
        size: "flexible", "response-field": false, "refresh-expired": "auto",
        callback: function (t) { st.ts = String(t || ""); },
        "expired-callback": function () { st.ts = ""; },
        "error-callback": function () { st.ts = ""; return true; },
        "unsupported-callback": function () { st.ts = ""; },
        "before-interactive-callback": function () { box.style.display = "none"; }
      });
    } catch (e) {}
  }

  // A token is single-use: after every reply the widget makes a fresh one (for a deliberate second inquiry).
  function tsReset(st) {
    if (!st.ts && st.tsId == null) return;
    st.ts = "";
    try { if (st.tsId != null && window.turnstile) window.turnstile.reset(st.tsId); } catch (e) {}
  }

  function tsWatch() {
    if (!window.IntersectionObserver || !window.fetch || !document.querySelectorAll) return;
    try {
      var io = new window.IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) if (entries[i].isIntersecting) { io.disconnect(); tsPrepare(); return; }
      }, { threshold: 0.25 });
      var forms = document.querySelectorAll("form");
      for (var j = 0; j < forms.length; j++) if (isLeadForm(forms[j])) io.observe(forms[j]);
    } catch (e) {}
  }
  if (document.readyState === "complete") tsWatch(); else window.addEventListener("load", tsWatch);

  // Once a message is showing, re-check as the visitor types (a phone number typed after an email message counts too).
  document.addEventListener("input", function (e) {
    var el = e.target, form = el && el.form;
    if (!form || !isLeadForm(form) || !form.querySelector(".has-error")) return;
    if (!check(form, collect(form))) clearFieldErrors(form);
  });
})();
