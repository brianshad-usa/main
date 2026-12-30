// Node tests for the order watch: whole days of simulated orders through the real checkout Functions.
// Run from the repo root: node --test tests/checkout-watch.test.mjs
// (Node 20+, no dependencies; the payment provider, storage, GitHub, email and the outside timer are simulated.)
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const ROOT = new URL("../functions/", import.meta.url).href;
const start = await import(ROOT + "api/checkout/start.js");
const hook = await import(ROOT + "api/checkout/anet-webhook.js");
const watch = await import(ROOT + "api/checkout/watch.js");
const { warningsDue } = await import(ROOT + "_lib/checkout/watch.js");

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-27T20:30:00Z");
const REPO = "https://api.github.com/repos/brianshad-usa/m365-security-agent";
const KEY = "C1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F92";
const reply = (status, obj) => new Response(obj === undefined ? null : JSON.stringify(obj), { status });

class World {
  constructor(over = {}) {
    this.up = { jobs: true, github: true, mail: true, anet: true, notify: true, list: true };
    this.kv = new Map(); this.mails = []; this.issues = []; this.tx = new Map(); this.timer = []; this.calls = []; this.queue = []; this.lists = 0;
    const w = this;
    this.env = Object.assign({
      ANET_ENV: "production", ANET_API_LOGIN_ID: "login", ANET_TRANSACTION_KEY: "key", ANET_SIGNATURE_KEY: KEY, TURNSTILE_SECRET_KEY: "ts",
      GITHUB_ORDERS_TOKEN: "gh", MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", SEND_FROM: "office@example.com",
      ORDERS: {                                    // Workers KV: values expire; list() pages
        async get(k, type) { const v = w.live(k); return v == null ? null : type === "json" ? JSON.parse(v) : v; },
        async put(k, v, o = {}) { assert.ok(o.expirationTtl >= 60); w.kv.set(k, { v, until: Date.now() + o.expirationTtl * 1000 }); w.calls.push("kv " + k.split(":")[0]); },
        async delete(k) { w.kv.delete(k); },
        async list({ prefix, cursor }) {
          if (!cursor) w.lists++;
          if (!w.up.list) throw new Error("KV list() limit exceeded for the day.");
          const all = [...w.kv.keys()].filter((k) => k.startsWith(prefix) && w.live(k) != null).sort();
          const from = Number(cursor || 0);
          return { keys: all.slice(from, from + 2).map((name) => ({ name })), list_complete: from + 2 >= all.length, cursor: String(from + 2) };
        },
      },
    }, over);
    globalThis.fetch = (url, init) => this.fetch(String(url), init || {});
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: T0 });
  }
  live(k) { const e = this.kv.get(k); return e && e.until > Date.now() ? e.v : null; }
  record(id) { const v = this.live(`order:${id}`); return v && JSON.parse(v); }

  async fetch(url, init) {
    const body = init.body == null ? "" : String(init.body);
    this.calls.push(`${init.method || "GET"} ${new URL(url).host}`);
    if (url.startsWith("https://challenges.cloudflare.com/")) return reply(200, { success: true, hostname: "prolinksystems.com", action: "checkout" });
    if (url.startsWith("https://login.microsoftonline.com/")) return this.up.mail ? reply(200, { access_token: "x" }) : reply(401, {});
    if (url.startsWith("https://graph.microsoft.com/")) {
      const m = { at: Date.now() - T0, ...JSON.parse(body).message };
      if (!/New paid order/.test(m.subject)) this.mails.push(m);                  // the webhook's own notice has its own test
      return reply(202);
    }
    if (url.includes("authorize.net/")) {
      if (!this.up.anet) return reply(503, { messages: { resultCode: "Error", message: [{ code: "E00053" }] } });
      const [name, q] = Object.entries(JSON.parse(body))[0];
      const ok = (o) => reply(200, { ...o, messages: { resultCode: "Ok", message: [{ code: "I00001" }] } });
      const row = (t) => ({ transId: t.id, submitTimeUTC: new Date(t.at).toISOString(), transactionStatus: t.status, invoiceNumber: t.invoice, settleAmount: amount(t) });
      const settled = (t) => Date.now() - t.at > 6 * HOUR; const amount = (t) => t.amount || 2500;
      if (name === "getHostedPaymentPageRequest") return ok({ token: "TOKEN" });
      if (name === "getTransactionDetailsRequest") {
        const t = this.tx.get(q.transId);
        return ok({ transaction: { transId: t.id, responseCode: 1, transactionStatus: t.status, authAmount: amount(t), order: { invoiceNumber: t.invoice }, payment: { creditCard: { cardNumber: "XXXX4242" } } } });
      }
      const recent = [...this.tx.values()].filter((t) => Date.now() - t.at < 30 * HOUR);
      if (name === "getUnsettledTransactionListRequest") return ok({ transactions: recent.filter((t) => !settled(t)).map(row) });
      if (name === "getSettledBatchListRequest") return ok(recent.some(settled) ? { batchList: [{ batchId: "9" }] } : {});
      if (name === "getTransactionListRequest") return ok({ transactions: recent.filter(settled).map((t) => ({ ...row(t), transactionStatus: t.status === "capturedPendingSettlement" ? "settledSuccessfully" : t.status })) });
      throw new Error("unexpected " + name);
    }
    if (url.startsWith(REPO)) {
      if (!this.up.github) return reply(502, {});
      if (url === REPO) return reply(200, { private: true });
      if (init.method === "POST") {
        const i = { number: 100 + this.issues.length, state: "open", labels: [], ...JSON.parse(body) };
        this.issues.push(i);
        if (this.up.jobs) this.queue.push({ at: Date.now() + 20e3, run: () => this.intake(i) });     // refused jobs are never repeated
        return reply(201, { number: i.number });
      }
      const one = /\/issues\/(\d+)$/.exec(url);
      if (one) return reply(200, this.issues.find((i) => i.number === Number(one[1])));
      return reply(200, this.issues);
    }
    throw new Error("unexpected fetch " + url);
  }
  intake(i, label = "awaiting-approval") { i.labels = [{ name: "order" }, { name: label }]; }

  /** A customer orders and pays; the provider notifies the website (unless that is broken). */
  async buy(product = "m365-security-assessment", over = {}) {
    const gws = product.startsWith("gws");
    const input = {
      product, "cf-turnstile-response": "tok", company_name: "Harbor Lane Architects", company_domain: "harborlane.example", employees: "26-50",
      contact_name: "Dana Rivera", contact_title: "Owner", contact_email: "dana@harborlane.example", contact_phone: "+1 818 555 0101",
      tech_name: "Sam Lee", tech_email: "sam@harborlane.example", google_admin_email: gws ? "admin@harborlane.example" : undefined,
      auth_accepted: true, auth_name: "Dana Rivera", auth_title: "Owner", bill_first_name: "Dana", bill_last_name: "Rivera",
      bill_address: "123 Main St", bill_city: "Woodland Hills", bill_state: "CA", bill_zip: "91364", source: { page: "/x", ad_measurement: "off" }, ...over,
    };
    const r = await start.onRequestPost({ request: new Request("https://prolinksystems.com/api/checkout/start", { method: "POST", body: JSON.stringify(input) }), env: this.env });
    const b = await r.json();
    assert.equal(r.status, 200, JSON.stringify(b));
    const t = { id: String(700 + this.tx.size), invoice: b.order_id, at: Date.now(), status: "capturedPendingSettlement" };
    this.tx.set(t.id, t);
    if (this.up.notify) await this.notify(t);
    return { id: b.order_id, t };
  }
  async notify(t) {
    const raw = JSON.stringify({ eventType: "net.authorize.payment.authcapture.created", payload: { id: t.id } });
    const sig = "sha512=" + createHmac("sha512", KEY).update(raw).digest("hex");
    const r = await hook.onRequestPost({ request: new Request("https://prolinksystems.com/api/checkout/anet-webhook", { method: "POST", headers: { "X-ANET-Signature": sig }, body: raw }), env: this.env });
    return r.status;
  }
  /** Time passes; the outside timer asks every 5 minutes and notes when the answer changes. */
  async pass(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      mock.timers.setTime(Math.min(end, Date.now() + 5 * MIN));
      for (const q of this.queue.splice(0)) (q.at <= Date.now() ? q.run() : this.queue.push(q));
      const status = await this.ask();
      if (status !== (this.timer.at(-1) || { status: 200 }).status) this.timer.push({ status, at: Date.now() - T0 });
    }
  }
  async ask(method = "GET") {
    const r = await watch.onRequest({ request: new Request("https://prolinksystems.com/api/checkout/watch", { method }), env: this.env });
    const text = await r.text();
    assert.equal(text, method === "HEAD" ? "" : JSON.stringify({ ok: r.status === 200 }), "the answer never says more");
    return r.status;
  }
  count(what) { return this.calls.filter((c) => c.includes(what)).length; }
  /** One call every few seconds, each from a place that hasn't called before (no location memory). */
  async storm(ms, calls, status) {
    for (let i = 0; i < calls; i++) { mock.timers.setTime(Date.now() + ms / calls); assert.equal(await this.ask(), status); }
  }
  subjects(re = /./) { return this.mails.map((m) => m.subject).filter((s) => re.test(s)); }
}

