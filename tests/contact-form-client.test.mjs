// Node tests for the page side of the 2026-12-08 fail-open change: the shared /contact-form.js (55 form pages)
// and contact.html's inline handler, each run in a vm sandbox with a tiny fake DOM.
// Run from the repo root: node --test tests/contact-form-client.test.mjs
// Proves:
//   - a verified reply (200 {success:true}) still fires the Google Ads conversion, UET submit_lead_form and GA4
//     generate_lead, exactly as before;
//   - an [UNVERIFIED] reply (202 {success:false, received:true, unverified:true}) shows the thank-you panel and
//     fires NONE of them (GA4 "form_unverified" only); contact.html then doesn't promise a confirmation email;
//   - an error reply fires nothing and shows the message;
//   - with no Turnstile token the visitor is asked once and the next Send goes without a token; a page whose
//     Turnstile script never loaded sends right away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ROOT = new URL("../", import.meta.url);
const SHARED = readFileSync(new URL("contact-form.js", ROOT), "utf8");
const CONTACT_HTML = readFileSync(new URL("contact.html", ROOT), "utf8");
const INLINE = [...CONTACT_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  .find((s) => s.includes("getElementById('contact-form')"));

const VERIFIED = { status: 200, json: { success: true, refNumber: "PLS-AAAAAA" } };
const UNVERIFIED = { status: 202, json: { success: false, received: true, unverified: true, confirmation: false,
  refNumber: "PLS-BBBBBB", message: "Thank you — your message reached our team (Ref PLS-BBBBBB)." } };
const REFUSED = { status: 429, json: { success: false, message: "Too many attempts from your network." } };

function el(extra = {}) {
  const classes = new Set();
  return Object.assign({
    value: "", textContent: "", innerHTML: "", disabled: false, attrs: {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    scrollIntoView() {}, addEventListener() {},
  }, extra);
}

// The globals both scripts use. window === the sandbox, so window.x and a bare x are the same thing.
function sandboxFor({ reply, turnstileLoaded, document, adsAllowed = true }) {
  const out = { gtag: [], alerts: [], posts: [] };
  const sb = {
    document,
    location: { pathname: "/managed-it-services", search: "?gclid=TEST", origin: "https://prolinksystems.com" },
    sessionStorage: { m: {}, getItem(k) { return this.m[k] || null; }, setItem(k, v) { this.m[k] = String(v); } },
    FormData: class { constructor(f) { this.e = Object.entries(f.fields); } [Symbol.iterator]() { return this.e[Symbol.iterator](); } },
    URLSearchParams,
    gtag: (...a) => out.gtag.push(a),
    plsConsent: { ads: () => adsAllowed },          // consent.js (decision A: click ids follow ads consent)
    navigator: {},
    addEventListener() {},                          // window "pls:consent" (consent changed: re-read the first touch)
    alert: (m) => out.alerts.push(String(m)),
    setTimeout: (fn) => setImmediate(fn),            // the 8-second token wait runs instantly
    fetch: async (url, init) => {
      out.posts.push({ url, body: JSON.parse(init.body) });
      return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.json };
    },
  };
  if (turnstileLoaded) sb.turnstile = { reset() {} };
  sb.window = sb;
  out.sb = sb;
  out.events = () => out.gtag.filter((a) => a[0] === "event").map((a) => a[1]);
  out.uet = () => plain((sb.uetq || []).filter((x) => typeof x === "string"));
  return out;
}

// Objects made inside the sandbox have its prototypes; compare plain copies.
const plain = (x) => JSON.parse(JSON.stringify(x));
const settle = async () => { for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r)); };

// ---------------------------------------------------------------- /contact-form.js (55 pages)
function sharedPage({ token = "tok-1", turnstileLoaded = true, reply = VERIFIED, adsAllowed = true } = {}) {
  const tokenInput = el({ value: token });
  const btn = el(), panel = el(), body = el();
  const form = el({
    tagName: "FORM",
    fields: { first_name: "Dana", last_name: "Rivera", email: "dana@example.com", phone: "818-555-0100", "cf-turnstile-response": token },
    querySelector(sel) {
      if (sel === ".cf-turnstile") return {};
      if (sel === '[name="cf-turnstile-response"]') return tokenInput;
      if (sel.includes('type="submit"')) return btn;
      return null;
    },
  });
  let onSubmit;
  const document = {
    referrer: "",
    addEventListener(type, fn) { if (type === "submit") onSubmit = fn; },
    querySelector(sel) { return sel === ".form-success" ? panel : sel === ".form-body" ? body : null; },
  };
  const out = sandboxFor({ reply, turnstileLoaded, document, adsAllowed });
  vm.runInNewContext(SHARED, out.sb);
  out.submit = async () => { onSubmit({ target: form, preventDefault() {}, stopImmediatePropagation() {} }); await settle(); };
  out.panelShown = () => panel.classList.contains("show");
  return out;
}

