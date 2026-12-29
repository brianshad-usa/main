// Node tests for "ad click ids follow advertising consent" in the self-service checkout (2026-12-29), both products.
// Run from the repo root: node --test tests/checkout-consent.test.mjs
// (Node 20+, no dependencies.) The real browser scripts (/assets/js/consent.js and /assets/apps/checkout.js) run in a vm
// sandbox with a small fake page; what the order form sends goes into the real Functions (start, webhook), whose
// upstreams (Turnstile, Authorize.net, GitHub, Graph, KV) are simulated. No order, payment or email leaves this process.
// Proves, for the Microsoft 365 and the Google Workspace assessment:
//   - consent granted: the order carries the click id exactly as before, and the full simulated purchase works;
//   - consent refused, withdrawn (before the order page, on it, or in another tab), Global Privacy Control, the EEA
//     before a choice, consent.js not loading, blocked cookies: no click id in the request, the stored order, the
//     hand-off to the agent, the payment request or an email, and the order still goes through;
//   - the campaign tags and the landing page always stay; the consent flag itself is never stored;
//   - damaged browser storage never stops an order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const CONSENT_JS = read("assets/js/consent.js");
const CHECKOUT_JS = read("assets/apps/checkout.js");
const FN = new URL("../functions/", import.meta.url).href;
const start = await import(FN + "api/checkout/start.js");
const hook = await import(FN + "api/checkout/anet-webhook.js");

const GCLID = "TESTGCLID123", GBRAID = "TESTGBRAID123", WBRAID = "TESTWBRAID123", MSCLKID = "TESTMSCLKID123", LINKER = "1*abc*_gcl_au*TESTLINKER";
const IDS = [GCLID, GBRAID, WBRAID, MSCLKID, "TESTLINKER"];
const AD_CLICK = `?utm_source=google&utm_medium=cpc&utm_campaign=assessment&gclid=${GCLID}&gbraid=${GBRAID}&wbraid=${WBRAID}&msclkid=${MSCLKID}&_gl=${LINKER}`;

const PRODUCTS = [
  { name: "Microsoft 365", id: "m365-security-assessment", landing: "/microsoft-365-security-assessment-us", order: "/m365-security-assessment/order", extra: { tech_name: "Sam Lee", tech_email: "it@northwind.example.com" } },
  { name: "Google Workspace", id: "gws-security-assessment", landing: "/google-workspace-security-assessment-us", order: "/google-workspace-security-assessment/order", extra: { google_admin_email: "admin@northwind.example.com" } },
];

// ------------------------------------------------------------------ a visitor's browser
class Store {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
class Visitor {
  constructor({ gpc = false, tz = "America/Los_Angeles", blocked = false } = {}) {
    Object.assign(this, { gpc, tz, blocked, ls: new Store(), ss: new Store() });
  }