/** Whatever happened: one issue per order, no charge or refund, and mail only to Pro Link. */
function nothingTwice(w, orders) {
  assert.equal(w.issues.length, orders, "one hand-off per order");
  assert.ok(!w.calls.some((c) => /^(PUT|PATCH|DELETE) /.test(c)));
  for (const m of w.mails) assert.deepEqual(m.toRecipients.map((r) => r.emailAddress.address), ["office@example.com"]);
}
const PRODUCTS = ["m365-security-assessment", "gws-security-assessment"];

for (const product of PRODUCTS) {
  test(`${product}: a normal order never gives a warning`, async () => {
    const w = new World();
    await w.buy(product);
    await w.pass(10 * MIN);
    const before = w.count("api.github.com");
    await w.pass(3 * DAY);
    assert.deepEqual(w.mails, []);
    assert.deepEqual(w.timer, [], "the timer always got 200");
    assert.equal(w.count("api.github.com"), before, "a finished order isn't asked about again");
    nothingTwice(w, 1);
  });

  test(`${product}: GitHub refuses all jobs for four days (December 27 to 31)`, async () => {
    const w = new World();
    w.up.jobs = false;
    const { id } = await w.buy(product);
    await w.pass(4 * DAY - 30 * MIN);
    const late = w.mails.filter((m) => m.subject.includes("has been waiting"));
    assert.deepEqual(late.map((m) => Math.round(m.at / MIN)), [15, 240, 1440, 2880, 4320], "15 minutes, 4 hours, 24 hours, then daily");
    assert.match(late[0].subject, new RegExp(`Paid order ${id} has been waiting for 15 minutes`));
    assert.match(late[0].body.content, /has NOT received the email with the access steps/);
    assert.match(late[0].body.content, /Harbor Lane Architects/);
    assert.deepEqual(w.timer, [{ status: 503, at: 15 * MIN }], "the timer warns by itself, too");
    w.intake(w.issues[0]);                         // jobs run again and the intake is started
    await w.pass(2 * DAY);
    assert.equal(w.mails.length, 5, "then silence");
    assert.equal(w.timer.at(-1).status, 200);
    nothingTwice(w, 1);
  });

  test(`${product}: the payment notification never arrives: the website starts the order itself`, async () => {
    const w = new World();
    w.up.notify = false;
    const { id, t } = await w.buy(product);
    assert.equal(w.record(id).status, "pending");
    await w.pass(70 * MIN);
    assert.equal(w.record(id).status, "paid");
    assert.equal(w.issues.length, 1);
    assert.match(w.issues[0].title, new RegExp(id));
    assert.deepEqual(w.subjects(), [`[Checkout] Order ${id} started late: Authorize.net's message didn't arrive`]);
    assert.match(w.mails[0].body.content, /Webhooks Notifications/);
    assert.equal(await w.notify(t), 200, "the lost message comes after all");
    await w.pass(3 * DAY);
    assert.deepEqual([w.mails.length, w.timer.length], [1, 0]);
    nothingTwice(w, 1);
  });
}