test("contact-form.js: a verified reply fires the Ads conversion, UET submit_lead_form and generate_lead (unchanged)", async () => {
  const p = sharedPage();
  await p.submit();
  assert.equal(p.posts.length, 1);
  assert.equal(p.posts[0].url, "/api/contact");
  assert.equal(p.posts[0].body["cf-turnstile-response"], "tok-1");
  const conv = p.gtag.find((a) => a[0] === "event" && a[1] === "conversion");
  assert.deepEqual(plain(conv[2]), { send_to: "AW-1068497497/yYS5CNKQkbccENn0v_0D", value: 50.0, currency: "USD" });
  assert.ok(p.events().includes("generate_lead"));
  assert.deepEqual(p.uet(), ["event", "submit_lead_form"]);
  assert.ok(p.panelShown());
  assert.equal(p.alerts.length, 0);
});

test("contact-form.js: the ad click id is sent only while advertising measurement is allowed (decision A)", async () => {
  const on = sharedPage();
  await on.submit();
  assert.match(JSON.stringify(on.posts[0].body), /TEST/);       // the page URL carried ?gclid=TEST
  const off = sharedPage({ adsAllowed: false });
  await off.submit();
  assert.equal(off.posts.length, 1);
  assert.doesNotMatch(JSON.stringify(off.posts[0].body), /TEST/);
  assert.doesNotMatch(off.sb.sessionStorage.m.pls_first_touch || "", /TEST/);
});

test("contact-form.js: an [UNVERIFIED] reply shows the thank-you panel and fires NO conversion of any kind", async () => {
  const p = sharedPage({ reply: UNVERIFIED });
  await p.submit();
  assert.equal(p.posts.length, 1);
  assert.ok(!p.events().includes("conversion"));
  assert.ok(!p.events().includes("generate_lead"));
  assert.ok(!p.gtag.some((a) => a[0] === "set" && a[1] === "user_data"));
  assert.deepEqual(p.uet(), []);
  assert.ok(p.events().includes("form_unverified"));
  assert.ok(p.panelShown());
  assert.equal(p.alerts.length, 0);
});

test("contact-form.js: an error reply fires nothing and shows the server's message", async () => {
  const p = sharedPage({ reply: REFUSED });
  await p.submit();
  assert.ok(!p.events().includes("conversion") && !p.events().includes("generate_lead"));
  assert.deepEqual(p.uet(), []);
  assert.deepEqual(p.alerts, ["Too many attempts from your network."]);
  assert.ok(!p.panelShown());
});

test("contact-form.js: no token while the widget is on the page -> asked once; the next Send goes without a token", async () => {
  const p = sharedPage({ token: "", reply: UNVERIFIED });
  await p.submit();
  assert.equal(p.posts.length, 0);
  assert.match(p.alerts[0], /complete the "I'm not a robot" check, then press Send again.*just press Send again/);
  await p.submit();
  assert.equal(p.posts.length, 1);
  assert.ok(!p.posts[0].body["cf-turnstile-response"]);
  assert.equal(p.posts[0].body.gclid, "TEST");          // attribution still attached
  assert.ok(p.panelShown());
  assert.ok(!p.events().includes("conversion"));
});

test("contact-form.js: Turnstile script never loaded (blocked) -> sends right away, no prompt", async () => {
  const p = sharedPage({ token: "", turnstileLoaded: false, reply: UNVERIFIED });
  await p.submit();
  assert.equal(p.posts.length, 1);
  assert.equal(p.alerts.length, 0);
  assert.ok(p.panelShown());
});

