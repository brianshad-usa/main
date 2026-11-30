// Node tests for app #2, the Google Workspace Security Assessment, on the shared checkout
// (functions/_lib/checkout + functions/api/checkout). Run from the repo root:
//   node --test tests/checkout-gws.test.mjs
// (Node 20+, no dependencies; mocks Turnstile, Authorize.net, GitHub, Graph and KV.) Kept in its own
// file so it merges cleanly next to tests/checkout.test.mjs. The Turnstile mock answers with the
// request host and the "checkout" action, so it also passes the stricter hostname/action check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const ROOT = new URL("../functions/", import.meta.url).href;
const core = await import(ROOT + "_lib/checkout/core.js");
const { productById, productByOrderId } = await import(ROOT + "_lib/checkout/products.js");
const start = await import(ROOT + "api/checkout/start.js");
const hook = await import(ROOT + "api/checkout/anet-webhook.js");
const status = await import(ROOT + "api/checkout/status.js");
const SCHEMA = (await import(ROOT + "_lib/checkout/schemas/m365-assessment-order-v1.js")).default;

// ---------------------------------------------------------------- mocks
class MemKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
}
const SIG_KEY = "B1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F91";
const makeEnv = (over = {}) => Object.assign({
  ORDERS: new MemKV(), ANET_ENV: "sandbox", ANET_API_LOGIN_ID: "login", ANET_TRANSACTION_KEY: "txkey",
  ANET_SIGNATURE_KEY: SIG_KEY, TURNSTILE_SECRET_KEY: "ts", GITHUB_ORDERS_TOKEN: "ghtoken",
  MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", SEND_FROM: "info@prolinksystems.com",
}, over);

let calls, world;
function resetWorld() {
  calls = [];
  world = { tx: null, repoPrivate: true, existingIssues: [] };
}
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const body = init.body == null ? null : String(init.body);
  calls.push({ url, method: init.method || "GET", body, headers: init.headers || {} });
  const res = (s, obj, raw) => new Response(raw != null ? raw : JSON.stringify(obj), { status: s });
  if (url.startsWith("https://challenges.cloudflare.com/")) return res(200, { success: true, hostname: "prolinksystems.com", action: "checkout" });
  if (url.includes("authorize.net/xml/v1/request.api")) {
    const req = JSON.parse(body);
    if (req.getHostedPaymentPageRequest) return res(200, null, "﻿" + JSON.stringify({ token: "TOKENGWS", messages: { resultCode: "Ok", message: [{ code: "I00001" }] } }));
    if (req.getTransactionDetailsRequest) return res(200, null, "﻿" + JSON.stringify({ transaction: world.tx, messages: { resultCode: "Ok", message: [{ code: "I00001" }] } }));
  }
  if (url === "https://api.github.com/repos/brianshad-usa/m365-security-agent") return res(200, { private: world.repoPrivate });
  if (url.startsWith("https://api.github.com/repos/brianshad-usa/m365-security-agent/issues?")) return res(200, world.existingIssues);
  if (url === "https://api.github.com/repos/brianshad-usa/m365-security-agent/issues" && init.method === "POST") return res(201, { number: 77 });
  if (url.startsWith("https://login.microsoftonline.com/")) return res(200, { access_token: "graph" });
  if (url.startsWith("https://graph.microsoft.com/")) return new Response(null, { status: 202 });
  throw new Error("unexpected fetch " + url);
};

const gwsInput = (over = {}) => Object.assign({
  product: "gws-security-assessment",
  "cf-turnstile-response": "tok",
  company_name: "Harbor Lane Architects",
  company_domain: "harborlane.example.com",
  employees: "11-25",
  contact_name: "Morgan Ellis", contact_title: "Operations Director", contact_email: "morgan@harborlane.example.com",
  google_admin_email: " Admin@HarborLane.example.com ",
  pre_call: true, notes: "",
  auth_accepted: true, auth_name: "Morgan Ellis", auth_title: "Operations Director",
  bill_first_name: "Morgan", bill_last_name: "Ellis", bill_address: "1 Harbor Ln", bill_city: "Pasadena", bill_state: "CA", bill_zip: "91101",
  source: { page: "/google-workspace-security-assessment", utm_source: "google" },
}, over);