for (const notified of [true, false]) {
  test(`the order can't be handed off for two days (payment message ${notified ? "arrived" : "lost, too"}): warned about, and it completes by itself`, async () => {
    const w = new World();
    w.up.github = false; w.up.notify = notified;
    const { id, t } = await w.buy();
    await w.pass(2 * DAY);
    assert.equal(w.issues.length, 0);
    assert.equal(w.subjects(/has been waiting/).length, notified ? 4 : 3, "15 minutes, 4 hours, then daily, from the moment the website knew");
    assert.ok(w.calls.filter((c) => c === "GET api.github.com").length < 60, "it tries once an hour, not every five minutes");
    w.up.github = true;
    await w.pass(65 * MIN);
    assert.equal(w.record(id).status, "paid", "nobody had to do anything");
    assert.equal(await w.notify(t), 200, "Authorize.net's own next attempt");
    await w.pass(HOUR);
    assert.equal(w.timer.at(-1).status, 200);
    const mails = w.mails.length;
    await w.pass(3 * DAY);
    assert.equal(w.mails.length, mails, "then silence");
    nothingTwice(w, 1);
  });
}

test("the message and the website's own attempt arrive together: one hand-off", async () => {
  for (const locked of [true, false]) {            // Workers KV may show the lock late: the second attempt then finds the issue
    const w = new World();
    w.up.notify = false;
    const { t } = await w.buy();
    mock.timers.setTime(T0 + 20 * MIN);
    if (!locked) { const get = w.env.ORDERS.get; w.env.ORDERS.get = (k, type) => (k.startsWith("lock:") ? null : get(k, type)); }
    if (locked) await Promise.all([w.ask(), w.notify(t)]);
    else { await w.ask(); w.kv.set("order:" + t.invoice, { v: JSON.stringify({ ...w.record(t.invoice), status: "pending" }), until: Date.now() + DAY }); await w.notify(t); }
    await w.notify(t);
    await w.pass(DAY);
    nothingTwice(w, 1);
  }
});