  // Load a page: consent.js first (unless it is unavailable), then checkout.js, as the real pages do.
  open(path, { consent = true, referrer = "", form = null, product = "" } = {}) {
    const url = new URL("https://prolinksystems.com" + path);
    const listeners = {}, sent = [], posted = [], events = [];
    const blocked = this.blocked;
    const window = {
      addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); },
      removeEventListener: () => {},
      dispatchEvent: (e) => { (listeners[e.type] || []).forEach((f) => f(e)); return true; },
      get localStorage() { if (blocked) throw new Error("SecurityError"); return self.ls; },
      get sessionStorage() { if (blocked) throw new Error("SecurityError"); return self.ss; },
    };
    const self = this;
    window.location = { hostname: url.hostname, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash, href: url.href, replace() {}, reload() {} };
    window.top = window.self = window;
    const formEl = form ? fakeForm(form, product, listeners) : null;
    const el = (tag) => ({ tagName: tag.toUpperCase(), style: {}, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; }, submit() { posted.push({ action: this.action, token: this.children[0] && this.children[0].value }); }, addEventListener() {} });
    const document = {
      referrer, readyState: "complete", documentElement: el("html"), head: el("head"), body: el("body"), createElement: el,
      addEventListener: () => {}, removeEventListener: () => {},
      querySelector: (s) => (s === "form[data-checkout-product]" ? formEl : null), querySelectorAll: () => [],
    };
    class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
    const ctx = {
      window, document, CustomEvent, URLSearchParams, JSON, Date, Promise, Number, Array, Object, String, Error, console,
      location: window.location, navigator: { globalPrivacyControl: this.gpc },
      Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: this.tz }) }) },
      setTimeout: (f, ms) => (ms > 5000 ? 0 : setTimeout(f, Math.min(ms, 5))), clearTimeout, setInterval: () => 0, clearInterval: () => {},
      fetch: (u, init) => { sent.push({ url: u, body: JSON.parse(init.body) }); return Promise.resolve(new Response(JSON.stringify({ ok: true, order_id: "X", token: "TOKEN123", post_url: "https://test.authorize.net/payment/payment" }))); },
    };
    Object.defineProperty(ctx, "localStorage", { get: () => window.localStorage });
    Object.defineProperty(ctx, "sessionStorage", { get: () => window.sessionStorage });
    window.gtag = undefined;
    vm.createContext(ctx);
    if (consent) vm.runInContext(CONSENT_JS, ctx, { filename: "consent.js" });
    vm.runInContext(CHECKOUT_JS, ctx, { filename: "checkout.js" });
    return {
      window, sent, posted, events,
      choose: (analytics, ads) => window.plsConsent.set({ analytics, ads }),
      submit: async () => {
        listeners["form:submit"].forEach((f) => f({ preventDefault() {} }));
        for (let i = 0; i < 60 && !posted.length; i++) await new Promise((r) => setTimeout(r, 5));
        assert.equal(sent.length, 1, "one request to our server");
        assert.equal(sent[0].url, "/api/checkout/start");
        assert.deepEqual(posted, [{ action: "https://test.authorize.net/payment/payment", token: "TOKEN123" }], "the visitor reaches the payment page");
        return sent[0].body;
      },
    };
  }

  // The choice another tab saved: only the browser's storage changes, this page is not told.
  saveInOtherTab(ads) { this.ls.setItem("pls_consent_v1", JSON.stringify({ v: 1, analytics: true, ads, gpc: false, ts: "2026-12-29T00:00:00Z", src: "settings" })); }
  firstTouch() { return JSON.parse(this.ss.getItem("pls_first_touch") || "null"); }
}

// The order form: the fields of the real page, submitted through the full-window path (no iframe to fake).
function fakeForm(values, product, listeners) {
  const fields = Object.entries(values).map(([name, value]) => (typeof value === "boolean" ? { name, type: "checkbox", tagName: "INPUT", checked: value } : { name, type: "text", tagName: "INPUT", value }));
  fields.push({ name: "cf-turnstile-response", type: "hidden", tagName: "INPUT", value: "tok" });
  fields.forEach((f) => { f.addEventListener = () => {}; f.getAttribute = () => null; f.removeAttribute = () => {}; });
  const attrs = { "data-checkout-product": product, "data-value": "2500", "data-currency": "USD", "data-checkout-display": "redirect" };
  return {
    elements: fields, getAttribute: (k) => attrs[k] || null, checkValidity: () => true, reportValidity() {},
    addEventListener: (t, f) => { (listeners["form:" + t] = listeners["form:" + t] || []).push(f); },
    querySelector: (s) => { const m = /^\[name="([^"]+)"\]$/.exec(s); return m ? fields.find((f) => f.name === m[1]) || null : null; },
    querySelectorAll: () => [],
  };
}

const answers = (p) => Object.assign({
  company_name: "Northwind Test Company", company_domain: "northwind.example.com", employees: "26-50",
  contact_name: "Dana Rivera", contact_title: "Office Manager", contact_email: "dana@northwind.example.com", contact_phone: "+1 818 555 0101",
  pre_call: false, notes: "", auth_accepted: true, auth_name: "Dana Rivera", auth_title: "Office Manager",
  bill_first_name: "Dana", bill_last_name: "Rivera", bill_address: "123 Main St", bill_city: "Woodland Hills", bill_state: "CA", bill_zip: "91364",
}, p.extra);