const startReq = (input) => new Request("https://prolinksystems.com/api/checkout/start", {
  method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.4" }, body: JSON.stringify(input),
});
async function placeOrder(env, input) {
  const r = await start.onRequestPost({ request: startReq(input || gwsInput()), env });
  return { status: r.status, body: await r.json() };
}
function webhookReq(payload) {
  const raw = JSON.stringify(payload);
  const mac = "sha512=" + createHmac("sha512", Buffer.from(SIG_KEY, "utf8")).update(raw).digest("hex");
  return new Request("https://prolinksystems.com/api/checkout/anet-webhook", {
    method: "POST", headers: { "Content-Type": "application/json", "X-ANET-Signature": mac }, body: raw,
  });
}
const evt = (transId) => ({ notificationId: "n2", eventType: "net.authorize.payment.authcapture.created", eventDate: "2026-11-30T18:00:00Z", webhookId: "w2",
  payload: { responseCode: 1, authAmount: 2500.0, entityName: "transaction", id: transId } });
const issuePosts = () => calls.filter((c) => c.method === "POST" && c.url.endsWith("/issues"));

// A valid order of each kind, for the schema rules.
const base = {
  schema: "prolink.m365-assessment-order/v1", placed_at: "2026-11-30T18:00:00Z",
  company: { name: "Sample Company, Inc.", domain: "sample.example.com" },
  contact: { name: "Dana Rivera", email: "dana@sample.example.com" },
  payment: { processor: "authorize.net", transaction_id: "60212345678", amount: "2500.00", currency: "USD", status: "captured" },
  authorization: { accepted: true, terms_version: "2026-11", accepted_at: "2026-11-30T17:59:00Z", signer_name: "Dana Rivera" },
};
const gwsOrder = (over = {}) => Object.assign({}, base, { order_id: "GWS-261130-A7K2", product: "gws-security-assessment",
  google_admin_email: "admin@sample.example.com", access_method: "google_dwd" }, over);
const m365Order = (over = {}) => Object.assign({}, base, { order_id: "M365-261130-A7K2", product: "m365-security-assessment",
  access_method: "prolink_app" }, over);

// ---------------------------------------------------------------- schema + registry
test("schema: the agent's per-product rules (allOf / if / then / false)", () => {
  assert.deepEqual(core.validate(SCHEMA, gwsOrder()), []);
  assert.deepEqual(core.validate(SCHEMA, m365Order()), []);
  const { google_admin_email, ...gwsNoAdmin } = gwsOrder();
  assert.ok(core.validate(SCHEMA, gwsNoAdmin).some((e) => e.includes("google_admin_email: required")));
  assert.ok(core.validate(SCHEMA, gwsOrder({ access_method: "prolink_app" })).some((e) => e.includes("access_method")));
  assert.ok(core.validate(SCHEMA, gwsOrder({ order_id: "M365-261130-A7K2" })).some((e) => e.includes("order_id")));
  assert.ok(core.validate(SCHEMA, m365Order({ google_admin_email: "admin@sample.example.com" })).some((e) => e.includes("google_admin_email: not allowed")));
  assert.ok(core.validate(SCHEMA, m365Order({ access_method: "google_dwd" })).some((e) => e.includes("access_method")));
  assert.ok(core.validate(SCHEMA, m365Order({ order_id: "GWS-261130-A7K2" })).some((e) => e.includes("order_id")));
  assert.ok(core.validate(SCHEMA, gwsOrder({ order_id: "XYZ-261130-A7K2" })).length > 0);
  assert.ok(core.validate(SCHEMA, gwsOrder({ google_admin_email: "not-an-email" })).some((e) => e.includes("google_admin_email")));
});

test("validator: boolean schemas and if/then/else on their own", () => {
  assert.deepEqual(core.validate(true, 5), []);
  assert.deepEqual(core.validate(false, 5), ["$: not allowed"]);
  const s = { if: { properties: { k: { const: 1 } }, required: ["k"] }, then: { required: ["a"] }, else: { required: ["b"] } };
  assert.deepEqual(core.validate(s, { k: 1, a: 0 }), []);
  assert.ok(core.validate(s, { k: 1 }).includes("$.a: required"));
  assert.ok(core.validate(s, { k: 2 }).includes("$.b: required"));
});

test("registry: GWS by product id and by order id; page URLs", () => {
  const p = productById("gws-security-assessment");
  assert.equal(p.name, "Google Workspace Security Assessment");
  assert.equal(p.amount, "2500.00");
  assert.equal(productByOrderId("GWS-261130-AB12"), p);
  assert.equal(productByOrderId("M365-261130-AB12").id, "m365-security-assessment");
  assert.equal(productById("google-workspace-security-assessment"), null, "the page slug is not the product id");
  assert.deepEqual(p.pages, { product: "/google-workspace-security-assessment", order: "/google-workspace-security-assessment/order",
    thankYou: "/google-workspace-security-assessment/thank-you" });
  assert.match(core.newOrderId(p.orderPrefix, new Date("2026-11-30T12:00:00Z")), /^GWS-261130-[A-Z0-9]{4}$/);
});