test("a message that comes a few minutes late is no alarm", async () => {
  const w = new World();
  w.up.notify = false;
  const { id, t } = await w.buy();
  await w.pass(10 * MIN);
  assert.equal(w.record(id).status, "pending", "the website waits for it");
  await w.notify(t);
  await w.pass(DAY);
  assert.deepEqual([w.mails.length, w.timer.length], [0, 0]);
  nothingTwice(w, 1);
});

test("our key for the messages is wrong, so none is accepted: orders still start", async () => {
  const w = new World({ ANET_SIGNATURE_KEY: "0".repeat(128) });
  const { id, t } = await w.buy();
  assert.equal(await w.notify(t), 401);
  await w.pass(70 * MIN);
  assert.equal(w.record(id).status, "paid");
  nothingTwice(w, 1);
});

test("a payment that isn't the exact price is never handed off", async () => {
  const w = new World();
  w.up.notify = false;
  const { id, t } = await w.buy();
  t.amount = 25;
  await w.pass(2 * DAY);
  assert.equal(w.issues.length, 0);
  assert.equal(w.record(id).status, "pending");
  assert.ok(w.subjects(new RegExp(`Payment for ${id} needs a look`)).length >= 1);
  assert.equal(w.timer[0].status, 503);
});

test("our own email is down: the timer still warns, and the warning goes out once email works again", async () => {
  const w = new World();
  w.up.jobs = false; w.up.mail = false;
  await w.buy();
  await w.pass(HOUR);
  assert.equal(w.mails.length, 0);
  assert.equal(w.timer[0].status, 503);
  w.up.mail = true;
  await w.pass(5 * MIN);
  assert.equal(w.subjects(/has been waiting/).length, 1, "at the next check, not hours later");
  await w.pass(2 * HOUR);
  assert.equal(w.subjects(/has been waiting/).length, 1);
});