// ------------------------------------------------------------------ our server, with simulated upstreams
const KEY = "A1B2C3D4E5F60718293A4B5C6D7E8F90".repeat(4);
class MemKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); return v == null ? null : type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
}
const makeEnv = () => ({ ORDERS: new MemKV(), ANET_ENV: "sandbox", ANET_API_LOGIN_ID: "login", ANET_TRANSACTION_KEY: "txkey", ANET_SIGNATURE_KEY: KEY, TURNSTILE_SECRET_KEY: "ts",
  GITHUB_ORDERS_TOKEN: "gh", MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", SEND_FROM: "info@prolinksystems.com" });

/** Send the form's request through the real Functions and pay it in the simulation. Returns everything that was stored or sent. */
async function purchase(body, { gpcHeader = false } = {}) {
  const env = makeEnv(), out = [];
  let tx = null;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url); out.push({ url, body: init.body == null ? "" : String(init.body) });
    const res = (o, s = 200) => new Response(typeof o === "string" ? o : JSON.stringify(o), { status: s });
    if (url.startsWith("https://challenges.cloudflare.com/")) return res({ success: true });
    if (url.includes("authorize.net/xml/v1/request.api")) {
      const q = JSON.parse(init.body);
      return res("\uFEFF" + JSON.stringify(q.getHostedPaymentPageRequest ? { token: "TOKEN123", messages: { resultCode: "Ok", message: [{ code: "I00001" }] } }
        : { transaction: tx, messages: { resultCode: "Ok", message: [{ code: "I00001" }] } }));
    }
    if (url === "https://api.github.com/repos/brianshad-usa/m365-security-agent") return res({ private: true });
    if (url.includes("/issues?")) return res([]);
    if (url.endsWith("/issues")) return res({ number: 7 }, 201);
    if (url.startsWith("https://login.microsoftonline.com/")) return res({ access_token: "graph" });
    if (url.startsWith("https://graph.microsoft.com/")) return new Response(null, { status: 202 });
    throw new Error("unexpected request " + url);
  };
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" };
  if (gpcHeader) headers["Sec-GPC"] = "1";
  const r = await start.onRequestPost({ request: new Request("https://prolinksystems.com/api/checkout/start", { method: "POST", headers, body: JSON.stringify(body) }), env });
  const reply = await r.json();
  assert.equal(r.status, 200, JSON.stringify(reply));
  const pending = await env.ORDERS.get("order:" + reply.order_id, "json");
  tx = { transId: "60212345678", responseCode: 1, authAmount: 2500.0, transactionStatus: "capturedPendingSettlement", order: { invoiceNumber: reply.order_id }, payment: { creditCard: { cardNumber: "XXXX1111" } } };
  const raw = JSON.stringify({ notificationId: "n1", eventType: "net.authorize.payment.authcapture.created", eventDate: "2026-12-29T20:16:00Z", webhookId: "w1", payload: { responseCode: 1, authAmount: 2500.0, entityName: "transaction", id: "60212345678" } });
  const h = await hook.onRequestPost({ request: new Request("https://prolinksystems.com/api/checkout/anet-webhook", { method: "POST",
    headers: { "X-ANET-Signature": "sha512=" + createHmac("sha512", Buffer.from(KEY, "utf8")).update(raw).digest("hex").toUpperCase() }, body: raw }), env });
  assert.equal(h.status, 200, await h.clone().text());
  const paid = await env.ORDERS.get("order:" + reply.order_id, "json");
  assert.equal(paid.status, "paid");
  const posts = out.filter((c) => c.url.endsWith("/issues") && c.body);
  assert.equal(posts.length, 1, "exactly one hand-off to the assessment agent");
  const order = JSON.parse(/```json\n([\s\S]*)\n```/.exec(JSON.parse(posts[0].body).body)[1]);
  return { pending, paid, order, everything: JSON.stringify([out, [...env.ORDERS.m]]) };
}

const noIds = (text, where) => IDS.forEach((id) => assert.ok(!String(text).includes(id), `${where} must not carry the ad click id ${id}`));
const KEPT = (p) => ({ page: p.landing, utm_source: "google", utm_medium: "cpc", utm_campaign: "assessment" });

/** Order with consent refused in some way: nothing keeps a click id, everything else is as usual. */
async function refusedOrder(p, page, opts) {
  const body = await page.submit();
  noIds(JSON.stringify(body), "the order request");
  assert.equal(body.source.ad_measurement, "off");
  const r = await purchase(body, opts);
  noIds(r.everything, "the stored order, the payment request, the hand-off and the emails");
  assert.deepEqual(r.pending.record.source, KEPT(p), "landing page and campaign tags stay; the flag is not stored");
  assert.deepEqual(r.order.source, KEPT(p));
  assert.ok(!r.everything.replace(/ad_measurement/g, "").includes("\"ad_"), "no new field anywhere");
}

