// Node tests for the page side of lead forms v5 (2026-12-15): /contact-form.js, the one handler for all 63 lead forms
// (contact.html included), run in a vm sandbox with a small fake DOM. Run from the repo root:
//   node --test tests/contact-form-client.test.mjs
// Proves the lead-capture policy (CONVENTIONS.md "Lead capture first") on the page side:
//   - one press sends at once: no robot check, no token wait, no timer; a second press while sending does nothing;
//   - the only rule is a way to reply (email or a 7+ digit phone); messages are inline, never browser alerts;
//   - network trouble: automatic retries with the SAME submission_id; offline: waits for the connection; the fields
//     are never cleared on an error; a non-JSON reply (proxy / Cloudflare page) falls back to a classic form POST;
//   - success is shown only after /api/contact confirms it stored the message (received:true);
//   - conversions only for a countable lead on prolinksystems.com, with the reference as transaction_id, with NO
//     personal data (no enhanced-conversions user_data) and after the form was emptied;
//   - an old cached page (Turnstile widget, honeypot) still works and those fields are not sent;
//   - monitoring beacons carry no personal data;
//   - every lead page loads the current script version and posts to /api/contact without JavaScript.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

const ROOT = new URL("../", import.meta.url);
const SCRIPT = readFileSync(new URL("contact-form.js", ROOT), "utf8");
const VERSION = SCRIPT.match(/var VERSION = "([^"]+)"/)[1];
// The owner's standard success wording (2026-12-18, section 6), spelled out here so a change to it fails a test.
const DONE_HEADING = "Thank you for contacting Pro Link Systems.";
const DONE_SENT = "We have received your inquiry and sent a confirmation to your email address. A member of our team will contact you within one business day.";
const DONE_NOT_SENT = "We have received your inquiry. A member of our team will contact you within one business day.";