test("several orders wait at once: a warning for every one of them", async () => {
  const w = new World();
  w.up.jobs = false;
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await w.buy(PRODUCTS[i % 2], { company_domain: `client${i}.example` })).id);
  w.kv.delete("watch:new");                        // the hourly list alone finds them, on all its pages
  await w.pass(HOUR);
  for (const id of ids) assert.equal(w.subjects(new RegExp(`${id} has been waiting`)).length, 1, id);
  nothingTwice(w, 5);
});

test("GitHub can't be read: an unconfirmed order counts as late, a confirmed one doesn't", async () => {
  const w = new World();
  await w.buy();
  await w.pass(10 * MIN);
  w.up.jobs = false;
  const second = await w.buy("gws-security-assessment");
  w.up.github = false;
  await w.pass(HOUR);
  assert.deepEqual(w.subjects(/waiting/), [`[Checkout] Paid order ${second.id} has been waiting for 15 minutes`]);
  assert.match(w.mails.at(-1).body.content, /GitHub returned 502/);
  nothingTwice(w, 2);
});

test("the intake needs a decision: one email, then silence", async () => {
  const w = new World();
  w.up.jobs = false;
  const { id } = await w.buy();
  w.intake(w.issues[0], "needs-attention");
  await w.pass(3 * DAY);
  assert.deepEqual(w.subjects(), [`[Checkout] Paid order ${id} needs a decision`]);
  assert.deepEqual(w.timer, []);
});

test("a person takes the order over (any label, or closing the issue): the warnings stop", async () => {
  for (const act of [(i) => { i.labels = [{ name: "called-customer" }]; }, (i) => { i.state = "closed"; }]) {
    const w = new World();
    w.up.jobs = false;
    await w.buy();
    await w.pass(HOUR);
    act(w.issues[0]);
    await w.pass(2 * DAY);
    assert.equal(w.subjects(/has been waiting/).length, 1);
    assert.equal(w.timer.at(-1).status, 200);
  }
});

test("other payments on the account are never mentioned", async () => {
  const w = new World();
  const add = (id, invoice, status) => w.tx.set(id, { id, invoice, status, at: Date.now() });
  add("1", "INV-2041", "capturedPendingSettlement"); add("2", "", "settledSuccessfully");
  add("3", "M365-261227-AAAA", "voided"); add("4", "M365-261227-BBBB", "declined"); add("5", "GWS-261227-CCCC", "refundPendingSettlement"); add("6", "M365-261227-DDDD", "FDSPendingReview");
  await w.pass(2 * DAY);
  assert.deepEqual([w.mails.length, w.timer.length], [0, 0]);
});

test("a payment that was settled before anyone looked is still found", async () => {
  const w = new World();
  w.up.notify = false;
  const { id } = await w.buy();
  mock.timers.setTime(Date.now() + 9 * HOUR);      // the timer was off all night
  await w.pass(5 * MIN);
  assert.equal(w.record(id).status, "paid");
  assert.deepEqual(w.subjects(), [`[Checkout] Order ${id} started late: Authorize.net's message didn't arrive`]);
});

test("a captured payment without any stored order is reported, not dropped", async () => {
  const w = new World();
  w.up.notify = false;
  const { id } = await w.buy();
  w.kv.delete(`order:${id}`);
  await w.pass(2 * HOUR);
  assert.match(w.mails.at(-1).body.content, /no order with that number any more/);
});

test("a short outage of a check is no alarm; after an hour it is, once", async () => {
  const w = new World();
  await w.pass(HOUR);
  w.up.anet = false;
  const failedBefore = w.calls.filter((c) => c.includes("authorize.net")).length;
  await w.pass(100 * MIN);
  assert.ok(w.calls.filter((c) => c.includes("authorize.net")).length > failedBefore + 3, "it kept trying");
  assert.deepEqual([w.mails.length, w.timer.length], [0, 0]);
  await w.pass(3 * HOUR);
  assert.deepEqual(w.subjects(), ["[Checkout] The order watch can't do its checks"]);
  assert.equal(w.timer.at(-1).status, 503);
  w.up.anet = true;
  await w.pass(2 * HOUR);
  assert.equal(w.timer.at(-1).status, 200);
});