// ---------------------------------------------------------------- contact.html (its own inline handler)
function contactPage({ token = "tok-1", turnstileLoaded = true, reply = VERIFIED } = {}) {
  assert.ok(INLINE, "contact.html inline handler found");
  const ids = {};
  for (const id of ["form-body", "form-success", "submit-btn", "success-name", "success-ref", "fg-first", "fg-last",
    "fg-email", "fg-phone", "fg-company", "fg-message"]) ids[id] = el();
  ids["success-confirm-note"] = el({ textContent: " and a confirmation has been sent to your email" });
  ids["success-step-inbox"] = el({ innerHTML: "<strong>Check your inbox.</strong> A confirmation has been sent." });
  const values = { first_name: "Dana", last_name: "Rivera", email: "dana@example.com", phone: "", company: "", message: "Hi" };
  for (const [k, v] of Object.entries(values)) ids[k] = el({ value: v });
  const tokenInput = el({ value: token });
  let onSubmit;
  const form = el({
    fields: Object.assign({}, values, { "cf-turnstile-response": token }),
    querySelector(sel) { return sel === '[name="cf-turnstile-response"]' ? tokenInput : null; },
    addEventListener(type, fn) { if (type === "submit") onSubmit = fn; },
  });
  ids["contact-form"] = form;
  const document = { referrer: "", getElementById: (id) => ids[id] || null };
  const out = sandboxFor({ reply, turnstileLoaded, document });
  vm.runInNewContext(INLINE, out.sb);
  out.submit = async () => { onSubmit({ preventDefault() {} }); await settle(); };
  out.ids = ids;
  out.panelShown = () => ids["form-success"].classList.contains("show");
  return out;
}

test("contact.html: a verified reply fires the Ads conversion, UET submit_lead_form and generate_lead (unchanged)", async () => {
  const p = contactPage();
  await p.submit();
  const conv = p.gtag.find((a) => a[0] === "event" && a[1] === "conversion");
  assert.deepEqual(plain(conv[2]), { send_to: "AW-1068497497/yYS5CNKQkbccENn0v_0D", value: 50.0, currency: "USD" });
  assert.ok(p.events().includes("generate_lead"));
  assert.deepEqual(p.uet(), ["event", "submit_lead_form"]);
  assert.ok(p.panelShown());
  assert.equal(p.ids["success-ref"].textContent, "PLS-AAAAAA");
  assert.match(p.ids["success-confirm-note"].textContent, /a confirmation has been sent/);   // it was sent
});

test("contact.html: an [UNVERIFIED] reply shows the panel, fires NO conversion, and doesn't promise a confirmation", async () => {
  const p = contactPage({ reply: UNVERIFIED });
  await p.submit();
  assert.ok(!p.events().includes("conversion"));
  assert.ok(!p.events().includes("generate_lead"));
  assert.deepEqual(p.uet(), []);
  assert.ok(p.events().includes("form_unverified"));
  assert.ok(p.panelShown());
  assert.equal(p.ids["success-ref"].textContent, "PLS-BBBBBB");
  assert.equal(p.ids["success-confirm-note"].textContent, ". We'll reply personally");
  assert.match(p.ids["success-step-inbox"].innerHTML, /reply personally/);
  assert.equal(p.alerts.length, 0);
});

test("contact.html: a verified reply without a confirmation (confirmation:false) still converts; the panel doesn't promise one", async () => {
  const p = contactPage({ reply: { status: 200, json: { success: true, refNumber: "PLS-CCCCCC", confirmation: false } } });
  await p.submit();
  assert.ok(p.events().includes("conversion"));
  assert.deepEqual(p.uet(), ["event", "submit_lead_form"]);
  assert.equal(p.ids["success-confirm-note"].textContent, ". We'll reply personally");
});

test("contact.html: no token -> asked once, then sent without a token; no Turnstile script -> sent right away", async () => {
  let p = contactPage({ token: "", reply: UNVERIFIED });
  await p.submit();
  assert.equal(p.posts.length, 0);
  assert.match(p.alerts[0], /then press Send again.*just press Send again/);
  await p.submit();
  assert.equal(p.posts.length, 1);
  assert.ok(!p.posts[0].body["cf-turnstile-response"]);
  assert.ok(p.panelShown());
  p = contactPage({ token: "", turnstileLoaded: false, reply: UNVERIFIED });
  await p.submit();
  assert.equal(p.posts.length, 1);
  assert.equal(p.alerts.length, 0);
});

test("contact.html: an error reply fires nothing and shows the message", async () => {
  const p = contactPage({ reply: REFUSED });
  await p.submit();
  assert.ok(!p.events().includes("conversion") && !p.events().includes("generate_lead"));
  assert.deepEqual(p.alerts, ["Too many attempts from your network."]);
  assert.ok(!p.panelShown());
});