for (const p of PRODUCTS) {
  const orderPage = (v, o = {}) => v.open(p.order, Object.assign({ form: answers(p), product: p.id, referrer: "https://prolinksystems.com" + p.landing }, o));

  test(`${p.name}: consent granted (US default) -> the order keeps the Google click id, as before`, async () => {
    const v = new Visitor();
    v.open(p.landing + AD_CLICK, { referrer: "https://www.google.com/" });
    assert.equal(v.firstTouch().gclid, GCLID);
    assert.equal(v.firstTouch().msclkid, MSCLKID);
    assert.equal(v.firstTouch().landing_page, p.landing + AD_CLICK, "first touch unchanged while consent is granted");
    const body = await orderPage(v).submit();
    assert.equal(body.source.gclid, GCLID);
    assert.equal(body.source.ad_measurement, "on");
    const r = await purchase(body);
    assert.deepEqual(r.pending.record.source, Object.assign(KEPT(p), { gclid: GCLID }));
    assert.deepEqual(r.order.source, Object.assign(KEPT(p), { gclid: GCLID }));
    assert.equal(r.order.product, p.id);
    assert.equal(r.order.payment.amount, "2500.00");
    [GBRAID, WBRAID, MSCLKID, "TESTLINKER"].forEach((id) => assert.ok(!JSON.stringify(r.order).includes(id), "only the fields the order always had"));
  });

  test(`${p.name}: consent granted explicitly -> same as the default`, async () => {
    const v = new Visitor();
    v.open(p.landing + AD_CLICK).choose(true, true);
    const body = await orderPage(v).submit();
    assert.equal((await purchase(body)).order.source.gclid, GCLID);
  });

  test(`${p.name}: refused before the ad click -> never stored in the browser, never sent, never kept`, async () => {
    const v = new Visitor();
    v.saveInOtherTab(false);
    v.open(p.landing + AD_CLICK);
    noIds(JSON.stringify(v.firstTouch()), "the browser's first touch");
    assert.equal(v.firstTouch().utm_campaign, "assessment");
    await refusedOrder(p, orderPage(v));
  });

  test(`${p.name}: withdrawn after landing -> removed from the browser at once and not sent`, async () => {
    const v = new Visitor();
    const landing = v.open(p.landing + AD_CLICK);
    assert.equal(v.firstTouch().gclid, GCLID);
    landing.choose(true, false);
    noIds(JSON.stringify(v.firstTouch()), "the browser's first touch after the withdrawal");
    await refusedOrder(p, orderPage(v));
  });

  test(`${p.name}: withdrawn on the order page itself -> the click counts at submit`, async () => {
    const v = new Visitor();
    v.open(p.landing + AD_CLICK);
    const page = orderPage(v);
    page.choose(true, false);
    await refusedOrder(p, page);
  });

  test(`${p.name}: withdrawn in another tab while the order page is open -> counts at submit`, async () => {
    const v = new Visitor();
    v.open(p.landing + AD_CLICK);
    const page = orderPage(v);
    v.saveInOtherTab(false);
    await refusedOrder(p, page);
    noIds(JSON.stringify(v.firstTouch()), "the browser's first touch");
  });

  test(`${p.name}: withdrawn, then granted again -> no click id comes back`, async () => {
    const v = new Visitor();
    const landing = v.open(p.landing + AD_CLICK);
    landing.choose(true, false);
    landing.choose(true, true);
    const body = await orderPage(v).submit();
    noIds(JSON.stringify(body), "the order request");
    assert.equal(body.source.ad_measurement, "on");
    assert.deepEqual((await purchase(body)).order.source, KEPT(p));
  });

  test(`${p.name}: ad click straight onto the order page, refused there`, async () => {
    const v = new Visitor();
    const page = v.open(p.order + AD_CLICK, { form: answers(p), product: p.id });
    page.choose(false, false);
    const body = await page.submit();
    noIds(JSON.stringify(body), "the order request");
    const r = await purchase(body);
    noIds(r.everything, "everything stored or sent");
    assert.equal(r.order.source.page, p.order);
  });

  test(`${p.name}: Global Privacy Control -> off, whatever was saved; the browser's header alone is enough too`, async () => {
    const v = new Visitor({ gpc: true });
    v.open(p.landing + AD_CLICK);
    await refusedOrder(p, orderPage(v), { gpcHeader: true });
    // A page that still says "on" (or an old copy of the script): the header wins on the server.
    const w = new Visitor();
    w.open(p.landing + AD_CLICK);
    const body = await orderPage(w).submit();
    assert.equal(body.source.gclid, GCLID);
    const r = await purchase(body, { gpcHeader: true });
    noIds(r.pending ? JSON.stringify([r.pending, r.paid, r.order]) : "", "the stored order");
    assert.deepEqual(r.order.source, KEPT(p));
  });

  test(`${p.name}: EEA visitor -> nothing until they accept advertising, then as in the US`, async () => {
    const v = new Visitor({ tz: "Europe/Berlin" });
    v.open(p.landing + AD_CLICK);
    await refusedOrder(p, orderPage(v));
    const w = new Visitor({ tz: "Europe/Berlin" });
    w.saveInOtherTab(true);
    w.open(p.landing + AD_CLICK);
    assert.equal((await purchase(await orderPage(w).submit())).order.source.gclid, GCLID);
  });

  test(`${p.name}: consent.js unavailable -> a saved refusal and GPC still count; otherwise as on the contact forms`, async () => {
    const refused = new Visitor();
    refused.saveInOtherTab(false);
    refused.open(p.landing + AD_CLICK, { consent: false });
    await refusedOrder(p, orderPage(refused, { consent: false }));
    const gpc = new Visitor({ gpc: true });
    gpc.open(p.landing + AD_CLICK, { consent: false });
    await refusedOrder(p, orderPage(gpc, { consent: false }), { gpcHeader: true });
    const noChoice = new Visitor();
    noChoice.open(p.landing + AD_CLICK, { consent: false });
    assert.equal((await purchase(await orderPage(noChoice, { consent: false }).submit())).order.source.gclid, GCLID);
  });

  test(`${p.name}: cookies and storage blocked -> the order works; a refusal on the page counts`, async () => {
    const v = new Visitor({ blocked: true });
    v.open(p.landing + AD_CLICK);
    const plain = await orderPage(v).submit();                       // nothing could be remembered from the landing page
    noIds(JSON.stringify(plain), "the order request");
    assert.equal((await purchase(plain)).order.source.page, p.order);
    const w = new Visitor({ blocked: true });
    const direct = w.open(p.order + AD_CLICK, { form: answers(p), product: p.id });
    direct.choose(true, false);
    const body = await direct.submit();
    noIds(JSON.stringify(body), "the order request");
    noIds((await purchase(body)).everything, "everything stored or sent");
  });

  test(`${p.name}: damaged browser storage never stops an order`, async () => {
    for (const bad of ["5", "\"text\"", "[]", "{broken", "null", "true"]) {
      const v = new Visitor();
      v.ss.setItem("pls_first_touch", bad);
      v.ls.setItem("pls_consent_v1", bad);
      const body = await orderPage(v).submit();
      assert.equal((await purchase(body)).order.product, p.id, `first touch and choice = ${bad}`);
    }
  });

  test(`${p.name}: the server keeps a click id only with an explicit "on"`, async () => {
    const v = new Visitor();
    v.open(p.landing + AD_CLICK);
    const good = await orderPage(v).submit();
    for (const flag of ["off", undefined, "", "ON", true, 1, null, ["on"]]) {      // undefined = a page opened before this rule
      const body = JSON.parse(JSON.stringify(good));
      if (flag === undefined) delete body.source.ad_measurement; else body.source.ad_measurement = flag;
      const r = await purchase(body);
      noIds(JSON.stringify([r.pending, r.paid, r.order]), `flag ${JSON.stringify(flag)}: the stored order`);
      assert.deepEqual(r.order.source, KEPT(p));
    }
    for (const source of [undefined, null, "text", 5, []]) {
      const body = Object.assign(JSON.parse(JSON.stringify(good)), { source });
      if (source === undefined) delete body.source;
      assert.equal((await purchase(body, { gpcHeader: true })).order.product, p.id, `source = ${JSON.stringify(source)}`);
    }
  });
}