test("test orders are marked, missing settings are reported, only GET and HEAD are answered", async () => {
  const w = new World({ ANET_ENV: "sandbox" });
  w.up.jobs = false;
  await w.buy();
  await w.pass(HOUR);
  assert.ok(w.subjects().every((s) => s.endsWith("(test)")));
  assert.equal(await w.ask("HEAD"), 503);
  assert.equal(await w.ask("POST").catch(() => 405), 405);
  assert.equal(await new World({ ORDERS: "plain text" }).ask(), 503);
  assert.equal(await new World({ ANET_ENV: "" }).ask(), 503);
});

test("however often the address is called, the checks run once in four minutes", async () => {
  const w = new World();
  const kept = new Map();
  globalThis.caches = { default: {
    async match(k) { const e = kept.get(k.url); return e && e.until > Date.now() ? e.r.clone() : undefined; },
    async put(k, r) { kept.set(k.url, { r, until: Date.now() + 1000 * Number(/max-age=(\d+)/.exec(r.headers.get("Cache-Control"))[1]) }); },
  } };
  try {
    w.up.jobs = false;
    await w.buy();
    await w.pass(20 * MIN);
    const before = w.calls.length;
    mock.timers.setTime(Date.now() + 4 * MIN);
    for (let i = 0; i < 300; i++) assert.equal(await w.ask(), 503);
    assert.ok(w.calls.length - before <= 3, "one run");
    assert.equal(w.subjects(/waiting/).length, 1);
  } finally {
    delete globalThis.caches;
  }
});

test("called from everywhere all the time: storage and payments are looked at once an hour, and nobody is warned twice", async () => {
  for (const waiting of [false, true]) {
    const w = new World();
    w.up.jobs = !waiting;
    await w.buy();
    await w.pass(20 * MIN);
    const now = () => [w.lists, w.count("authorize.net"), w.count("kv "), w.mails.length];
    const before = now();
    await w.storm(2 * HOUR, 1000, waiting ? 503 : 200);
    const [lists, asked, writes, mails] = now().map((n, i) => n - before[i]);
    assert.ok(lists <= 3 && asked <= 9 && writes <= 6, JSON.stringify({ lists, asked, writes }));
    assert.equal(mails, 0);
    nothingTwice(w, 1);
  }
});

test("while a check fails it is tried again every 10 minutes, however often the address is called", async () => {
  const w = new World();
  w.up.anet = false; w.up.list = false;
  await w.storm(50 * MIN, 500, 200);
  assert.ok(w.lists >= 4 && w.lists <= 6 && w.count("authorize.net") >= 4 && w.count("authorize.net") <= 6, `${w.lists} ${w.count("authorize.net")}`);
  assert.ok(w.count("kv ") <= 13, `${w.count("kv ")} writes`);
});

test("the storage can't be listed (its daily limit): an order is still watched, and after an hour there is an alarm", async () => {
  const w = new World();
  w.up.jobs = false;
  await w.pass(10 * MIN);
  w.up.list = false;
  await w.pass(70 * MIN);                          // the list has been failing for a while when the order comes
  const { id } = await w.buy();
  await w.pass(3 * HOUR);
  assert.deepEqual(w.subjects(), [`[Checkout] Paid order ${id} has been waiting for 15 minutes`, "[Checkout] The order watch can't do its checks"]);
  assert.equal(w.timer.at(-1).status, 503);
});

test("warning steps: 15 minutes, 4 hours, 24 hours, then one a day", () => {
  assert.deepEqual([14 * MIN, 15 * MIN, 4 * HOUR - 1, 4 * HOUR, DAY - 1, DAY, 2 * DAY - 1, 2 * DAY, 5 * DAY].map(warningsDue), [0, 1, 1, 2, 2, 3, 3, 4, 7]);
});