// ------------------------------------------------------------------ a small fake DOM
function parseCompound(s) {
  const p = { tag: null, ids: [], classes: [], attrs: [], nots: [] };
  let rest = s.trim(), m;
  if ((m = rest.match(/^[a-zA-Z][a-zA-Z0-9]*/))) { p.tag = m[0].toUpperCase(); rest = rest.slice(m[0].length); }
  while (rest) {
    if ((m = rest.match(/^#([\w-]+)/))) p.ids.push(m[1]);
    else if ((m = rest.match(/^\.([\w-]+)/))) p.classes.push(m[1]);
    else if ((m = rest.match(/^\[([\w-]+)(?:="([^"]*)")?\]/))) p.attrs.push([m[1], m[2]]);
    else if ((m = rest.match(/^:not\(\[([\w-]+)\]\)/))) p.nots.push(m[1]);
    else throw new Error("fake DOM: selector not supported: " + s);
    rest = rest.slice(m[0].length);
  }
  return p;
}
function matches(el, p) {
  if (p.tag && el.tagName !== p.tag) return false;
  if (p.ids.some((id) => el.attrs.id !== id)) return false;
  const cls = String(el.attrs.class || "").split(/\s+/);
  if (p.classes.some((c) => !cls.includes(c))) return false;
  if (p.attrs.some(([k, v]) => !(k in el.attrs) || (v !== undefined && el.attrs[k] !== v))) return false;
  if (p.nots.some((k) => k in el.attrs)) return false;
  return true;
}

class El {
  constructor(doc, tag, attrs = {}, kids = []) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) if (k !== "text" && k !== "value") this.attrs[k] = String(v);
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.hidden = "hidden" in this.attrs;
    this.disabled = false;
    this._text = attrs.text || "";
    this._html = null;
    this.value = attrs.value ?? "";
    this.defaultValue = this.value;
    const self = this;
    this.classList = {
      add(c) { const s = new Set(String(self.attrs.class || "").split(/\s+/).filter(Boolean)); s.add(c); self.attrs.class = [...s].join(" "); },
      remove(c) { self.attrs.class = String(self.attrs.class || "").split(/\s+/).filter((x) => x && x !== c).join(" "); },
      contains(c) { return String(self.attrs.class || "").split(/\s+/).includes(c); },
    };
    kids.forEach((k) => this.appendChild(k));
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return this.attrs.class || ""; }
  set className(v) { this.attrs.class = String(v); }
  get type() { return this.attrs.type || (this.tagName === "BUTTON" ? "submit" : "text"); }
  set type(v) { this.attrs.type = String(v); }
  get name() { return this.attrs.name || ""; }
  set name(v) { this.attrs.name = String(v); }
  get form() { for (let n = this.parentNode; n; n = n.parentNode) if (n.tagName === "FORM") return n; return null; }
  get previousSibling() { const p = this.parentNode; const i = p ? p.children.indexOf(this) : -1; return i > 0 ? p.children[i - 1] : null; }
  get nextSibling() { const p = this.parentNode; const i = p ? p.children.indexOf(this) : -1; return i >= 0 && i + 1 < p.children.length ? p.children[i + 1] : null; }
  get nextElementSibling() { for (let n = this.nextSibling; n; n = n.nextSibling) if (n.nodeType !== 3) return n; return null; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return this._html ?? this.textContent; }
  set innerHTML(v) { this._html = String(v); this._text = ""; this.children = []; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "style") this.style = {}; }
  removeAttribute(k) { delete this.attrs[k]; if (k === "style") this.style = {}; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.parentNode = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, c); return c; }
  *walk() { for (const c of this.children) { if (c.nodeType === 3) continue; yield c; yield* c.walk(); } }
  querySelectorAll(sel) { const ps = sel.split(",").map(parseCompound); return [...this.walk()].filter((e) => ps.some((p) => matches(e, p))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() {}
  reset() { for (const e of this.walk()) if ("defaultValue" in e) e.value = e.defaultValue; }
  submit() { this.ownerDocument.nativeSubmits.push(this); }
}

// A text node (only where a test needs one: the greeting before the name slot).
class Txt {
  constructor(t) { this.nodeType = 3; this.nodeValue = t; this.parentNode = null; }
  get textContent() { return this.nodeValue; }
  get nextSibling() { const p = this.parentNode; const i = p ? p.children.indexOf(this) : -1; return i >= 0 && i + 1 < p.children.length ? p.children[i + 1] : null; }
}

class Doc {
  constructor() { this.listeners = {}; this.activeElement = null; this.nativeSubmits = []; this.referrer = "https://www.google.com/"; this.head = new El(this, "head"); }
  createElement(tag) { return new El(this, tag); }
  querySelector(sel) { return this.root ? this.root.querySelector(sel) : null; }
  querySelectorAll(sel) { return this.root ? this.root.querySelectorAll(sel) : []; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, target) {
    const ev = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {} };
    for (const fn of this.listeners[type] || []) fn(ev);
    return ev;
  }
}

// A city-page lead form (+ options for the other variants and for an old cached page).
function buildPage(doc, o = {}) {
  const E = (tag, attrs, kids) => new El(doc, tag, attrs, kids);
  const group = (name, label, tag = "input", extra = {}) => E("div", { class: "form-group", id: "fg-" + name }, [
    E("label", { for: "lead-" + name, text: label }),
    E(tag, { id: "lead-" + name, name, ...extra }),
    ...(name === "email" && !o.noEmailSpan ? [E("span", { class: "form-error", text: "" })] : []),
  ]);
  const fields = [
    ...(o.sourcePage ? [E("input", { type: "hidden", name: "source_page", value: o.sourcePage })] : []),
    ...(o.botcheck ? [E("input", { type: "checkbox", name: "botcheck", style: "display:none" })] : []),
    group("first_name", "First Name *"), group("last_name", "Last Name *"),
    ...(o.noEmail ? [] : [group("email", "Email", "input", { type: "email" })]),
    group("firm_name", "Company"),
    ...(o.noPhone ? [] : [group("phone", "Phone", "input", { type: "tel" })]),
    group("firm_size", "Employees", "select"), group("challenge", "Main challenge", "textarea"),
    ...(o.turnstile ? [E("div", { class: "cf-turnstile", "data-sitekey": "x", "data-action": "contact" },
      [E("input", { type: "hidden", name: "cf-turnstile-response", value: "" })])] : []),
    E("button", { type: "submit", class: "submit-btn", id: "submitBtn", text: "Send" }),
  ];
  const formAttrs = o.oldPage ? { method: "post", id: "cityForm", novalidate: "" }
    : { action: "/api/contact", method: "post", id: "cityForm", novalidate: "", "data-lead-form": "" };
  const form = E("form", formAttrs, fields);
  const body = E("div", { class: "form-body", id: "formBody" }, [...(o.lfAlert ? [E("div", { class: "lf-alert", role: "alert", hidden: "" })] : []), form]);
  // plainPanel = the success panel of 57 of the 63 pages (no reference slot, no email wording); noPanel = none at all.
  const ok = o.plainPanel ? E("div", { class: "form-success", id: "formSuccess" }, [
    E("div", { class: "success-pill", text: "Request Received" }),
    E("h3", { text: "Thank you for contacting us." }),
    E("p", { text: "A Pro Link Systems engineer will reach out within one business day to schedule your technology consultation." }),
    E("a", { href: "tel:18008906133", class: "success-cta-phone", text: "Call 1-800-890-6133" }),
  ]) : E("div", { class: "form-success", id: "formSuccess" }, [
    E("h3", { text: "Thank you." }),
    // contact / managed-it-services / business-it-support / los-angeles-cloud-services /
    // microsoft-365-security-assessment-us / google-workspace-security-assessment-us:
    // "Thank you, <strong>for reaching out</strong>";
    // emptyName = healthcare / law-firm / manufacturing: "Thank you, <strong></strong>."
    E("p", { class: "success-greeting" }, [new Txt("Thank you, "), E("strong", { id: "successName", text: o.emptyName ? "" : "for reaching out" }),
      E("span", { "data-noconfirm": " and will reply to you personally", text: " and sent a confirmation to your email" })]),
    E("div", { class: "success-ref" }, [E("strong", { id: "successRef", text: "PLS-——" })]),
  ]);
  const card = E("div", { class: "form-card" }, o.noPanel ? [body] : [body, ok]);
  const root = E("main", {}, [card]);
  doc.root = root;
  return { form, body, ok, card, root };
}

const JSONH = { get: (k) => (/content-type/i.test(k) ? "application/json; charset=utf-8" : null) };
const HTMLH = { get: (k) => (/content-type/i.test(k) ? "text/html; charset=utf-8" : null) };
const received = (ref = "PLS-AB12CD", extra = {}) => ({ status: 200, json: { success: true, received: true, countable: true,
  refNumber: ref, confirmation: true, message: "Thank you — your message has been received (Ref " + ref + ")." , ...extra } });

// Loads contact-form.js into a fresh sandbox. replies: what each fetch() returns, in order:
// { status, json } | { status, html } | "network" (rejects) | "hang" (never answers until aborted).
function load(o = {}) {
  const doc = new Doc();
  const page = buildPage(doc, o.page || {});
  const out = { gtag: [], fetches: [], beacons: [], uet: null, timers: [], conversionSnapshot: null };
  const replies = [...(o.replies || [])];
  let timerId = 0;
  const windowListeners = {};
  const sb = {
    document: doc,
    location: { pathname: o.path || "/managed-it-services-glendale", search: o.search ?? "?utm_source=google&gclid=TESTCLICK",
      origin: "https://" + (o.host || "prolinksystems.com"), hostname: o.host || "prolinksystems.com" },
    sessionStorage: { m: {}, getItem(k) { return this.m[k] ?? null; }, setItem(k, v) { this.m[k] = String(v); } },
    navigator: { onLine: o.onLine ?? true, globalPrivacyControl: false,
      sendBeacon: (url, body) => { out.beacons.push({ url, body: JSON.parse(body) }); return true; } },
    plsConsent: { ads: () => o.adsAllowed ?? true, analytics: () => true },
    gtag: (...a) => {
      out.gtag.push(a);
      if (a[0] === "event" && a[1] === "conversion") out.conversionSnapshot = page.form.querySelectorAll("input, textarea").map((e) => e.value).join("");
    },
    URLSearchParams, AbortController, crypto: globalThis.crypto,
    FormData: class {
      constructor(form) {
        this.list = form.querySelectorAll("input, select, textarea")
          .filter((e) => e.name && !["submit", "button"].includes(e.type) && (e.type !== "checkbox" || e.checked))
          .map((e) => [e.name, String(e.value)]);
      }
      entries() { return this.list[Symbol.iterator](); }
    },
    HTMLFormElement: Object.assign(function () {}, { prototype: { submit() { this.submit(); } } }),
    alert: () => { throw new Error("no browser alerts allowed"); },
    setTimeout: (fn, ms) => { out.timers.push({ id: ++timerId, fn, ms }); return timerId; },
    clearTimeout: (id) => { out.timers = out.timers.filter((t) => t.id !== id); },
    addEventListener: (t, fn) => { (windowListeners[t] ||= []).push(fn); },
    removeEventListener: (t, fn) => { windowListeners[t] = (windowListeners[t] || []).filter((f) => f !== fn); },
  };
  if (o.clock) sb.Date = { now: () => o.clock.t };  // a controllable clock (the pass refresh)
  if (o.io) {                                      // a fake IntersectionObserver (none in the sandbox otherwise)
    sb.IntersectionObserver = class {
      constructor(cb, opts) { out.io = { cb, opts, observed: [], disconnected: false }; }
      observe(el) { out.io.observed.push(el); }
      disconnect() { out.io.disconnected = true; }
    };
  }
  if (!o.noFetch) {
    sb.fetch = (url, init) => {
      out.fetches.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
      if (url.includes("?beacon")) return Promise.resolve({ status: 204 });
      if (url.includes("?cfg")) {                   // the Turnstile settings (o.cfg; default: switched off)
        if (o.cfg === "network") return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.resolve({ status: 200, headers: JSONH, json: async () => o.cfg ?? { ts: null } });
      }
      const r = replies.length ? replies.shift() : received();
      if (r === "network") return Promise.reject(new TypeError("Failed to fetch"));
      if (r === "hang") return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("AbortError"))));
      return Promise.resolve({ status: r.status, headers: r.html ? HTMLH : JSONH, json: async () => r.json });
    };
  }
  sb.window = sb;
  if (o.readyState) doc.readyState = o.readyState;   // e.g. "complete": the script ran after the page had loaded
  vm.createContext(sb);
  vm.runInContext(SCRIPT, sb);
  const posts = () => out.fetches.filter((f) => f.url === "/api/contact");
  const fill = (vals) => { for (const [k, v] of Object.entries(vals)) page.form.querySelector(`[name="${k}"]`).value = v; };
  const submit = () => doc.fire("submit", page.form);
  const runTimer = (ms) => {
    const t = out.timers.find((x) => x.ms === ms);
    assert.ok(t, "expected a " + ms + " ms timer; have " + out.timers.map((x) => x.ms).join(","));
    out.timers = out.timers.filter((x) => x !== t);
    t.fn();
  };
  const fireWindow = (t) => (windowListeners[t] || []).forEach((fn) => fn({ type: t }));
  return { sb, doc, page, out, posts, fill, submit, runTimer, fireWindow };
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const VALID = { first_name: "Dana", last_name: "Rivera", email: "dana@riveradental.com", phone: "818-555-0100", firm_name: "Rivera Dental", challenge: "Our email keeps going down." };
const gtagEvents = (out, name) => out.gtag.filter((a) => a[0] === "event" && a[1] === name);

// ------------------------------------------------------------------ tests
test("one press sends immediately: no robot check, no token wait, no timer; then success + conversions without personal data", async () => {
  const t = load();
  t.fill(VALID);
  const ev = t.submit();
  assert.equal(ev.defaultPrevented, true);
  assert.equal(t.posts().length, 1, "sent synchronously on the first press");
  assert.equal(t.out.timers.filter((x) => x.ms !== 20000).length, 0, "no waiting timer (only the 20 s request time limit)");
  const body = t.posts()[0].body;
  assert.equal(body.email, "dana@riveradental.com");
  assert.equal(body.first_name, "Dana");
  assert.match(body.submission_id, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(body.form_version, VERSION);
  assert.equal(body.source_page, "managed-it-services-glendale");
  assert.equal(body.page_url, "https://prolinksystems.com/managed-it-services-glendale");
  assert.equal(body.utm_source, "google");
  assert.equal(body.gclid, "TESTCLICK", "click ids travel while advertising measurement is allowed");
  assert.ok(!("cf-turnstile-response" in body) && !("botcheck" in body));
  assert.equal(t.page.form.querySelector("button").disabled, true, "button disabled while sending");
  await settle();
  assert.ok(t.page.ok.classList.contains("show"), "success panel shown");
  assert.ok(t.page.body.classList.contains("hide"));
  assert.equal(t.page.ok.querySelector("h3").textContent, DONE_HEADING, "the standard heading");
  assert.equal(t.page.ok.querySelector(".pls-success-msg").textContent, DONE_SENT, "the standard wording (a confirmation was sent)");
  assert.equal(t.page.ok.querySelector("#successRef").textContent, "PLS-AB12CD");
  assert.equal(t.doc.activeElement, t.page.ok.querySelector("h3"), "focus moves to the confirmation");
  const conv = gtagEvents(t.out, "conversion");
  assert.equal(conv.length, 1);
  assert.equal(conv[0][2].send_to, "AW-1068497497/yYS5CNKQkbccENn0v_0D");
  assert.equal(conv[0][2].transaction_id, "PLS-AB12CD", "one conversion per inquiry");
  assert.equal(t.out.gtag.filter((a) => a[0] === "set" && a[1] === "user_data").length, 0, "no enhanced-conversions user_data");
  assert.ok(!JSON.stringify(t.out.gtag).includes("riveradental"), "nothing personal sent to Google tags");
  assert.equal(t.out.conversionSnapshot, "", "the form was emptied before the conversion tag ran");
  assert.equal(JSON.stringify(t.sb.uetq), '["event","submit_lead_form",{}]');
  assert.equal(gtagEvents(t.out, "generate_lead").length, 1);
  assert.equal(t.page.form.querySelector("button").disabled, false);
});

test("received but not countable (suspected spam / test): thank-you shown, no conversion of any kind", async () => {
  const t = load({ replies: [received("PLS-SPAM01", { success: false, countable: false, confirmation: false })] });
  t.fill(VALID);
  t.submit();
  await settle();
  assert.ok(t.page.ok.classList.contains("show"));
  assert.equal(gtagEvents(t.out, "conversion").length, 0);
  assert.equal(gtagEvents(t.out, "generate_lead").length, 0);
  assert.equal(t.sb.uetq, undefined);
  assert.equal(gtagEvents(t.out, "form_received_not_counted").length, 1);
  // confirmation:false: the panel never promises a confirmation email
  assert.equal(t.page.ok.querySelector(".pls-success-msg").textContent, DONE_NOT_SENT);
  assert.ok(!/confirmation|inbox/i.test(t.page.ok.textContent));
});

test("panels without a reference slot (57 of the 63 pages): the standard wording, then the reference, then the phone button", async () => {
  const t = load({ page: { plainPanel: true }, replies: [received("PLS-REF123", { confirmation: false })] });
  t.fill(VALID);
  t.submit();
  await settle();
  const ok = t.page.ok;
  assert.ok(ok.classList.contains("show"));
  assert.equal(ok.querySelector(".success-pill").textContent, "Request Received", "the page's own design stays");
  assert.equal(ok.querySelector("h3").textContent, DONE_HEADING);
  const msg = ok.querySelector(".pls-success-msg");
  assert.equal(msg.textContent, DONE_NOT_SENT);
  assert.equal(ok.children.indexOf(msg), ok.children.indexOf(ok.querySelector("h3")) + 1, "the page's own paragraph is replaced in place");
  assert.equal(ok.querySelectorAll("p").length, 2, "no leftover page paragraph (no second, different promise)");
  const ref = ok.querySelector(".pls-success-ref");
  assert.ok(ref, "a reference line is added");
  assert.equal(ref.textContent, "Your reference: PLS-REF123");
  assert.equal(ref.querySelector("strong").textContent, "PLS-REF123");
  assert.match(ref.getAttribute("style"), /font-size/, "shown prominently");
  assert.match(ref.querySelector("strong").getAttribute("style"), /font-size/);
  const cta = ok.querySelector(".success-cta-phone");
  assert.equal(ok.children.indexOf(ref), ok.children.indexOf(msg) + 1, "right under the message");
  assert.equal(ok.children.indexOf(ref), ok.children.indexOf(cta) - 1, "and just before the phone button, which stays");
  assert.equal(ok.querySelector(".pls-success-confirm"), null, "no extra email line");
  assert.ok(!/confirmation|inbox/i.test(ok.textContent), "the panel never mentions an email that was not sent");
});

test("the wording follows each reply: 'sent a confirmation' only when one was; nothing is ever duplicated", async () => {
  const t = load({ page: { plainPanel: true }, replies: [received("PLS-ONE111", { confirmation: true }), received("PLS-TWO222", { confirmation: false }),
    received("PLS-THR333", { confirmation: undefined })] });
  t.fill(VALID);
  t.submit();
  await settle();
  const ok = t.page.ok;
  assert.equal(ok.querySelector(".pls-success-msg").textContent, DONE_SENT);
  t.fill(VALID);
  t.submit();                                           // a deliberate second inquiry on the same page
  await settle();
  assert.equal(ok.querySelectorAll(".pls-success-msg").length, 1);
  assert.equal(ok.querySelector(".pls-success-msg").textContent, DONE_NOT_SENT, "the second inquiry got no confirmation");
  assert.equal(ok.querySelectorAll(".pls-success-ref").length, 1);
  assert.equal(ok.querySelector(".pls-success-ref").textContent, "Your reference: PLS-TWO222");
  t.fill(VALID);
  t.submit();                                           // an older server that does not say: never claim an email
  await settle();
  assert.equal(ok.querySelector(".pls-success-msg").textContent, DONE_NOT_SENT);
  assert.equal(ok.querySelectorAll("p").length, 2);
  assert.equal(ok.querySelector(".pls-success-confirm"), null);
});

test("every panel variant shows the same standard wording, with or without a first name (no greeting left behind)", async () => {
  for (const page of [{}, { emptyName: true }, { plainPanel: true }]) {
    for (const vals of [VALID, { ...VALID, first_name: "", last_name: "" }]) {
      for (const confirmation of [true, false]) {
        const t = load({ page, replies: [received("PLS-GREET1", { confirmation })] });
        t.fill(vals);
        t.submit();
        await settle();
        const ok = t.page.ok;
        assert.ok(ok.classList.contains("show"));
        assert.equal(ok.querySelector("h3").textContent, DONE_HEADING);
        assert.equal(ok.querySelector(".pls-success-msg").textContent, confirmation ? DONE_SENT : DONE_NOT_SENT);
        assert.ok(!/Thank you,|for reaching out|Dana/.test(ok.textContent), "the old greeting is gone");
      }
    }
  }
});

test("panels with their own reference slot keep it (no second reference line)", async () => {
  for (const confirmation of [true, false]) {
    const t = load({ replies: [received("PLS-REF456", { confirmation })] });
    t.fill(VALID);
    t.submit();
    await settle();
    assert.equal(t.page.ok.querySelector("#successRef").textContent, "PLS-REF456");
    assert.equal(t.page.ok.querySelector(".pls-success-ref"), null);
    assert.equal(t.page.ok.querySelector(".pls-success-confirm"), null);
  }
});

test("no success panel at all: the inline thank-you has the standard wording, the reference and the phone number", async () => {
  for (const confirmation of [false, true]) {
    const t = load({ page: { noPanel: true }, replies: [received("PLS-NOPNL1", { confirmation })] });
    t.fill(VALID);
    t.submit();
    await settle();
    const done = t.page.card.querySelector(".pls-form-done");
    assert.equal(done.textContent, DONE_HEADING + " " + (confirmation ? DONE_SENT : DONE_NOT_SENT) +
      " Your reference: PLS-NOPNL1. If it's urgent, call 1-800-890-6133.");
    assert.equal(t.page.form.hidden, true);
  }
});

test("a preview/staging host never fires conversions and sends nothing to the live GA4 property", async () => {
  const t = load({ host: "lead-forms-v5.plsmain.pages.dev" });
  t.fill(VALID);
  t.submit();
  await settle();
  assert.ok(t.page.ok.classList.contains("show"));
  assert.equal(t.out.gtag.length, 0, "no gtag calls at all from the form script on a preview");
  assert.equal(t.sb.uetq, undefined);
  assert.ok(t.out.beacons.length >= 0);
});

test("the only rule is a way to reply: nothing typed -> inline message on the email field, focus, nothing sent, no alert", () => {
  const t = load();
  t.fill({ first_name: "Dana" });
  t.submit();
  assert.equal(t.posts().length, 0);
  const g = t.page.form.querySelector("#fg-email");
  assert.ok(g.classList.contains("has-error"));
  const span = g.querySelector(".form-error");
  assert.equal(span.textContent, "Please enter your email address or phone number so we can reply.");
  assert.equal(span.style.display, "block");
  const email = t.page.form.querySelector('[name="email"]');
  assert.equal(email.getAttribute("aria-invalid"), "true");
  assert.match(email.getAttribute("aria-describedby"), new RegExp(span.id));
  assert.equal(t.doc.activeElement, email);
  assert.deepEqual(t.out.beacons.map((b) => b.body), [{ e: "validation_error", p: "managed-it-services-glendale", r: "no-contact" }]);
  // typing a phone number clears the message as they type
  t.page.form.querySelector('[name="phone"]').value = "(818) 555-0100";
  t.doc.fire("input", t.page.form.querySelector('[name="phone"]'));
  assert.ok(!g.classList.contains("has-error"));
  assert.equal(span.style.display, "none");
});

test("phone only, a typo'd email WITH a phone, any phone format and personal email providers are all sent", () => {
  for (const vals of [
    { phone: "818.555.0100" }, { phone: "+44 20 7946 0958" }, { phone: "(818) 555-0100 ext. 204" },
    { email: "dana@riveradental", phone: "818 555 0100" }, { email: "dana.r@gmail.com" }, { email: " Dana@Yahoo.com " },
    { email: "mailto:dana@icloud.com" }, { email: "dana@privaterelay.appleid.com" },
  ]) {
    const t = load();
    t.fill(vals);
    t.submit();
    assert.equal(t.posts().length, 1, JSON.stringify(vals));
  }
  const t = load();
  t.fill({ email: " mailto:Dana@Yahoo.com. " });
  t.submit();
  assert.equal(t.posts()[0].body.email, "Dana@Yahoo.com", "spaces, mailto: and trailing punctuation are tidied");
});

test("a typo'd email without a phone gets a specific inline message", () => {
  const t = load();
  t.fill({ email: "dana@riveradental" });
  t.submit();
  assert.equal(t.posts().length, 0);
  assert.equal(t.page.form.querySelector("#fg-email").querySelector(".form-error").textContent,
    "Please check your email address (for example, jane@company.com), or add a phone number.");
});

test("a second press while sending does nothing (no duplicate)", async () => {
  const t = load({ replies: ["hang"] });
  t.fill(VALID);
  t.submit(); t.submit(); t.submit();
  assert.equal(t.posts().length, 1);
});

test("network failure: retried automatically with the SAME submission_id; the visitor sees one success", async () => {
  const t = load({ replies: ["network", "network", received("PLS-RETRY1")] });
  t.fill(VALID);
  t.submit();
  await settle();
  assert.equal(t.posts().length, 1);
  assert.match(t.page.card.querySelector(".pls-form-alert").textContent, /trying again/);
  t.runTimer(1500);
  await settle();
  t.runTimer(4000);
  await settle();
  assert.equal(t.posts().length, 3);
  const ids = new Set(t.posts().map((p) => p.body.submission_id));
  assert.equal(ids.size, 1, "the same id every time, so the server records it once");
  assert.ok(t.page.ok.classList.contains("show"));
  assert.equal(t.page.card.querySelector(".pls-form-alert").hidden, true);
  assert.deepEqual(t.out.beacons.map((b) => b.body.e), ["network_error", "network_error", "retry_success"]);
});

test("a request that hangs is abandoned after 20 s and retried with the same id", async () => {
  const t = load({ replies: ["hang", received("PLS-HANG01")] });
  t.fill(VALID);
  t.submit();
  t.runTimer(20000);
  await settle();
  t.runTimer(1500);
  await settle();
  assert.equal(t.posts().length, 2);
  assert.equal(t.posts()[0].body.submission_id, t.posts()[1].body.submission_id);
  assert.ok(t.page.ok.classList.contains("show"));
});

test("still failing after 3 retries: a clear inline message, every field kept, Send works again with the same id", async () => {
  const t = load({ replies: ["network", "network", "network", "network", received("PLS-LATE01")] });
  t.fill(VALID);
  t.submit();
  for (const ms of [1500, 4000, 9000]) { await settle(); t.runTimer(ms); }
  await settle();
  assert.equal(t.posts().length, 4);
  const box = t.page.card.querySelector(".pls-form-alert");
  assert.match(box.textContent, /couldn't reach our server.*1-800-890-6133.*info@prolinksystems\.com/);
  assert.equal(box.hidden, false);
  assert.equal(t.page.form.querySelector('[name="email"]').value, "dana@riveradental.com", "nothing cleared");
  assert.equal(t.page.form.querySelector('[name="challenge"]').value, "Our email keeps going down.");
  assert.equal(t.page.form.querySelector("button").disabled, false);
  t.submit();
  await settle();
  assert.equal(t.posts().length, 5);
  assert.equal(new Set(t.posts().map((p) => p.body.submission_id)).size, 1);
  assert.ok(t.page.ok.classList.contains("show"));
});

test("offline: the message waits on the page and is sent when the connection returns", async () => {
  const t = load({ onLine: false, replies: ["network", received("PLS-ONLN01")] });
  t.fill(VALID);
  t.submit();
  await settle();
  assert.match(t.page.card.querySelector(".pls-form-alert").textContent, /offline/);
  assert.equal(t.posts().length, 1);
  t.sb.navigator.onLine = true;
  t.fireWindow("online");
  await settle();
  assert.equal(t.posts().length, 2);
  assert.ok(t.page.ok.classList.contains("show"));
  assert.ok(t.out.beacons.some((b) => b.body.e === "offline_wait"));
});

test("a reply that isn't our JSON (a Cloudflare or proxy page) falls back to a classic form POST with attribution", async () => {
  const t = load({ replies: [{ status: 403, html: "<html>Just a moment...</html>" }] });
  t.fill(VALID);
  t.submit();
  await settle();
  assert.equal(t.doc.nativeSubmits.length, 1, "sent the classic way");
  const f = t.page.form;
  assert.equal(f.getAttribute("action"), "/api/contact");
  assert.equal(f.getAttribute("method"), "post");
  const hidden = Object.fromEntries(f.querySelectorAll("input").filter((e) => e.type === "hidden").map((e) => [e.name, e.value]));
  assert.equal(hidden.submission_id, t.posts()[0].body.submission_id, "same id: if the first try did land, no duplicate");
  assert.equal(hidden.utm_source, "google");
  assert.equal(hidden.form_version, VERSION);
  assert.ok(!("email" in hidden), "visible fields are not duplicated");
  assert.ok(t.out.beacons.some((b) => b.body.e === "fallback_native"));
});

test("the server's field message (400) is shown inline; a server error message (503) inline too; data kept", async () => {
  let t = load({ replies: [{ status: 400, json: { success: false, errors: { email: "Please check your email address (for example, jane@company.com), or add a phone number." } } }] });
  t.fill({ email: "dana@x.co", first_name: "Dana" });
  t.submit();
  await settle();
  assert.match(t.page.form.querySelector("#fg-email").querySelector(".form-error").textContent, /check your email/);
  assert.ok(!t.page.ok.classList.contains("show"));
  t = load({ replies: [{ status: 503, json: { success: false, message: "Our server is busy. Your details are still on the page." } }] });
  t.fill(VALID);
  t.submit();
  await settle();
  assert.equal(t.page.card.querySelector(".pls-form-alert").textContent, "Our server is busy. Your details are still on the page.");
  assert.equal(t.page.form.querySelector('[name="email"]').value, "dana@riveradental.com");
  assert.equal(gtagEvents(t.out, "conversion").length, 0);
});

test("the Ads pages' existing .lf-alert box is used for messages", async () => {
  const t = load({ page: { lfAlert: true }, replies: [{ status: 503, json: { success: false, message: "Busy." } }] });
  t.fill(VALID);
  t.submit();
  await settle();
  const box = t.page.card.querySelector(".lf-alert");
  assert.equal(box.textContent, "Busy.");
  assert.equal(box.hidden, false);
  assert.equal(t.page.card.querySelector(".pls-form-alert"), null);
});

test("an old cached page (Turnstile widget + honeypot, no action) is still handled and those fields are not sent", async () => {
  const t = load({ page: { oldPage: true, turnstile: true, botcheck: true } });
  t.fill(VALID);
  const ev = t.submit();
  assert.equal(ev.defaultPrevented, true);
  assert.equal(t.posts().length, 1, "no token wait");
  const body = t.posts()[0].body;
  assert.ok(!("cf-turnstile-response" in body) && !("botcheck" in body));
  await settle();
  assert.ok(t.page.ok.classList.contains("show"));
});

test("advertising measurement off (GPC / consent declined): click ids never stored or sent; the form still sends", async () => {
  const t = load({ adsAllowed: false, search: "?utm_source=google&gclid=TESTCLICK&gbraid=X" });
  t.fill(VALID);
  t.submit();
  const body = t.posts()[0].body;
  assert.ok(!("gclid" in body) && !("gbraid" in body));
  assert.equal(body.ad_measurement, "off");
  assert.equal(body.utm_source, "google");
  assert.ok(!JSON.parse(t.sb.sessionStorage.getItem("pls_first_touch")).landing_page.includes("gclid"));
});

test("works without analytics or consent scripts (blocked by an ad blocker)", async () => {
  const t = load();
  delete t.sb.gtag; delete t.sb.plsConsent;
  t.fill(VALID);
  t.submit();
  await settle();
  assert.equal(t.posts().length, 1);
  assert.ok(t.page.ok.classList.contains("show"));
});

test("a browser without fetch: the classic POST goes through untouched", () => {
  const t = load({ noFetch: true });
  t.fill(VALID);
  const ev = t.submit();
  assert.equal(ev.defaultPrevented, false);
});

test("monitoring: one form_start per form, and beacons carry only event, page and reason", () => {
  const t = load({ page: { sourcePage: "contact" } });
  const email = t.page.form.querySelector('[name="email"]');
  t.doc.fire("focusin", email);
  t.doc.fire("input", email);
  t.doc.fire("focusin", t.page.form.querySelector('[name="phone"]'));
  assert.deepEqual(t.out.beacons, [{ url: "/api/contact?beacon=1", body: { e: "form_start", p: "contact", r: "" } }]);
});

test("pls_test=1 marks a submission as an internal test", () => {
  const t = load({ search: "?pls_test=1" });
  t.fill(VALID);
  t.submit();
  assert.equal(t.posts()[0].body.test, "1");
});

test("after a success, a deliberate second inquiry gets a new submission_id", async () => {
  const t = load({ replies: [received("PLS-ONE111"), received("PLS-TWO222")] });
  t.fill(VALID);
  t.submit();
  await settle();
  t.fill(VALID);
  t.submit();
  await settle();
  assert.notEqual(t.posts()[0].body.submission_id, t.posts()[1].body.submission_id);
});

// ------------------------------------------------------------------ Cloudflare Turnstile, fail-open (v5.3 staging)
const TS_ON = { ts: { sitekey: "0xTEST-SITEKEY", action: "contact", appearance: "interaction-only" } };
const focusEmail = (t) => t.doc.fire("focusin", t.page.form.querySelector('[name="email"]'));

test("Turnstile switched off on the server (the default): nothing is loaded from Cloudflare and the form works as before", async () => {
  const t = load();
  focusEmail(t);
  focusEmail(t);
  await settle();
  assert.equal(t.out.fetches.filter((f) => f.url === "/api/contact?cfg=1").length, 1, "asked once");
  assert.equal(t.doc.head.children.length, 0, "no script added");
  t.fill(VALID);
  t.submit();
  assert.equal(t.posts().length, 1);
  assert.ok(!("cf-turnstile-response" in t.posts()[0].body));
});

test("Turnstile on: loaded on first use, rendered below the Send button (never hidden by us); Send never waits for it; a ready token rides along; reset after each reply", async () => {
  const t = load({ cfg: TS_ON, replies: [received("PLS-TS0001"), received("PLS-TS0002")] });
  const renders = [], resets = [];
  focusEmail(t);
  await settle();
  const script = t.doc.head.children[0];
  assert.equal(script.src, "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
  assert.equal(script.async, true);
  // The script hasn't loaded yet: Send goes at once, without a token (the server accepts it the same way).
  t.fill(VALID);
  t.submit();
  assert.equal(t.posts().length, 1, "sent on the first press");
  assert.equal(t.out.timers.filter((x) => x.ms !== 20000).length, 0, "no waiting timer");
  assert.ok(!("cf-turnstile-response" in t.posts()[0].body));
  await settle();
  t.sb.turnstile = { render: (el, opts) => { renders.push({ el, opts }); return "w1"; }, reset: (id) => resets.push(id) };
  script.onload();
  assert.equal(renders.length, 1, "one widget per lead form");
  const { el, opts } = renders[0];
  assert.equal(el.className, "pls-ts", "not .cf-turnstile (that marks an old cached page)");
  assert.equal(el.getAttribute("aria-hidden"), null, "a visible widget stays available to screen readers");
  assert.doesNotMatch(el.getAttribute("style"), /width:\s*1px|height:\s*1px|display:\s*none|visibility|opacity|position/,
    "visibility is Cloudflare's widget setting, never concealed by this script");
  assert.equal(el.parentNode, t.page.form);
  assert.equal(t.page.form.children[t.page.form.children.length - 1], el, "after the Send button: it can never move the button");
  assert.equal(opts.sitekey, "0xTEST-SITEKEY");
  assert.equal(opts.action, "contact");
  assert.equal(opts.appearance, "interaction-only");
  assert.equal(opts.size, "flexible");
  assert.equal(typeof opts["unsupported-callback"], "function");
  assert.equal(opts["response-field"], false, "no hidden field: the token is added by this script only");
  assert.equal(opts["refresh-expired"], "auto");
  opts.callback("TOKEN-123");
  t.fill(VALID);
  t.submit();
  assert.equal(t.posts()[1].body["cf-turnstile-response"], "TOKEN-123");
  await settle();
  assert.deepEqual(resets, ["w1"], "tokens are single-use: a fresh one after the reply");
  // If Cloudflare ever wants an interaction (a checkbox), the widget is hidden instead: never a visible challenge.
  opts["before-interactive-callback"]();
  assert.equal(el.style.display, "none");
  // An expired or failed token is simply dropped.
  opts.callback("TOKEN-456");
  opts["expired-callback"]();
  assert.equal(opts["error-callback"](), true, "errors are handled quietly");
  t.fill(VALID);
  t.submit();
  assert.ok(!("cf-turnstile-response" in t.posts()[2].body));
});

test("Turnstile script blocked (ad blocker, privacy tools, offline) or its settings unreachable: the form works exactly as before", async () => {
  for (const variant of ["script-error", "cfg-network"]) {
    const t = load({ cfg: variant === "cfg-network" ? "network" : TS_ON });
    focusEmail(t);
    await settle();
    if (variant === "script-error") t.doc.head.children[0].onerror();
    t.fill(VALID);
    t.submit();
    assert.equal(t.posts().length, 1, variant);
    assert.ok(!("cf-turnstile-response" in t.posts()[0].body));
    await settle();
    assert.ok(t.page.ok.classList.contains("show"), variant);
  }
});

test("Turnstile: nothing is asked or loaded until a visitor starts using a form (no request on page view, load or scroll)", async () => {
  for (const readyState of [undefined, "complete"]) {
    const t = load({ cfg: TS_ON, io: true, readyState });
    t.fireWindow("load");
    await settle();
    assert.equal(t.out.io, undefined, "no form is watched for coming into view");
    assert.equal(t.out.fetches.length, 0, "a page view without a form interaction makes no extra request");
    assert.equal(t.doc.head.children.length, 0);
    // the first focus on a form field asks the server (one same-origin request), and only then loads Cloudflare
    t.doc.fire("focusin", t.page.form.querySelector('[name="email"]'));
    await settle();
    assert.deepEqual(t.out.fetches.map((f) => f.url), ["/api/contact?cfg=1"]);
    assert.equal(t.doc.head.children.length, 1);
  }
  // switched off on the server (the default): one tiny same-origin answer, nothing from Cloudflare
  const off = load({ io: true });
  off.doc.fire("focusin", off.page.form.querySelector('[name="email"]'));
  await settle();
  assert.deepEqual(off.out.fetches.map((f) => f.url), ["/api/contact?cfg=1"]);
  assert.equal(off.doc.head.children.length, 0, "no Cloudflare script while Turnstile is off");
});

test("v5.6 telemetry: each submission says what the widget was doing (ts_state, ts_err) without ever waiting for it; nothing extra while Turnstile is off", async () => {
  // switched off on the server: nothing extra is sent
  let t = load();
  focusEmail(t);
  await settle();
  t.fill(VALID);
  t.submit();
  assert.ok(!("ts_state" in t.posts()[0].body) && !("ts_err" in t.posts()[0].body));
  // on: every stage, each sent on the first press
  const replies = Array.from({ length: 8 }, (_, i) => received("PLS-TM000" + i));
  t = load({ cfg: TS_ON, replies });
  const seen = [];
  const send = async () => { t.fill(VALID); t.submit(); const b = t.posts()[t.posts().length - 1].body; seen.push([b.ts_state, b.ts_err]); await settle(); };
  focusEmail(t);
  await send();                                                     // the settings request still on its way
  const script = t.doc.head.children[0];
  await send();                                                     // Cloudflare's script still loading
  let opts = null;
  t.sb.turnstile = { render: (el, o) => { opts = o; return "w1"; }, reset: () => {} };
  script.onload();
  await send();                                                     // rendered, no token yet (a fast autofill)
  opts["error-callback"]("110200");
  await send();                                                     // the widget reported an error code
  opts.callback("TOKEN-1");
  await send();                                                     // a token
  opts["before-interactive-callback"]();
  await send();                                                     // Cloudflare wanted an interaction (hidden)
  opts["unsupported-callback"]();
  await send();
  assert.deepEqual(seen, [["cfg-pending", undefined], ["loading", undefined], ["waiting", undefined], ["error", "110200"],
    ["token", undefined], ["interactive", undefined], ["unsupported", undefined]]);
  assert.equal(t.posts().length, 7, "every one sent on the first press");
  assert.equal(t.out.timers.filter((x) => x.ms !== 20000).length, 0, "no waiting timer");
  // the script blocked, or the settings request failing
  for (const [variant, want] of [["script-error", "load-failed"], ["cfg-network", "cfg-failed"]]) {
    const u = load({ cfg: variant === "cfg-network" ? "network" : TS_ON });
    focusEmail(u);
    await settle();
    if (variant === "script-error") u.doc.head.children[0].onerror();
    u.fill(VALID);
    u.submit();
    assert.equal(u.posts()[0].body.ts_state, want, variant);
  }
});

// ------------------------------------------------------------------ confirmation eligibility pass (v5.4)
const cfgCount = (t) => t.out.fetches.filter((f) => f.url === "/api/contact?cfg=1").length;

test("the server's pass rides along as form_pass, only if one is ready: never waited for, and a submission without one is sent the same way", async () => {
  // ready: sent back with the form (and with nothing else changed)
  const t = load({ cfg: { ts: null, pass: "p1.TESTPASS" } });
  focusEmail(t);
  await settle();
  t.fill(VALID);
  t.submit();
  assert.equal(t.posts().length, 1);
  assert.equal(t.posts()[0].body.form_pass, "p1.TESTPASS");
  assert.equal(t.out.timers.filter((x) => x.ms !== 20000).length, 0, "no waiting timer");
  await settle();
  assert.ok(t.page.ok.classList.contains("show"));
  // not ready yet (the request is still on its way), blocked, a server without passes, or no fetch at all
  for (const o of [{ cfg: { ts: null, pass: "p1.LATE" }, early: true }, { cfg: "network" }, { cfg: { ts: null, pass: null } }, { cfg: { ts: null } }]) {
    const u = load(o);
    focusEmail(u);
    if (!o.early) await settle();
    u.fill(VALID);
    u.submit();
    assert.equal(u.posts().length, 1, "sent on the first press");
    assert.ok(!("form_pass" in u.posts()[0].body), "no pass, no field");
    await settle();
    assert.ok(u.page.ok.classList.contains("show"));
  }
  // no interaction event before Send (e.g. autofill and Enter): sent at once, without a pass
  const v = load({ cfg: { ts: null, pass: "p1.NEVER" } });
  v.fill(VALID);
  v.submit();
  assert.equal(v.posts().length, 1);
  assert.ok(!("form_pass" in v.posts()[0].body));
});

test("a pass is asked for again only when needed: after an inquiry was sent, 3 hours on, or a minute after a failed request", async () => {
  const clock = { t: 1_000_000 };
  const t = load({ clock, cfg: { ts: null, pass: "p1.FIRST" }, replies: [received("PLS-PASS01")] });
  focusEmail(t);
  await settle();
  focusEmail(t);
  t.doc.fire("input", t.page.form.querySelector('[name="email"]'));
  await settle();
  assert.equal(cfgCount(t), 1, "typing does not ask again");
  t.fill(VALID);
  t.submit();
  await settle();
  assert.equal(t.posts()[0].body.form_pass, "p1.FIRST");
  // used: a deliberate second inquiry asks for a fresh one (and sends none until it is there)
  t.fill(VALID);
  t.submit();
  assert.ok(!("form_pass" in t.posts()[1].body), "a used pass is never sent twice");
  await settle();
  focusEmail(t);
  await settle();
  assert.equal(cfgCount(t), 2);
  focusEmail(t);
  await settle();
  assert.equal(cfgCount(t), 2);
  clock.t += 3 * 3600 * 1000 - 1000;
  focusEmail(t);
  await settle();
  assert.equal(cfgCount(t), 2, "still fresh");
  clock.t += 2000;
  focusEmail(t);
  await settle();
  assert.equal(cfgCount(t), 3, "after 3 hours a fresh pass (they count for 6)");
  // a failed request: at most one retry a minute
  const clock2 = { t: 5_000_000 };
  const u = load({ clock: clock2, cfg: "network" });
  focusEmail(u);
  await settle();
  focusEmail(u);
  await settle();
  assert.equal(cfgCount(u), 1);
  clock2.t += 61000;
  focusEmail(u);
  await settle();
  assert.equal(cfgCount(u), 2);
});

// ------------------------------------------------------------------ the pages themselves
test("every lead page posts to /api/contact without JavaScript, loads this script version and has no challenge", () => {
  const pages = readdirSync(ROOT).filter((f) => f.endsWith(".html"));
  let forms = 0;
  for (const f of pages) {
    const html = readFileSync(new URL(f, ROOT), "utf8");
    if (!/data-lead-form/.test(html)) continue;
    forms++;
    assert.match(html, /<form action="\/api\/contact" method="post" [^>]*data-lead-form/, f);
    assert.ok(html.includes(`/contact-form.js?v=${VERSION}`), f + " loads /contact-form.js?v=" + VERSION);
    assert.ok(!/cf-turnstile|challenges\.cloudflare\.com|name="botcheck"|lead-form-ux/.test(html), f + " has no challenge/honeypot");
  }
  assert.equal(forms, 63); // 55 until 2026-12-17, + the IT Support Ads landing page (business-it-support.html),
  // + the Cloud Services Ads landing page (los-angeles-cloud-services.html, 2026-12-20),
  // + the Microsoft 365 Security Assessment Ads landing page (microsoft-365-security-assessment-us.html, 2026-12-21),
  // + the Google Workspace Security Assessment Ads landing page (google-workspace-security-assessment-us.html, 2026-12-25)
  // + the standard form on four service pages (virtual-cio, cybersecurity-services, microsoft-365-support-los-angeles,
  // network-support-los-angeles)
  const contact = readFileSync(new URL("contact.html", ROOT), "utf8");
  assert.ok(!contact.includes("getElementById('contact-form')"), "contact.html's old inline handler is gone");
  assert.equal((contact.match(/data-noconfirm=/g) || []).length, 2);
});