// ---------------------------------------------------------------- start
test("start: GWS order -> GWS-YYMMDD-XXXX, the product's own pages, google_admin_email kept", async () => {
  resetWorld();
  const env = makeEnv();
  const { status: s, body } = await placeOrder(env);
  assert.equal(s, 200, JSON.stringify(body));
  assert.match(body.order_id, /^GWS-\d{6}-[A-Z0-9]{4}$/);
  assert.ok(body.order_id.length <= 20);
  assert.equal(body.return_url, `https://prolinksystems.com/google-workspace-security-assessment/thank-you?order=${body.order_id}`);
  const tokenCalls = calls.filter((c) => c.url.includes("request.api")).map((c) => JSON.parse(c.body).getHostedPaymentPageRequest);
  assert.equal(tokenCalls.length, 2);
  for (const req of tokenCalls) {
    assert.equal(req.transactionRequest.amount, "2500.00");
    assert.equal(req.transactionRequest.order.invoiceNumber, body.order_id);
    assert.equal(req.transactionRequest.order.description, "Google Workspace Security Assessment");
  }
  const rec = await env.ORDERS.get(`order:${body.order_id}`, "json");
  assert.equal(rec.product, "gws-security-assessment");
  assert.equal(rec.record.google_admin_email, "Admin@harborlane.example.com", "trimmed, domain lower-cased");
  assert.equal("technical_contact" in rec.record, false);
});

test("start: the super admin's email is required and must be valid; Microsoft fields are ignored", async () => {
  for (const [over, field] of [[{ google_admin_email: "" }, "google_admin_email"], [{ google_admin_email: "admin@" }, "google_admin_email"],
    [{ google_admin_email: "x".repeat(250) + "@a.co" }, "google_admin_email"], [{ company_domain: "nope" }, "company_domain"]]) {
    resetWorld();
    const { status: s, body } = await placeOrder(makeEnv(), gwsInput(over));
    assert.equal(s, 400, JSON.stringify(over));
    assert.equal(body.field, field, JSON.stringify(over));
    assert.ok(!calls.some((c) => c.url.includes("authorize.net")), "no payment page for an invalid form");
  }
  resetWorld();
  const env = makeEnv();
  const ok = await placeOrder(env, gwsInput({ tech_name: "Sam Lee", tech_email: "it@harborlane.example.com" }));
  assert.equal(ok.status, 200);
  const rec = await env.ORDERS.get(`order:${ok.body.order_id}`, "json");
  assert.equal("technical_contact" in rec.record, false, "a GWS order never carries the Microsoft admin fields");
});

// ---------------------------------------------------------------- webhook + status
test("webhook: a paid GWS order -> one schema-valid [order] issue for the agent", async () => {
  resetWorld();
  const env = makeEnv();
  const { body } = await placeOrder(env);
  world.tx = { transId: "60299991111", responseCode: 1, authAmount: 2500.0, transactionStatus: "capturedPendingSettlement",
    order: { invoiceNumber: body.order_id }, payment: { creditCard: { cardNumber: "XXXX1111" } } };
  calls = [];
  const r = await hook.onRequestPost({ request: webhookReq(evt("60299991111")), env });
  assert.equal(r.status, 200, await r.clone().text());
  const posts = issuePosts();
  assert.equal(posts.length, 1);
  const { title, body: issueBody } = JSON.parse(posts[0].body);
  assert.equal(title, `[order] ${body.order_id} Harbor Lane Architects`);
  const m = /^Paid order from prolinksystems\.com\n\n<!-- prolink-order:v1 -->\n```json\n([\s\S]*)\n```\n$/.exec(issueBody);
  assert.ok(m);
  const order = JSON.parse(m[1]);
  assert.deepEqual(core.validate(SCHEMA, order), []);
  assert.equal(order.product, "gws-security-assessment");
  assert.equal(order.access_method, "google_dwd");
  assert.equal(order.google_admin_email, "Admin@harborlane.example.com");
  assert.equal(order.test, true);
  assert.equal(order.payment.card_last4, "1111");
  assert.equal(order.authorization.terms_version, "2026-11");
  assert.deepEqual(Object.keys(order), ["schema", "order_id", "placed_at", "product", "company", "contact", "google_admin_email",
    "access_method", "payment", "authorization", "test", "pre_call_requested", "notes", "source"]);
  assert.equal((await env.ORDERS.get(`order:${body.order_id}`, "json")).status, "paid");

  const get = async (id) => (await status.onRequestGet({ request: new Request(`https://prolinksystems.com/api/checkout/status?order=${id}`), env })).json();
  assert.deepEqual(await get(body.order_id), { status: "paid", test: true });
  assert.deepEqual(await get("GWS-000000-AAAA"), { status: "unknown" });
});
