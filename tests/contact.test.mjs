// Node tests for the lead-form Function (functions/api/contact.js), LEAD FORMS v5 (2026-12-15).
// Run from the repo root: node --test tests/contact.test.mjs
// (Node 22.5+ for node:sqlite; no other dependencies. Microsoft login + Graph are mocked; every D1 database is a
// real SQLite database behind a D1-shaped adapter; the clock is mocked so retries, windows and purges can be tested.)
//
// Proves the owner's 2026-12-15 policy ("lead capture first"):
//   - no robot check of any kind: no token needed, Turnstile never called, the old honeypot drops nothing;
//   - the only requirement is a way to reply (email, or a phone number in any format); a typo'd email + phone is fine;
//   - every accepted submission is stored BEFORE the reply, and a Graph failure never loses it: it is retried and
//     delivered later (with a Delayed banner), and the health check turns red while it waits;
//   - spam is labeled after receipt, never dropped; tests and staging are labeled; only real leads are countable;
//   - duplicates (retries, double submits) send one notification; no-JavaScript posts work; extreme floods are
//     held into a digest and only a 5,000/day flood is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

// ---------------------------------------------------------------- clock
const realNow = Date.now;
let clockOffset = 0;                               // seconds; tests move time forward
Date.now = () => realNow() + clockOffset * 1000;
const advance = (sec) => { clockOffset += sec; };
const nowSec = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------- D1: a real SQLite database, D1-shaped
class FakeD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); this.fail = false; this.hang = false; }
  async check() {
    if (this.hang) await new Promise(() => {});    // a D1 call that never answers
    if (this.fail) throw new Error("D1_ERROR: storage unavailable (simulated outage)");
  }
  prepare(sql) {
    const self = this;
    const stmt = (args) => ({
      bind: (...a) => stmt(a),
      exec() { return { success: true, results: self.db.prepare(sql).all(...args).map((r) => ({ ...r })) }; },
      async first() { await self.check(); const r = this.exec().results; return r.length ? r[0] : null; },
      async run() { await self.check(); this.exec(); return { success: true }; },
      async all() { await self.check(); return this.exec(); },
    });
    return stmt([]);
  }
  async batch(stmts) {
    await this.check();
    this.db.exec("BEGIN");
    try { const out = stmts.map((s) => s.exec()); this.db.exec("COMMIT"); return out; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  rows(sql = "SELECT * FROM inquiry ORDER BY created") {
    try { return this.db.prepare(sql).all().map((r) => ({ ...r })); } catch (e) { return []; }
  }
}

// ---------------------------------------------------------------- upstream mocks
let world, sent, calls, logs;
function resetWorld() {
  // ts: Cloudflare siteverify's answer for a request body (an object, or "throw" / "hang" / "not-json"); tsSeen: the bodies
  world = { tokenStatus: 200, sendStatus: 202, sendStatusFor: null, sendThrows: false, ts: null, tsSeen: [] };
  sent = [];
  calls = [];
  logs = [];
}
resetWorld();
const realLog = console.log;
console.log = (...a) => { logs.push(a.join(" ")); };

globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push(url);
  if (url.startsWith("https://login.microsoftonline.com/")) {
    return new Response(JSON.stringify({ access_token: "graph-token" }), { status: world.tokenStatus });
  }
  if (url.startsWith("https://graph.microsoft.com/v1.0/users/")) {
    if (world.sendThrows) throw new Error("network down");
    const m = JSON.parse(String(init.body));
    const status = world.sendStatusFor ? world.sendStatusFor(m) : world.sendStatus;
    if (status === 202) {
      sent.push({ to: m.message.toRecipients.map((r) => r.emailAddress.address).join(","), subject: m.message.subject,
        html: m.message.body.content, replyTo: (m.message.replyTo || []).map((r) => r.emailAddress.address), saveToSentItems: m.saveToSentItems });
    }
    return new Response(null, { status });
  }
  if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify" && world.ts) {
    // Only tests that switch Turnstile on set world.ts; anywhere else a call falls through to the error below.
    const b = JSON.parse(String(init.body));
    world.tsSeen.push(b);
    const r = world.ts(b);
    if (r === "throw") throw new TypeError("fetch failed (simulated Cloudflare outage)");
    if (r === "hang") {
      return new Promise((_, rej) => init.signal.addEventListener("abort", () => {
        if (world.onTsAbort) world.onTsAbort();
        const e = new Error("The operation was aborted"); e.name = "AbortError"; rej(e);
      }));
    }
    if (r === "not-json") return new Response("<html>502 Bad Gateway</html>", { status: 502 });
    return new Response(JSON.stringify(r), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  throw new Error("unexpected fetch " + url);       // e.g. Turnstile siteverify while it is switched off: never called
};

const FN = new URL("../functions/api/contact.js", import.meta.url).href;
const { onRequestPost, onRequest } = await import(FN);

// ---------------------------------------------------------------- helpers
let seq = 0;
const uniq = () => (++seq).toString(36) + "x" + realNow().toString(36);
const newIp = () => { seq++; return `198.51.${Math.floor(seq / 250) % 250}.${(seq % 250) + 1}`; };

function envWith(db, over = {}) {
  // The daily statement (v5.7) is off here, so that every other test sees exactly the emails it is about; the v5.7 tests at
  // the end switch it on.
  return Object.assign({ MS_TENANT_ID: "tenant", MS_CLIENT_ID: "client", MS_CLIENT_SECRET: "secret",
    SEND_FROM: "info@prolinksystems.com", CONTACT_DB: db, CONTACT_STATEMENT: "off" }, over);
}
const DB = new FakeD1();
const ENV = envWith(DB);

function fields(over = {}) {
  const u = uniq();
  return Object.assign({
    first_name: "Dana", last_name: "Rivera", email: `dana.${u}@riveradental.net`, phone: "818-555-0100",
    company: "Rivera Dental Group", message: `We need help with Microsoft 365 (${u}).`, interest: "Managed IT Services",
    source_page: "contact", page_url: "https://prolinksystems.com/contact", submission_id: "sid-" + u, form_version: "20261215v5",
  }, over);
}

// Runs one request through the Function; waits for everything it handed to waitUntil (background work).
async function call(handler, request, env) {
  const pending = [];
  const res = await handler({ request, env, waitUntil: (p) => pending.push(p) });
  for (let i = 0; i < 20 && pending.length; i++) await Promise.all(pending.splice(0));
  return res;
}

async function post(body, { ip = newIp(), host = "prolinksystems.com", env = ENV, headers = {}, raw = false } = {}) {
  const h = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Mozilla/5.0 (Windows NT 10.0)", ...headers };
  if (ip) h["CF-Connecting-IP"] = ip;
  const request = new Request(`https://${host}/api/contact`, { method: "POST", headers: h,
    body: typeof body === "string" ? body : JSON.stringify(body) });
  const res = await call(onRequestPost, request, env);
  if (raw) return res;
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text, headers: res.headers };
}

async function get(path, { host = "prolinksystems.com", env = ENV, headers = {} } = {}) {
  const res = await call(onRequest, new Request(`https://${host}${path}`, { method: "GET", headers }), env);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text, headers: res.headers };
}

const notifications = () => sent.filter((m) => /New Contact Form Submission/.test(m.subject));
const confirmations = () => sent.filter((m) => /Your inquiry has been received/.test(m.subject));
const row = (db, ref) => db.rows().find((r) => r.ref === ref);
const fresh = (over = {}) => { const db = new FakeD1(); return { db, env: envWith(db, over) }; };
// Lets a sweep run again (sweeps are throttled per isolate: one per 20 s per host class).
const nextSweep = () => advance(21);
// A submission from its own company email domain (the per-domain confirmation limit then never applies by accident).
const comp = (over = {}) => { const u = uniq(); return fields(Object.assign({ email: `dana.${u}@clinic-${u}.net` }, over)); };

// ================================================================= the one requirement: a way to reply
test("a complete lead: stored, notified to info@ (unchanged subject), countable; without a form-page pass no visitor email (the default 'pass' mode), and the reply says so", async () => {
  resetWorld();
  const f = fields();
  const r = await post(f);
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.equal(r.json.received, true);
  assert.equal(r.json.countable, true);
  assert.equal(r.json.confirmation, false, "the page must not promise an email (it swaps in its data-noconfirm wording)");
  assert.match(r.json.refNumber, /^PLS-[A-Z0-9]{6}$/);
  const n = notifications();
  assert.equal(n.length, 1);
  assert.equal(n[0].subject, `New Contact Form Submission — Pro Link Systems Website [${r.json.refNumber}]`);
  assert.equal(n[0].to, "info@prolinksystems.com");
  assert.deepEqual(n[0].replyTo, [f.email]);
  assert.match(n[0].html, /New website inquiry — Dana Rivera/);
  assert.match(n[0].html, /How they found us/);
  assert.match(n[0].html, /No confirmation email was sent to this visitor<\/strong> \(only visitors whose browser used the form page get one/,
    "the default 'pass' mode (REL-20261218-G): the banner says why none was sent");
  // campaign routing is on by default since REL-20261218-E: the grey line says what the check is used for
  assert.match(n[0].html, /Pattern check \(used only to send clear automated campaigns to the separate digest; this one was delivered individually\): no automated signs/);
  assert.equal(payloadOf(DB, r.json.refNumber).cat, "B");
  assert.equal(confirmations().length, 0, "no email to the address the visitor typed");
  assert.equal(sent.length, 1, "exactly one email: the internal notification");
  const stored = row(DB, r.json.refNumber);
  assert.equal(stored.status, "sent");
  assert.equal(stored.kind, "lead");
  assert.equal(stored.confirm, "skipped:no-pass");
  assert.ok(!calls.some((u) => /challenges\.cloudflare\.com/.test(u)), "Turnstile is never called");
});

test("CONTACT_CONFIRM=on: the visitor gets the confirmation email again (pre-2026-12-18 behaviour); it never repeats the message", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  const f = fields();
  const r = await post(f, { env });
  assert.equal(r.json.success, true);
  assert.equal(r.json.confirmation, true);
  assert.equal(notifications().length, 1);
  assert.equal(confirmations().length, 1);
  assert.equal(confirmations()[0].to, f.email);
  assert.doesNotMatch(confirmations()[0].html, /Microsoft 365 \(/, "the confirmation never repeats the message");
  assert.equal(row(db, r.json.refNumber).confirm, "sent");
});

test("no robot check: no token, a junk token or an old page's Turnstile field are all accepted the same way", async () => {
  resetWorld();
  for (const extra of [{}, { "cf-turnstile-response": "garbage" }, { "cf-turnstile-response": "" }, { turnstile_token: "x".repeat(5000) }]) {
    const r = await post(fields(extra));
    assert.equal(r.status, 200);
    assert.equal(r.json.success, true);
  }
  assert.equal(notifications().length, 4);
  assert.ok(!calls.some((u) => /challenges\.cloudflare\.com/.test(u)));
});

test("a page opened before v5 (old script, no form_version): delivered as a normal lead, but success:false so the old script never sends contact details to Google", async () => {
  resetWorld();
  const old = fields();
  delete old.form_version;
  const r = await post(Object.assign(old, { "cf-turnstile-response": "" }));
  assert.equal(r.status, 200);
  assert.equal(r.json.received, true);
  assert.equal(r.json.success, false, "old scripts fire conversions + enhanced conversions only on success:true");
  assert.equal(r.json.countable, true, "still a real lead for reporting");
  assert.equal(notifications().length, 1);
  assert.equal(notifications()[0].subject, `New Contact Form Submission — Pro Link Systems Website [${r.json.refNumber}]`);
  assert.equal(r.json.confirmation, false);
  assert.equal(confirmations().length, 0, "an old page sends no form-page pass, so no confirmation");
  for (const v of ["20261208b", "", "x", "2026121"]) {
    const r2 = await post(fields({ form_version: v }));
    assert.equal(r2.json.success, false, "form_version " + JSON.stringify(v));
  }
  assert.equal((await post(fields({ form_version: "20270301" }))).json.success, true, "later versions count");
});

test("phone only (no email): accepted as a lead; the notification says to call; no reply-to, no confirmation", async () => {
  resetWorld();
  const r = await post(fields({ email: "", phone: "+44 20 7946 0958 ext. 12" }));
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.equal(r.json.confirmation, false);
  const n = notifications()[0];
  assert.deepEqual(n.replyTo, []);
  assert.match(n.html, /No usable email address/);
  assert.match(n.html, /\+44 20 7946 0958 ext\. 12/);
  assert.equal(confirmations().length, 0);
});

test("a typo'd email WITH a phone number is accepted (we can call); the notification shows what they typed", async () => {
  resetWorld();
  const r = await post(fields({ email: "dana@riveradental", phone: "(818) 555-0100 x204" }));
  assert.equal(r.status, 200);
  assert.equal(r.json.received, true);
  assert.match(notifications()[0].html, /they typed "dana@riveradental"/);
});

test("no way to reply (no email, no phone): 400 with a field message, nothing stored or sent", async () => {
  resetWorld();
  const before = DB.rows().length;
  const r1 = await post(fields({ email: "", phone: "" }));
  assert.equal(r1.status, 400);
  assert.equal(r1.json.received, false);
  assert.match(r1.json.errors.email, /email address or phone number/);
  const r2 = await post(fields({ email: "dana@riveradental", phone: "12" }));
  assert.equal(r2.status, 400);
  assert.match(r2.json.errors.email, /check your email address/);
  const r3 = await post({});                         // the release probe
  assert.equal(r3.status, 400);
  assert.equal(DB.rows().length, before);
  assert.equal(sent.length, 0);
});

test("name, company, message and dropdowns are optional; any phone format and personal email providers are accepted", async () => {
  resetWorld();
  const cases = [
    { first_name: "", last_name: "", company: "", message: "", interest: "", email: `x${uniq()}@gmail.com` },
    { email: `y${uniq()}@yahoo.com`, phone: "818.555.0100" },
    { email: `z${uniq()}@outlook.com`, phone: "+1 (818) 555-0100 ext 7" },
    { email: `w${uniq()}@icloud.com`, phone: "0044 7700 900123" },
    { email: `  v${uniq()}@Hotmail.com. `, phone: "" },                 // pasted with spaces and a full stop
    { email: `mailto:<u${uniq()}@aol.com>` },
  ];
  for (const c of cases) {
    const r = await post(fields(c));
    assert.equal(r.status, 200, JSON.stringify(c));
    assert.equal(r.json.success, true);
  }
  assert.match(notifications()[0].html, /\(no name given\)/);
});

test("an Ads-page form that sends 'name' (one field) is split into first and last name", async () => {
  resetWorld();
  const f = fields({ first_name: undefined, last_name: undefined, name: "Maria del Carmen Lopez", source_page: "managed-it-services" });
  delete f.first_name; delete f.last_name;
  const r = await post(f);
  assert.equal(r.status, 200);
  assert.match(notifications()[0].html, /New website inquiry — Maria del Carmen Lopez/);
});

// ================================================================= durability
test("Graph send failing: the visitor is still told it was received (it is stored), and nothing is lost", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  world.sendStatus = 503;
  const r = await post(fields(), { env });
  assert.equal(r.status, 200);
  assert.equal(r.json.received, true);
  const stored = row(db, r.json.refNumber);
  assert.equal(stored.status, "pending");
  assert.equal(stored.last_error, "send-503");
  assert.ok(stored.payload, "the submission is kept until it is delivered");
  assert.equal(notifications().length, 0);
  // Microsoft recovers; the next sweep (any request — here the health check) delivers it.
  world.sendStatus = 202;
  advance(31);
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.json.version, "2026-12-30-v5.7");
  assert.equal(notifications().length, 1);
  assert.equal(row(db, r.json.refNumber).status, "sent");
  assert.equal(row(db, r.json.refNumber).attempts, 2);
  assert.equal(confirmations().length, 1, "confirmation still goes out (under 2 hours late)");
});

test("Graph login failing for hours: health red at once (mail-login-rejected); delivery resumes with a Delayed banner; no late confirmation", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  world.tokenStatus = 401;
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true);
  assert.equal(row(db, r.json.refNumber).last_error, "token-401");
  advance(10 * 60);
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503, "the refused sign-in shows at once, not after 30 minutes");
  assert.equal(h.json.reason, "mail-login-rejected");
  assert.equal(h.json.queue.pending, 1);
  advance(25 * 60);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "mail-login-rejected", "the cause is named ahead of the delay it causes");
  assert.ok(h.json.queue.oldest_pending_min >= 30);
  // fixed 3 hours later
  advance(3 * 3600);
  world.tokenStatus = 200;
  h = await get("/api/contact?health=1", { env });
  assert.equal(notifications().length, 1);
  assert.match(notifications()[0].html, /Delayed delivery/);
  assert.equal(row(db, r.json.refNumber).confirm, "skipped:late");
  assert.equal(confirmations().length, 0);
  nextSweep();
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(h.json.queue.pending, 0);
});

test("a notification still failing after 7 days is marked failed; health stays red until someone resolves it", async () => {
  resetWorld();
  const { db, env } = fresh();
  world.sendStatus = 500;
  const r = await post(fields(), { env });
  for (let i = 0; i < 12; i++) { advance(24 * 3600 / 1.5); await get("/api/contact?health=1", { env }); }
  const stored = row(db, r.json.refNumber);
  assert.equal(stored.status, "failed");
  assert.ok(stored.payload, "never purged while undelivered");
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "delivery-failed");
  // Recovery (CONVENTIONS.md): fix the mail problem, then requeue in the D1 console; the next sweep delivers it.
  world.sendStatus = 202;
  db.db.exec("UPDATE inquiry SET status = 'pending', next_try = 0 WHERE status = 'failed'");
  nextSweep();
  await get("/api/contact?health=1", { env });          // answers from the state before its own sweep, then sweeps
  assert.equal(row(db, r.json.refNumber).status, "sent");
  assert.ok(notifications().some((m) => m.subject.includes(r.json.refNumber)));
  assert.match(notifications().find((m) => m.subject.includes(r.json.refNumber)).html, /Delayed/);
  assert.equal((await get("/api/contact?health=1", { env })).status, 200, "health green again on the next check");
});

test("health checks the Microsoft sign-in with no inquiry waiting: an expired secret turns it red; asked at most every 30 min", async () => {
  resetWorld();
  const { env } = fresh();
  const logins = () => calls.filter((u) => u.startsWith("https://login.microsoftonline.com/")).length;
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(h.json.login, "ok");
  assert.equal(logins(), 1);
  for (let i = 0; i < 5; i++) { advance(5 * 60); await get("/api/contact?health=1", { env }); }
  assert.equal(logins(), 1, "25 minutes of 5-minute checks: Microsoft asked once");
  // the client secret expires; nobody has written in
  world.tokenStatus = 401;
  advance(6 * 60);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "mail-login-rejected");
  assert.equal(h.json.queue.pending, 0, "no inquiry was needed to notice");
  // fixed: green within 5 minutes
  world.tokenStatus = 200;
  advance(5 * 60 + 1);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  // Microsoft unreachable or throttling (not a settings problem): reported, not red on its own
  for (const status of [500, 429]) {
    world.tokenStatus = status;
    advance(31 * 60);
    h = await get("/api/contact?health=1", { env });
    assert.equal(h.status, 200, "token " + status);
    assert.equal(h.json.login, "unreachable");
  }
  // D1 down: still store-unavailable (no sign-in attempted)
  const before = logins();
  const down = fresh();
  down.db.fail = true;
  h = await get("/api/contact?health=1", { env: down.env });
  assert.equal(h.json.reason, "store-unavailable");
  assert.equal(logins(), before);
});

test("sign-in check: a burst of simultaneous checks asks Microsoft once; a new secret is checked at once; nothing secret leaks", async () => {
  resetWorld();
  const { db, env } = fresh();
  const logins = () => calls.filter((u) => u.startsWith("https://login.microsoftonline.com/")).length;
  const burst = () => Promise.all(Array.from({ length: 25 }, () => get("/api/contact?health=1", { env })));
  for (const h of await burst()) {
    assert.equal(h.status, 200);
    assert.ok(["ok", "checking"].includes(h.json.login), h.json.login);
    assert.ok(!/tenant|client|secret|graph-token/.test(h.text), "no credentials or token in the reply");
  }
  assert.equal(logins(), 1, "25 checks at once: Microsoft asked once");
  advance(31 * 60);                                    // the cached answer expires in the middle of a burst
  for (const h of await burst()) assert.equal(h.json.login, "ok");
  assert.equal(logins(), 2, "still one sign-in per expiry");
  // a new (mistyped) secret is checked on the next check, not after the old secret's cached "ok" runs out
  world.tokenStatus = 401;
  let h = await get("/api/contact?health=1", { env: Object.assign({}, env, { MS_CLIENT_SECRET: "secret-2" }) });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "mail-login-rejected");
  world.tokenStatus = 200;                             // corrected secret: green on the next check
  h = await get("/api/contact?health=1", { env: Object.assign({}, env, { MS_CLIENT_SECRET: "secret-3" }) });
  assert.equal(h.status, 200);
  assert.equal(h.json.login, "ok");
  assert.equal(logins(), 4);
  // each real sign-in check is logged by outcome and error code only; the database keeps a fingerprint, never the secret
  const lines = logs.filter((l) => l.includes('"outcome":"health-login"'));
  assert.equal(lines.length, 4);
  assert.ok(lines.some((l) => l.includes('"code":"token-401"')));
  assert.ok(!lines.some((l) => /secret|graph-token/.test(l)));
  assert.ok(!db.rows("SELECT k, v FROM contact_state").some((r) => /secret|tenant|client/.test(r.k + " " + r.v)));
});

test("held inquiries whose hourly digest keeps failing turn health red after 2 hours; green once the digest goes out", async () => {
  resetWorld();
  const { db, env } = fresh();
  const ip = newIp();
  for (let i = 0; i < 10; i++) await post(fields(), { env, ip });
  world.sendStatusFor = (m) => (/^\[HELD\]/.test(m.message.subject) ? 503 : 202);   // e.g. a mailbox rule or size limit
  await post(fields(), { env, ip });
  await post(fields(), { env, ip });
  assert.equal(db.rows().filter((r) => r.status === "held").length, 2);
  let h;
  for (let i = 0; i < 7; i++) { advance(15 * 60); h = await get("/api/contact?health=1", { env }); }
  assert.equal(h.status, 200, "1 h 45 min: within the digest's own retry window");
  advance(20 * 60);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "held-undelivered");
  assert.equal(h.json.queue.held, 2);
  assert.ok(h.json.queue.oldest_held_min >= 120);
  // the digest goes through on the next hourly attempt -> green
  world.sendStatusFor = null;
  advance(3600);
  await get("/api/contact?health=1", { env });
  nextSweep();
  h = await get("/api/contact?health=1", { env });
  assert.equal(db.rows().filter((r) => r.status === "held").length, 0);
  assert.equal(h.status, 200);
});

test("Microsoft refusing the visitor's address as reply-to (400): sent again without reply-to, not lost", async () => {
  resetWorld();
  world.sendStatusFor = (m) => (m.message.replyTo ? 400 : 202);
  const r = await post(fields());
  assert.equal(r.json.received, true);
  assert.equal(notifications().length, 1);
  assert.deepEqual(notifications()[0].replyTo, []);
  assert.equal(row(DB, r.json.refNumber).status, "sent");
});

test("a delivery attempt that died mid-way (lease expired) is taken over by a later sweep", async () => {
  resetWorld();
  const { db, env } = fresh();
  const r = await post(fields(), { env });
  db.db.prepare("UPDATE inquiry SET status = 'sending', lease = ?1 WHERE ref = ?2").run(nowSec() - 1, r.json.refNumber);
  nextSweep();
  await get("/api/contact?health=1", { env });
  assert.equal(notifications().length, 2, "re-sent: a duplicate is better than a lost lead");
  assert.equal(row(db, r.json.refNumber).status, "sent");
});

test("D1 down: the notification is sent directly (received, no confirmation); D1 AND Microsoft down: a clear 503", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  db.fail = true;
  const r = await post(fields(), { env });
  assert.equal(r.status, 200);
  assert.equal(r.json.received, true);
  assert.equal(r.json.confirmation, false);
  assert.equal(notifications().length, 1);
  assert.match(notifications()[0].html, /database was unavailable/);
  world.sendStatus = 503;
  const r2 = await post(fields(), { env });
  assert.equal(r2.status, 503);
  assert.equal(r2.json.received, false);
  assert.match(r2.json.message, /1-800-890-6133/);
  world.sendStatus = 202;
});

test("D1 hanging (slower than its time limit) counts as down: delivered directly, the visitor isn't kept waiting", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_DB_TIMEOUT_MS: "50" });
  await post(fields(), { env });                    // creates the tables
  resetWorld();
  db.hang = true;
  const t0 = realNow();
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true);
  assert.equal(notifications().length, 1);
  assert.ok(realNow() - t0 < 3000);
});

test("no D1 binding at all: direct delivery; neither D1 nor mail configured: 503 with the plain call-or-email message", async () => {
  resetWorld();
  const env = envWith(undefined);
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true);
  assert.equal(notifications().length, 1);
  const r2 = await post(fields(), { env: {} });
  assert.equal(r2.status, 503);
  assert.equal(r2.json.received, false);
  assert.equal(r2.json.reason, "not-configured");
  assert.match(r2.json.message, /1-800-890-6133/);
  assert.match(r2.json.message, /info@prolinksystems\.com/);
  assert.doesNotMatch(r2.json.message, /configur/i, "visitors never see the technical cause");
  // Without JavaScript: the same message on a page that keeps what they typed.
  const f3 = fields({ first_name: "Dana" });
  delete f3.submission_id;
  const r3 = await call(onRequestPost, new Request("https://prolinksystems.com/api/contact", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", "CF-Connecting-IP": newIp() },
    body: new URLSearchParams(f3).toString() }), {});
  assert.equal(r3.status, 503);
  const page3 = await r3.text();
  assert.match(page3, /1-800-890-6133/);
  assert.match(page3, /value="Dana Rivera"/);   // what they typed comes back in a form they can send again
  assert.doesNotMatch(page3, /configur/i);
});

test("mail settings missing but D1 bound: the submission is stored (received) and health says why it is red", async () => {
  resetWorld();
  const db = new FakeD1();
  const env = { CONTACT_DB: db };
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true);
  assert.equal(row(db, r.json.refNumber).status, "pending");
  assert.equal(row(db, r.json.refNumber).last_error, "not-configured");
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "mail-not-configured");
});

// ================================================================= duplicates
test("the same submission_id again (a retry after a network error): same reference, one notification", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: "on" });
  const f = fields();
  const a = await post(f, { env });
  const b = await post(Object.assign({}, f, { message: f.message }), { env });
  assert.equal(b.status, 200);
  assert.equal(b.json.refNumber, a.json.refNumber);
  assert.equal(b.json.success, true);
  assert.equal(notifications().length, 1);
  assert.equal(confirmations().length, 1);
});

test("the same content within 10 minutes without an id (two tabs, a no-JavaScript resend): same reference", async () => {
  resetWorld();
  const f = fields();
  delete f.submission_id;
  const a = await post(f);
  advance(120);
  const b = await post(f);
  assert.equal(b.json.refNumber, a.json.refNumber);
  assert.equal(notifications().length, 1);
});

test("the same content after 10 minutes is a new inquiry whose notification names the earlier reference", async () => {
  resetWorld();
  const f = fields();
  const a = await post(f);
  advance(11 * 60);
  const b = await post(Object.assign({}, f, { submission_id: "sid-again-" + uniq() }));
  assert.notEqual(b.json.refNumber, a.json.refNumber);
  assert.equal(notifications().length, 2);
  assert.match(notifications()[1].html, new RegExp("sent earlier as Ref " + a.json.refNumber));
});

// ================================================================= spam: labeled, never dropped
test("the old honeypot field (a cached page) is a spam signal: delivered as [SUSPECTED SPAM], no confirmation, not countable", async () => {
  resetWorld();
  const r = await post(fields({ botcheck: "on" }));
  assert.equal(r.status, 200);
  assert.equal(r.json.received, true);
  assert.equal(r.json.success, false, "old cached page scripts fire conversions only on success:true");
  assert.equal(r.json.countable, false);
  assert.equal(r.json.confirmation, false);
  const n = notifications()[0];
  assert.match(n.subject, /^\[SUSPECTED SPAM\] New Contact Form Submission — Pro Link Systems Website \[PLS-/);
  assert.match(n.html, /Possible spam/);
  assert.match(n.html, /hidden field/);
  assert.equal(confirmations().length, 0);
});

test("an SEO pitch with links is labeled suspected; a real inquiry with one link to their own site is a normal lead", async () => {
  resetWorld();
  const spam = await post(fields({ message: "We offer SEO services and backlinks to get you on the first page of Google: https://a.example/x https://b.example/y" }));
  assert.equal(spam.json.countable, false);
  const real = await post(fields({ message: "Our office server is failing, see our site https://riveradental.net for locations.", company: "riveradental.com" }));
  assert.equal(real.json.countable, true);
  assert.equal(notifications().filter((m) => /^\[SUSPECTED SPAM\]/.test(m.subject)).length, 1);
});

test("random-string bot fields are labeled; names like McDonald or DeShawn are not", async () => {
  resetWorld();
  const bot = await post(fields({ first_name: "pDKcTzVXfWbE", last_name: "HVkrjLUzXmQa", message: "kJhGfDsAqWeRtY" }));
  assert.equal(bot.json.countable, false);
  const human = await post(fields({ first_name: "DeShawn", last_name: "McDonald", company: "MacKenzie LLP" }));
  assert.equal(human.json.countable, true);
});

test("a link in the name or phone field: no confirmation is sent (it would carry the link), still a delivered lead", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: "on" });
  const r = await post(fields({ company: "Visit www.cheap-deals.example now" }), { env });
  assert.equal(r.json.received, true);
  assert.equal(r.json.confirmation, false);
  assert.equal(notifications().length, 1);
  assert.match(notifications()[0].html, /No confirmation email was sent/);
  assert.equal(confirmations().length, 0);
});

// ================================================================= pattern check: OBSERVATION ONLY (2026-12-18)
// Synthetic look-alikes of the campaigns seen 2026-12-16..18 (no real addresses: every domain is fictional).
const shadowOf = (db, ref) => (JSON.parse(row(db, ref).payload || "{}").shadow || null);
const BOT_TEXT = ["Hola, quería saber su precio", "Hallo, ich wollte Ihren Preis wissen", "Ciao, volevo sapere il vostro prezzo",
  "Bonjour, je voulais connaître votre prix", "Hej, jeg ville gerne vide jeres pris"];
// A direct POST (no form script: no form_version, no submission_id) like the 12/18 wave.
// Like the real wave: a handful of addresses reused under different made-up names.
function tefgm(i, over = {}) {
  const n = ["Alex", "Jordan", "Casey", "Riley", "Morgan"][i % 5];   // invented names, not the real bots' input
  return Object.assign({ first_name: n + "TefGM", last_name: n + "TefGM", email: `user${i % 4}@mail${i % 4}.fictional-isp.net`,
    company: "google", message: BOT_TEXT[i % BOT_TEXT.length], firm_size: "1-10", source_page: "contact",
    page_url: "https://prolinksystems.com/contact" }, over);
}
const strip = (j) => JSON.stringify(j).replace(/PLS-[A-Z0-9]{6}/g, "REF");

test("pattern check, with CONTACT_ROUTE=off: a TefGM-style burst is recorded as likely-automated, yet stored, delivered, held and answered EXACTLY as with the check off", async () => {
  // (With routing on, the default since REL-20261218-E, the same burst goes to the suspected-automated digest:
  // see the CONTACT_ROUTE=signature tests. Here routing is off, so the check is observation only.)
  const runs = {};
  for (const mode of ["on", "off"]) {
    resetWorld();
    const { db, env } = fresh(mode === "off" ? { CONTACT_SHADOW: "off", CONTACT_ROUTE: "off" } : { CONTACT_ROUTE: "off" });
    const out = [];
    for (let i = 0; i < 14; i++) { out.push((await post(tefgm(i), { ip: "203.0.113.90", env })).json); advance(60); }
    runs[mode] = { db, out, mails: sent.map((m) => m.subject.replace(/PLS-[A-Z0-9]{6}/g, "REF")),
      rows: db.rows().map((r) => [r.kind, r.status, r.confirm, r.spam, r.reasons].join("|")) };
  }
  // Observation only: the replies, stored labels, holds, confirmations and emails are identical.
  assert.deepEqual(runs.on.out.map(strip), runs.off.out.map(strip));
  assert.deepEqual(runs.on.rows, runs.off.rows);
  assert.deepEqual(runs.on.mails, runs.off.mails);
  assert.ok(runs.on.out.every((j) => j.received === true));
  assert.equal(runs.on.db.rows().filter((r) => r.confirm === "skipped:held").length, 4, "the existing flood rule still holds #11-#14");
  // ...but the stored record says what a stricter check would have said, from the very first one.
  const verdicts = runs.on.out.map((j) => shadowOf(runs.on.db, j.refNumber));
  assert.ok(verdicts.every((v) => v.verdict === "likely-automated"), JSON.stringify(verdicts.map((v) => v.verdict)));
  assert.ok(verdicts[0].reasons.includes("known-campaign:tefgm"));
  assert.ok(verdicts[0].reasons.includes("no-form-script"));
  assert.ok(verdicts[13].reasons.includes("many-identities-one-network"));
  assert.ok(verdicts[13].reasons.includes("one-address-several-names"));
  assert.ok(verdicts[13].reasons.includes("burst-6+/h"));
  assert.deepEqual(Object.keys(verdicts[0]).sort(), ["content", "identity", "kinds", "lookup", "reasons", "score", "t", "v", "verdict"], "no personal data in the record");
  assert.equal(verdicts[0].t, "", "a message too short to be a template gets no fingerprint");
  assert.equal(runs.off.out.map((j) => shadowOf(runs.off.db, j.refNumber)).filter(Boolean).length, 0, "CONTACT_SHADOW=off records nothing");
  const m = runs.on.db.rows("SELECT k, n FROM contact_metric WHERE k LIKE 'prod:s:shadow:%'");
  assert.deepEqual(m.map((r) => [r.k, r.n]), [["prod:s:shadow:likely-automated:lead", 14]]);
  const fp = shadowOf(runs.on.db, (await post(fields({ message: "We are looking for a managed IT provider for our 25-person accounting office." }),
    { env: envWith(runs.on.db) })).json.refNumber).t;
  assert.match(fp, /^[0-9a-z]{1,7}$/, "only a short text fingerprint, never the text");
});

test("pattern check: the other 12/16-18 campaigns (link spam, 'scam service' links in the name) are flagged too", async () => {
  resetWorld();
  const { db, env } = fresh();
  // link spam: one copy is only "possible" (links + a spam word + no form script = 4 < 5); the same text from other
  // senders and networks makes it a campaign
  const spamText = "Лучшие предложения недели для вашего бизнеса, скидки до 70% https://a.fictional.ru/1 https://b.fictional.ru/2 " +
    "https://c.fictional.ru/3 casino bonus";
  const linkSpam = [];
  for (let i = 0; i < 3; i++) {
    linkSpam.push(await post({ first_name: ["Ivan", "Oleg", "Pavel"][i], email: `promo${i}@fictional-mailer${i}.net`, source_page: "contact",
      message: spamText }, { env }));
    advance(700);                                               // past the 10-minute duplicate window
  }
  assert.deepEqual(linkSpam.map((r) => shadowOf(db, r.json.refNumber).verdict), ["possible", "likely-automated", "likely-automated"]);
  assert.ok(shadowOf(db, linkSpam[2].json.refNumber).reasons.includes("same-text-other-senders"));
  const scam = await post({ first_name: "SCAM SERVICE 24/7 https://myxa.cc", last_name: "myxa", email: "x1@fictional-temp.net",
    source_page: "contact", message: "Contact us" }, { env });
  assert.equal(shadowOf(db, scam.json.refNumber).verdict, "likely-automated");
  // the same "scam service" text sent through the real form script is only "possible" (one family of evidence)
  const viaForm = await post(fields({ first_name: "SCAM SERVICE 24/7 https://myxa.cc", last_name: "", message: "Contact us" }), { env });
  assert.equal(shadowOf(db, viaForm.json.refNumber).verdict, "possible");
  assert.ok([...linkSpam, scam, viaForm].every((r) => r.json.received === true));
});

test("pattern check: real-looking inquiries are never 'likely-automated' (personal email, phone only, blank fields, no JavaScript, shared office, VPN, other languages, unusual names)", async () => {
  resetWorld();
  const { db, env } = fresh();
  const refs = [];
  const add = async (body, opts) => { const r = await post(body, Object.assign({ env }, opts)); assert.equal(r.json.received, true); refs.push(r.json.refNumber); return r; };
  await add(fields({ first_name: "", last_name: "", company: "", message: "", interest: "", email: `pat.${uniq()}@gmail.com` }));
  await add(fields({ email: "", phone: "(818) 555-0142" }));                                   // phone only
  await add(fields({ message: "help" }));                                                          // very short
  await add(fields({ message: "Necesitamos soporte de TI para nuestra oficina en Glendale, 12 empleados." }));
  await add(fields({ first_name: "DeShawn", last_name: "McDonald", company: "MacKenzie LLP" }));
  await add(fields({ first_name: "Nguyễn", last_name: "Thị Minh Khai", company: "Ánh Dương Dental" }));
  await add(fields({ message: "Our server keeps crashing, see https://riveradental.net/locations for our offices." }));
  const noJs = fields(); delete noJs.form_version; delete noJs.submission_id;                       // JavaScript off
  await add(noJs);
  // five colleagues from one office network within the hour, JavaScript off (worst case for network signals)
  for (let i = 0; i < 5; i++) {
    const f = fields({ first_name: ["Ana", "Ben", "Cy", "Dee", "Eli"][i], email: `${i}.${uniq()}@sameoffice-law.com` });
    delete f.form_version; delete f.submission_id;
    await add(f, { ip: "192.0.2.50" }); advance(30);
  }
  // a VPN / Tor exit that a bot burst is also using: the person's own submission still needs evidence in itself
  for (let i = 0; i < 8; i++) { await post(tefgm(i), { ip: "192.0.2.99", env }); advance(20); }
  const vpn = fields({ message: "We need a quote for 20 laptops and Microsoft 365." }); delete vpn.form_version; delete vpn.submission_id;
  await add(vpn, { ip: "192.0.2.99" });
  // the same person sends again under a shorter name
  const email = `jo.${uniq()}@outlook.com`;
  await add(fields({ first_name: "Josephine", last_name: "Park", email }));
  await add(fields({ first_name: "Jo", last_name: "Park", email, message: "Following up on my earlier message." }));
  const verdicts = refs.map((r) => shadowOf(db, r));
  assert.equal(verdicts.filter((v) => v.verdict === "likely-automated").length, 0, JSON.stringify(verdicts));
  assert.equal(verdicts.slice(0, 7).filter((v) => v.verdict !== "none").length, 0, "plain inquiries: no signals at all");
  assert.equal(shadowOf(db, refs[refs.length - 3]).verdict, "possible", "the VPN case is visible as 'possible' for review, never more");
});

test("pattern check failure, error or timeout never affects the submission (fails open, records 'unavailable')", async () => {
  // 1) the classifier itself throws
  resetWorld();
  let { db, env } = fresh({ CONTACT_SHADOW: "test-error" });
  let r = await post(fields(), { env });
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.equal(notifications().length, 1);
  assert.equal(shadowOf(db, r.json.refNumber).verdict, "unavailable");
  assert.match(notifications()[0].html, /Pattern check \([^)]*\): not available this time/);
  assert.equal(payloadOf(db, r.json.refNumber).cat, "B", "no verdict, no routing");
  // 2) its D1 lookup fails, or 3) never answers: the reply is not delayed beyond the 300 ms limit
  for (const mode of ["throw", "hang"]) {
    for (const route of ["off", undefined]) {
      resetWorld();
      class LookupTrouble extends FakeD1 {
        prepare(sql) {
          if (!/AS fn, json_extract/.test(sql)) return super.prepare(sql);
          const bad = { bind: () => bad, async all() { if (mode === "hang") await new Promise(() => {}); throw new Error("D1_ERROR: simulated"); } };
          return bad;
        }
      }
      const db2 = new LookupTrouble();
      const env2 = envWith(db2, route ? { CONTACT_ROUTE: route } : {});
      const t0 = realNow();
      const r2 = await post(tefgm(1), { env: env2 });
      const ms = realNow() - t0;
      assert.equal(r2.status, 200, mode);
      assert.equal(r2.json.received, true);
      const v = shadowOf(db2, r2.json.refNumber);
      assert.equal(v.lookup, "unavailable", mode);
      assert.equal(v.verdict, "likely-automated", "content + identity + origin still work without the lookup");
      assert.ok(ms < 1500, `${mode}: ${ms} ms`);
      if (route === "off") {
        assert.equal(notifications().length, 1);
        assert.equal(row(db2, r2.json.refNumber).status, "sent");
      } else assert.equal(payloadOf(db2, r2.json.refNumber).cat, "C", "a signature needs no lookup: the campaign is still routed (default)");
    }
  }
  // 4) D1 down: delivered directly; the check runs without history
  resetWorld();
  ({ db, env } = fresh());
  db.fail = true;
  r = await post(fields(), { env });
  assert.equal(r.json.received, true);
  assert.match(notifications()[0].html, /Pattern check \([^)]*\): no automated signs/);
});

test("SIMULATION (CONTACT_ROUTE=off, the v5.2 flood rule): a genuine inquiry arriving mid-flood is stored and notified at once, individually; the flood goes to the hourly digest; nothing is lost", async () => {
  // With routing on (the default since REL-20261218-E) a signature flood goes to the suspected-automated digest
  // instead and does not count towards the network's flood rule: FALSE-POSITIVE VALIDATION, cases S11 and S12.
  resetWorld();
  const { db, env } = fresh({ CONTACT_ROUTE: "off" });
  const bots = [];
  for (let i = 0; i < 15; i++) { bots.push((await post(tefgm(i), { ip: "203.0.113.66", env })).json); advance(40); }
  const before = notifications().length;
  const t0 = realNow();
  const genuine = await post(fields({ first_name: "Maria", last_name: "Lopez", company: "Lopez CPA", message: "Our email is down, can someone call me?" }),
    { ip: "198.18.0.25", env });
  const ms = realNow() - t0;
  assert.equal(genuine.json.success, true);
  assert.equal(genuine.json.confirmation, false);
  const mine = notifications().slice(before).filter((m) => m.subject.includes(genuine.json.refNumber));
  assert.equal(mine.length, 1, "its own notification, sent during its own request");
  assert.doesNotMatch(mine[0].subject, /HELD|SUSPECTED/);
  assert.equal(row(db, genuine.json.refNumber).status, "sent");
  assert.equal(shadowOf(db, genuine.json.refNumber).verdict, "none");
  assert.ok(ms < 1000, `answered in ${ms} ms`);
  for (let i = 15; i < 30; i++) { bots.push((await post(tefgm(i), { ip: "203.0.113.66", env })).json); advance(40); }
  // same network as the bots (a shared VPN exit): the EXISTING flood rule holds it, but it is stored whole and
  // listed in the next hourly digest with its reference and contact details.
  const sameNet = await post(fields({ first_name: "Sam", last_name: "Ortiz", message: "Need IT support for 8 people." }), { ip: "203.0.113.66", env });
  assert.equal(sameNet.json.received, true);
  assert.equal(row(db, sameNet.json.refNumber).status, "held");
  assert.ok(JSON.parse(row(db, sameNet.json.refNumber).payload).f.email, "kept in full until delivered");
  // The first held bot went out in a digest during the burst; at most one digest an hour, so the rest (and the
  // person on the bots' network) arrive in the next one: the longest wait is about an hour.
  let digests = sent.filter((m) => /^\[HELD\]/.test(m.subject));
  assert.equal(digests.length, 1);
  advance(3601);
  await get("/api/contact?health=1", { env });
  digests = sent.filter((m) => /^\[HELD\]/.test(m.subject));
  assert.equal(digests.length, 2, "two digest emails for a 30-submission flood");
  assert.match(digests[1].html, new RegExp(sameNet.json.refNumber));
  assert.match(digests[1].html, /Sam Ortiz/);
  assert.match(digests[1].html, /pattern check \(observation only\): looks automated/);
  const samLine = digests[1].html.split("<tr>").find((t) => t.includes(sameNet.json.refNumber));
  assert.doesNotMatch(samLine, /looks automated/, "the person is not flagged although they share the bots' network");
  assert.equal(notifications().length, 10 + 1, "10 bot notifications (the first hour's allowance) + the genuine one");
  assert.equal(db.rows().length, 32, "every submission stored");
  assert.ok(db.rows().every((r) => r.status === "sent"), "all delivered, individually or in a digest");
  assert.equal(confirmations().length, 0, "no email to any typed address");
});

test("pattern check cost: hostile 20,000-character texts and a full 100-row history keep each reply fast", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_IP_HOUR_MAX: "1000" });
  const hostile = ["x".repeat(20000), "\n".repeat(19999) + "x", ("a@".repeat(5000)), (" \t".repeat(10000)),
    "Firm size:".repeat(2000), "https://".repeat(2500), "aA".repeat(10000)];
  for (let i = 0; i < 100; i++) await post(fields({ message: hostile[i % hostile.length] + i }), { env, ip: "192.0.2." + (i % 3 + 1) });
  let worst = 0;
  for (const m of hostile) {
    const t0 = realNow();
    const r = await post(fields({ message: m }), { env, ip: "192.0.2.1" });
    worst = Math.max(worst, realNow() - t0);
    assert.equal(r.json.received, true);
  }
  assert.ok(worst < 400, `worst reply ${worst} ms`);
});

// ================================================================= tests and staging
test("an @prolinksystems.com sender is an internal [TEST]: delivered, confirmed to that address, not countable", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: "on" });
  const r = await post(fields({ email: "staff.test@prolinksystems.com" }), { env });
  assert.equal(r.json.countable, false);
  assert.match(notifications()[0].subject, /^\[TEST\] /);
  assert.equal(confirmations().length, 1);
  const r2 = await post(fields({ test: "1" }), { env });
  assert.equal(r2.json.countable, false);
  assert.match(notifications()[1].html, /pls_test=1/);
  assert.equal(confirmations().length, 1, "a test to an outside address gets no confirmation");
});

test("a preview / staging host: [STAGING], never countable, confirmations only to @prolinksystems.com, never to reserved domains", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  const a = await post(fields({ email: `synthetic.${uniq()}@example.com` }), { host: "lead-forms-v5.plsmain.pages.dev", env });
  assert.equal(a.json.countable, false);
  assert.equal(a.json.success, false);
  assert.match(notifications()[0].subject, /^\[STAGING\] /);
  assert.match(notifications()[0].html, /lead-forms-v5\.plsmain\.pages\.dev/);
  assert.equal(confirmations().length, 0);
  await post(fields({ email: "qa@prolinksystems.com" }), { host: "lead-forms-v5.plsmain.pages.dev", env });
  assert.equal(confirmations().length, 1);
  // staging rows are never processed by production sweeps (and vice versa)
  assert.equal(row(db, a.json.refNumber).hostc, "stage");
});

test("a reserved test domain on production is accepted and delivered but never mailed a confirmation", async () => {
  resetWorld();
  const r = await post(fields({ email: `qa.${uniq()}@example.com` }));
  assert.equal(r.json.received, true);
  assert.equal(r.json.confirmation, false);
  assert.equal(confirmations().length, 0);
});

// ================================================================= confirmations
test("one confirmation per address per 24 h (an address seen in another recent submission gets none); without that lookup, at most 2 per address per day; every inquiry is still delivered", async () => {
  resetWorld();
  let { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  const email = `repeat.${uniq()}@riveradental.net`;
  const refs = [];
  for (let i = 0; i < 3; i++) refs.push((await post(fields({ email }), { env })).json);
  assert.equal(notifications().length, 3);
  assert.equal(confirmations().length, 1);
  assert.deepEqual(refs.map((j) => j.confirmation), [true, false, false], "the page promises an email only when one was sent");
  assert.deepEqual(refs.map((j) => row(db, j.refNumber).confirm), ["sent", "skipped:repeat-target", "skipped:repeat-target"]);
  // No lookup (pattern check off): the per-address cap alone.
  resetWorld();
  ({ db, env } = fresh({ CONTACT_CONFIRM: "on", CONTACT_SHADOW: "off" }));
  for (let i = 0; i < 3; i++) await post(fields({ email }), { env });
  assert.equal(notifications().length, 3);
  assert.equal(confirmations().length, 2);
  // Staff tests (our own domain) are exempt from the repeat rule; the per-address cap still applies.
  resetWorld();
  ({ db, env } = fresh({ CONTACT_CONFIRM: "on" }));
  for (let i = 0; i < 3; i++) await post(fields({ email: "qa.tester@prolinksystems.com" }), { env });
  assert.equal(notifications().length, 3);
  assert.equal(confirmations().length, 2);
});

// ================================================================= abuse (extreme only)
test("CONTACT_CONFIRM: every plain 'off' word stops confirmations; unset or unknown values mean the default ('pass': none without a form-page pass); the reply never promises an email then", async () => {
  for (const v of [undefined, "", "off", "OFF", "0", "no", "none", "disabled", "yes", "true", "1", "onn"]) {
    resetWorld();
    const { db, env } = fresh(v === undefined ? {} : { CONTACT_CONFIRM: v });
    const r = await post(fields(), { env });
    assert.equal(r.json.received, true, String(v));
    assert.equal(r.json.success, true, String(v));
    assert.equal(r.json.confirmation, false, `CONTACT_CONFIRM=${v}: no "check your inbox" on the page`);
    assert.equal(notifications().length, 1);
    assert.equal(confirmations().length, 0);
    const off = ["off", "OFF", "0", "no", "none", "disabled"].includes(v);
    assert.equal(row(db, r.json.refNumber).confirm, off ? "skipped:disabled" : "skipped:no-pass", String(v));
  }
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: " On " });
  assert.equal((await post(fields(), { env })).json.confirmation, true, "trimmed, case-insensitive 'on'");
  assert.equal(confirmations().length, 1);
});

test("switched off between storing and delivering: a stored 'pending' confirmation is not sent", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  world.sendStatus = 503;                                   // stored while on, delivery fails
  const r = await post(fields(), { env });
  assert.equal(row(db, r.json.refNumber).confirm, "pending");
  world.sendStatus = 202;
  env.CONTACT_CONFIRM = "off";                              // the operator turns confirmations off (emergency stop)
  advance(31);
  await get("/api/contact?health=1", { env });
  assert.equal(notifications().length, 1);
  assert.equal(confirmations().length, 0);
  assert.equal(row(db, r.json.refNumber).confirm, "skipped:disabled");
});

test("more than 10 an hour from one IP: the extra ones are held and sent as ONE digest; nothing is discarded", async () => {
  resetWorld();
  // (the confirmation limits are raised here so this test sees the flood rule alone)
  const { db, env } = fresh({ CONTACT_CONFIRM: "on", CONTACT_CONFIRM_HOUR_MAX: "100", CONTACT_CONFIRM_DAY_MAX: "100",
    CONTACT_CONFIRM_NET_MAX: "100", CONTACT_CONFIRM_DOMAIN_MAX: "100" });
  const ip = "203.0.113.77";
  const refs = [];
  for (let i = 0; i < 12; i++) refs.push((await post(fields(), { ip, env })).json);
  assert.ok(refs.every((j) => j.received === true), "every one is received");
  assert.equal(notifications().length, 10);
  assert.equal(db.rows().filter((r) => r.status === "held").length, 2);
  // the next sweep (any request after 20 s; here the health check) sends ONE digest with both
  nextSweep();
  await get("/api/contact?health=1", { env });
  let digests = sent.filter((m) => /\[HELD\]/.test(m.subject));
  assert.equal(digests.length, 1);
  assert.match(digests[0].subject, /^\[HELD\] 2 website inquiries held during heavy traffic/);
  assert.match(digests[0].html, new RegExp(refs[11].refNumber));
  assert.equal(db.rows().filter((r) => r.status === "held").length, 0);
  // one more from the same network: held, and listed in the NEXT digest (at most one an hour)
  const more = (await post(fields(), { ip, env })).json;
  nextSweep();
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /\[HELD\]/.test(m.subject)).length, 1);
  assert.equal(row(db, more.refNumber).status, "held");
  advance(3601);
  await get("/api/contact?health=1", { env });
  digests = sent.filter((m) => /\[HELD\]/.test(m.subject));
  assert.equal(digests.length, 2);
  assert.ok([...refs, more].every((j) => row(db, j.refNumber).status === "sent"), "nothing discarded");
  assert.equal(confirmations().length, 10, "held submissions get no confirmation");
});

test("the daily email cap holds the rest into the digest (protects info@'s sending limits)", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_MAIL_DAY_MAX: "3" });
  for (let i = 0; i < 5; i++) assert.equal((await post(fields(), { env })).json.received, true);
  assert.equal(notifications().length, 3);
  assert.equal(db.rows().filter((r) => r.status === "held").length, 2);
  nextSweep();
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /\[HELD\]/.test(m.subject)).length, 1);
  assert.equal(db.rows().filter((r) => r.status === "sent").length, 5);
});

test("only a flood beyond the daily storage cap is refused (503 + phone), with one alert email that day", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_STORE_DAY_MAX: "3" });
  for (let i = 0; i < 3; i++) assert.equal((await post(fields(), { env })).status, 200);
  const r = await post(fields(), { env });
  assert.equal(r.status, 503);
  assert.equal(r.json.received, false);
  assert.match(r.json.message, /1-800-890-6133/);
  assert.equal(r.headers.get("Retry-After"), "300");
  await post(fields(), { env });
  assert.equal(sent.filter((m) => /\[ALERT\]/.test(m.subject)).length, 1);
});

test("payload limits: over 100 KB is refused (413); a 30,000-character message is shortened and marked, not refused", async () => {
  resetWorld();
  const big = await post(JSON.stringify(fields({ message: "x".repeat(110 * 1024) })));
  assert.equal(big.status, 413);
  const long = await post(fields({ message: "Long story. ".repeat(2500) }));
  assert.equal(long.status, 200);
  assert.match(notifications()[0].html, /…\[shortened\]/);
  assert.match(notifications()[0].html, /was shortened/);
});

test("unreadable bodies get 400; only plain top-level values are read; __proto__ tricks are ignored", async () => {
  resetWorld();
  assert.equal((await post("{not json")).status, 400);
  assert.equal((await post("[1,2]")).status, 400);
  const f = fields();
  const body = JSON.stringify(f).replace(/^\{/, '{"__proto__":{"polluted":1},"nested":{"a":1},');
  const r = await post(body);
  assert.equal(r.status, 200);
  assert.equal(({}).polluted, undefined);
  assert.doesNotMatch(notifications()[0].html, /nested/);
});

test("everything the visitor typed is HTML-escaped in the notification", async () => {
  resetWorld();
  await post(fields({ first_name: "<script>alert(1)</script>", message: "<img src=x onerror=alert(1)>", team_size: "<b>9</b>" }));
  const h = notifications()[0].html;
  assert.doesNotMatch(h, /<script>|<img src=x|<b>9<\/b>/);
  assert.match(h, /&lt;script&gt;/);
  assert.match(h, /team_size/, "unknown fields are kept under Other fields");
});

// ================================================================= privacy
test("Global Privacy Control / ad_measurement=off: click ids dropped, also from inside URLs", async () => {
  resetWorld();
  await post(fields({ gclid: "TEST-GCLID", landing_page: "/managed-it-services?gclid=TEST-GCLID&utm_source=google", ad_measurement: "off" }));
  await post(fields({ gclid: "TEST-GCLID-2" }), { headers: { "Sec-GPC": "1" } });
  for (const m of notifications()) {
    assert.doesNotMatch(m.html, /TEST-GCLID/);
    assert.match(m.html, /not kept: the visitor turned off advertising measurement/);
  }
});

test("a delivered submission's contents are purged after 30 days (v5.7; the network hash after 7); the reference, status and page stay", async () => {
  resetWorld();
  const { db, env } = fresh();
  const r = await post(fields(), { ip: "192.0.2.10", env });
  assert.ok(row(db, r.json.refNumber).payload);
  assert.ok(row(db, r.json.refNumber).iph);
  advance(8 * 86400);
  // a pending row makes the sweep do its work; force the occasional purge by running several sweeps
  // (a 1-in-20 purge: 60 sweeps missed it about 1 run in 20, so up to 200; the loop stops at the purge)
  for (let i = 0; i < 200 && row(db, r.json.refNumber).iph; i++) { nextSweep(); await get("/api/contact?health=1", { env }); }
  assert.equal(row(db, r.json.refNumber).iph, null, "the network hash goes after 7 days, as before");
  assert.ok(row(db, r.json.refNumber).payload, "the contents stay for 30 days");
  advance(23 * 86400);
  for (let i = 0; i < 200 && row(db, r.json.refNumber).payload; i++) { nextSweep(); await get("/api/contact?health=1", { env }); }
  const after = row(db, r.json.refNumber);
  assert.equal(after.payload, null);
  assert.equal(after.iph, null);
  assert.equal(after.status, "sent");
  assert.equal(after.page, "contact");
});

test("logs never carry the email address, the IP or the message", async () => {
  resetWorld();
  const f = fields();
  await post(f, { ip: "192.0.2.55" });
  const all = logs.join("\n");
  assert.doesNotMatch(all, new RegExp(f.email.replace(/[.]/g, "\\.")));
  assert.doesNotMatch(all, /192\.0\.2\.55/);
  assert.doesNotMatch(all, /Microsoft 365 \(/);
});

// ================================================================= without JavaScript
test("a plain form POST (no JavaScript): 303 to the thank-you page, which shows the reference", async () => {
  resetWorld();
  const f = fields();
  delete f.submission_id;
  const request = new Request("https://prolinksystems.com/api/contact", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", "CF-Connecting-IP": newIp(), Referer: "https://prolinksystems.com/managed-it-services-glendale" },
    body: new URLSearchParams(f).toString() });
  const res = await call(onRequestPost, request, ENV);
  assert.equal(res.status, 303);
  const loc = res.headers.get("Location");
  assert.match(loc, /^\/api\/contact\?received=PLS-[A-Z0-9]{6}&back=%2Fcontact$/);
  assert.equal(notifications().length, 1);
  const page = await get(loc);
  assert.equal(page.status, 200);
  // the owner's standard wording (2026-12-18, section 6): no confirmation was sent (the default), so none is mentioned
  assert.match(page.text, /<h1>Thank you for contacting Pro Link Systems\.<\/h1>/);
  assert.match(page.text, /We have received your inquiry\. A member of our team will contact you within one business day\./);
  assert.doesNotMatch(page.text, /confirmation|inbox/i);
  assert.match(page.text, /Your reference: <strong class="ref">PLS-[A-Z0-9]{6}<\/strong>/);
  assert.match(page.text, /href="tel:18008906133"/, "the phone number stays");
  assert.match(page.headers.get("X-Robots-Tag"), /noindex/);
  // when a confirmation WAS sent before the redirect (c=1), and only then, the page says so
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: "on" });
  const res2 = await call(onRequestPost, new Request("https://prolinksystems.com/api/contact", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", "CF-Connecting-IP": newIp() },
    body: new URLSearchParams(fields()).toString() }), env);
  const loc2 = res2.headers.get("Location");
  assert.match(loc2, /^\/api\/contact\?received=PLS-[A-Z0-9]{6}&c=1&back=/);
  assert.equal(confirmations().length, 1);
  const page2 = await get(loc2);
  assert.match(page2.text, /We have received your inquiry and sent a confirmation to your email address\. A member of our team will contact you within one business day\./);
});

test("a plain form POST missing a way to reply gets an HTML page with the problem and a pre-filled, escaped form", async () => {
  resetWorld();
  const request = new Request("https://prolinksystems.com/api/contact", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" },
    body: new URLSearchParams({ first_name: "Dana", email: "", phone: "", message: "Need help \"<now>\"", firm_size: "10-24", utm_source: "google" }).toString() });
  const res = await call(onRequestPost, request, ENV);
  assert.equal(res.status, 400);
  const html = await res.text();
  assert.match(html, /email address or phone number/);
  assert.match(html, /<form method="post" action="\/api\/contact">/);
  assert.match(html, /value="Dana"/);
  assert.match(html, /Need help &quot;&lt;now&gt;&quot;<\/textarea>/);
  assert.match(html, /<input type="hidden" name="firm_size" value="10-24">/);
  assert.match(html, /<input type="hidden" name="utm_source" value="google">/);
  assert.equal(sent.length, 0);
});

test("multipart form data is accepted too", async () => {
  resetWorld();
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields())) fd.append(k, v);
  const request = new Request("https://prolinksystems.com/api/contact", { method: "POST", headers: { Accept: "application/json" }, body: fd });
  const res = await call(onRequestPost, request, ENV);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).received, true);
});

test("the thank-you page never reflects anything but a reference and a same-site path", async () => {
  const p = await get("/api/contact?received=%3Cscript%3E&back=https%3A%2F%2Fevil.example%2F");
  assert.doesNotMatch(p.text, /<script>|evil\.example/);
  const p2 = await get("/api/contact?received=PLS-ABC123&back=%2F%2Fevil.example");
  assert.match(p2.text, /href="\/"/);
});

// ================================================================= monitoring
test("page beacons are counted per day without personal data; unknown events and junk are ignored; always 204", async () => {
  resetWorld();
  const { db, env } = fresh();
  const beacon = async (body, ip = "192.0.2.80") => {
    const req = new Request("https://prolinksystems.com/api/contact?beacon=1", { method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8", "CF-Connecting-IP": ip }, body });
    return call(onRequestPost, req, env);
  };
  assert.equal((await beacon(JSON.stringify({ e: "form_start", p: "managed-it-services-glendale" }))).status, 204);
  await beacon(JSON.stringify({ e: "form_start", p: "managed-it-services-glendale" }));
  await beacon(JSON.stringify({ e: "network_error", p: "contact", r: "timeout" }));
  assert.equal((await beacon(JSON.stringify({ e: "evil", p: "x" }))).status, 204);
  assert.equal((await beacon("not json")).status, 204);
  const m = db.rows("SELECT k, n FROM contact_metric ORDER BY k");
  assert.deepEqual(m.filter((r) => r.k.startsWith("prod:c:")), [
    { k: "prod:c:form_start:managed-it-services-glendale", n: 2 },
    { k: "prod:c:network_error:contact:timeout", n: 1 },
  ]);
});

test("server-side counters: accepted, duplicate, validation, delivered, delivery failures", async () => {
  resetWorld();
  const { db, env } = fresh();
  const f = fields();
  await post(f, { env });
  await post(f, { env });
  await post(fields({ email: "", phone: "" }), { env });
  world.sendStatus = 503;
  await post(fields(), { env });
  world.sendStatus = 202;
  const k = Object.fromEntries(db.rows("SELECT k, n FROM contact_metric").map((r) => [r.k, r.n]));
  assert.equal(k["prod:s:accepted:contact:lead"], 2);
  assert.equal(k["prod:s:duplicate:contact"], 1);
  assert.equal(k["prod:s:validation:contact:no-contact"], 1);
  assert.equal(k["prod:s:delivered:lead"], 1);
  assert.equal(k["prod:s:delivery_failed:send-503"], 1);
});

test("health is public but minimal; metrics need the admin token (404 without it)", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_ADMIN_TOKEN: "t0ken-for-tests" });
  await post(fields(), { env });
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  // v5.5 adds "capacity" (percentages only) and "warnings" (codes only): still no counts, names or addresses.
  assert.deepEqual(Object.keys(h.json).sort(), ["capacity", "login", "mail", "ok", "queue", "store", "version", "warnings"]);
  assert.deepEqual(Object.keys(h.json.capacity).sort(), ["db_reads_pct", "db_size_pct", "db_writes_pct", "emails_pct", "requests_pct", "stored_pct"]);
  assert.ok(Object.values(h.json.capacity).every((v) => Number.isInteger(v)));
  assert.deepEqual(h.json.warnings, []);
  assert.equal(Object.keys(h.json)[0], "ok", "\"ok\" stays the first key");
  assert.equal((h.text.match(/"ok":/g) || []).length, 1, "a keyword monitor can only ever match the top-level ok");
  assert.equal((await get("/api/contact?metrics=1", { env })).status, 404);
  assert.equal((await get("/api/contact?metrics=1", { env, headers: { Authorization: "Bearer wrong" } })).status, 404);
  const m = await get("/api/contact?metrics=1&days=3", { env, headers: { Authorization: "Bearer t0ken-for-tests" } });
  assert.equal(m.status, 200);
  assert.ok(m.json.metrics.some((x) => x.k === "s:accepted:contact:lead"));
  assert.ok(m.json.inquiries.length >= 1);
  assert.ok(!JSON.stringify(m.json).includes("@"), "no addresses in metrics");
  assert.equal((await get("/api/contact?metrics=1", { env: ENV, headers: { Authorization: "Bearer t0ken-for-tests" } })).status, 404,
    "no CONTACT_ADMIN_TOKEN set: the endpoint doesn't exist");
});

test("other methods: 405", async () => {
  const r = await call(onRequest, new Request("https://prolinksystems.com/api/contact", { method: "PUT", body: "x" }), ENV);
  assert.equal(r.status, 405);
});

// ================================================================= v5.3 STAGING (2026-12-18): fail-open Turnstile, routing,
// selective confirmations. Each is off unless switched on: CONTACT_TURNSTILE (+ _SITEKEY, _SECRET), CONTACT_ROUTE,
// CONTACT_CONFIRM=verified. "Cloudflare" here is a mock of siteverify (world.ts); no test talks to Cloudflare.
const TS_ENV = { CONTACT_TURNSTILE: "on", CONTACT_TURNSTILE_SITEKEY: "0xTEST-SITEKEY", CONTACT_TURNSTILE_SECRET: "0xTEST-SECRET-NOT-REAL" };
const TS_PASS = () => ({ success: true, hostname: "prolinksystems.com", action: "contact", challenge_ts: new Date().toISOString() });
const withTs = (over = {}) => Object.assign({}, TS_ENV, over);
const payloadOf = (db, ref) => JSON.parse(row(db, ref).payload || "{}");
const spamDigests = () => sent.filter((m) => /\[SPAM DIGEST\]/.test(m.subject));
const noScript = (f) => { delete f.form_version; delete f.submission_id; return f; };
const TS_LINE = /Cloudflare Turnstile \(a confidence signal only, it never blocks an inquiry\): /;

test("Turnstile verified: stored and delivered individually as category A; the token is never stored, shown or logged; Cloudflare gets no IP address", async () => {
  resetWorld();
  world.ts = TS_PASS;
  const { db, env } = fresh(TS_ENV);
  const token = "TOKEN-" + "x".repeat(40), sid = crypto.randomUUID();
  const r = await post(fields({ "cf-turnstile-response": token, submission_id: sid }), { env });
  assert.equal(r.status, 200);
  assert.equal(r.json.received, true);
  assert.equal(r.json.success, true);
  assert.equal(r.json.confirmation, false, "confirmations stay off unless CONTACT_CONFIRM is set");
  const p = payloadOf(db, r.json.refNumber);
  assert.deepEqual([p.ts.s, p.cat, p.route], ["verified", "A", "verified"]);
  assert.equal(row(db, r.json.refNumber).status, "sent");
  assert.equal(notifications().length, 1);
  assert.match(notifications()[0].html, new RegExp(TS_LINE.source + "verified"));
  assert.deepEqual(world.tsSeen, [{ secret: "0xTEST-SECRET-NOT-REAL", response: token, idempotency_key: sid }],
    "no remoteip; the page's submission id makes a retried POST safe");
  for (const where of [row(db, r.json.refNumber).payload, notifications()[0].html, logs.join("\n")]) assert.ok(!where.includes(token));
});

// v5.6 (owner's approval of 2026-12-19): Tier 2 = the [REVIEW REQUIRED] digest; [ALERT] = the Turnstile failover alert.
const reviewDigests = () => sent.filter((m) => /\[REVIEW REQUIRED\] Potential Website Inquiries/.test(m.subject));
const tsAlerts = () => sent.filter((m) => /\[ALERT\] Turnstile verification problem/.test(m.subject));
const REVIEW_SUBJECT = /^\[REVIEW REQUIRED\] Potential Website Inquiries \((\d+)\) — Pro Link Systems Website$/;

test("FAIL-OPEN (v5.6 tiers): every way the check can fail or be skipped still stores the inquiry on the first press; unverified = the [REVIEW REQUIRED] digest after 15 minutes, never the spam digest; a broken set-up = individual at once", async () => {
  const R = "review", B = "individual";
  const cases = [
    ["no token (blocked script, no JavaScript, privacy tools)", {}, TS_PASS, "missing", 0, R, null],
    ["expired or already used token", {}, () => ({ success: false, "error-codes": ["timeout-or-duplicate"] }), "failed", 1, R],
    ["invalid token", {}, () => ({ success: false, "error-codes": ["invalid-input-response"] }), "failed", 1, R],
    ["wrong secret key (a set-up error: an immediate failover and one alert)", {}, () => ({ success: false, "error-codes": ["invalid-input-secret"] }), "error", 1, B],
    ["Cloudflare internal error (once)", {}, () => ({ success: false, "error-codes": ["internal-error"] }), "error", 1, R],
    ["Cloudflare unreachable (once)", {}, () => "throw", "error", 1, R],
    ["Cloudflare answers garbage (once)", {}, () => "not-json", "error", 1, R],
    ["Cloudflare too slow (once)", { CONTACT_TURNSTILE_TIMEOUT_MS: "60" }, () => "hang", "timeout", 1, R],
    ["a token from another site", {}, () => ({ success: true, hostname: "other-site.example", action: "contact" }), "failed", 1, R],
    ["a token from another form (the checkout)", {}, () => ({ success: true, hostname: "prolinksystems.com", action: "checkout" }), "failed", 1, R],
    ["an error code Cloudflare may add later", {}, () => ({ success: false, "error-codes": ["something-new"] }), "error", 1, R],
    ["switched on without its secret (half set up)", { CONTACT_TURNSTILE_SECRET: "" }, TS_PASS, "error", 0, B],
    ["an over-long token", {}, TS_PASS, "failed", 0, R, "y".repeat(3000)],
  ];
  for (const [name, over, answer, expect, nCalls, path, tok = "TOKEN-abc"] of cases) {
    resetWorld();
    world.ts = answer;
    const { db, env } = fresh(withTs(over));
    const f = fields(tok ? { "cf-turnstile-response": tok } : {});
    const r = await post(f, { env });
    assert.equal(r.status, 200, name);
    assert.equal(r.json.received, true, name);
    assert.equal(r.json.success, true, name + ": the page's conversion signal is what it was (tiers never change it)");
    assert.equal(r.json.confirmation, false, name + ": unverified = no confirmation email");
    assert.equal(world.tsSeen.length, nCalls, name);
    const p = payloadOf(db, r.json.refNumber);
    assert.equal(p.ts.s, expect, name);
    if (path === R) {
      assert.deepEqual([p.cat, row(db, r.json.refNumber).status, row(db, r.json.refNumber).confirm], ["R", "review", "skipped:review"], name);
      assert.equal(notifications().length, 0, name + ": not emailed one by one");
      advance(14 * 60);
      nextSweep();
      let h = await get("/api/contact?health=1", { env });
      assert.equal(h.status, 200, name + ": waiting for the digest is normal");
      assert.equal(h.json.queue.review, 1, name);
      assert.equal(reviewDigests().length, 0, name + ": not before 15 minutes");
      advance(60);
      nextSweep();
      await get("/api/contact?health=1", { env });                    // its sweep sends the digest
      const dg = reviewDigests();
      assert.equal(dg.length, 1, name);
      assert.match(dg[0].subject, REVIEW_SUBJECT, name);
      assert.equal(dg[0].to, "info@prolinksystems.com", name);
      for (const v of [r.json.refNumber, f.email, f.phone, "Dana Rivera", "Rivera Dental Group", f.message, "https://prolinksystems.com/contact", " PT"]) {
        assert.ok(dg[0].html.includes(v), `${name}: the digest shows ${v}`);
      }
      assert.match(dg[0].html, /They are not confirmed spam and some may be genuine prospects/, name);
      assert.equal(row(db, r.json.refNumber).status, "sent", name);
      assert.equal(spamDigests().length, 0, name + ": never combined with confirmed spam");
      h = await get("/api/contact?health=1", { env });
      assert.equal(h.json.queue.review, 0, name);
    } else {
      assert.equal(p.cat, "B", name);
      assert.equal(row(db, r.json.refNumber).status, "sent", name);
      assert.equal(notifications().length, 1, name + ": individually, at once");
      assert.match(notifications()[0].html, new RegExp(TS_LINE.source + "not verified"), name);
      assert.match(notifications()[0].html, /delivered individually because Turnstile/, name);
    }
    assert.equal(tsAlerts().length, /wrong secret/.test(name) ? 1 : 0, name + ": the failover alert");
  }
});

test("a slow Cloudflare never delays storage: the inquiry is in the database before the check answers; the reply waits at most the time limit", async () => {
  resetWorld();
  world.ts = () => "hang";
  const { db, env } = fresh(withTs({ CONTACT_TURNSTILE_TIMEOUT_MS: "300" }));
  let atAbort = null;
  world.onTsAbort = () => { atAbort = db.rows().map((x) => [x.status, JSON.parse(x.payload).ts.s]); };
  const t0 = realNow();
  const r = await post(fields({ "cf-turnstile-response": "TOKEN-slow" }), { env });
  const ms = realNow() - t0;
  assert.deepEqual(atAbort, [["sending", "pending"]], "already stored while Cloudflare was still thinking");
  assert.equal(r.json.received, true);
  assert.ok(ms < 1500, `reply after ${ms} ms`);
  assert.equal(payloadOf(db, r.json.refNumber).ts.s, "timeout");
  assert.equal(row(db, r.json.refNumber).status, "review", "inconclusive = Tier 2");
  assert.equal(notifications().length, 0);
  world.onTsAbort = null;
});

test("Turnstile host check: the www and bare domains are one site; Cloudflare's published test secret (it reports example.com) works for tests", async () => {
  resetWorld();
  world.ts = () => ({ success: true, hostname: "www.prolinksystems.com", action: "contact" });
  let { db, env } = fresh(TS_ENV);
  let r = await post(fields({ "cf-turnstile-response": "TOKEN-www" }), { env });
  assert.equal(payloadOf(db, r.json.refNumber).ts.s, "verified");
  resetWorld();
  world.ts = () => ({ success: true, hostname: "example.com" });
  ({ db, env } = fresh(withTs({ CONTACT_TURNSTILE_SECRET: "1x0000000000000000000000000000000AA" })));
  r = await post(fields({ "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }), { env });
  assert.equal(payloadOf(db, r.json.refNumber).ts.s, "verified");
});

test("every new switch off (Turnstile and confirmations by default, CONTACT_ROUTE=off) = v5.2: a token is ignored, Cloudflare is never called, nothing new in the email or the health check", async () => {
  resetWorld();
  world.ts = TS_PASS;
  const { db, env } = fresh({ CONTACT_ROUTE: "off" });
  const r = await post(fields({ "cf-turnstile-response": "TOKEN-ignored" }), { env });
  assert.equal(world.tsSeen.length, 0);
  assert.equal(payloadOf(db, r.json.refNumber).ts.s, "off");
  assert.doesNotMatch(notifications()[0].html, TS_LINE);
  assert.match(notifications()[0].html, /Pattern check \(observation only, it changes nothing\)/);
  const h = await get("/api/contact?health=1", { env });
  assert.deepEqual(Object.keys(h.json.queue).sort(), ["failed", "held", "oldest_held_min", "oldest_pending_min", "pending"]);
  // The default since REL-20261218-E (routing on): the same, plus the digest queue in the health check.
  resetWorld();
  world.ts = TS_PASS;
  const dflt = fresh();
  const r2 = await post(fields({ "cf-turnstile-response": "TOKEN-ignored" }), { env: dflt.env });
  assert.equal(world.tsSeen.length, 0, "Turnstile stays off");
  assert.equal(payloadOf(dflt.db, r2.json.refNumber).ts.s, "off");
  assert.equal(payloadOf(dflt.db, r2.json.refNumber).routeMode, "signature");
  const h2 = await get("/api/contact?health=1", { env: dflt.env });
  assert.equal(h2.status, 200);
  assert.deepEqual(Object.keys(h2.json.queue).sort(),
    ["failed", "held", "oldest_held_min", "oldest_pending_min", "oldest_spam_digest_min", "pending", "spam_digest"]);
  assert.equal(h2.json.queue.spam_digest, 0);
});

// The code default for CONTACT_ROUTE (ROUTE_DEFAULT in contact.js), as released.
const ROUTE_DEFAULT_EXPECTED = "signature";
test("CONTACT_ROUTE: every plain 'off' stops routing; 'signature' and the retired 'on' route campaigns; unset or anything else = the code default", async () => {
  const routed = async (v) => {
    resetWorld();
    const { db, env } = fresh(v === undefined ? {} : { CONTACT_ROUTE: v });
    nextSweep();
    const j = (await post(tefgm(0), { env })).json;
    const p = payloadOf(db, j.refNumber);
    assert.equal(j.received, true, String(v));
    return { cat: p.cat, mode: p.routeMode, individual: notifications().length === 1 };
  };
  for (const v of ["off", "OFF", " Off ", "0", "false", "no", "none", "disabled", "disable"]) {
    assert.deepEqual(await routed(v), { cat: "B", mode: "off", individual: true }, `emergency stop "${v}"`);
  }
  for (const v of ["signature", "SIGNATURE", "on", "On"]) {
    assert.deepEqual(await routed(v), { cat: "C", mode: "signature", individual: false }, `"${v}"`);
  }
  const dflt = ROUTE_DEFAULT_EXPECTED === "off" ? { cat: "B", mode: "off", individual: true } : { cat: "C", mode: "signature", individual: false };
  for (const v of [undefined, "", "yes", "true", "1", "signatures", "auto"]) assert.deepEqual(await routed(v), dflt, `default for "${v}"`);
});

test("CONTACT_ROUTE=signature (with or without Turnstile): a known campaign goes to the suspected-automated digest, at most every 4 hours; stored, listed in full, never confirmed; everything else is individual", async () => {
  // The bot's reply is exactly what it would get with routing off (nothing to tune a bot against).
  resetWorld();
  const plain = fresh({ CONTACT_ROUTE: "off" });
  const without = strip((await post(tefgm(9), { env: plain.env })).json);
  resetWorld();
  const { db, env } = fresh({ CONTACT_ROUTE: "signature", CONTACT_CONFIRM: "on" });
  const bots = [];
  nextSweep();                                                   // so the first one's sweep runs (sweeps are throttled)
  for (let i = 0; i < 5; i++) { bots.push((await post(tefgm(i), { env })).json); advance(60); }
  assert.equal(strip(bots[0]), without);
  const genuine = (await post(fields(), { env })).json;
  const genuineNoJs = (await post(noScript(fields()), { env })).json;
  assert.ok(bots.every((j) => row(db, j.refNumber).confirm === "skipped:spam-digest" && payloadOf(db, j.refNumber).cat === "C"));
  assert.equal(notifications().length, 2, "only the two genuine inquiries are emailed one by one");
  assert.equal(confirmations().length, 2);
  assert.deepEqual([genuine, genuineNoJs].map((j) => row(db, j.refNumber).status), ["sent", "sent"]);
  assert.match(notifications()[0].html, /Pattern check \(used only to send clear automated campaigns to the separate digest; this one was delivered individually\)/);
  // The first digest goes out at once (it lists the first one); the rest wait for the next, at most one every 4 hours.
  let digests = spamDigests();
  assert.equal(digests.length, 1);
  assert.match(digests[0].subject, /^\[SPAM DIGEST\] 1 website submission that looks automated — Pro Link Systems Website$/);
  assert.match(digests[0].html, new RegExp(bots[0].refNumber));
  assert.match(digests[0].html, /matches a known automated campaign/);
  assert.match(digests[0].html, /If one is a real prospect, reply to them personally/);
  assert.deepEqual(bots.map((j) => row(db, j.refNumber).status), ["sent", "spamq", "spamq", "spamq", "spamq"]);
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200, "waiting for the next digest is normal");
  assert.equal(h.json.queue.spam_digest, 4);
  advance(4 * 3600 + 1);
  await get("/api/contact?health=1", { env });
  digests = spamDigests();
  assert.equal(digests.length, 2);
  assert.match(digests[1].subject, /^\[SPAM DIGEST\] 4 website submissions that look automated — Pro Link Systems Website$/);
  for (const j of bots.slice(1)) assert.match(digests[1].html, new RegExp(j.refNumber));
  assert.ok(bots.every((j) => row(db, j.refNumber).status === "sent"), "listed = delivered; nothing discarded");
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.json.queue.spam_digest, 0);
});

test("EMERGENCY STOP: switching CONTACT_ROUTE off sends whatever is queued at the next sweep (not 4 hours later); new ones are individual again", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_ROUTE: "signature" });
  const bots = [];
  nextSweep();
  for (let i = 0; i < 4; i++) { bots.push((await post(tefgm(i), { env })).json); advance(60); }
  assert.equal(spamDigests().length, 1, "the first digest went out at once");
  assert.deepEqual(bots.map((j) => row(db, j.refNumber).status), ["sent", "spamq", "spamq", "spamq"]);
  env.CONTACT_ROUTE = "off";                                       // switched off (+ redeploy), 3 minutes later
  nextSweep();
  await get("/api/contact?health=1", { env });
  const digests = spamDigests();
  assert.equal(digests.length, 2, "the queue is flushed right away");
  assert.match(digests[1].subject, /^\[SPAM DIGEST\] 3 website submissions that look automated/);
  assert.ok(bots.every((j) => row(db, j.refNumber).status === "sent"), "nothing left waiting");
  const after = (await post(tefgm(7), { env })).json;
  assert.equal(row(db, after.refNumber).status, "sent");
  assert.equal(payloadOf(db, after.refNumber).cat, "B", "with routing off, a campaign submission is delivered individually");
  assert.equal(notifications().length, 1);
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(h.json.queue.spam_digest, undefined, "routing off and nothing queued: the health check looks like v5.2 again");
});

test("the suspected-automated digest failing keeps every submission and turns health red after 6 hours; it goes out once Microsoft recovers", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_ROUTE: "signature" });
  const j = (await post(tefgm(0), { env })).json;
  world.sendStatus = 503;
  nextSweep();
  await get("/api/contact?health=1", { env });                    // the digest attempt fails
  assert.equal(row(db, j.refNumber).status, "spamq");
  advance(6 * 3600 + 60);
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "spam-digest-undelivered");
  world.sendStatus = 202;
  nextSweep();
  await get("/api/contact?health=1", { env });                    // its sweep sends the digest
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(row(db, j.refNumber).status, "sent");
  assert.equal(spamDigests().length, 1);
});

test("v5.6 Tier 3: a campaign signature goes to the spam digest even when Turnstile verified it (a high-confidence indicator: never Tier 1); staff tests and staging are labelled there (production TEST C); without a signature nothing does", async () => {
  resetWorld();
  world.ts = TS_PASS;
  let { db, env } = fresh(withTs({ CONTACT_ROUTE: "on" }));
  nextSweep();
  const verifiedBot = (await post(tefgm(0, { "cf-turnstile-response": "TOKEN-v" }), { env })).json;
  let p = payloadOf(db, verifiedBot.refNumber);
  assert.deepEqual([p.ts.s, p.cat, p.route, row(db, verifiedBot.refNumber).confirm], ["verified", "C", "campaign-signature", "skipped:spam-digest"]);
  assert.equal(notifications().length, 0);
  // verified, automated-looking, but no campaign signature: individual (and never confirmation-eligible)
  const odd = (await post({ first_name: "Ivan", email: `promo1@fictional-mailer1.net`, source_page: "contact", "cf-turnstile-response": "TOKEN-o",
    message: "Лучшие предложения недели https://a.fictional.ru/1 https://b.fictional.ru/2 https://c.fictional.ru/3 casino bonus" }, { env })).json;
  p = payloadOf(db, odd.refNumber);
  if (p.shadow.verdict === "likely-automated") assert.deepEqual([p.cat, p.route], ["B", "verified-with-automated-signs"]);
  else assert.equal(p.cat, "A");
  assert.notEqual(p.cat, "C");
  // a staff test and a staging submission shaped like the campaign: the digest, labelled (never counted as leads)
  const staff = (await post(tefgm(1, { email: "qa.tester@prolinksystems.com" }), { env })).json;
  assert.deepEqual([row(db, staff.refNumber).kind, payloadOf(db, staff.refNumber).cat], ["test", "C"]);
  const staging = (await post(tefgm(2), { env, host: "preview-abc.plsmain.pages.dev" })).json;
  assert.deepEqual([row(db, staging.refNumber).kind, payloadOf(db, staging.refNumber).cat], ["staging", "C"]);
  advance(4 * 3600 + 1);
  nextSweep();
  await get("/api/contact?health=1", { env });
  const prodDigest = spamDigests().find((m) => !/\[STAGING\]/.test(m.subject) && m.html.includes(staff.refNumber));
  assert.ok(prodDigest, "the staff test is in the production spam digest");
  assert.match(prodDigest.html, /INTERNAL TEST \(not a lead\)/);
  // the pattern check failing or switched off: nothing goes to the digest
  for (const shadow of ["test-error", "off"]) {
    resetWorld();
    ({ db, env } = fresh({ CONTACT_ROUTE: "on", CONTACT_SHADOW: shadow }));
    const j = (await post(tefgm(3), { env })).json;
    assert.equal(row(db, j.refNumber).status, "sent", shadow);
    assert.equal(notifications().length, 1, shadow);
  }
});

test("the broader 'on' mode is RETIRED (= signature): a likely-automated verdict without a campaign signature is delivered individually, like every real-looking inquiry", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_ROUTE: "on" });
  const spamText = "Лучшие предложения недели для вашего бизнеса, скидки до 70% https://a.fictional.ru/1 https://b.fictional.ru/2 " +
    "https://c.fictional.ru/3 casino bonus";
  const out = [];
  for (let i = 0; i < 3; i++) {
    out.push((await post({ first_name: ["Ivan", "Oleg", "Pavel"][i], email: `promo${i}@fictional-mailer${i}.net`, source_page: "contact",
      message: spamText }, { env })).json);
    advance(700);
  }
  // Until 2026-12-18 the 2nd and 3rd went to the digest. Now: recorded as likely-automated, still individual.
  assert.deepEqual(out.map((j) => shadowOf(db, j.refNumber).verdict), ["possible", "likely-automated", "likely-automated"]);
  assert.deepEqual(out.map((j) => payloadOf(db, j.refNumber).cat), ["B", "B", "B"]);
  assert.deepEqual(out.map((j) => payloadOf(db, j.refNumber).routeMode), ["signature", "signature", "signature"]);
  assert.equal(notifications().length, 3);
  const real = [fields({ message: "help" }), fields({ email: "", phone: "(818) 555-0142" }), noScript(fields()),
    noScript(fields({ message: "Our server keeps crashing, see https://riveradental.net/locations for our offices." })),
    noScript(fields({ first_name: "", last_name: "", company: "", message: "", email: `pat.${uniq()}@gmail.com` }))];
  for (const f of real) {
    const j = (await post(f, { env })).json;
    assert.equal(j.received, true);
    assert.equal(payloadOf(db, j.refNumber).cat, "B", JSON.stringify(payloadOf(db, j.refNumber).shadow));
  }
  assert.equal(notifications().length, 3 + real.length, "each one emailed individually");
});

// ================================================================= FALSE-POSITIVE VALIDATION (owner's v5.3 approval §3, 2026-12-18)
// Before campaign routing is switched on: (1) the SHAPES of the 8 genuine website-form inquiries of Jul 1 - Sep 21 2026
// (read in the info@ mailbox; nobody was contacted) and (2) the realistic cases the approval lists, replayed through the
// REAL Function. EVERY VALUE IS INVENTED and every message is generic: only what the checks can see is kept (which
// fields were filled, business or personal email, message length and layout, capitals, a web address typed into the
// company field, overseas wording, a foreign phone format, the page). The 8 came through the old form service, so there
// is no server-side record of their network or script: each is tried as a normal browser sends it today (the page
// script's markers) AND in the worst case (no JavaScript, an old cached page). Every routing setting (the code default,
// "signature", and "on", which is retired and now means "signature") must deliver every one individually and at once.
// The first run of this validation (on the code of 91ef4b2^, when "on" still meant "any likely-automated verdict")
// found 1 false positive in "signature" (fixed: case E3) and 3 in "on" (case S9 with I12's shape, no JavaScript):
// that is why "on" was retired. FP_REPORT=<file> writes the table.
const FP_URL = (page) => "https://prolinksystems.com/" + (page === "home" ? "" : page);
const FP_RFP = ["Managed IT provider: requirements",
  "We are a Los Angeles nonprofit in behavioral health looking for a new managed IT services provider: a responsive, security-focused partner with nonprofit and HIPAA experience, mixed Mac and Windows devices, and Google Workspace.",
  "Our environment", "● About 30 staff and a few interns", "● About 35 organization-owned computers, roughly half macOS and half Windows",
  "● Two offices; onsite, hybrid and remote staff", "● Normal hours Monday–Friday, 9:00 a.m.–5:00 p.m. Pacific",
  "Core systems include Google Workspace, Google Voice, Microsoft 365, an electronic health record, HR software, video meetings, design tools, a CRM, domains, Wi-Fi and printers.",
  "Required services", "● Responsive help desk for macOS and Windows users", "● Remote support for onsite, hybrid and remote staff",
  "● Emergency after-hours support with a 30-minute response target for critical outages", "● Occasional onsite support at both offices, billed separately",
  "● Google Workspace, Google Voice and Microsoft 365 administration", "● Account, group, permission and license administration",
  "● Onboarding, role changes and offboarding for staff and interns", "● Endpoint security, encryption, patching, MFA, backups, Wi-Fi and printers",
  "● Software-license review and recommendations", "● Coordination with our application vendors",
  "● Technology planning, documentation, asset inventory and regular reporting", "Security and compliance",
  "● Experience supporting healthcare or behavioral-health nonprofits", "● Sign a HIPAA Business Associate Agreement before receiving access",
  "● Support risk assessments, policies, incident response and audit preparation", "● Named, auditable administrator accounts with MFA and least privilege",
  "● US-based staff for privileged support", "● Appropriate cybersecurity insurance", "● Written incident and breach-response procedures",
  "Transition", "The selected provider must lead a controlled transition from our current provider: documentation and credential handover, an inventory of systems and accounts, new management and security tools, rotating privileged credentials, keeping necessary records and logs, and confirming the former provider's access is removed.",
  "Please provide: relevant healthcare and nonprofit experience; your approach to after-hours and onsite support; a transition plan; service levels; pricing structure and contract term; two comparable client references."].join("\n");
// The 8 genuine inquiries of Jul 1 - Sep 21 2026 (ids as in the anonymized pipeline ledger), as SHAPES.
const FP_HISTORICAL = [
  { id: "I5", note: "home-page form; business email; technical message about email bounces and IP reputation", page: "home",
    f: { first_name: "Tomas", last_name: "Duval", phone: "5625550143", email: "tomas@ridgeline-geosciences.net", company: "Ridgeline Earth Sciences",
      interest: "Not sure — I need an assessment",
      message: "Our email is bouncing with 550 errors since we changed hosting, and we think our old IP range had a poor reputation. Could an email expert check our records and setup so it stops happening?" } },
  { id: "I7", note: "contact form; PERSONAL email (an IT go-between for the client); 4 paragraphs with figures; no message links", page: "contact",
    f: { first_name: "Marco", last_name: "Ibarra", email: "marco.ibarra.it@yahoo.com", phone: "(310)555-0177", company: "Ibarra-IT", interest: "Managed IT / Help Desk",
      message: "Storage: about 20TB of local storage now, growing 20TB–25TB a year.\n\nCloud: archive older projects to the cloud with an off-site copy.\n\nHardware & licensing: a backup appliance (NAS or BCDR unit), purchased and licensed for us.\n\nScope: a small studio run from a home office." } },
  { id: "I8", note: "contact form; business email; out-of-state phone; opens with 'Greetings,'; asks for an estimate", page: "contact",
    f: { first_name: "Alan", last_name: "Pierce", email: "apierce@brightpath-homecare.net", phone: "9715550123", company: "Brightpath Home Care", interest: "Not sure yet",
      message: "Greetings,\nWe are moving offices across town and need our network rack moved (firewall, switch, one access point) plus one new cable run. Is this a service you provide? If so, can you give us an estimate of the cost?" } },
  { id: "I9", note: "healthcare form; no name; a ~3,000-character RFP with bullet characters, many product names, 'credentials', 'pricing', 'references'", page: "healthcare-it-services",
    f: { email: "operations@harborview-wellness.org", phone: "9165550188", company: "Harborview Wellness", challenge: "Remote / Hybrid Staff Access", message: FP_RFP } },
  { id: "I10", note: "nonprofit form; NO message (only the dropdowns)", page: "nonprofit-it-services",
    f: { first_name: "Adrian", last_name: "Kessler", firm_name: "United Care Coalition", email: "akessler@unitedcarecoalition.org", phone: "18185550111",
      firm_type: "501(c)(3) Nonprofit", challenge: "Not Sure — Need Assessment", firm_size: "6–15" } },
  { id: "I11", note: "Managed IT ads page; one-sentence message; two first names", page: "managed-it-services",
    f: { first_name: "Martin Steven", last_name: "Navarro", email: "mnavarro@valleyprecisioncnc.com", phone: "18185550109", company: "Valley Precision Machine Works Inc",
      interest: "Managed IT Services", message: "We are looking to hire a new IT provider." } },
  { id: "I12", note: "healthcare form; name and email in CAPITALS; a WEB ADDRESS typed into the company field; staff overseas", page: "healthcare-it-services",
    f: { first_name: "CELINE", last_name: "SANTOS", email: "CELINE.SANTOS@MERIDIANCAREQA.NET", phone: "818-555-0154", company: "WWW.MERIDIANCAREQA.NET",
      challenge: "Remote / Hybrid Staff Access",
      message: "Hello, we are a small healthcare business looking for an IT provider with HIPAA experience to manage a remote Windows computer: Microsoft 365 security, device management, encryption, MFA, patching and monitoring. Do you sign BAAs? Part of our team works overseas. Can you support computers outside the US?" } },
  { id: "I13", note: "Managed IT ads page; company in CAPITALS; asks for bids", page: "managed-it-services",
    f: { first_name: "Philip", last_name: "Warner", email: "pwarner@skyharbor-aviation.com", phone: "18185550130", company: "SKY HARBOR JETS", interest: "Managed IT Services",
      message: "Hi there, we are a company of about 40 people with staff in several states, looking to move from our current IT provider. We are seeking bids." } },
];
// The single-submission cases the approval lists, plus edge cases found while reviewing the signatures.
const FP_SINGLE = [
  { id: "S1 short pricing request", page: "contact", f: { first_name: "Kim", email: "kim@harborlinelogistics.com", message: "How much for 10 users?" } },
  { id: "S2 phone, no message", page: "contact", f: { first_name: "Luis", phone: "(818) 555-0161" } },
  { id: "S3 email, no message", page: "managed-it-services", f: { email: "ops@greenleafpediatrics.net" } },
  { id: "S4 small business, urgent", page: "business-it-support", f: { first_name: "Dana", last_name: "Cho", phone: "818-555-0102", email: "dana@chocpa.net",
    company: "Cho & Partners CPA", message: "Our server is down and nobody can work. Please call ASAP!" } },
  { id: "S5 professional, personal email", page: "contact", f: { first_name: "Amy", last_name: "Lin", email: "dr.amylin.dds@gmail.com", phone: "8185550190",
    company: "Lin Family Dentistry", message: "We are a 6-person dental office and need someone to manage our computers and backups." } },
  { id: "S6 managed IT prospect", page: "managed-it-services", f: { first_name: "Dana", last_name: "Rivera", email: "dana.rivera@riveradental.net", phone: "818-555-0100",
    company: "Rivera Dental Group", interest: "Managed IT Services", message: "We have 25 staff in two offices and want a managed IT provider. What do your plans include?" } },
  { id: "S8 international employee of an LA business", page: "contact", ip: "203.0.113.77", f: { first_name: "Maria", last_name: "Reyes", email: "maria.reyes@pacificaaccounting.com",
    phone: "+63 917 555 0100", company: "Pacifica Accounting (Los Angeles)",
    message: "I work remotely from Manila for our Los Angeles office. Our office of 20 people needs a new IT provider; please contact me or our office manager." } },
  { id: "E1 mentions SEO (a marketing agency prospect)", page: "contact", f: { first_name: "Priya", email: "priya@brightsignalmarketing.com", company: "Bright Signal Marketing",
    message: "We are a 12-person SEO and digital marketing agency. Our laptops and Microsoft 365 need managing; can you help?" } },
  { id: "E2 their own website in the message", page: "contact", f: { first_name: "Greg", email: "greg@summitdentalgroup.net",
    message: "We have 3 offices, listed at https://summitdentalgroup.net/locations — we need IT support for all of them." } },
  { id: "E3 a scam victim quoting the scammers", page: "contact", f: { first_name: "Rita", email: "rita@oakvalleyrealty.com", phone: "8185550135",
    message: "We keep getting calls from a scam service 24/7 claiming to be Microsoft support. Can you help secure our office?" } },
  { id: "E4 Spanish-language inquiry", page: "contact", f: { first_name: "Jorge", email: "jorge@talleresmartinez.com", phone: "818-555-0175",
    message: "Hola, somos un taller con 12 empleados en Van Nuys y necesitamos soporte de TI. ¿Pueden llamarnos?" } },
  { id: "E5 placeholder-looking company name", page: "contact", f: { first_name: "Ann", email: "ann.wu@gmail.com", company: "Google", message: "Freelancer here, need help setting up a small office network." } },
];
const fpReport = [];
// on = sent by today's page script (its markers); off = no JavaScript / an old cached page / a direct post (no markers).
function fpScript(f, on) {
  const { submission_id, form_version, ...rest } = f;
  return on ? { ...rest, submission_id: "sid-" + uniq(), form_version: "20261218v53" } : rest;
}
function fpRecord(db, j, extra) {
  const r = row(db, j.refNumber), p = payloadOf(db, j.refNumber);
  const out = { ...extra, received: j.received === true, kind: r.kind, cat: p.cat, route: p.route, routeMode: p.routeMode, status: r.status,
    verdict: p.shadow ? p.shadow.verdict : null, score: p.shadow ? p.shadow.score : null, reasons: p.shadow ? p.shadow.reasons : [] };
  fpReport.push(out);
  return out;
}
function fpAssertIndividual(o, msg) {
  assert.equal(o.received, true, msg);
  assert.notEqual(o.cat, "C", msg + ": never the suspected-automated digest");
  assert.equal(o.status, "sent", msg + ": delivered individually during the visitor's own request");
}
// undefined = CONTACT_ROUTE unset (the code default as released)
const FP_MODES = [undefined, "signature", "on"];
const fpEnv = (mode) => fresh(mode === undefined ? {} : { CONTACT_ROUTE: mode });

test("FALSE-POSITIVE VALIDATION §3: the shapes of the 8 genuine inquiries of Jul-Sep 2026 and every single-submission case are delivered individually at once, with or without the page script, in every routing setting", async () => {
  for (const mode of FP_MODES) {
    for (const script of [true, false]) {
      for (const c of [...FP_HISTORICAL, ...FP_SINGLE]) {
        resetWorld();
        const { db, env } = fpEnv(mode);
        const j = (await post(fpScript({ ...c.f, source_page: c.page, page_url: FP_URL(c.page) }, script), { env, ip: c.ip })).json;
        const o = fpRecord(db, j, { id: c.id, mode: mode || "(default)", script });
        fpAssertIndividual(o, `${c.id} (route ${mode}, script ${script})`);
        assert.equal(notifications().length, 1, `${c.id}: one individual notification`);
      }
    }
  }
});

test("FALSE-POSITIVE VALIDATION §3: shared networks and repeats (corporate VPN, colleagues, a frustrated prospect, someone on a campaign's network) and genuine inquiries during a campaign flood are all delivered individually, in every routing setting", async () => {
  for (const mode of FP_MODES) {
    for (const script of [true, false]) {
      const label = (id) => ({ id, mode: mode || "(default)", script });
      // S7 corporate VPN: four people from different companies leave through one exit address within 40 minutes.
      resetWorld();
      let { db, env } = fpEnv(mode);
      const vpn = [["Owen", "owen@northgateins.com", "Renewal quote for managed IT, 15 seats."], ["Lena", "lena.k@brightwaterlaw.com", "Our firm needs help desk support."],
        ["Raj", "raj@cedarcrestmfg.com", "Looking for network and firewall support."], ["Tess", "tess@silverlakedesign.co", "Do you support Macs?"]];
      for (const [n, e, m] of vpn) {
        const j = (await post(fpScript({ first_name: n, email: e, message: m, source_page: "contact", page_url: FP_URL("contact") }, script), { env, ip: "192.0.2.10" })).json;
        fpAssertIndividual(fpRecord(db, j, label("S7 corporate VPN: " + n)), "S7 " + n);
        advance(600);
      }
      // S10 three colleagues of one organization, one office network, within 45 minutes.
      resetWorld();
      ({ db, env } = fpEnv(mode));
      for (const [n, m] of [["Carla", "Our office needs a new IT provider."], ["Ben", "Following up for our office: we have 30 users."], ["Ivy", "I'm the office manager; please call me about IT support."]]) {
        const j = (await post(fpScript({ first_name: n, last_name: "Ng", email: `${n.toLowerCase()}@westsidepediatrics.org`, company: "Westside Pediatrics",
          message: m, source_page: "healthcare-it-services", page_url: FP_URL("healthcare-it-services") }, script), { env, ip: "192.0.2.20" })).json;
        fpAssertIndividual(fpRecord(db, j, label("S10 colleague: " + n)), "S10 " + n);
        advance(900);
      }
      // S9 a frustrated prospect: four tries in 12 minutes, one address, the name typed differently, from one network;
      // and the same with I12's shape (capitals, a web address as the company), the strongest look-alike.
      for (const shape of ["plain", "I12"]) {
        resetWorld();
        ({ db, env } = fpEnv(mode));
        const tries = [["Sam", "Ortiz", "Hello, we need IT help for our office."], ["Samuel", "Ortiz", "Hello? Still waiting to hear back."],
          ["Sam", "O.", "Please call me, this is urgent!!"], ["sam", "ortiz", "Third time trying. Call 818-555-0166 please."]];
        for (const [fn, ln, m] of tries) {
          const base = shape === "I12" ? { first_name: fn.toUpperCase(), last_name: ln.toUpperCase(), email: "SAM.ORTIZ@ORTIZHOMEHEALTHQA.NET", company: "WWW.ORTIZHOMEHEALTHQA.NET" }
            : { first_name: fn, last_name: ln, email: "sam@ortizplumbing.com", company: "Ortiz Plumbing" };
          const j = (await post(fpScript({ ...base, phone: "818-555-0166", message: m, source_page: "contact", page_url: FP_URL("contact") }, script), { env, ip: "192.0.2.30" })).json;
          fpAssertIndividual(fpRecord(db, j, label(`S9 frustrated prospect (${shape}): ${fn} ${ln}`)), `S9 ${shape} ${fn} ${ln}`);
          advance(240);
        }
        assert.equal(notifications().length, 4, "S9: each try reaches info@ on its own");
      }
      // S11 genuine inquiries in the middle of a campaign flood (24 campaign posts from 3 networks, 1 a minute).
      resetWorld();
      ({ db, env } = fpEnv(mode));
      nextSweep();
      for (let i = 0; i < 24; i++) {
        const bot = (await post(tefgm(i), { env, ip: `203.0.113.${100 + (i % 3)}` })).json;
        const ob = fpRecord(db, bot, label("S11 campaign post " + i));
        assert.equal(ob.cat, ob.routeMode === "off" ? "B" : "C", "the campaign itself is routed whenever routing is on");
        if (i === 7 || i === 15) {
          const before = notifications().length;
          const j = (await post(fpScript(fields({ source_page: "managed-it-services", page_url: FP_URL("managed-it-services") }), script), { env })).json;
          fpAssertIndividual(fpRecord(db, j, label("S11 genuine during the flood")), "S11 genuine");
          assert.equal(notifications().length, before + 1, "S11: its own notification went out during its request");
        }
        advance(60);
      }
      // S12 a person on the SAME network as a campaign burst (a shared VPN exit or office): 12 campaign posts from that
      // network within 15 minutes, then the person. With routing on, the routed campaign does not count towards the
      // network's flood rule, so the person is individual and immediate. (With routing off the v5.2 flood rule still
      // holds them for the hourly [HELD] digest: recorded, and the reason routing helps here.)
      resetWorld();
      ({ db, env } = fpEnv(mode));
      nextSweep();
      for (let i = 0; i < 12; i++) { await post(tefgm(i), { env, ip: "203.0.113.150" }); advance(75); }
      const before = notifications().length;
      const j = (await post(fpScript(fields({ first_name: "Noor", last_name: "Haddad", company: "Haddad Architects", email: `noor.${uniq()}@haddadarch.com`,
        message: "We need help with our office network.", source_page: "contact", page_url: FP_URL("contact") }), script), { env, ip: "203.0.113.150" })).json;
      const o = fpRecord(db, j, label("S12 person on a campaign's network"));
      if (o.routeMode === "off") assert.equal(o.status, "held", "routing off: the existing flood rule (hourly digest)");
      else {
        fpAssertIndividual(o, "S12");
        assert.equal(notifications().length, before + 1, "S12: its own notification went out during its request");
      }
    }
  }
  if (process.env.FP_REPORT) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(process.env.FP_REPORT, JSON.stringify({ generated: new Date(realNow()).toISOString(), note: "every value invented; shapes only", cases: fpReport }, null, 1));
  }
});

// ================================================================= v5.6 VALIDATION (owner's approval of 2026-12-19, section 8)
// Turnstile on (so Tier 2 runs) and routing at the code default, through the REAL Function. Every value is invented.
// Section 8: "Confirm no historical genuine inquiry is classified as confirmed spam."
test("v5.6 VALIDATION §8: the 8 genuine inquiries of Jul-Sep 2026 and every single-submission case are never Tier 3: verified = Tier 1 (individual, at once), unverified = Tier 2 (listed in full in the review digest), with or without the page script", async () => {
  for (const [verified, script] of [[true, true], [false, true], [false, false]]) {
    for (const c of [...FP_HISTORICAL, ...FP_SINGLE]) {
      resetWorld();
      world.ts = TS_PASS;
      const { db, env } = fresh(TS_ENV);
      const f = fpScript({ ...c.f, source_page: c.page, page_url: FP_URL(c.page) }, script);
      if (verified) f["cf-turnstile-response"] = "TOKEN-ok";
      const j = (await post(f, { env, ip: c.ip })).json;
      const msg = `${c.id} (${verified ? "verified" : "unverified"}, script ${script})`;
      const o = fpRecord(db, j, { id: c.id, mode: "v5.6 " + (verified ? "verified" : "unverified"), script });
      assert.equal(o.received, true, msg);
      assert.notEqual(o.cat, "C", msg + ": never Tier 3");
      if (verified) {
        assert.deepEqual([o.cat, o.status], ["A", "sent"], msg);
        assert.equal(notifications().length, 1, msg);
      } else {
        assert.deepEqual([o.cat, o.status], ["R", "review"], msg);
        advance(15 * 60);
        nextSweep();
        await get("/api/contact?health=1", { env });
        const dg = reviewDigests();
        assert.equal(dg.length, 1, msg);
        for (const v of [j.refNumber, c.f.email, c.f.phone].filter(Boolean)) assert.ok(dg[0].html.includes(v), `${msg}: shows ${v}`);
        assert.equal(row(db, j.refNumber).status, "sent", msg);
      }
      assert.equal(spamDigests().length, 0, msg);
    }
  }
});

// Section 3: the 17 individual info@ notifications of 2026-12-19 (midnight PT until the review; staff tests excluded) as
// invented look-alikes: 11 link-spam posts with a posting tool's defaults (casino, torrent, darknet, pharma, adult, drugs,
// a course platform), 1 link in the name field, 2 lead-generation mailers, 2 sales pitches posted directly to the
// Function, and 1 marketing agency that used the real form. Plus the campaigns of 2026-12-16..18.
const XR = (i, topic, over = {}) => Object.assign({ first_name: ["Robertdof", "Leonardzog", "Jamesbit", "Ellisnob", "Brucefip", "Oscarhem"][i % 6],
  company: "google", email: `x${i}@mail${i}.fictional-isp.net`, message: `${topic} https://site${i}.fictional.example/go`, source_page: "contact" }, over);
const DEC19 = [
  ...[["casino bonus", 0], ["torrent tracker", 1], ["casino free spins", 2], ["torrent mirror", 3], ["darknet market", 4], ["adult videos onion", 5],
    ["pharmacy list", 6], ["casino new", 7], ["online course platform", 8], ["casino slon", 9]].map(([t, i]) => {
    const f = XR(i, t);
    f.last_name = f.first_name;
    return { id: "XR " + t, exp: "C", f };
  }),
  { id: "XR pharma with HTML links (different names)", exp: "C", f: XR(10, "cheap pills", { first_name: "Mike", last_name: "Parker",
    message: 'Buy now <a href="https://pills.fictional.example">cheap pills</a> and [url=https://pills.fictional.example]more[/url]' }) },
  { id: "link in the name ($3k promo lure)", exp: "C", f: { first_name: "Get $3000 https://promo.fictional.example/x", last_name: "Bonus",
    email: "lure@fictional-mailer.net", message: "Claim today", source_page: "contact" } },
  ...[1, 2].map((i) => ({ id: "lead-generation mailer " + i, exp: "C", f: { first_name: "Jenna", last_name: "Cole", company: "Growth Partners LLC",
    email: `jenna${i}@growth-partners.fictional.example`, source_page: "contact",
    message: "We book qualified sales meetings for IT companies. Interested? To opt out: https://mailer.fictional.example/unsubscribe.aspx?d=AbC123" + i } })),
  { id: "SEO pitch, direct post", exp: "R", f: { first_name: "Rahul", email: "rahul@rank-agency.fictional.example", source_page: "contact",
    message: "Hello, I noticed your website is not on the first page of Google. Our SEO team can fix that. Reply for a free audit." } },
  { id: "virtual-assistant pitch, direct post", exp: "R", f: { first_name: "Mae", last_name: "Santos", email: "mae@va-team.fictional.example", source_page: "contact",
    message: "We provide virtual assistants for IT companies at $8/hour. Can I send you our rates?" } },
  { id: "agency pitch through the real form (Turnstile passed)", exp: "A/B", token: true, f: { first_name: "Olivia", last_name: "Grant", company: "Brightline Media",
    email: "olivia@brightline.fictional.example", phone: "818-555-0182", source_page: "contact", submission_id: "sid-" + uniq(), form_version: "20261218v54",
    message: "Hi, we help managed IT providers get more clients with video marketing. Would you be open to a quick call next week?" } },
];

test("v5.6 VALIDATION §3/§8: today's 17 individual notifications (invented look-alikes): 14 confirmed campaigns go to the spam digest (Tier 3), the 2 direct-posted pitches to the review digest (Tier 2), the real-form visitor stays individual; the 12/16-18 campaigns stay Tier 3 even when verified", async () => {
  resetWorld();
  world.ts = TS_PASS;
  const { db, env } = fresh(TS_ENV);
  nextSweep();
  const got = {};
  for (const c of DEC19) {
    const f = Object.assign({}, c.f, c.token ? { "cf-turnstile-response": "TOKEN-ok" } : {});
    const j = (await post(f, { env })).json;
    assert.equal(j.received, true, c.id);
    const p = payloadOf(db, j.refNumber);
    got[c.id] = p.cat;
    if (c.exp === "A/B") assert.ok(p.cat === "A" || (p.cat === "B" && p.route === "verified-with-automated-signs"), `${c.id}: ${p.cat}`);
    else assert.equal(p.cat, c.exp, `${c.id}: ${JSON.stringify(p.shadow && p.shadow.reasons)}`);
    advance(120);
  }
  const n = (cat) => Object.values(got).filter((x) => x === cat).length;
  assert.deepEqual([n("C"), n("R"), n("A") + n("B")], [14, 2, 1]);
  assert.equal(notifications().length, 1, "17 individual notifications become 1");
  // and the 12/16-18 campaigns, with a passing Turnstile token as well
  for (const f of [tefgm(1, { "cf-turnstile-response": "TOKEN-ok" }), { first_name: "SCAM SERVICE 24/7", email: "s@fictional-mailer.net", message: "x",
    source_page: "contact", "cf-turnstile-response": "TOKEN-ok" }]) {
    const j = (await post(f, { env })).json;
    assert.equal(payloadOf(db, j.refNumber).cat, "C");
  }
  assert.equal(notifications().length, 1);
});

test("v5.6 §8 scenarios (Turnstile on): phone only, email only, personal email, a short message, empty optional fields, mobile, no JavaScript, a fast autofill, 5+ minutes on the page, one office: every one received; verified = Tier 1, unverified = Tier 2", async () => {
  resetWorld();
  world.ts = (b) => (b.response === "TOKEN-ok" ? TS_PASS() : { success: false, "error-codes": ["timeout-or-duplicate"] });
  const { db, env } = fresh(TS_ENV);
  const cases = [
    ["phone only, verified", { email: "", phone: "(818) 555-0142" }, "TOKEN-ok", "A"],
    ["phone only, unverified", { email: "", phone: "818.555.0143" }, null, "R"],
    ["email only, verified", { phone: "" }, "TOKEN-ok", "A"],
    ["email only, unverified", { phone: "" }, null, "R"],
    ["personal email", { email: `pat.${uniq()}@gmail.com` }, null, "R"],
    ["a one-word message", { message: "help" }, "TOKEN-ok", "A"],
    ["every optional field empty", { first_name: "", last_name: "", company: "", message: "", interest: "" }, null, "R"],
    ["a fast autofill (sent before the widget had a token)", { ts_state: "waiting" }, null, "R"],
    ["the widget blocked by a privacy tool", { ts_state: "load-failed" }, null, "R"],
    ["an expired token after a long pause", {}, "TOKEN-old", "R"],
  ];
  for (const [name, over, tok, want] of cases) {
    const r = await post(fields(Object.assign({}, over, tok ? { "cf-turnstile-response": tok } : {})), { env });
    assert.equal(r.status, 200, name);
    assert.equal(r.json.received, true, name);
    assert.equal(payloadOf(db, r.json.refNumber).cat, want, name);
  }
  // mobile
  const mob = await post(fields({ "cf-turnstile-response": "TOKEN-ok" }), { env, headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile" } });
  assert.equal(payloadOf(db, mob.json.refNumber).cat, "A");
  // no JavaScript: the plain HTML form post (303 to the thank-you page) = Tier 2
  const f = fields();
  delete f.submission_id;
  delete f.form_version;
  const res = await call(onRequestPost, new Request("https://prolinksystems.com/api/contact", { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", "CF-Connecting-IP": newIp() }, body: new URLSearchParams(f).toString() }), env);
  assert.equal(res.status, 303);
  const ref = res.headers.get("Location").match(/received=(PLS-[A-Z0-9]{6})/)[1];
  assert.deepEqual([payloadOf(db, ref).cat, row(db, ref).status], ["R", "review"]);
  // 5+ minutes on the page: the pass still counts and the (auto-refreshed) token verifies: Tier 1 + a confirmation
  const p = await passFor({ env });
  advance(6 * 60);
  const slow = await post(comp({ form_pass: p, "cf-turnstile-response": "TOKEN-ok" }), { env });
  assert.equal(payloadOf(db, slow.json.refNumber).cat, "A");
  assert.equal(slow.json.confirmation, true);
  // several people from one office within minutes, verified: each individually, none held
  for (let i = 0; i < 4; i++) {
    const o = await post(fields({ first_name: ["Ana", "Ben", "Cy", "Di"][i], "cf-turnstile-response": "TOKEN-ok" }), { env, ip: "192.0.2.55" });
    assert.deepEqual([payloadOf(db, o.json.refNumber).cat, row(db, o.json.refNumber).status], ["A", "sent"]);
  }
  const k = (await get("/api/contact?health=1", { env })).json;
  assert.equal(k.ok, true);
  // nothing in the spam digest, nothing lost
  assert.equal(db.rows().filter((x) => x.status === "spamq").length, 0);
  assert.ok(db.rows().every((x) => ["sent", "review"].includes(x.status)));
  advance(15 * 60);
  nextSweep();
  await get("/api/contact?health=1", { env });
  assert.ok(db.rows().every((x) => x.status === "sent"), "every Tier 2 inquiry went out in the review digest");
  assert.equal(reviewDigests().length, 1);
});

test("v5.6 MAXIMUM DELAY: with the uptime monitor's health check every 5 minutes, a Tier 2 inquiry reaches info@ 15-20 minutes after it arrived (measured); health turns red at 45 minutes if the digest cannot be sent, and recovers", async () => {
  // worst case: the inquiry arrives 1 second after a health check
  for (const offset of [1, 150, 299]) {
    resetWorld();
    const { db, env } = fresh(TS_ENV);
    nextSweep();
    await get("/api/contact?health=1", { env });
    advance(offset);
    const t0 = nowSec();
    const j = (await post(fields(), { env })).json;
    advance(300 - offset);                                         // back on the monitor's 5-minute beat
    let at = null;
    for (let i = 0; i < 8 && at === null; i++) {
      await get("/api/contact?health=1", { env });
      if (reviewDigests().length) at = nowSec() - t0;
      else advance(300);
    }
    assert.ok(at !== null && at >= 15 * 60 && at <= 20 * 60, `offset ${offset}: sent after ${at} s`);
    assert.equal(row(db, j.refNumber).status, "sent");
  }
  // the digest failing: kept, retried at every sweep; red after 45 minutes; green again once it goes out
  resetWorld();
  const { db, env } = fresh(TS_ENV);
  const j = (await post(fields(), { env })).json;
  world.sendStatus = 503;
  advance(16 * 60);
  nextSweep();
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(row(db, j.refNumber).status, "review", "kept");
  advance(30 * 60);
  nextSweep();
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "review-undelivered");
  world.sendStatus = 202;
  nextSweep();
  await get("/api/contact?health=1", { env });
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(row(db, j.refNumber).status, "sent");
  assert.equal(reviewDigests().length, 1);
});

test("v5.6 FLOOD: 130 unverified submissions without a campaign signature are all kept; the review digest lists 100 per email (the rest next sweep), health warns while more than 100 wait; a genuine verified visitor in the middle is individual at once", async () => {
  resetWorld();
  world.ts = TS_PASS;
  const { db, env } = fresh(TS_ENV);
  for (let i = 0; i < 130; i++) {
    await post(fields({ message: `Promo number ${i}`, email: `p${i}@fictional-mailer${i % 7}.net` }), { env, ip: `203.0.113.${(i % 5) + 1}` });
    if (i === 64) {
      const g = (await post(fields({ "cf-turnstile-response": "TOKEN-ok" }), { env })).json;
      assert.deepEqual([payloadOf(db, g.refNumber).cat, row(db, g.refNumber).status], ["A", "sent"]);
    }
  }
  assert.equal(notifications().length, 1);
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.ok(h.json.warnings.includes("review-backlog"), JSON.stringify(h.json.warnings));
  advance(15 * 60);
  nextSweep();
  await get("/api/contact?health=1", { env });
  nextSweep();
  await get("/api/contact?health=1", { env });
  const dg = reviewDigests();
  assert.equal(dg.length, 2);
  assert.match(dg[0].subject, /^\[REVIEW REQUIRED\] Potential Website Inquiries \(100; 30 more in the next email\) — Pro Link Systems Website$/, "v5.7: the subject counts what the email lists");
  assert.match(dg[0].html, /30 more are waiting and follow in the next email, within minutes/);
  assert.equal(dg[1].subject.match(REVIEW_SUBJECT)[1], "30");
  assert.ok(db.rows().every((x) => x.status === "sent"));
});

test("v5.6 SWITCHES: CONTACT_REVIEW=off, the database switch and CONTACT_TURNSTILE=off each send unverified inquiries individually again (queued ones at the next sweep) without a redeploy of the code; the health check says why", async () => {
  // 1) CONTACT_REVIEW=off (Cloudflare Pages + redeploy)
  resetWorld();
  let { db, env } = fresh(withTs({ CONTACT_REVIEW: "off" }));
  let j = (await post(fields(), { env })).json;
  assert.deepEqual([payloadOf(db, j.refNumber).cat, row(db, j.refNumber).status], ["B", "sent"]);
  assert.match(notifications()[0].html, /delivered individually because the review digest is switched off \(CONTACT_REVIEW\)/);
  let h = await get("/api/contact?health=1", { env });
  assert.ok(h.json.warnings.includes("review-switched-off"));
  // 2) the database switch (one SQL statement in the D1 console; no redeploy), and back
  resetWorld();
  ({ db, env } = fresh(TS_ENV));
  const queued = (await post(fields(), { env })).json;
  assert.equal(row(db, queued.refNumber).status, "review");
  const SRC_TXT = (await import("node:fs")).readFileSync(new URL("../functions/api/contact.js", import.meta.url), "utf8");
  const offSql = "INSERT INTO contact_state (k, v, exp) VALUES ('switch:review', 'off', 4102444800) ON CONFLICT(k) DO UPDATE SET v = 'off', exp = 4102444800;";
  const onSql = "DELETE FROM contact_state WHERE k = 'switch:review';";
  assert.ok(SRC_TXT.includes(offSql) && SRC_TXT.includes(onSql), "the documented statements are the ones tested");
  db.db.exec(offSql);
  nextSweep();
  h = await get("/api/contact?health=1", { env });                  // its sweep flushes the queue
  assert.ok(h.json.warnings.includes("review-switched-off"));
  assert.equal(row(db, queued.refNumber).status, "sent");
  assert.equal(reviewDigests().length, 1, "what was waiting went out at once");
  j = (await post(fields(), { env })).json;
  assert.deepEqual([payloadOf(db, j.refNumber).cat, row(db, j.refNumber).status], ["B", "sent"]);
  db.db.exec(onSql);
  j = (await post(fields(), { env })).json;
  assert.equal(payloadOf(db, j.refNumber).cat, "R", "back on");
  // 3) CONTACT_TURNSTILE=off with the keys still set: exactly v5.5 (no Cloudflare call, no Tier 2, no review queue)
  resetWorld();
  world.ts = TS_PASS;
  ({ db, env } = fresh(withTs({ CONTACT_TURNSTILE: "off" })));
  j = (await post(fields({ "cf-turnstile-response": "TOKEN-ok" }), { env })).json;
  assert.equal(world.tsSeen.length, 0);
  assert.deepEqual([payloadOf(db, j.refNumber).ts.s, payloadOf(db, j.refNumber).cat, row(db, j.refNumber).status], ["off", "B", "sent"]);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.json.queue.review, undefined);
  // 4) unset CONTACT_TURNSTILE with both keys = on (the default once the secret is added)
  resetWorld();
  world.ts = TS_PASS;
  ({ db, env } = fresh({ CONTACT_TURNSTILE_SITEKEY: "0xTEST-SITEKEY", CONTACT_TURNSTILE_SECRET: "0xTEST-SECRET-NOT-REAL" }));
  j = (await post(fields({ "cf-turnstile-response": "TOKEN-ok" }), { env })).json;
  assert.equal(payloadOf(db, j.refNumber).cat, "A");
});

test("v5.6 FAILOVER from the visitors' browsers: a form-page visitor whose widget reports a set-up error (110200: domain not allowed) starts the failover at once; widget load failures need two in an hour; a bot's report without a form-page pass changes nothing", async () => {
  // a bot (no pass) claiming a set-up error: ignored
  resetWorld();
  let { db, env } = fresh(TS_ENV);
  let j = (await post(fields({ ts_state: "error", ts_err: "110200" }), { env })).json;
  assert.equal(payloadOf(db, j.refNumber).cat, "R");
  assert.equal(tsAlerts().length, 0);
  // a real form-page visitor (valid pass): an immediate failover + one alert
  let p = await passFor({ env });
  advance(5);
  j = (await post(comp({ form_pass: p, ts_state: "error", ts_err: "110200" }), { env })).json;
  assert.deepEqual([payloadOf(db, j.refNumber).cat, row(db, j.refNumber).status], ["B", "sent"]);
  assert.equal(tsAlerts().length, 1);
  assert.match(tsAlerts()[0].html, /not set up correctly \(widget-110200\)/);
  assert.ok(!("ts_state" in payloadOf(db, j.refNumber).f) && !("ts_err" in payloadOf(db, j.refNumber).f), "never listed as form fields");
  // widget load failures from form-page visitors: the second in an hour starts it
  resetWorld();
  ({ db, env } = fresh(TS_ENV));
  const cats = [];
  for (let i = 0; i < 2; i++) {
    p = await passFor({ env });
    advance(5);
    j = (await post(comp({ form_pass: p, ts_state: "load-failed" }), { env })).json;
    cats.push(payloadOf(db, j.refNumber).cat);
  }
  assert.deepEqual(cats, ["R", "B"]);
  assert.equal(tsAlerts().length, 1);
});

test("a Turnstile-verified visitor is not held because their network flooded (shared office, VPN); unverified ones go to the review digest (Tier 2 is never held); with Tier 2 off the extras are held as before", async () => {
  for (const review of ["on", "off"]) {
    resetWorld();
    world.ts = TS_PASS;
    const { db, env } = fresh(withTs(review === "off" ? { CONTACT_REVIEW: "off" } : {}));
    const ip = "203.0.113.44";
    const early = [];
    for (let i = 0; i < 10; i++) early.push((await post(fields(), { ip, env })).json);
    const unverified = (await post(fields(), { ip, env })).json;
    const verified = (await post(fields({ "cf-turnstile-response": "TOKEN-office" }), { ip, env })).json;
    assert.equal(row(db, verified.refNumber).status, "sent", review);
    if (review === "on") {
      assert.ok([...early, unverified].every((j) => row(db, j.refNumber).status === "review"), "Tier 2: waiting for the review digest, not held");
      assert.equal(notifications().length, 1);
      advance(15 * 60);
      nextSweep();
      await get("/api/contact?health=1", { env });
      assert.equal(reviewDigests().length, 1);
      assert.equal(reviewDigests()[0].subject.match(REVIEW_SUBJECT)[1], "11");
    } else {
      assert.equal(row(db, unverified.refNumber).status, "held");
      assert.equal(notifications().length, 11);
    }
  }
});

test("CONTACT_CONFIRM=verified: only a Turnstile-verified visitor with no automated signs gets a confirmation; the page says so only when it was sent", async () => {
  let db, env;
  for (const review of ["on", "off"]) {
    resetWorld();
    world.ts = (b) => (b.response === "TOKEN-good" ? TS_PASS() : b.response === "TOKEN-down" ? "throw" : { success: false, "error-codes": ["invalid-input-response"] });
    ({ db, env } = fresh(withTs(Object.assign({ CONTACT_CONFIRM: "verified" }, review === "off" ? { CONTACT_REVIEW: "off" } : {}))));
    const ok = await post(fields({ "cf-turnstile-response": "TOKEN-good" }), { env });
    assert.equal(ok.json.confirmation, true);
    assert.match(ok.json.message, /We have received your inquiry and sent a confirmation to your email address/);
    assert.equal(confirmations().length, 1);
    assert.equal(row(db, ok.json.refNumber).confirm, "sent");
    assert.doesNotMatch(confirmations()[0].html, /Dana|Rivera|Microsoft 365/, "the confirmation repeats nothing the visitor typed");
    assert.match(confirmations()[0].html, new RegExp(ok.json.refNumber));
    const unv = review === "on" ? "skipped:review" : "skipped:unverified";
    const cases = [
      ["no token", fields(), unv],
      ["a rejected token", fields({ "cf-turnstile-response": "TOKEN-bad" }), unv],
      ["Cloudflare down (once)", fields({ "cf-turnstile-response": "TOKEN-down" }), unv],
      ["verified but a campaign signature", tefgm(0, { "cf-turnstile-response": "TOKEN-good" }), "skipped:spam-digest"],
      ["phone only", fields({ email: "", "cf-turnstile-response": "TOKEN-good" }), "skipped:no-email"],
    ];
    for (const [name, body, expect] of cases) {
      const r = await post(body, { env });
      assert.equal(r.json.received, true, name);
      assert.equal(r.json.confirmation, false, name);
      assert.doesNotMatch(r.json.message, /sent a confirmation/, name);
      assert.equal(row(db, r.json.refNumber).confirm, expect, `${name} (Tier 2 ${review})`);
    }
    assert.equal(confirmations().length, 1);
    if (review === "off") {
      assert.equal(notifications().length, 5, "every inquiry but the campaign is still delivered individually (Tier 2 off)");
      assert.match(notifications()[1].html, /No confirmation email was sent to this visitor<\/strong> \(only Turnstile-verified visitors get one/,
        "the team sees that this visitor got no confirmation, so they reply personally");
    } else {
      assert.equal(notifications().length, 2, "verified ones individually; the 3 unverified wait for the review digest");
      advance(15 * 60);
      nextSweep();
      await get("/api/contact?health=1", { env });
      assert.equal(reviewDigests()[0].subject.match(REVIEW_SUBJECT)[1], "3");
      assert.match(reviewDigests()[0].html, /none of them got a confirmation email/);
    }
  }
  // the pattern check unavailable: no confirmation (eligibility can't be established)
  resetWorld();
  world.ts = TS_PASS;
  ({ db, env } = fresh(withTs({ CONTACT_CONFIRM: "verified", CONTACT_SHADOW: "test-error" })));
  const r = await post(fields({ "cf-turnstile-response": "TOKEN-good" }), { env });
  assert.equal(r.json.confirmation, false);
  assert.equal(row(db, r.json.refNumber).confirm, "skipped:unverified");
});

test("CONTACT_CONFIRM=script (no third party): only a submission sent by the page's own current script, with no automated signs, gets a confirmation; direct posts (the December campaign), no JavaScript and old pages never do; the strict safeguards apply", async () => {
  resetWorld();
  // routing off here, to test the script rule itself (with routing on, the campaign never reaches it: spam digest)
  let { db, env } = fresh({ CONTACT_CONFIRM: "script", CONTACT_ROUTE: "off" });
  const email = `script.${uniq()}@riveradental.net`;
  const ok = await post(fields({ email }), { env });
  assert.equal(ok.json.confirmation, true);
  assert.match(ok.json.message, /We have received your inquiry and sent a confirmation to your email address/);
  assert.equal(confirmations().length, 1);
  assert.equal(row(db, ok.json.refNumber).confirm, "sent");
  assert.doesNotMatch(confirmations()[0].html, /Dana|Rivera|Microsoft 365/, "the confirmation repeats nothing the visitor typed");
  assert.match(confirmations()[0].html, new RegExp(ok.json.refNumber));
  const cases = [
    ["a direct post (no page script, as the December campaign sent)", noScript(fields()), "skipped:no-script"],
    ["a page from before 2026-12-15", fields({ form_version: "20261127v4" }), "skipped:no-script"],
    ["a form version without its submission id", fields({ submission_id: "" }), "skipped:no-script"],
    ["the campaign itself", tefgm(1), "skipped:no-script"],
    // the two fields are easy to fake; this campaign's own content still shows (smarter fakes meet the outbound limits)
    ["the campaign with the two page fields forged", tefgm(2, { submission_id: "sid-forged-000002", form_version: "20261215v5" }), "skipped:auto-signs"],
    ["phone only", fields({ email: "", submission_id: "sid-" + uniq() }), "skipped:no-email"],
    ["the same address again within 24 hours", fields({ email }), "skipped:repeat-target"],
  ];
  for (const [name, body, expect] of cases) {
    const r = await post(body, { env });
    assert.equal(r.json.received, true, name);
    assert.equal(r.json.confirmation, false, name);
    assert.doesNotMatch(r.json.message, /sent a confirmation/, name);
    assert.equal(row(db, r.json.refNumber).confirm, expect, name);
  }
  assert.equal(confirmations().length, 1);
  assert.equal(notifications().length, 1 + cases.length, "every inquiry is still delivered");
  assert.equal(world.tsSeen.length, 0, "Cloudflare is never asked");
  const direct = notifications()[1];
  assert.match(direct.html, /No confirmation email was sent to this visitor<\/strong> \(only submissions sent from the form page itself get one/,
    "the team sees that this visitor got no confirmation, so they reply personally");
  // the pattern check unavailable: no confirmation (that it is a person can't be established)
  resetWorld();
  ({ db, env } = fresh({ CONTACT_CONFIRM: "script", CONTACT_SHADOW: "test-error" }));
  const r = await post(fields(), { env });
  assert.equal(r.json.confirmation, false);
  assert.equal(row(db, r.json.refNumber).confirm, "skipped:auto-signs");
  // switched to "script" after a submission was stored under "on": the delivery-time check applies the new mode
  resetWorld();
  ({ db, env } = fresh({ CONTACT_CONFIRM: "script" }));
  world.sendStatus = 503;                              // Microsoft down: stored, delivered by the retry sweep
  const late = await post(noScript(fields()), { env: envWith(db, { CONTACT_CONFIRM: "on" }) });
  assert.equal(late.json.received, true);
  assert.equal(row(db, late.json.refNumber).status, "pending");
  world.sendStatus = 202;
  advance(31);
  await get("/api/contact?health=1", { env });         // the sweep runs under the current setting ("script")
  assert.equal(row(db, late.json.refNumber).status, "sent");
  assert.equal(notifications().length, 1);
  assert.equal(confirmations().length, 0, "a direct post stored under 'on' gets no confirmation once 'script' is in force");
  assert.equal(row(db, late.json.refNumber).confirm, "skipped:no-script");
});

test("confirmation safeguards (outbound only): never twice to one address, a 4th within an hour pauses them for 6 hours with ONE alert, at most 10 a day, staff tests exempt; every inquiry is still delivered", async () => {
  resetWorld();
  world.ts = TS_PASS;
  let { db, env } = fresh(withTs({ CONTACT_CONFIRM: "verified" }));
  const tok = { "cf-turnstile-response": "TOKEN-ok" };
  const email = `twice.${uniq()}@riveradental.net`;
  const a = await post(fields(Object.assign({ email }, tok)), { env });
  const b = await post(fields(Object.assign({ email }, tok)), { env });
  assert.deepEqual([a.json.confirmation, b.json.confirmation], [true, false]);
  assert.equal(row(db, b.json.refNumber).confirm, "skipped:repeat-target");
  // (each from its own network and company domain from here on, so each limit shows on its own)
  const burst = [];
  for (let i = 0; i < 4; i++) burst.push((await post(comp(tok), { env })).json);
  assert.deepEqual(burst.map((j) => row(db, j.refNumber).confirm), ["sent", "sent", "skipped:paused", "skipped:paused"]);
  assert.deepEqual(burst.map((j) => j.confirmation), [true, true, false, false]);
  const alerts = sent.filter((m) => /\[ALERT\] Visitor confirmation emails paused for 6 hours/.test(m.subject));
  assert.equal(alerts.length, 1, "one alert per pause");
  assert.match(alerts[0].html, /Inquiries are not affected/);
  assert.match(alerts[0].html, /Turnstile is not switched on/, "nothing escalates automatically");
  assert.equal(notifications().length, 6);
  advance(6 * 3600 + 60);
  const after = (await post(comp(tok), { env })).json;
  assert.equal(after.confirmation, true, "after 6 hours they resume");
  // the daily limit (burst limit raised so the day limit shows on its own): reaching it pauses them for 24 hours,
  // with ONE alert; staff tests are exempt
  resetWorld();
  world.ts = TS_PASS;
  ({ db, env } = fresh(withTs({ CONTACT_CONFIRM: "verified", CONTACT_CONFIRM_HOUR_MAX: "100" })));
  const day = [];
  for (let i = 0; i < 12; i++) day.push((await post(comp(tok), { env })).json);
  assert.equal(day.filter((j) => j.confirmation).length, 10);
  assert.deepEqual(day.slice(10).map((j) => row(db, j.refNumber).confirm), ["skipped:day-cap", "skipped:paused"]);
  const dayAlerts = sent.filter((m) => /\[ALERT\] Visitor confirmation emails paused for 24 hours/.test(m.subject));
  assert.equal(dayAlerts.length, 1);
  assert.match(dayAlerts[0].html, /limit of 10 visitor confirmation emails was reached/);
  const staffTest = (await post(fields(Object.assign({ email: `qa.${uniq()}@prolinksystems.com` }, tok)), { env })).json;
  assert.equal(staffTest.confirmation, true, "staff tests don't count against (or stop at) the shared limits");
  assert.equal(notifications().length, 13, "every inquiry is still delivered");
  advance(24 * 3600 + 60);
  assert.equal((await post(comp(tok), { env })).json.confirmation, true, "they resume the next day");
});

test("confirmation limits per sending network (2 a day) and per company email domain (3 a day; personal mailboxes exempt); inquiries unaffected", async () => {
  resetWorld();
  let { db, env } = fresh({ CONTACT_CONFIRM: "on", CONTACT_CONFIRM_HOUR_MAX: "100", CONTACT_CONFIRM_DAY_MAX: "100" });
  // one network (an office, a VPN exit, or one bot): the third confirmation that day is skipped
  const ip = "203.0.113.90";
  const net = [];
  for (let i = 0; i < 3; i++) net.push((await post(comp(), { env, ip })).json);
  assert.deepEqual(net.map((j) => row(db, j.refNumber).confirm), ["sent", "sent", "skipped:net-cap"]);
  assert.deepEqual(net.map((j) => j.received), [true, true, true]);
  // the notification goes first (never delayed by these checks), so it says a confirmation is due unless a limit stops it
  assert.match(notifications()[2].html, /Confirmation email: due to go to the visitor right after this notice, unless an outbound limit stops it/);
  // one company domain from different networks: the fourth is skipped
  const domain = `${uniq()}-dental.com`;
  const dom = [];
  for (let i = 0; i < 4; i++) dom.push((await post(fields({ email: `staff${i}.${uniq()}@${domain}` }), { env })).json);
  assert.deepEqual(dom.map((j) => row(db, j.refNumber).confirm), ["sent", "sent", "sent", "skipped:domain-cap"]);
  // personal mailboxes are not limited as a group
  const gm = [];
  for (let i = 0; i < 4; i++) gm.push((await post(fields({ email: `person${i}.${uniq()}@gmail.com` }), { env })).json);
  assert.deepEqual(gm.map((j) => row(db, j.refNumber).confirm), ["sent", "sent", "sent", "sent"]);
  assert.equal(notifications().length, 11, "every inquiry is still delivered at once");
  assert.equal(db.rows().filter((r) => r.status !== "sent").length, 0);
  // a new UTC day: the counts start again
  advance(86400);
  assert.equal(row(db, (await post(comp(), { env, ip })).json.refNumber).confirm, "sent");
});

test("Microsoft 365 refusing a confirmation (403/429) pauses them for 24 hours with ONE alert; a single other failure (e.g. one bad address) pauses nothing, a second that day does; inquiry delivery is never affected", async () => {
  for (const status of [403, 429]) {
    resetWorld();
    const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
    world.sendStatusFor = (m) => (/Your inquiry has been received/.test(m.message.subject) ? status : 202);
    const a = await post(comp(), { env });
    assert.equal(a.json.received, true);
    assert.equal(a.json.confirmation, false);
    assert.equal(row(db, a.json.refNumber).confirm, "failed");
    world.sendStatusFor = null;
    const b = await post(comp(), { env });
    assert.equal(row(db, b.json.refNumber).confirm, "skipped:paused", status + ": paused after the refusal");
    const alerts = sent.filter((m) => /\[ALERT\] Visitor confirmation emails paused for 24 hours/.test(m.subject));
    assert.equal(alerts.length, 1, String(status));
    assert.match(alerts[0].html, new RegExp(`refused to send a visitor confirmation \\(HTTP ${status}\\)`));
    assert.equal(notifications().length, 2, "both inquiries delivered");
  }
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  world.sendStatusFor = (m) => (/Your inquiry has been received/.test(m.message.subject) ? 503 : 202);
  const one = await post(comp(), { env });
  assert.equal(row(db, one.json.refNumber).confirm, "failed");
  world.sendStatusFor = null;
  const fine = await post(comp(), { env });
  assert.equal(row(db, fine.json.refNumber).confirm, "sent", "one failure pauses nothing");
  world.sendStatusFor = (m) => (/Your inquiry has been received/.test(m.message.subject) ? 503 : 202);
  await post(comp(), { env });
  world.sendStatusFor = null;
  const paused = await post(comp(), { env });
  assert.equal(row(db, paused.json.refNumber).confirm, "skipped:paused", "a second failure that day pauses them");
  assert.equal(sent.filter((m) => /\[ALERT\] Visitor confirmation emails paused for 24 hours/.test(m.subject)).length, 1);
  assert.equal(notifications().length, 4);
});

test("the confirmation email has no links of any kind and nothing the visitor typed", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: "on" });
  const r = await post(fields({ first_name: "Visit", last_name: "www.spam-example.com", company: "https://bad.example/x" }), { env });
  assert.equal(r.json.confirmation, false, "link-like fields never get one");
  const ok = await post(comp(), { env });
  assert.equal(ok.json.confirmation, true);
  const html = confirmations()[0].html;
  assert.doesNotMatch(html, /<a\b|href|https?:|www\.|mailto:|tel:/i);
  assert.match(html, new RegExp(ok.json.refNumber));
  assert.match(html, /1-800-890-6133/, "the phone number as plain text");
  assert.doesNotMatch(html, /Dana|Rivera|Microsoft 365|riveradental|clinic-/);
});

test("the confirmation email names the offer 'Free IT Consultation', the website's term (REL-20261218-H)", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_CONFIRM: "on" });
  const ok = await post(comp(), { env });
  assert.equal(ok.json.confirmation, true);
  const html = confirmations()[0].html;
  assert.match(html, /one business day<\/strong> to schedule your Free IT Consultation\./, "the opening paragraph");
  assert.match(html, /Within 1 business day to schedule your Free IT Consultation\./, "step 2");
  assert.equal((html.match(/Free IT Consultation/g) || []).length, 2, "exactly the two approved places");
  assert.doesNotMatch(html, /discovery call|complimentary/i, "the older wording is gone");
  assert.doesNotMatch(html, /free assessment/i, "'assessment' names the paid products only");
});

test("the page is told a confirmation was sent only when Microsoft accepted it", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "on" });
  world.sendStatusFor = (m) => (/Your inquiry has been received/.test(m.message.subject) ? 503 : 202);
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true);
  assert.equal(r.json.confirmation, false);
  assert.doesNotMatch(r.json.message, /sent a confirmation/);
  assert.equal(row(db, r.json.refNumber).confirm, "failed");
  assert.equal(notifications().length, 1);
});

test("GET ?cfg=1 gives the page the public site key (null while Turnstile is off or half set up) and a fresh pass; never cached; never a secret", async () => {
  let r = await get("/api/contact?cfg=1");
  assert.equal(r.status, 200);
  assert.equal(r.json.ts, null);
  assert.match(r.json.pass, /^p1\.[0-9a-z]+\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{8}\.[A-Za-z0-9_-]{8}\.[A-Za-z0-9_-]{22}$/);
  assert.equal(r.headers.get("Cache-Control"), "no-store", "a pass is per browser: never cached");
  const r2 = await get("/api/contact?cfg=1");
  assert.notEqual(r2.json.pass, r.json.pass, "a new one every time");
  const { env } = fresh(TS_ENV);
  r = await get("/api/contact?cfg=1", { env });
  assert.deepEqual(r.json.ts, { sitekey: "0xTEST-SITEKEY", action: "contact", appearance: "interaction-only" });
  assert.deepEqual(Object.keys(r.json).sort(), ["pass", "ts"]);
  assert.ok(!r.text.includes("SECRET") && !r.text.includes("secret"));
  for (const [v, want] of [["always", "always"], [" Execute ", "execute"], ["bogus", "interaction-only"]]) {
    r = await get("/api/contact?cfg=1", { env: Object.assign({}, env, { CONTACT_TURNSTILE_APPEARANCE: v }) });
    assert.equal(r.json.ts.appearance, want, v);
  }
  // v5.6: without CONTACT_TURNSTILE_SITEKEY the dedicated widget's public key from the code is used...
  r = await get("/api/contact?cfg=1", { env: Object.assign({}, env, { CONTACT_TURNSTILE_SITEKEY: "" }) });
  assert.deepEqual(r.json.ts, { sitekey: "0x4AAAAAAG4b4g4A9zHneZPX", action: "contact", appearance: "interaction-only" });
  const code = (await import("node:fs")).readFileSync(new URL("../functions/api/contact.js", import.meta.url), "utf8");
  assert.match(code, /const TS_SITEKEY = "0x4AAAAAAG4b4g4A9zHneZPX";/);
  // ...but nothing is loaded while the secret is missing (the release before the owner adds it) or Turnstile is off
  for (const extra of [{ CONTACT_TURNSTILE_SECRET: "" }, { CONTACT_TURNSTILE_SITEKEY: "", CONTACT_TURNSTILE_SECRET: "" },
    { CONTACT_TURNSTILE: "off" }, { CONTACT_TURNSTILE: "on", CONTACT_TURNSTILE_SECRET: "" }]) {
    r = await get("/api/contact?cfg=1", { env: Object.assign({}, env, extra) });
    assert.equal(r.json.ts, null, JSON.stringify(extra));
  }
  // a preview without the Microsoft settings has no signing key: no pass (and nothing breaks)
  r = await get("/api/contact?cfg=1", { env: {} });
  assert.deepEqual(r.json, { ts: null, pass: null });
});

// ---------------------------------------------------------------- the confirmation eligibility pass (v5.4)
const UA = "Mozilla/5.0 (Windows NT 10.0)";                  // what post() sends
async function passFor({ env = ENV, ua = UA, ip = "198.51.100.200" } = {}) {
  const res = await call(onRequest, new Request("https://prolinksystems.com/api/contact?cfg=1", { method: "GET",
    headers: { "User-Agent": ua, "CF-Connecting-IP": ip } }), env);
  return (await res.json()).pass;
}

test("CONTACT_CONFIRM=pass: only a submission with a valid, unused pass from the same browser gets a confirmation; the pass never affects acceptance, storage or delivery", async () => {
  resetWorld();
  let { db, env } = fresh({ CONTACT_CONFIRM: "pass" });
  // valid: issued to this browser, sent back after a few seconds (the network may change: phones)
  const p1 = await passFor({ env });
  advance(5);
  const ok = await post(comp({ form_pass: p1 }), { env, ip: "203.0.113.120" });
  assert.equal(ok.json.confirmation, true);
  assert.equal(row(db, ok.json.refNumber).confirm, "sent");
  assert.deepEqual({ s: payloadOf(db, ok.json.refNumber).pass.s, net: payloadOf(db, ok.json.refNumber).pass.net }, { s: "ok", net: "changed" });
  assert.ok(!("form_pass" in payloadOf(db, ok.json.refNumber).f), "the pass is never stored with the fields");
  assert.ok(!notifications()[0].html.includes(p1), "and never shown");
  assert.match(notifications()[0].html, /Form-page pass \(decides only whether a confirmation email may go out; it never affects delivery\): valid/);
  // every other case: received, stored and delivered exactly the same; no confirmation
  const forged = p1.slice(0, -3) + (p1.endsWith("AAA") ? "BBB" : "AAA");
  const used = await passFor({ env });
  advance(5);
  await post(comp({ form_pass: used }), { env });
  const cases = [
    ["no pass (no JavaScript, an old page, a direct post)", () => comp(), "missing"],
    ["made up", () => comp({ form_pass: "p1.abc.AAAAAAAAAAAAAAAA.AAAAAAAA.AAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA" }), "invalid"],
    ["altered", () => comp({ form_pass: forged }), "invalid"],
    ["already used for another inquiry", () => comp({ form_pass: used }), "ok"],
    ["the campaign itself, with a real pass", async () => { const p = await passFor({ env }); advance(3); return tefgm(3, { form_pass: p }); }, "ok"],
  ];
  for (const [name, make, passState] of cases) {
    const body = await make();
    const r = await post(body, { env });
    assert.equal(r.json.received, true, name);
    assert.equal(r.json.confirmation, false, name);
    const o = row(db, r.json.refNumber);
    assert.ok(o.status === "sent" || o.status === "spamq", name + ": stored and delivered (or routed to the digest)");
    assert.equal(payloadOf(db, r.json.refNumber).pass.s, passState, name);
  }
  const confirmsOf = () => db.rows().map((x) => x.confirm);
  assert.ok(confirmsOf().includes("skipped:pass-reused"));
  assert.ok(confirmsOf().includes("skipped:no-pass"));
  assert.ok(confirmsOf().includes("skipped:spam-digest"), "the campaign is routed before any pass matters");
  // timing and browser: too fast, expired, another browser
  const fast = await passFor({ env });
  const rf = await post(comp({ form_pass: fast }), { env });
  assert.equal(payloadOf(db, rf.json.refNumber).pass.s, "too-fast");
  assert.equal(rf.json.confirmation, false);
  const old = await passFor({ env });
  advance(6 * 3600 + 5);
  const ro = await post(comp({ form_pass: old }), { env });
  assert.equal(payloadOf(db, ro.json.refNumber).pass.s, "expired");
  assert.equal(ro.json.confirmation, false);
  const other = await passFor({ env, ua: "curl/8.0" });
  advance(5);
  const rb = await post(comp({ form_pass: other }), { env });
  assert.equal(payloadOf(db, rb.json.refNumber).pass.s, "other-browser");
  assert.equal(rb.json.confirmation, false);
  assert.equal(confirmations().length, 2, "only the two valid, unused passes");
  assert.equal(notifications().length, db.rows().filter((x) => x.confirm !== "skipped:spam-digest").length, "every other inquiry notified individually");
  assert.equal(db.rows().filter((x) => x.status !== "sent" && x.status !== "spamq").length, 0, "nothing pending, held or lost");
  // the pattern check unavailable: no confirmation, even with a valid pass
  resetWorld();
  ({ db, env } = fresh({ CONTACT_CONFIRM: "pass", CONTACT_SHADOW: "test-error" }));
  const p2 = await passFor({ env });
  advance(5);
  const rs = await post(comp({ form_pass: p2 }), { env });
  assert.equal(rs.json.confirmation, false);
  assert.equal(row(db, rs.json.refNumber).confirm, "skipped:auto-signs");
});

test("the pass is checked and recorded while confirmations are off (CONTACT_CONFIRM=off, the emergency stop), and changes nothing", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_CONFIRM: "off" });
  const p = await passFor({ env });
  advance(4);
  const r = await post(comp({ form_pass: p }), { env });
  assert.equal(r.json.received, true);
  assert.equal(r.json.confirmation, false);
  assert.equal(row(db, r.json.refNumber).confirm, "skipped:disabled");
  assert.equal(payloadOf(db, r.json.refNumber).pass.s, "ok");
  const none = await post(comp(), { env });
  assert.equal(none.json.received, true);
  assert.equal(payloadOf(db, none.json.refNumber).pass.s, "missing");
  assert.equal(confirmations().length, 0);
  assert.equal(notifications().length, 2);
  assert.doesNotMatch(notifications()[0].html, /Confirmation email: due/, "nothing is due while confirmations are off");
});

test("the default since v5.6 is 'pass-verified' (owner's approval of 2026-12-19, section 6): a confirmation needs a valid unused pass AND Turnstile verification (no links, the 'sent' wording); with Turnstile off nobody gets one; CONTACT_CONFIRM=pass restores the v5.5 rule", async () => {
  resetWorld();
  world.ts = TS_PASS;
  let { db, env } = fresh(withTs());
  const p = await passFor({ env });
  advance(4);
  const r = await post(comp({ form_pass: p, "cf-turnstile-response": "TOKEN-ok" }), { env });
  assert.equal(r.json.received, true);
  assert.equal(r.json.confirmation, true);
  assert.match(r.json.message, /We have received your inquiry and sent a confirmation to your email address/);
  assert.equal(row(db, r.json.refNumber).confirm, "sent");
  assert.equal(confirmations().length, 1);
  assert.doesNotMatch(confirmations()[0].html, /<a[\s>]/i, "the confirmation has no links");
  assert.match(notifications()[0].html, /Confirmation email: due to go to the visitor/);
  // a valid pass but not verified (Tier 2): the on-screen thank-you and reference only
  const p2 = await passFor({ env });
  advance(4);
  const r2 = await post(comp({ form_pass: p2 }), { env });
  assert.equal(r2.json.received, true);
  assert.equal(r2.json.confirmation, false);
  assert.doesNotMatch(r2.json.message, /sent a confirmation/);
  assert.match(r2.json.refNumber, /^PLS-[A-Z0-9]{6}$/);
  assert.equal(row(db, r2.json.refNumber).confirm, "skipped:review");
  // verified but no pass: none
  const r3 = await post(comp({ "cf-turnstile-response": "TOKEN-ok2" }), { env });
  assert.equal(row(db, r3.json.refNumber).confirm, "skipped:no-pass");
  assert.equal(confirmations().length, 1);
  // Turnstile off (no keys): nobody is verified, so none even with a valid pass; CONTACT_CONFIRM=pass = the v5.5 rule
  for (const [over, want] of [[{}, "skipped:unverified"], [{ CONTACT_CONFIRM: "pass" }, "sent"]]) {
    resetWorld();
    ({ db, env } = fresh(over));
    const pp = await passFor({ env });
    advance(4);
    const rr = await post(comp({ form_pass: pp }), { env });
    assert.equal(row(db, rr.json.refNumber).confirm, want, JSON.stringify(over));
    assert.equal(rr.json.confirmation, want === "sent", JSON.stringify(over));
    assert.equal(notifications().length, 1, "delivered individually either way");
  }
});

test("CONTACT_CONFIRM accepts 'pass-verified' and 'pass'; every plain 'off' word means off; unset or anything unknown means the default 'pass-verified' (v5.6)", async () => {
  for (const [v, want] of [["pass", "pass"], [" PASS ", "pass"], ["pass-verified", "pass-verified"], [" Pass-Verified ", "pass-verified"],
    ["off", "off"], ["0", "off"], ["false", "off"], ["no", "off"], ["none", "off"], ["disabled", "off"], ["", "pass-verified"],
    ["bogus", "pass-verified"], ["on", "on"], ["verified", "verified"], ["script", "script"]]) {
    resetWorld();
    const { env } = fresh({ CONTACT_CONFIRM: v, CONTACT_ADMIN_TOKEN: "t0ken-for-tests" });
    const m = await get("/api/contact?metrics=1", { env, headers: { Authorization: "Bearer t0ken-for-tests" } });
    assert.equal(m.json.config.confirm, want, JSON.stringify(v));
  }
});

test("v5.6 OUTAGE: with Cloudflare down for every check no inquiry is refused or lost; the 2nd failure in an hour starts the failover (individual delivery, the review queue flushed, ONE alert); health stays green with a warning; metrics show the switches and outcomes, never the keys", async () => {
  resetWorld();
  world.ts = () => "throw";
  const { db, env } = fresh(withTs({ CONTACT_ADMIN_TOKEN: "t0ken-for-tests", CONTACT_ROUTE: "signature" }));
  const out = [];
  for (let i = 0; i < 4; i++) {
    const j = (await post(fields({ "cf-turnstile-response": "TOKEN-" + i }), { env })).json;
    assert.equal(j.received, true);
    out.push(j);
  }
  assert.deepEqual(out.map((j) => payloadOf(db, j.refNumber).cat), ["R", "B", "B", "B"], "the first waits for the review digest; then the failover");
  assert.equal(notifications().length, 3, "from the second on: individually, at once");
  nextSweep();
  const h = await get("/api/contact?health=1", { env });              // its sweep flushes the review queue
  assert.equal(h.status, 200);
  assert.equal(h.json.ok, true);
  assert.ok(h.json.warnings.includes("turnstile-failover"), JSON.stringify(h.json.warnings));
  assert.equal(h.json.queue.spam_digest, 0, "the digest queue is listed while routing is on");
  assert.equal(reviewDigests().length, 1, "the one already waiting went out at once");
  assert.equal(reviewDigests()[0].subject.match(REVIEW_SUBJECT)[1], "1");
  assert.ok(db.rows().every((x) => x.status === "sent"), "nothing left waiting");
  assert.equal(tsAlerts().length, 1, "one alert");
  assert.match(tsAlerts()[0].html, /No inquiry is lost or refused/);
  const m = await get("/api/contact?metrics=1", { env, headers: { Authorization: "Bearer t0ken-for-tests" } });
  assert.deepEqual(m.json.config, { turnstile: "on", review: "failover", route: "signature", confirm: "pass-verified", pattern_check: "on" });
  const k = Object.fromEntries(m.json.metrics.map((x) => [x.k, x.n]));
  assert.equal(k["s:ts:error:lead"], 4, JSON.stringify(m.json.metrics));
  assert.equal(k["s:cat:R:lead"], 1);
  assert.equal(k["s:cat:B:lead"], 3);
  assert.equal(k["s:ts_failover:outage"], 1, "counted once, renewed after");
  assert.equal(k["s:review_items"], 1);
  assert.ok(!m.text.includes("SECRET") && !m.text.includes("SITEKEY"));
  // two hours after the last failure the failover ends by itself; a new one needs two new failures
  advance(2 * 3600 + 60);
  world.ts = TS_PASS;
  nextSweep();
  const h2 = await get("/api/contact?health=1", { env });
  assert.deepEqual(h2.json.warnings, []);
  const back = (await post(fields(), { env })).json;
  assert.equal(payloadOf(db, back.refNumber).cat, "R", "Tier 2 again");
});

test("database down with Turnstile and routing on: a campaign submission is still sent individually (no digest without the database); the reply never waits for Cloudflare", async () => {
  resetWorld();
  world.ts = () => "hang";
  const { db, env } = fresh(withTs({ CONTACT_ROUTE: "signature", CONTACT_TURNSTILE_TIMEOUT_MS: "1500" }));
  db.fail = true;
  const t0 = realNow();
  const r = await post(tefgm(0, { "cf-turnstile-response": "TOKEN-x" }), { env });
  assert.ok(realNow() - t0 < 1200, `reply after ${realNow() - t0} ms`);
  assert.equal(r.json.received, true);
  assert.equal(notifications().length, 1);
  assert.match(notifications()[0].html, new RegExp(TS_LINE.source + "not verified: the check did not finish"));
});

// ================================================================= v5.5 (2026-12-19, REL-20261219-A): R1 + R2 + R8
// R8: the recurring queries read only what they need. Each rewritten query is run next to its v5.4.2 text on random
// databases (every status, both host classes, 400 days); the results must be identical (after the same reading the
// Function does). R1: health red while a daily cap refuses or holds. R2: early warnings that never change "ok".
const V542 = {
  queue: "SELECT SUM(CASE WHEN status IN ('pending','sending') THEN 1 ELSE 0 END) AS pending, " +
    "SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status = 'held' THEN 1 ELSE 0 END) AS held, " +
    "SUM(CASE WHEN status = 'spamq' THEN 1 ELSE 0 END) AS spamq, " +
    "MIN(CASE WHEN status IN ('pending','sending') THEN created END) AS oldest, " +
    "MIN(CASE WHEN status = 'held' THEN created END) AS oldest_held, " +
    "MIN(CASE WHEN status = 'spamq' THEN created END) AS oldest_spamq FROM inquiry WHERE hostc = ?1",
  due: "SELECT ref FROM inquiry WHERE hostc = ?2 AND ((status = 'pending' AND next_try <= ?3) OR (status = 'sending' AND lease < ?3)) " +
    "ORDER BY created LIMIT 5",
  recent: "SELECT iph, json_extract(payload, '$.f.email') AS e, json_extract(payload, '$.f.phone') AS ph, " +
    "json_extract(payload, '$.f.first_name') AS fn, json_extract(payload, '$.f.last_name') AS ln, " +
    "json_extract(payload, '$.shadow.t') AS t FROM inquiry WHERE hostc = ?1 AND created > ?2 ORDER BY created DESC LIMIT 100",
  ipCount: "SELECT COUNT(*) AS n FROM inquiry WHERE iph = ?1 AND created > ?2 AND (confirm IS NULL OR confirm <> 'skipped:spam-digest')",
  metricClean: "DELETE FROM contact_metric WHERE day < ?1 OR ((k LIKE '%:confirm-addr:%' OR k LIKE '%:confirm-hour:%') AND day < ?2)",
  heldSent: "UPDATE inquiry SET status = 'sent', sent_at = ?2, confirm = 'skipped:held' WHERE ref = ?1 AND status = 'held'",
};
const V55 = {
  queue: V542.queue + " AND status IN ('pending', 'sending', 'failed', 'held', 'spamq')",
  due: "SELECT ref FROM inquiry WHERE hostc = ?2 AND status IN ('pending', 'sending') AND ((status = 'pending' AND next_try <= ?3) OR (status = 'sending' AND lease < ?3)) " +
    "ORDER BY created LIMIT 5",
  recent: V542.recent.replace("WHERE hostc = ?1", "WHERE +hostc = ?1"),
  ipCount: "SELECT COUNT(*) AS n FROM (SELECT 1 FROM inquiry WHERE iph = ?1 AND created > ?2 AND (confirm IS NULL OR confirm <> 'skipped:spam-digest') LIMIT ?3)",
  metricOld: "DELETE FROM contact_metric WHERE day < ?1",
  metricAll: "DELETE FROM contact_metric WHERE day < ?1 AND (k LIKE '%:confirm-addr:%' OR k LIKE '%:confirm-hour:%')",
  metricWeek: "DELETE FROM contact_metric WHERE day >= ?2 AND day < ?1 AND (k LIKE '%:confirm-addr:%' OR k LIKE '%:confirm-hour:%')",
  purgeAll: "UPDATE inquiry SET payload = NULL, iph = NULL WHERE status = 'sent' AND sent_at < ?1 AND payload IS NOT NULL",
  purgeWindow: "UPDATE inquiry SET payload = NULL, iph = NULL WHERE created >= ?2 AND created < ?1 AND status = 'sent' AND sent_at < ?1 AND payload IS NOT NULL",
  heldSent: "UPDATE inquiry SET status = 'sent', sent_at = ?2 WHERE ref = ?1 AND status = 'held'",
};
// v5.6: the same queue figures plus the Tier 2 review queue (its count and oldest; 'review' added to the statuses read).
const V56 = {
  queue: "SELECT SUM(CASE WHEN status IN ('pending','sending') THEN 1 ELSE 0 END) AS pending, " +
    "SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status = 'held' THEN 1 ELSE 0 END) AS held, " +
    "SUM(CASE WHEN status = 'spamq' THEN 1 ELSE 0 END) AS spamq, SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END) AS review, " +
    "MIN(CASE WHEN status IN ('pending','sending') THEN created END) AS oldest, " +
    "MIN(CASE WHEN status = 'held' THEN created END) AS oldest_held, " +
    "MIN(CASE WHEN status = 'review' THEN created END) AS oldest_review, " +
    "MIN(CASE WHEN status = 'spamq' THEN created END) AS oldest_spamq FROM inquiry WHERE hostc = ?1 AND status IN ('pending', 'sending', 'failed', 'held', 'review', 'spamq')",
};
const SRC =(await import("node:fs")).readFileSync(new URL("../functions/api/contact.js", import.meta.url), "utf8").replace(/"\s*\+\s*"/g, "");
const EXTRA = ["CREATE INDEX IF NOT EXISTS inquiry_iph_open ON inquiry (iph, created, confirm) " +
  "WHERE iph IS NOT NULL AND (confirm IS NULL OR confirm <> 'skipped:spam-digest')"];

// A random database: n rows over `days` days, every status, both host classes, a few networks (one a campaign).
let rngState = 12345;
const rnd = () => { rngState = (rngState * 1103515245 + 12345) % 2147483648; return rngState / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
async function randomDb(n, days, { indexes = true, ties = false } = {}) {
  const db = new FakeD1();
  nextSweep();
  await get("/api/contact?health=1", { env: envWith(db) });          // the Function creates its tables; its sweep (v5.5) the extra indexes
  assert.equal(db.rows("SELECT name FROM sqlite_master WHERE name = 'inquiry_iph_open'").length, 1);
  if (!indexes) db.db.exec("DROP INDEX IF EXISTS inquiry_iph_open");
  const now = nowSec();
  const ins = db.db.prepare("INSERT INTO inquiry (ref, idem, chash, created, hostc, status, kind, next_try, lease, sent_at, confirm, iph, payload) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const used = new Set();
  db.db.exec("BEGIN");
  for (let i = 0; i < n; i++) {
    let created = now - Math.floor(rnd() * days * 86400);
    if (ties) created -= created % 600;                                  // many equal times
    else { while (used.has(created)) created--; used.add(created); }
    const status = pick(["sent", "sent", "sent", "sent", "sent", "sent", "pending", "sending", "failed", "held", "spamq", "review"]);
    const hostc = rnd() < 0.85 ? "prod" : "stage";
    const iph = pick(["net-a", "net-b", "net-c", "net-campaign", null]);
    const confirm = iph === "net-campaign" && rnd() < 0.9 ? "skipped:spam-digest" : pick([null, "sent", "skipped:no-pass", "skipped:held", "skipped:spam-digest"]);
    const sentAt = status === "sent" ? created + Math.floor(rnd() * 600) : null;
    const payload = status === "sent" && sentAt < now - 7 * 86400 && rnd() < 0.9 ? null
      : JSON.stringify({ f: { email: `p${i}@example.org`, phone: "818-555-01" + (i % 100), first_name: "Pat" + i, last_name: "Lee" }, shadow: { t: "t" + (i % 7) } });
    ins.run(`PLS-${i}`, `id-${i}`, `c-${i % 50}`, created, hostc, status, "lead", now - 3600 + Math.floor(rnd() * 7200),
      now - 300 + Math.floor(rnd() * 600), sentAt, confirm, iph, payload);
  }
  db.db.exec("COMMIT");
  return db;
}
// The queue figures exactly as queueStatus reads them (NULL sums are 0; an absent oldest is age 0).
const asQueue = (q, now) => {
  const age = (t) => (t == null ? 0 : Math.floor((now - Number(t)) / 60));
  return { pending: Number(q && q.pending) || 0, failed: Number(q && q.failed) || 0, held: Number(q && q.held) || 0,
    spamq: Number(q && q.spamq) || 0, oldest: age(q && q.oldest), oldest_held: age(q && q.oldest_held), oldest_spamq: age(q && q.oldest_spamq) };
};
const planOf = (db, sql, ...a) => db.db.prepare("EXPLAIN QUERY PLAN " + sql).all(...a).map((r) => r.detail).join(" | ");

test("v5.5 R8: the code runs exactly these query texts (the equivalence tests below compare the real ones)", () => {
  for (const [name, sql] of Object.entries({ queue: V56.queue, recent: V55.recent, ipCount: V55.ipCount, metricOld: V55.metricOld,
    metricAll: V55.metricAll, metricWeek: V55.metricWeek, purgeAll: V55.purgeAll, purgeWindow: V55.purgeWindow, heldSent: V55.heldSent })) assert.ok(SRC.includes(sql), name);
  assert.ok(!SRC.includes(V542.heldSent), "the held digest no longer re-assigns confirm");
  // every place a row becomes 'held' gives it confirm = 'skipped:held' (so the digest has nothing to assign)
  // 13 mentions on 12/19: one assignment (decide(), paired with confirm below), the rest reads and comparisons; the
  // others since v5.7 are the daily statement's (it only reads and labels)
  assert.equal((SRC.match(/'held'|"held"/g) || []).length, 17, "the places that mention the held status (re-check this test if it changes)");
  assert.ok(SRC.includes(`const confirm = c.cat === "C" ? "skipped:spam-digest" : c.cat === "R" ? "skipped:review" : status === "held" ? "skipped:held"`), "decide(): held => skipped:held");
  assert.ok(SRC.includes(".bind(now - keep, now - PURGE_AFTER - 14 * 86400)"), "the purge window: back to 14 days before the 30");
  assert.ok(SRC.includes(".bind(now - PURGE_SOON, now - PURGE_SOON - 14 * 86400)"), "the network hash: the 14 days before the 7");
  assert.ok(SRC.includes(V55.due.replace("SELECT ref FROM", "")), "due");
  for (const s of EXTRA) assert.ok(SRC.includes(s), s);
  assert.ok(!SRC.includes(V542.queue + '").bind'), "the v5.4.2 queue query is gone");
});

test("v5.5 R8: health queue figures, due deliveries, the pattern-check lookup and the per-network count give the same results as v5.4.2 (random databases, with and without the new indexes)", async () => {
  for (const [n, days, opts] of [[0, 1, {}], [40, 1, {}], [400, 30, {}], [1500, 400, {}], [1500, 400, { indexes: false }], [800, 90, { ties: true }]]) {
    const db = await randomDb(n, days, opts);
    const now = nowSec();
    for (const hostc of ["prod", "stage", "nobody"]) {
      const a = db.db.prepare(V542.queue).get(hostc), b = db.db.prepare(V56.queue).get(hostc);
      assert.deepEqual(asQueue(b, now), asQueue(a, now), `queue ${hostc} n=${n}`);
      // v5.6: the review figures are the plain count and oldest of the 'review' rows
      const rq = db.db.prepare("SELECT COUNT(*) AS n, MIN(created) AS o FROM inquiry WHERE hostc = ? AND status = 'review'").get(hostc);
      assert.equal(Number(b.review) || 0, Number(rq.n), `review count ${hostc}`);
      assert.equal(b.oldest_review == null ? null : Number(b.oldest_review), rq.o == null ? null : Number(rq.o), `oldest review ${hostc}`);
      for (const t of [now - 7200, now - 60, now, now + 3600]) {
        const da = db.db.prepare(V542.due).all(null, hostc, t).map((r) => r.ref);
        const dn = db.db.prepare(V55.due).all(null, hostc, t).map((r) => r.ref);
        if (opts.ties) assert.deepEqual([...dn].sort(), [...da].sort().slice(0, dn.length).length ? [...dn].sort() : [], "ties: order among equal times was never fixed");
        else assert.deepEqual(dn, da, `due ${hostc} t=${t - now}`);
        // ties: both pick 5 of the oldest; every one picked must be due under the old condition, and as old as any left out
        if (opts.ties) {
          const dueAll = db.db.prepare(V542.due.replace("LIMIT 5", "")).all(null, hostc, t).map((r) => r.ref);
          assert.equal(dn.length, Math.min(5, dueAll.length));
          assert.ok(dn.every((ref) => dueAll.includes(ref)));
        }
      }
      for (const since of [now - 86400, now - 3600, now - 400 * 86400]) {
        const ra = db.db.prepare(V542.recent).all(hostc, since), rb = db.db.prepare(V55.recent).all(hostc, since);
        if (opts.ties) assert.equal(rb.length, ra.length);
        else assert.deepEqual(rb, ra, `recent ${hostc}`);
      }
    }
    for (const iph of ["net-a", "net-campaign", null, "-"]) {
      for (const since of [now - 3600, now - 30 * 86400]) {
        const full = Number(db.db.prepare(V542.ipCount).get(iph || "-", since).n);
        for (const cap of [10, 25, 100000]) {
          assert.equal(Number(db.db.prepare(V55.ipCount).get(iph || "-", since, cap).n), Math.min(full, cap), `ipCount ${iph} cap ${cap}`);
        }
      }
    }
  }
});

test("v5.5 R8: the clean-up removes the same counters as v5.4.2 (daily clean-ups; the full pass every so often catches any gap)", async () => {
  const db = new FakeD1();
  await get("/api/contact?health=1", { env: envWith(db) });
  const copy = new FakeD1();
  await get("/api/contact?health=1", { env: envWith(copy) });
  const today = Math.floor(nowSec() / 86400);
  for (const d of [db, copy]) {
    const ins = d.db.prepare("INSERT OR IGNORE INTO contact_metric (day, k, n) VALUES (?, ?, ?)");
    for (let day = today - 420; day <= today; day++) {
      for (const k of ["prod:gov:stored", "prod:s:accepted:contact:lead", "prod:confirm-addr:ab12", "prod:confirm-hour:5", "stage:confirm-hour:7",
        "prod:confirm-net:x", "prod:confirm-dom:y", "db:cap:d1r"]) ins.run(day, k, 1);
    }
  }
  const keep = today - 400;   // = Math.floor((now - KEEP_ROWS) / 86400) up to a second
  // v5.4.2 (one statement) on the copy; v5.5 (the date-range delete + the full confirmation pass) on db
  copy.db.prepare(V542.metricClean).run(keep, today - 1);
  db.db.prepare(V55.metricOld).run(keep);
  db.db.prepare(V55.metricAll).run(today - 1);
  const all = (d) => d.db.prepare("SELECT day, k, n FROM contact_metric ORDER BY day, k").all().map((r) => ({ ...r }));
  assert.deepEqual(all(db), all(copy), "the full pass = v5.4.2 exactly");
  // Afterwards, a day at a time: the usual (one-week) pass keeps it identical.
  for (let step = 1; step <= 10; step++) {
    for (const d of [db, copy]) d.db.prepare("INSERT OR IGNORE INTO contact_metric (day, k, n) VALUES (?, ?, 1), (?, ?, 1)")
      .run(today + step, "prod:confirm-addr:zz", today + step, "prod:gov:stored");
    copy.db.prepare(V542.metricClean).run(keep + step, today + step - 1);
    db.db.prepare(V55.metricOld).run(keep + step);
    db.db.prepare(V55.metricWeek).run(today + step - 1, today + step - 8);
    assert.deepEqual(all(db), all(copy), "day " + step);
  }
});

test("v5.5 R8: the payload purge removes the same contents as v5.4.2: the dated pass every time, the full pass also catching deliveries more than 14 days late", async () => {
  const make = async () => { const db = new FakeD1(); nextSweep(); await get("/api/contact?health=1", { env: envWith(db) }); return db; };
  const a = await make(), b = await make();
  const now = nowSec(), DAY = 86400;
  rngState = 777;
  const rows = [];
  for (let i = 0; i < 1500; i++) {
    const created = now - 60 * DAY + Math.floor(rnd() * 60 * DAY);
    const r = rnd();
    // delivered at once (most), after retries (up to 7 days), through a digest backlog 20 days later (a few), or not yet
    const sent = r < 0.75 ? created + Math.floor(rnd() * 120) : r < 0.9 ? created + Math.floor(rnd() * 7 * DAY) : r < 0.95 ? created + 20 * DAY : null;
    rows.push([`PLS-P${i}`, created, sent === null ? pick(["pending", "held", "spamq", "failed"]) : "sent", sent, `{"f":{"email":"p${i}@example.org"}}`, "net-" + (i % 9)]);
  }
  for (const d of [a, b]) {
    const ins = d.db.prepare("INSERT INTO inquiry (ref, created, hostc, status, kind, sent_at, payload, iph) VALUES (?, ?, 'prod', ?, 'lead', ?, ?, ?)");
    for (const x of rows) ins.run(...x);
  }
  const kept = (d) => d.db.prepare("SELECT ref, iph FROM inquiry WHERE payload IS NOT NULL ORDER BY ref").all().map((r) => r.ref + ":" + r.iph);
  const late = new Set(rows.filter((x) => x[3] !== null && x[3] - x[1] > 14 * DAY).map((x) => x[0]));
  let lagged = 0;
  for (let h = 0; h <= 40 * 24; h += 3) {                             // a clean-up every 3 hours for 40 days
    const t = now - 40 * DAY + h * 3600, full = h % 24 === 0;
    a.db.prepare(V55.purgeAll).run(t - 7 * DAY);                       // v5.4.2's statement, every time (= v5.5's full pass, same text)
    if (full) b.db.prepare(V55.purgeAll).run(t - 7 * DAY);
    else b.db.prepare(V55.purgeWindow).run(t - 7 * DAY, t - 21 * DAY);
    const ka = kept(a), kb = kept(b);
    if (full) assert.deepEqual(kb, ka, "after a full pass: identical");
    else {
      const extra = kb.filter((x) => !ka.includes(x));
      assert.ok(extra.every((x) => late.has(x.split(":")[0])), "only a delivery more than 14 days late can wait for the next full pass: " + extra.slice(0, 3));
      assert.ok(ka.every((x) => kb.includes(x)), "never removes anything v5.4.2 keeps");
      lagged += extra.length;
    }
  }
  assert.ok(late.size > 0 && lagged > 0, "the late case was exercised");
});

test("v5.5 R8: the held digest leaves every row as v5.4.2 did (sent, confirm 'skipped:held'), without rewriting the partial index", async () => {
  resetWorld();
  const { db, env } = fresh();
  const ip = "203.0.113.78";
  const refs = [];
  for (let i = 0; i < 13; i++) refs.push((await post(fields(), { ip, env })).json.refNumber);
  const held = refs.filter((r) => row(db, r).status === "held");
  assert.equal(held.length, 3);
  assert.ok(held.every((r) => row(db, r).confirm === "skipped:held"), "held rows carry it from the start");
  nextSweep();
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /^\[HELD\] 3 website inquiries/.test(m.subject)).length, 1);
  for (const r of held) {
    const x = row(db, r);
    assert.equal(x.status, "sent");
    assert.equal(x.confirm, "skipped:held");
    assert.ok(Number(x.sent_at) > 0);
  }
  // SQLite's program for each statement: v5.4.2's rewrote the row's inquiry_iph_open entry; v5.5's doesn't touch it
  const roots = Object.fromEntries(db.rows("SELECT rootpage, name FROM sqlite_master").map((r) => [r.rootpage, r.name]));
  const touched = (sql) => {
    const ops = db.db.prepare("EXPLAIN " + sql).all();
    const cur = {};
    for (const o of ops) if (o.opcode === "OpenWrite") cur[o.p1] = roots[o.p2];
    return [...new Set(ops.filter((o) => /^Idx(Insert|Delete)$/.test(o.opcode)).map((o) => cur[o.p1]))].sort();
  };
  assert.deepEqual(touched(V542.heldSent), ["inquiry_due", "inquiry_iph_open"]);
  assert.deepEqual(touched(V55.heldSent), ["inquiry_due"]);
});

test("v5.5 R8: query plans read through indexes (no full scan of the kept records)", async () => {
  const db = await randomDb(3000, 400);
  const now = nowSec();
  assert.match(planOf(db, V56.queue, "prod"), /USING (COVERING )?INDEX inquiry_due \(hostc=\? AND status=\?\)/);
  assert.match(planOf(db, V542.queue, "prod"), /USING (COVERING )?INDEX inquiry_due \(hostc=\?\)/, "v5.4.2 read every prod record");
  assert.match(planOf(db, V55.due, null, "prod", now), /USING INDEX inquiry_due \(hostc=\? AND status=\?/);
  assert.match(planOf(db, V55.recent, "prod", now - 86400), /SEARCH inquiry USING INDEX inquiry_created \(created>\?\)/);
  assert.doesNotMatch(planOf(db, V55.recent, "prod", now - 86400), /TEMP B-TREE/);
  assert.match(planOf(db, V55.ipCount, "net-a", now - 3600, 10), /USING COVERING INDEX inquiry_iph_open \(iph=\? AND created>\?\)/);
  assert.match(planOf(db, V55.purgeWindow, now - 7 * 86400, now - 21 * 86400), /SEARCH inquiry USING INDEX inquiry_created \(created>\? AND created<\?\)/);
  assert.match(planOf(db, "UPDATE inquiry SET iph = NULL WHERE created >= ?2 AND created < ?1 AND status = 'sent' AND sent_at < ?1 AND iph IS NOT NULL", now - 7 * 86400, now - 21 * 86400),
    /SEARCH inquiry USING INDEX inquiry_created \(created>\? AND created<\?\)/);
  assert.match(planOf(db, V55.purgeAll, now - 7 * 86400), /^SCAN inquiry$/, "the full pass (about once a day) reads every record, as v5.4.2 did each time");
  assert.match(planOf(db, V55.metricOld, 1), /contact_metric USING (COVERING )?INDEX sqlite_autoindex_contact_metric_1 \(day<\?\)/);
  assert.match(planOf(db, V55.metricWeek, 3, 1), /contact_metric USING (COVERING )?INDEX sqlite_autoindex_contact_metric_1 \(day>\? AND day<\?\)/);
  assert.match(planOf(db, "SELECT exp FROM contact_state WHERE k = ?1", "digest:prod"), /USING INDEX sqlite_autoindex_contact_state_1 \(k=\?\)/);
  assert.match(planOf(db, "SELECT COUNT(*) AS n FROM (SELECT 1 FROM inquiry WHERE created > ?1 AND +hostc = ?2 LIMIT ?3)", now - 3600, "prod", 1000),
    /USING INDEX inquiry_created \(created>\?\)/);
});

test("v5.5 R8: the sweep adds the partial index once; if the database refused it, every query still works and health stays green", async () => {
  resetWorld();
  const { db, env } = fresh();
  await post(fields(), { env });
  nextSweep();
  await get("/api/contact?health=1", { env });
  const names = () => db.rows("SELECT name FROM sqlite_master WHERE type = 'index'").map((r) => r.name);
  assert.ok(names().includes("inquiry_iph_open"), names().join(","));
  assert.ok(!names().includes("inquiry_purge"), "no second index (it would cost rows written on every submission)");
  assert.deepEqual(db.rows("SELECT sql FROM sqlite_master WHERE name = 'inquiry_iph_open'").map((r) => r.sql), [EXTRA[0].replace(" IF NOT EXISTS", "")]);
  // campaign rows (sent to the digest) and purged rows are not in it
  const ins = db.db.prepare("INSERT INTO inquiry (ref, created, hostc, status, kind, iph, confirm) VALUES (?, ?, 'prod', 'spamq', 'lead', ?, ?)");
  ins.run("PLS-IX1", nowSec(), "net-z", "skipped:spam-digest");
  ins.run("PLS-IX2", nowSec(), null, "skipped:no-pass");
  ins.run("PLS-IX3", nowSec(), "net-z", "skipped:no-pass");
  assert.equal(Number(db.db.prepare("SELECT COUNT(*) AS n FROM inquiry INDEXED BY inquiry_iph_open WHERE iph = 'net-z' AND (confirm IS NULL OR confirm <> 'skipped:spam-digest')").get().n), 1);
  // A database that refuses it (e.g. a D1 change): nothing else changes.
  class NoPartial extends FakeD1 {
    prepare(sql) { if (/inquiry_iph_open/.test(sql)) throw new Error("D1_ERROR: not supported (simulated)"); return super.prepare(sql); }
  }
  resetWorld();
  const bad = new NoPartial();
  const benv = envWith(bad);
  const r = await post(fields(), { env: benv });
  assert.equal(r.json.received, true);
  assert.equal(notifications().length, 1);
  for (let i = 0; i < 12; i++) assert.equal((await post(fields(), { env: benv, ip: "203.0.113.77" })).json.received, true);
  assert.equal(bad.rows().filter((x) => x.status === "held").length, 2, "the per-network rule works without the index (the 11th and 12th in an hour are held)");
  nextSweep();
  const h = await get("/api/contact?health=1", { env: benv });
  assert.equal(h.status, 200);
  assert.equal(logs.filter((l) => l.includes('"reason":"extra-indexes"')).length, 1, "logged once per isolate, never retried in a loop");
});

test("v5.5 R8: a digest that is not due doesn't count its queue first; it still goes out on time", async () => {
  resetWorld();
  const seen = [];
  class Spy extends FakeD1 { prepare(sql) { seen.push(sql); return super.prepare(sql); } }
  const db = new Spy();
  const env = envWith(db, { CONTACT_MAIL_DAY_MAX: "1" });
  for (let i = 0; i < 3; i++) await post(fields(), { env });
  nextSweep();
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /\[HELD\]/.test(m.subject)).length, 1);
  const countHeld = () => seen.filter((s) => s.startsWith("SELECT COUNT(*) AS n FROM inquiry WHERE hostc = ?1 AND status = 'held'")).length;
  await post(fields(), { env });                                           // held again
  const before = countHeld();
  for (let i = 0; i < 5; i++) { nextSweep(); await get("/api/contact?health=1", { env }); }
  assert.equal(countHeld(), before, "the hourly digest isn't due: no count");
  advance(3600);
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /\[HELD\]/.test(m.subject)).length, 2, "the next digest an hour later, as before");
});

test("v5.5 R8: past the storage cap, the pattern-check lookup is skipped (the submission is refused anyway); raising the cap brings it back at once", async () => {
  resetWorld();
  const seen = [];
  class Spy extends FakeD1 { prepare(sql) { seen.push(sql); return super.prepare(sql); } }
  const db = new Spy();
  const env = envWith(db, { CONTACT_STORE_DAY_MAX: "2" });
  for (let i = 0; i < 2; i++) assert.equal((await post(fields(), { env })).status, 200);
  assert.equal((await post(fields(), { env })).status, 503);              // finds the cap (its lookup ran)
  const lookups = () => seen.filter((s) => s.includes("json_extract(payload, '$.shadow.t')")).length;
  const before = lookups();
  for (let i = 0; i < 5; i++) assert.equal((await post(fields(), { env })).status, 503);
  assert.equal(lookups(), before, "no lookup while the cap is known to be reached");
  const raised = envWith(db, { CONTACT_STORE_DAY_MAX: "100" });
  const ok = await post(fields(), { env: raised });
  assert.equal(ok.status, 200);
  assert.equal(lookups(), before + 1);
  assert.ok(payloadOf(db, ok.json.refNumber).shadow, "the pattern check ran as usual");
});

test("v5.5 R1: health turns red while the storage cap refuses submissions (store-cap-refusing), green again the next UTC day", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_STORE_DAY_MAX: "3" });
  for (let i = 0; i < 2; i++) await post(fields(), { env });
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  await post(fields(), { env });
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.ok, false);
  assert.equal(h.json.reason, "store-cap-refusing");
  assert.equal(h.json.capacity.stored_pct, 100);
  advance(86400 - (nowSec() % 86400) + 5);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(h.json.capacity.stored_pct, 0);
});

test("v5.5 R1: health turns red while the daily email cap holds inquiries (mail-cap-holding); earlier reasons keep their priority", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_MAIL_DAY_MAX: "2" });
  for (let i = 0; i < 2; i++) await post(fields(), { env });
  let h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 503);
  assert.equal(h.json.reason, "mail-cap-holding");
  assert.ok(h.text.startsWith('{"ok":false,'), "the same response shape: ok first");
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true, "still accepted and stored (held for the digest)");
  assert.equal(row(db, r.json.refNumber).status, "held");
  // a failed notification outranks the cap
  db.db.prepare("UPDATE inquiry SET status = 'failed' WHERE ref = ?").run(r.json.refNumber);
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.json.reason, "delivery-failed");
});

test("v5.5 R2: early warnings at 20/50/75/90% of the storage cap: listed in health (still green), one email per level per day, never repeated", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_STORE_DAY_MAX: "20" });
  const early = () => sent.filter((m) => /\[ALERT\] Early warning/.test(m.subject));
  for (let i = 0; i < 3; i++) await post(fields(), { env });
  let h = await get("/api/contact?health=1", { env });
  assert.deepEqual(h.json.warnings, []);
  assert.equal(early().length, 0);
  await post(fields(), { env });                                              // 4 of 20 = 20 %
  h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.equal(h.json.ok, true);
  assert.deepEqual(h.json.warnings, ["stored-20"]);
  assert.equal(h.json.capacity.stored_pct, 20);
  assert.equal(early().length, 1);
  assert.match(early()[0].html, /Early warning, not an outage/);
  assert.match(early()[0].html, /Submissions stored today: 4, 20% of the daily cap of 20/);
  assert.equal(early()[0].to, "info@prolinksystems.com");
  for (let i = 0; i < 3; i++) { advance(300); await get("/api/contact?health=1", { env }); }
  assert.equal(early().length, 1, "no repeat while the level stays the same");
  for (let i = 0; i < 12; i++) await post(fields(), { env });                // 16 of 20 = 80 %: straight past 50 to 75
  h = await get("/api/contact?health=1", { env });
  assert.deepEqual(h.json.warnings, ["stored-75"]);
  assert.equal(early().length, 2, "one email for the highest new level; the skipped 50 % is not sent afterwards");
  await get("/api/contact?health=1", { env });
  assert.equal(early().length, 2);
});

test("v5.5 R2: the email-cap warning at 50% (100 of 200 by default), in the same single email as anything else new", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_MAIL_DAY_MAX: "6", CONTACT_STORE_DAY_MAX: "15" });
  for (let i = 0; i < 3; i++) await post(fields(), { env });                 // 3 notifications = 50 %; 3 stored = 20 %
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.deepEqual(h.json.warnings, ["stored-20", "emails-50"]);
  const early = sent.filter((m) => /\[ALERT\] Early warning/.test(m.subject));
  assert.equal(early.length, 1, "combined");
  assert.match(early[0].html, /Notification emails today: 3, 50% of the daily cap of 6/);
});

test("v5.5 R2: D1 usage is metered from each answer's figures (rows read, written, size) and warns at 50% of the free plan", async () => {
  resetWorld();
  // D1 reports usage with every answer; node:sqlite doesn't, so this database reports 15,000 rows read per answer.
  class Metered extends FakeD1 {
    prepare(sql) {
      const s = super.prepare(sql);
      const add = (o) => Object.assign(o, { meta: { rows_read: 15000, rows_written: /^(INSERT|UPDATE|DELETE)/.test(sql) ? 2 : 0, size_after: 300 * 1024 * 1024 } });
      const wrap = (st) => ({ ...st, bind: (...a) => wrap(st.bind(...a)), exec: () => add(st.exec()), all: async () => add(await st.all()),
        run: async () => add(await st.run()), first: st.first });
      return wrap(s);
    }
  }
  const db = new Metered();
  const env = envWith(db);
  await post(fields(), { env });
  let h = await get("/api/contact?health=1", { env });
  assert.ok(h.json.capacity.db_reads_pct > 0 && h.json.capacity.db_reads_pct < 50, JSON.stringify(h.json.capacity));
  assert.equal(h.json.capacity.db_size_pct, 60);
  assert.ok(h.json.warnings.includes("db-size-50"));
  for (let i = 0; i < 4; i++) { await post(fields(), { env }); nextSweep(); await get("/api/contact?health=1", { env }); }
  advance(901);                                                            // heavy use (15,000 rows read an answer): every 15 minutes
  h = await get("/api/contact?health=1", { env });                         // the figures were added to the day's counters
  const stored = Object.fromEntries(db.rows("SELECT k, n FROM contact_metric WHERE k LIKE 'db:%'").map((r) => [r.k, r.n]));
  assert.ok(stored["db:cap:d1r"] > 0 && stored["db:cap:req"] > 0 && stored["db:cap:size"] === 300 * 1024 * 1024, JSON.stringify(stored));
  for (let i = 0; i < 80 && !h.json.warnings.some((w) => w.startsWith("db-reads-")); i++) { advance(30); h = await get("/api/contact?health=1", { env }); }
  assert.ok(h.json.warnings.includes("db-reads-50"), JSON.stringify(h.json));
  assert.ok(h.json.capacity.db_reads_pct >= 50 && h.json.capacity.db_reads_pct < 75);
  assert.equal(h.status, 200, "a warning never turns health red");
  const early = sent.filter((m) => /\[ALERT\] Early warning/.test(m.subject));
  assert.ok(early.some((m) => /Database rows read today: about [\d,]+, 50% of the Cloudflare D1 free plan&#39;s 5,000,000 a day/.test(m.html)),
    early.map((m) => m.html).join("\n"));
  assert.ok(early.some((m) => /Database size: about 300 MB, 50%/.test(m.html)));
  assert.equal(early.filter((m) => /Database size/.test(m.html)).length, 1);
});

test("v5.5 R2: the meter adds its figures once an hour in normal use (every 15 minutes in heavy use), not on every request; every request is counted", async () => {
  resetWorld();
  const { db, env } = fresh();
  const counted = () => (db.rows("SELECT n FROM contact_metric WHERE k = 'db:cap:req'")[0] || { n: 0 }).n;
  for (let i = 0; i < 30; i++) { await post(fields(), { env }); advance(100); }   // 50 minutes of traffic
  assert.equal(counted(), 1, "added once (the first request); the next 29 wait for the hour");
  advance(601);
  await get("/api/contact?health=1", { env });
  assert.equal(counted(), 31, "30 submissions + this health check");
  for (let i = 0; i < 4; i++) { advance(61); await get("/api/contact?health=1", { env }); }
  assert.equal(counted(), 31, "light use: the next ones wait for the next hour");
  // Heavy use: a database whose answers report 600 rows written each (1,000+ waiting after two writes).
  resetWorld();
  class Busy extends FakeD1 {
    prepare(sql) {
      const s = super.prepare(sql);
      const add = (o) => Object.assign(o, { meta: { rows_read: 1, rows_written: /^(INSERT|UPDATE|DELETE)/.test(sql) ? 600 : 0 } });
      const wrap = (st) => ({ ...st, bind: (...a) => wrap(st.bind(...a)), exec: () => add(st.exec()), all: async () => add(await st.all()),
        run: async () => add(await st.run()), first: st.first });
      return wrap(s);
    }
  }
  const busy = new Busy(), benv = envWith(busy);
  const written = () => (busy.rows("SELECT n FROM contact_metric WHERE k = 'db:cap:d1w'")[0] || { n: 0 }).n;
  await post(fields(), { env: benv });
  const first = written();
  for (let i = 0; i < 14; i++) { advance(61); await post(fields(), { env: benv }); }     // 14 minutes, 1,000+ waiting
  assert.equal(written(), first, "not before 15 minutes");
  advance(61); await post(fields(), { env: benv });
  assert.ok(written() > first, `added after 15 minutes, not an hour (${first} -> ${written()})`);
});

test("v5.5 R2: the direct-email fallback is counted, reported once D1 answers again, and warned about once", async () => {
  resetWorld();
  const { db, env } = fresh();
  await post(fields(), { env });
  db.fail = true;
  const r = await post(fields(), { env });
  assert.equal(r.json.received, true, "delivered straight to info@");
  db.fail = false;
  advance(61);
  const h = await get("/api/contact?health=1", { env });
  assert.equal(h.status, 200);
  assert.ok(h.json.warnings.includes("fallback-used"), JSON.stringify(h.json.warnings));
  const early = sent.filter((m) => /\[ALERT\] Early warning/.test(m.subject));
  assert.equal(early.length, 1);
  assert.match(early[0].html, /1 inquiry was emailed straight to info@ today because the database did not answer/);
  advance(61);
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /\[ALERT\] Early warning/.test(m.subject)).length, 1, "once a day");
  assert.equal(db.rows("SELECT n FROM contact_metric WHERE k = 'db:s:fallback:direct'")[0].n, 1);
});

test("v5.5 R2: a burst (100+ stored in an hour) and slow deliveries are warned about; a capacity read failure changes nothing", async () => {
  resetWorld();
  const { db, env } = fresh();
  await get("/api/contact?health=1", { env });                               // creates the tables
  const now = nowSec();
  const ins = db.db.prepare("INSERT INTO inquiry (ref, created, hostc, status, kind) VALUES (?, ?, 'prod', 'sent', 'lead')");
  for (let i = 0; i < 100; i++) ins.run("PLS-B" + i, now - i * 30);
  let h = await get("/api/contact?health=1", { env });
  assert.ok(h.json.warnings.includes("velocity"), JSON.stringify(h.json.warnings));
  assert.ok(sent.some((m) => /\[ALERT\] Early warning/.test(m.subject) && /<li[^>]*>100 submissions in the last hour/.test(m.html)));
  // a sudden 250: the count stops at 200 rows read and says so
  resetWorld();
  const big = fresh();
  await get("/api/contact?health=1", { env: big.env });
  const ins2 = big.db.db.prepare("INSERT INTO inquiry (ref, created, hostc, status, kind) VALUES (?, ?, 'prod', 'sent', 'lead')");
  for (let i = 0; i < 250; i++) ins2.run("PLS-V" + i, now - i * 10);
  await get("/api/contact?health=1", { env: big.env });
  assert.ok(sent.some((m) => /At least 200 submissions in the last hour/.test(m.html)), sent.map((m) => m.html).join("\n").slice(0, 400));
  // slow delivery: Microsoft refusing for 11 minutes (red only at 30)
  resetWorld();
  const two = fresh();
  world.sendStatus = 503;
  await post(fields(), { env: two.env });
  advance(11 * 60);
  h = await get("/api/contact?health=1", { env: two.env });
  assert.equal(h.status, 200);
  assert.ok(h.json.warnings.includes("delivery-retrying"));
  world.sendStatus = 202;
  // the capacity read failing: the old answer, plus "capacity-unavailable"
  class NoCap extends FakeD1 {
    prepare(sql) { if (sql.includes("+hostc = ?2 LIMIT ?3")) throw new Error("D1_ERROR (simulated)"); return super.prepare(sql); }
  }
  resetWorld();
  const nc = new NoCap();
  const ncEnv = envWith(nc);
  await post(fields(), { env: ncEnv });
  h = await get("/api/contact?health=1", { env: ncEnv });
  assert.equal(h.status, 200);
  assert.equal(h.json.capacity, null);
  assert.deepEqual(h.json.warnings, ["capacity-unavailable"]);
  assert.equal(sent.filter((m) => /\[ALERT\]/.test(m.subject)).length, 0);
});

test("v5.5 R2: database-wide warnings are emailed from the live site only (the preview host lists them without emailing)", async () => {
  resetWorld();
  const { db, env } = fresh();
  await get("/api/contact?health=1", { env, host: "plsmain.pages.dev" });
  db.db.prepare("INSERT INTO contact_metric (day, k, n) VALUES (?, 'db:cap:d1r', 4000000)").run(Math.floor(nowSec() / 86400));
  let h = await get("/api/contact?health=1", { env, host: "plsmain.pages.dev" });
  assert.ok(h.json.warnings.includes("db-reads-75"));
  assert.equal(sent.length, 0);
  h = await get("/api/contact?health=1", { env });
  assert.ok(h.json.warnings.includes("db-reads-75"));
  assert.equal(sent.filter((m) => /\[ALERT\] Early warning/.test(m.subject)).length, 1);
  assert.doesNotMatch(sent[0].subject, /STAGING/);
});

test("v5.5 R2: an early-warning email that fails is tried again 30 minutes later, not lost and not repeated", async () => {
  resetWorld();
  const { env } = fresh({ CONTACT_STORE_DAY_MAX: "10" });
  for (let i = 0; i < 2; i++) await post(fields(), { env });
  world.sendStatusFor = (m) => (/Early warning/.test(m.message.subject) ? 503 : 202);
  let h = await get("/api/contact?health=1", { env });
  assert.deepEqual(h.json.warnings, ["stored-20"]);
  world.sendStatusFor = null;
  advance(10 * 60);
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /Early warning/.test(m.subject)).length, 0, "not before 30 minutes");
  advance(21 * 60);
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /Early warning/.test(m.subject)).length, 1);
  advance(60 * 60);
  await get("/api/contact?health=1", { env });
  assert.equal(sent.filter((m) => /Early warning/.test(m.subject)).length, 1);
});

// ================================================================= v5.6.1: the page name without JavaScript (2026-12-28)
// Every lead form as it is in the page: its own fields, hidden ones included, and nothing a script would add.
const SITE = new URL("../", import.meta.url);
const attrOf = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i")); return m ? m[1] : null; };
const LEAD_FORMS = readdirSync(SITE).filter((n) => n.endsWith(".html")).flatMap((file) => {
  const m = readFileSync(new URL(file, SITE), "utf8").match(/<form\b[^>]*action="\/api\/contact"[\s\S]*?<\/form>/i);
  if (!m) return [];
  const own = {};
  for (const [tag] of m[0].matchAll(/<(?:input|select|textarea)\b[^>]*>/gi)) {
    const name = attrOf(tag, "name");
    if (name && !/^(submit|button|checkbox|radio)$/i.test(attrOf(tag, "type") || "")) own[name] = attrOf(tag, "value") || "";
  }
  return [{ page: file.replace(/\.html$/, ""), own }];
});
// The form script's own rule for the name, taken from the script itself so the two can never drift apart.
const PAGE_OF = new Function("form", "location", readFileSync(new URL("contact-form.js", SITE), "utf8").match(/function pageOf\(form\) \{([\s\S]*?)\n  \}/)[1]);
const scriptName = ({ page, own }) => PAGE_OF({ querySelector: () => (own.source_page ? { value: own.source_page } : null) }, { pathname: "/" + page });
const plainPost = (f, { referer, env, host = "prolinksystems.com", headers = {} } = {}) => call(onRequestPost, new Request(`https://${host}/api/contact`, { method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", "CF-Connecting-IP": newIp(), ...(referer ? { Referer: referer } : {}), ...headers },
  body: new URLSearchParams(f).toString() }), env);
const typed = (over = {}) => { const u = uniq(); return Object.assign({ first_name: "Dana", last_name: "Rivera", email: `dana.${u}@clinic-${u}.net`, phone: "", company: "", message: `Our office network is slow (${u}).` }, over); };

test("v5.6.1: without JavaScript, all 59 lead forms name their page exactly as the form script does; the address's query string is never kept", async () => {
  assert.equal(LEAD_FORMS.length, 59, "every lead form on the site");
  assert.equal(LEAD_FORMS.filter((x) => !x.own.source_page).length, 55, "the forms without a source_page field");
  for (const form of LEAD_FORMS) {
    resetWorld();
    const { db, env } = fresh();
    const res = await plainPost({ ...form.own, ...typed() }, { env, referer: `https://prolinksystems.com/${form.page}?utm_source=google&gclid=CLICKID-${uniq()}` });
    assert.equal(res.status, 303, form.page);
    const rows = db.rows();
    assert.equal(rows.length, 1, form.page);
    assert.equal(rows[0].page, scriptName(form), "the same name as with JavaScript");
    assert.notEqual(rows[0].page, "unknown");
    assert.doesNotMatch(JSON.stringify(rows[0]), /CLICKID|utm_source/, "only the path is read");
    assert.equal(notifications().length, 1, "delivered once");
    assert.ok(JSON.stringify(sent).includes(scriptName(form)), "the notification names the page");
  }
});

test("v5.6.1: the reported address is only ever a label: missing, foreign, trimmed or broken, the inquiry is accepted the same way and says 'unknown'", async () => {
  for (const referer of [null, "https://example.com/business-it-support", "https://prolinksystems.com.example.com/business-it-support",
    "https://prolinksystems.com/", "https://prolinksystems.com/api/contact", "not an address", "https://"]) {
    resetWorld();
    const { db, env } = fresh();
    const res = await plainPost(typed(), { env, referer });
    assert.equal(res.status, 303, String(referer));
    assert.match(res.headers.get("Location"), /^\/api\/contact\?received=PLS-[A-Z0-9]{6}&back=/);
    assert.equal(db.rows()[0].page, "unknown", String(referer));
    assert.equal(notifications().length, 1);
  }
  // a preview deployment names its own pages too
  resetWorld();
  const { db, env } = fresh();
  assert.equal((await plainPost(typed(), { env, host: "some-branch.plsmain.pages.dev", referer: "https://some-branch.plsmain.pages.dev/business-it-support" })).status, 303);
  assert.equal(db.rows()[0].page, "business-it-support");
});

test("v5.6.1: a name the page or its script sent always wins, and submissions sent by the script are untouched", async () => {
  const { db, env } = fresh();
  resetWorld();
  await plainPost({ ...typed(), source_page: "contact" }, { env, referer: "https://prolinksystems.com/business-it-support" });
  await plainPost({ ...typed(), page_url: "https://prolinksystems.com/co-managed-it-services" }, { env, referer: "https://prolinksystems.com/business-it-support" });
  await post(fields({ source_page: "healthcare-it-services" }), { env, headers: { Referer: "https://prolinksystems.com/business-it-support" } });
  await post(fields({ source_page: undefined, page_url: undefined }), { env, headers: { Referer: "https://prolinksystems.com/business-it-support" } });
  assert.deepEqual(db.rows().map((r) => r.page).sort(), ["co-managed-it-services", "contact", "healthcare-it-services", "unknown"].sort());
});

test("v5.6.1: a no-JavaScript visitor who first leaves out a way to reply keeps the page name after correcting it; an empty form is answered as before", async () => {
  resetWorld();
  const { db, env } = fresh();
  const res = await plainPost(typed({ email: "" }), { env, referer: "https://prolinksystems.com/business-it-support" });
  assert.equal(res.status, 400);
  const html = await res.text();
  assert.match(html, /<input type="hidden" name="source_page" value="business-it-support">/);
  assert.equal(db.rows().length, 0);
  const again = {};
  for (const [tag] of html.matchAll(/<input\b[^>]*>/g)) again[attrOf(tag, "name")] = attrOf(tag, "value") || "";
  const res2 = await plainPost({ ...again, email: "dana@clinic-again.net", message: "Our office network is slow." }, { env, referer: "https://prolinksystems.com/api/contact" });
  assert.equal(res2.status, 303);
  assert.equal(db.rows()[0].page, "business-it-support");
  // nothing typed at all: the message, the phone number and the way back, with no form (unchanged)
  const empty = await (await plainPost(typed({ first_name: "", last_name: "", email: "", message: "" }), { env, referer: "https://prolinksystems.com/business-it-support" })).text();
  assert.doesNotMatch(empty, /<form/);
  assert.match(empty, /1-800-890-6133/);
});

test.after(() => { console.log = realLog; });

test("v5.6.1: manipulated page information never stops an inquiry, never becomes attribution and never reaches the record as anything but a short plain label", async () => {
  const forged = "gclid=FORGED-CLICK&gbraid=FORGED-CLICK&wbraid=FORGED-CLICK&msclkid=FORGED-CLICK&utm_source=google&utm_medium=cpc&utm_campaign=forged";
  const referers = [                                       // address the browser reports, label it may leave
    [`https://prolinksystems.com/business-it-support?${forged}`, "business-it-support"], [`https://prolinksystems.com/business-it-support#${forged}`, "business-it-support"],
    [`https://prolinksystems.com/${"a".repeat(9000)}`, "unknown"], [`https://prolinksystems.com/${"%20".repeat(2000)}`, "unknown"],
    ["https://prolinksystems.com/%3Cscript%3Ealert(1)%3C/script%3E", "unknown"], ["https://prolinksystems.com/'%22%3E%3Cimg%20src=x%20onerror=alert(1)%3E", "unknown"],
    ["https://prolinksystems.com/x'); DROP TABLE inquiry;--", "unknown"], ["https://prolinksystems.com/%00%0d%0aBcc:someone@example.com", "unknown"], ["https://prolinksystems.com/%E0%A4%A", "unknown"],
    ["https://prolinksystems.com//////", "unknown"], ["https://prolinksystems.com/../../etc/passwd", "etc-passwd"], ["https://prolinksystems.com/API/contact", "unknown"], ["https://prolinksystems.com/api", "unknown"],
    ["https://user:pass@prolinksystems.com/about", "about"], ["https://prolinksystems.com:8443/about", "unknown"], ["http://prolinksystems.com/about", "unknown"], ["javascript:alert(1)", "unknown"],
    ["data:text/html,x", "unknown"], ["about:client", "unknown"], ["file:///C:/x", "unknown"], ["\u00e9", "unknown"], [" ", "unknown"], ["null", "unknown"], ["https://PROLINKSYSTEMS.com/About/Team/", "about-team"]];
  for (const [referer, label] of referers) {
    resetWorld();
    const { db, env } = fresh();
    let res;
    const headers = new Headers({ "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", "CF-Connecting-IP": newIp() });
    try { headers.set("Referer", referer); } catch (e) { continue; }                      // the browser itself refuses such a header
    res = await call(onRequestPost, new Request("https://prolinksystems.com/api/contact", { method: "POST", headers, body: new URLSearchParams(typed()).toString() }), env);
    assert.equal(res.status, 303, referer.slice(0, 80));
    const [row] = db.rows();
    assert.equal(db.rows().length, 1);
    assert.equal(row.page, label, referer.slice(0, 80));
    assert.equal(row.channel, "Direct / unknown", "a page name is never advertising attribution");
    assert.doesNotMatch(JSON.stringify(row), /FORGED|utm_|gclid|<script|onerror|someone@example/i, referer.slice(0, 80));
    assert.equal(notifications().length, 1, "delivered once");
    assert.doesNotMatch(notifications()[0].html, /FORGED|<script|onerror|someone@example/i);
  }
  // a page name typed into the form by a sender is a label too: the channel comes only from the first-touch fields
  for (const source_page of ["business-it-support", "google-ads", "microsoft-365-security-assessment-us", "Google Ads gclid=FORGED-CLICK", "x".repeat(5000), "<b>ads</b>"]) {
    resetWorld();
    const { db, env } = fresh();
    assert.equal((await plainPost({ ...typed(), source_page }, { env, referer: "https://prolinksystems.com/business-it-support?gclid=FORGED-CLICK" })).status, 303);
    assert.equal(db.rows()[0].channel, "Direct / unknown", source_page.slice(0, 40));
    assert.match(db.rows()[0].page, /^[a-z0-9-]{1,60}$/);
  }
});

test("v5.6.1: the page name changes nothing else: kind, spam reasons, routing, confirmation, duplicates and the reply are the same with and without it", async () => {
  const cases = { plain: {}, spam: { message: "We offer SEO and backlinks to rank your site on Google first page, visit http://a.example http://b.example http://c.example" },
    phoneOnly: { email: "", phone: "818-555-0142" }, internal: { email: "team@prolinksystems.com", message: "[TEST] internal check" } };
  for (const ts of [false, true]) for (const [name, over] of Object.entries(cases)) {
    const seen = [];
    const same = typed(over);
    for (const referer of [null, "https://prolinksystems.com/business-it-support"]) {
      resetWorld();
      if (ts) world.ts = TS_PASS;
      const { db, env } = fresh(ts ? withTs({}) : {});
      const first = await plainPost(same, { env, referer }), again = await plainPost(same, { env, referer });
      const rows = db.rows();
      seen.push({ status: [first.status, again.status], rows: rows.length, kind: rows.map((r) => r.kind), state: rows.map((r) => r.status), spam: rows.map((r) => r.spam), reasons: rows.map((r) => r.reasons),
        confirm: rows.map((r) => r.confirm), channel: rows.map((r) => r.channel), mails: sent.map((m) => m.to + " | " + m.subject.replace(/PLS-[A-Z0-9]{6}/g, "REF")) });
    }
    assert.deepEqual(seen[1], seen[0], `${name}, robot check ${ts ? "on" : "off"}`);
    assert.equal(seen[0].rows, 1, "the repeat is a duplicate, not a second record");
  }
});

// ================================================================= v5.7: every stored submission stays accountable
const refsIn = (m) => [...new Set(m.html.match(/PLS-[A-Z0-9]{6}/g) || [])];
const leading = (m) => Number(m.subject.match(/\] (\d+) website/)[1]);
const heldDigests = () => sent.filter((m) => /\[HELD\]/.test(m.subject));
const kick = (env) => { nextSweep(); return get("/api/contact?health=1", { env }); };

test("v5.7 COMPLETE DIGESTS: 250 campaign submissions waiting for one [SPAM DIGEST] all go out within minutes, each listed exactly once; the subjects add up to what was listed; then it is every 4 hours again", async () => {
  resetWorld();
  const { db, env } = fresh();
  nextSweep();
  const refs = [(await post(tefgm(0), { env })).json.refNumber];
  assert.equal(spamDigests().length, 1, "the first one is listed at once");
  for (let i = 1; i <= 250; i++) refs.push((await post(tefgm(i, { email: `user${i}@mail${i % 4}.fictional-isp.net` }), { env })).json.refNumber);
  assert.equal(spamDigests().length, 1, "the rest wait for the 4 hours");
  let h = await kick(env);
  assert.ok(h.json.warnings.includes("spam-digest-backlog"));
  advance(4 * 3600);
  for (let i = 0; i < 6; i++) { await kick(env); advance(60); }
  const dg = spamDigests();
  assert.deepEqual(dg.map(leading), [1, 100, 100, 50]);
  assert.deepEqual(dg.map((m) => refsIn(m).length), [1, 100, 100, 50], "a subject counts exactly what its email lists");
  assert.match(dg[1].subject, /^\[SPAM DIGEST\] 100 website submissions that look automated \(150 more in the next email\) — Pro Link Systems Website$/);
  assert.match(dg[1].html, /150 more are waiting and follow in the next email, within minutes/);
  assert.match(dg[3].subject, /^\[SPAM DIGEST\] 50 website submissions that look automated — Pro Link Systems Website$/);
  assert.doesNotMatch(dg[3].html, /in the next email/);
  assert.deepEqual(dg.flatMap(refsIn).sort(), refs.slice().sort(), "every reference once: none missing, none twice");
  assert.ok(db.rows().every((x) => x.status === "sent"));
  h = await kick(env);
  assert.ok(!h.json.warnings.includes("spam-digest-backlog"));
  const late = (await post(tefgm(300), { env })).json.refNumber;
  await kick(env); advance(3600); await kick(env);
  assert.equal(spamDigests().length, 4, "nothing left over: the next digest waits its 4 hours again");
  advance(3 * 3600);
  await kick(env);
  assert.deepEqual(refsIn(spamDigests()[4]), [late]);
});

test("v5.7 COMPLETE DIGESTS: 130 held inquiries arrive as 100 + 30 within minutes instead of an hour apart; a failed part is sent again and marks nothing as delivered", async () => {
  resetWorld();
  const { db, env } = fresh({ CONTACT_MAIL_DAY_MAX: "1" });
  const refs = [];
  for (let i = 0; i < 131; i++) refs.push((await post(fields(), { env })).json.refNumber);
  const first = heldDigests().length;                                  // the first held one may already be listed
  advance(3600);
  world.sendStatus = 503;
  await kick(env);
  assert.equal(heldDigests().length, first, "Microsoft refused this one");
  const waiting = db.rows().filter((x) => x.status === "held").length;
  assert.ok(waiting >= 129, "a refused digest marks nothing as delivered: " + waiting);
  world.sendStatus = 202;
  for (let i = 0; i < 4; i++) { advance(60); await kick(env); }
  const dg = heldDigests().slice(first);
  assert.deepEqual(dg.map(leading), [100, waiting - 100]);
  assert.match(dg[0].subject, new RegExp(`^\\[HELD\\] 100 website inquiries held during heavy traffic \\(${waiting - 100} more in the next email\\) — `));
  assert.ok(db.rows().every((x) => x.status === "sent"));
  const single = notifications().flatMap((m) => m.subject.match(/PLS-[A-Z0-9]{6}/g));
  assert.deepEqual([...single, ...heldDigests().flatMap(refsIn)].sort(), refs.slice().sort(), "single emails + digests = every reference once");
});

// Anything a mail program or a mail filter would take for a link, apart from our own pages and the usual search engines
// in the "How they found us" lines.
const linksIn = (html) => (html.replace(/<[^>]*>/g, " ").match(/\b(?:https?|ftp|tg):\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com|net|org|cc|link|ru|xyz|top|de)\b(?!\S*@)/gi) || [])
  .filter((u) => !/^https:\/\/(?:www\.)?prolinksystems\.com(?:\/|$)|^https:\/\/www\.google\.com\/$/i.test(u));
const textOf = (m) => m.html.replace(/<[^>]*>/g, " ");

test("v5.7 NO WORKING LINKS: a genuine customer asking about a suspicious link arrives individually, fully readable, with the link disarmed; the record keeps the original; the address to reply to is untouched", async () => {
  resetWorld();
  const { db, env } = fresh();
  const message = "One of us opened https://login-check.example-bad.xyz/reset?id=7 and www.pay-roll.top yesterday. Our site is riveradental.net. " +
    "Please call me, or write to office.manager@riveradental.net. It is urgent.Thank you";
  const f = fields({ message, company: "Rivera Dental (riveradental.net)", first_referrer: "https://www.google.com/", landing_page: "/cybersecurity-services" });
  const j = (await post(f, { env })).json;
  assert.equal(j.success, true);
  const n = notifications()[0], text = textOf(n);
  assert.deepEqual(n.replyTo, [f.email]);
  assert.ok(text.includes(f.email), "their address as they typed it");
  assert.ok(text.includes("hxxps://login-check[.]example-bad[.]xyz/reset?id=7 and www[.]pay-roll[.]top yesterday"));
  assert.ok(text.includes("office.manager@riveradental.net. It is urgent.Thank you"), "addresses and ordinary sentences stay as they are");
  assert.ok(text.includes("Rivera Dental (riveradental[.]net)"));
  assert.ok(text.includes("https://www.google.com/") && text.includes("https://prolinksystems.com/contact"), "where they came from stays readable");
  assert.deepEqual(linksIn(n.html.split(f.email).join("").replace("office.manager@riveradental.net", "")), []);
  assert.match(n.html, /Links are written as hxxp and \[\.\] on purpose/);
  assert.equal(payloadOf(db, j.refNumber).f.message.split("\n")[0], message, "the stored submission keeps the original text");
});

test("v5.7 NO WORKING LINKS: an inquiry without links looks exactly as before (no note, nothing rewritten)", async () => {
  resetWorld();
  const { env } = fresh();
  const message = "Hi, we are a 12-person firm in Encino, e.g. Mac + PC. Budget approx. $1.5k/mo. Call 818.555.0100 ext.4 after 3 p.m. Thanks!";
  await post(fields({ message, phone: "818.555.0100 x4", company: "Smith & Co. Inc." }), { env });
  const n = notifications()[0];
  assert.ok(n.html.includes(message.replace(/&/g, "&amp;")));
  assert.ok(n.html.includes("Smith &amp; Co. Inc.") && n.html.includes("818.555.0100 x4"));
  assert.doesNotMatch(n.html, /hxxp|\[\.\]/);
});

test("v5.7 NO WORKING LINKS: [REVIEW REQUIRED], [HELD] and [SPAM DIGEST] carry no working link either, wherever it was typed; one bad item can't endanger the others in the email", async () => {
  const bad = { first_name: "Anna", last_name: "www.bad-name.xyz", company: "https://bad-company.top/a", interest: "http://bad-service.ru",
    message: "See https://bad.example-one.link/uhBoM and slon14.cc or ftp://files.bad.net/x, tg://join?x=1, HTTPS://BAD.COM/Y, <a href=https://bad.de>x</a>",
    page_url: "https://bad-page.xyz/contact", landing_page: "https://prolinksystems.com/x?u=http://bad-landing.top/", first_referrer: "https://bad-ref.ru/", phone: "818-555-0100 www.bad-phone.top" };
  // review digest
  resetWorld();
  world.ts = TS_PASS;
  let { env } = fresh(TS_ENV);
  const g = fields();
  await post(fields(bad), { env }); await post(g, { env });
  advance(16 * 60); await kick(env);
  assert.equal(reviewDigests().length, 1);
  assert.ok(textOf(reviewDigests()[0]).includes(g.email));
  const strip2 = (html) => html.replace(/[\w.+-]+@[\w.-]+/g, "");
  assert.deepEqual(linksIn(strip2(reviewDigests()[0].html)), []);
  // held digest
  resetWorld();
  ({ env } = fresh({ CONTACT_MAIL_DAY_MAX: "1" }));
  await post(fields(), { env }); await post(fields(bad), { env });
  advance(3600); await kick(env);
  assert.ok(heldDigests().length >= 1);
  for (const m of heldDigests()) assert.deepEqual(linksIn(strip2(m.html)), []);
  // spam digest
  resetWorld();
  ({ env } = fresh());
  nextSweep();
  await post(tefgm(1, { message: bad.message, company: bad.company }), { env });
  assert.equal(spamDigests().length, 1);
  assert.deepEqual(linksIn(strip2(spamDigests()[0].html)), []);
  assert.ok(textOf(spamDigests()[0]).includes("hxxps://bad[.]example-one[.]link/uhBoM and slon14[.]cc or ftp[:]//files[.]bad[.]net/x, tg[:]//join?x=1"));
});

test("v5.7 NO WORKING LINKS: rewriting a hostile 20,000-character message takes no noticeable time", async () => {
  resetWorld();
  const { env } = fresh();
  for (const unit of ["a.b@", "x@y.", "a".repeat(63) + "@", "http://", "a.aa", ".", "@", "-.xn--", "é@é.é"]) {
    const t0 = performance.now();
    assert.equal((await post(fields({ message: unit.repeat(Math.ceil(20000 / unit.length)) }), { env })).status, 200);
    assert.ok(performance.now() - t0 < 400, unit + " took " + Math.round(performance.now() - t0) + " ms");
  }
});

test("v5.7 SECOND COPY: every internal email that carries an inquiry is also kept in Sent Items; plain alerts are not", async () => {
  resetWorld();
  world.ts = TS_PASS;
  let { env } = fresh(TS_ENV);
  await post(fields({ "cf-turnstile-response": "TOKEN-ok" }), { env });
  await post(fields(), { env });
  nextSweep(); await post(tefgm(1), { env });
  advance(16 * 60); await kick(env);
  ({ env } = fresh({ CONTACT_MAIL_DAY_MAX: "1" }));
  await post(fields(), { env }); await post(fields(), { env }); advance(3600); await kick(env);
  assert.ok(notifications().length >= 2 && reviewDigests().length === 1 && spamDigests().length === 1 && heldDigests().length >= 1);
  for (const m of [...notifications(), ...reviewDigests(), ...spamDigests(), ...heldDigests()]) assert.equal(m.saveToSentItems, true, m.subject);
  const alerts = sent.filter((m) => /\[ALERT\]/.test(m.subject));
  for (const m of alerts) assert.equal(m.saveToSentItems, false, m.subject);
});

test("v5.7 RETENTION: while the database is more than half full the contents go after 7 days again; both limits keep what is still waiting", async () => {
  resetWorld();
  class Sized extends FakeD1 {                                   // every answer carries D1's size figure
    prepare(sql) {
      const wrap = (s) => ({ ...s, bind: (...a) => wrap(s.bind(...a)), exec: () => s.exec(),
        run: async () => Object.assign(await s.run(), { meta: { size_after: this.size } }), all: async () => Object.assign(await s.all(), { meta: { size_after: this.size } }), first: () => s.first() });
      return wrap(super.prepare(sql));
    }
    async batch(stmts) { return (await super.batch(stmts)).map((o) => Object.assign(o, { meta: { size_after: this.size } })); }
  }
  for (const [size, gone] of [[50 * 1048576, false], [300 * 1048576, true]]) {
    const db = new Sized(); db.size = size;
    const env = envWith(db);
    const old = (await post(fields(), { env })).json.refNumber;
    db.db.exec("INSERT INTO inquiry (ref, idem, chash, created, hostc, status, kind, next_try, payload) SELECT 'PLS-WAITIN', 'i', 'c', created, hostc, 'failed', kind, 0, payload FROM inquiry WHERE ref = '" + old + "'");
    advance(9 * 86400);
    for (let i = 0; i < 400 && (gone ? row(db, old).payload : i < 150); i++) { nextSweep(); await get("/api/contact?health=1", { env }); }
    assert.equal(!row(db, old).payload, gone, size + " bytes");
    assert.ok(row(db, "PLS-WAITIN").payload, "an undelivered one is never removed");
  }
});

test("v5.7: a digest says when it shows only part of a message, and never hides how long it was", async () => {
  resetWorld();
  let { env } = fresh();
  nextSweep();
  await post(tefgm(1, { message: "x".repeat(1000) }), { env });
  assert.match(textOf(spamDigests()[0]), /Shortened: the first 400 of 10\d\d characters\./);
  resetWorld();
  ({ env } = fresh({ CONTACT_MAIL_DAY_MAX: "1" }));
  await post(fields(), { env });
  await post(fields({ message: "Our server is down. " + "detail ".repeat(100) + "Call Dana today." }), { env });
  await post(fields({ message: "y".repeat(5000) }), { env });
  advance(3600); await kick(env);
  const all = heldDigests().map(textOf).join(" ");
  assert.match(all, /Call Dana today\./, "a 700-character message is shown whole");
  assert.match(all, /Shortened: the first 1500 of 50\d\d characters\./);
});

// ---- the daily statement
const statements = () => sent.filter((m) => /\[DAILY STATEMENT\]/.test(m.subject));
const withStatement = (over = {}) => fresh(Object.assign({ CONTACT_STATEMENT: "" }, over));
const la = (sec = nowSec()) => {
  const o = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(sec * 1000))) o[x.type] = x.value;
  return { day: `${o.year}-${o.month}-${o.day}`, hour: Number(o.hour), minute: Number(o.minute) };
};
// Moves the clock forward to the next time it is hour:05 in Los Angeles (never back: sweeps are throttled by the clock).
const toLA = (hour) => { do advance(60); while (la().minute !== 5 || la().hour !== hour); };

test("v5.7 STATEMENT: once a day after 6 AM Pacific, every reference of the day before exactly once, under the email that carried it; no name, address, message or link in it", async () => {
  resetWorld();
  world.ts = TS_PASS;
  const { db, env } = withStatement(withTs({ CONTACT_MAIL_DAY_MAX: "2" }));
  toLA(0);                                                          // just after midnight
  await kick(env);
  assert.equal(statements().length, 0, "not before 6 AM");
  const ok = { "cf-turnstile-response": "TOKEN-ok" };
  const day = la().day, one = [], f1 = fields(ok);
  one.push((await post(f1, { env })).json.refNumber);
  one.push((await post(fields(Object.assign({ email: "staff@prolinksystems.com" }, ok)), { env })).json.refNumber);   // a staff test
  toLA(9);
  const review = [(await post(fields({ last_name: "Unverified" }), { env })).json.refNumber, (await post(fields(), { env })).json.refNumber];
  const spam = [(await post(tefgm(1), { env })).json.refNumber, (await post(tefgm(2), { env })).json.refNumber];
  const held = [(await post(fields(ok), { env })).json.refNumber, (await post(fields(ok), { env })).json.refNumber];      // over the day's email cap
  for (const r of held) assert.equal(row(db, r).confirm, "skipped:held");
  for (let i = 0; i < 30; i++) { advance(1200); await kick(env); }
  assert.ok(db.rows().every((x) => x.status === "sent"));
  assert.equal(statements().length, 1, "this morning's, about yesterday");
  assert.match(statements()[0].subject, /^\[DAILY STATEMENT\] Website submissions of [A-Z][a-z]{2} \d+: 0 received, 0 handed over — Pro Link Systems Website$/, "a quiet day is reported too");
  toLA(5);
  await kick(env);
  assert.equal(statements().length, 1);
  toLA(6);
  await kick(env); await kick(env); advance(3600); await kick(env);
  assert.equal(statements().length, 2, "one a day");
  const m = statements()[1], text = textOf(m);
  assert.match(m.subject, /: 8 received, 8 handed over — /);
  assert.ok(text.includes(`Statement ${day} to ${day}: stored 8, single 2, review 2, held 2, spam 2, waiting 0, failed 0, tests 1`), text.slice(-400));
  const found = m.html.match(/PLS-[A-Z0-9]{6}/g);
  assert.deepEqual(found.slice().sort(), [...one, ...review, ...held, ...spam].sort(), "every reference once: none missing, none twice");
  // each digest line of the statement is one email that was sent, with the same references
  const carried = (list) => list.map((x) => refsIn(x).sort().join()).sort();
  const rowsOfTable = (label) => [...m.html.matchAll(/<tr>(.*?)<\/tr>/g)].filter((x) => x[1].includes(label)).map((x) => x[1].match(/PLS-[A-Z0-9]{6}/g).sort().join()).sort();
  assert.deepEqual(rowsOfTable("[SPAM DIGEST]"), carried(spamDigests()));
  assert.deepEqual(rowsOfTable("[REVIEW REQUIRED]"), carried(reviewDigests()));
  assert.deepEqual(rowsOfTable("[HELD]"), carried(heldDigests()));
  assert.deepEqual(rowsOfTable("Its own email"), [notifications().flatMap((x) => x.subject.match(/PLS-[A-Z0-9]{6}/g)).sort().join()]);
  assert.match(m.html, new RegExp(one[1] + " \\(test\\)"));
  for (const secret of ["Dana", "Rivera", "Unverified", "TefGM", f1.email, "818-555", "Microsoft 365 (", "http", "www.", "@"]) assert.ok(!m.html.includes(secret), secret);
  assert.equal(m.saveToSentItems, true);
  assert.equal(m.to, "info@prolinksystems.com");
});

test("v5.7 STATEMENT: what is still waiting or could not be delivered is listed first, also when it is older; a refused statement is tried again and nothing is lost", async () => {
  resetWorld();
  const { db, env } = withStatement();
  toLA(12);
  await kick(env);
  const stuck = (await post(fields(), { env })).json.refNumber, dead = (await post(fields(), { env })).json.refNumber, fine = (await post(fields(), { env })).json.refNumber;
  db.db.exec(`UPDATE inquiry SET status = 'pending', next_try = ${nowSec() + 40 * 86400}, sent_at = NULL WHERE ref = '${stuck}'`);
  db.db.exec(`UPDATE inquiry SET status = 'failed', sent_at = NULL WHERE ref = '${dead}'`);
  sent = [];
  toLA(6);
  world.sendStatus = 503;
  await kick(env);
  assert.equal(statements().length, 0, "Microsoft refused it");
  advance(600); world.sendStatus = 202; await kick(env);
  assert.equal(statements().length, 0, "not hammered: half an hour between attempts");
  advance(1300); await kick(env); await kick(env);
  assert.equal(statements().length, 1);
  let m = statements()[0];
  assert.match(m.subject, /: 3 received, 1 handed over, 2 still waiting — /);
  assert.deepEqual(m.html.match(/PLS-[A-Z0-9]{6}/g), [dead, stuck, fine], "undelivered first");
  assert.match(m.html, /NOT DELIVERED: please tell Claude/);
  toLA(6); await kick(env);
  m = statements()[1];
  assert.match(m.subject, /: 0 received, 0 handed over, 2 older still waiting — /);
  assert.deepEqual(m.html.match(/PLS-[A-Z0-9]{6}/g).sort(), [dead, stuck].sort(), "until they are dealt with");
});

test("v5.7 STATEMENT: two servers at once send one; days without any request are covered by the next one, with no gap and no overlap, across both clock changes", async () => {
  resetWorld();
  const { db, env } = withStatement();
  const other = await import(FN + "?second-isolate");
  toLA(7);
  const ask = (h) => call(h, new Request("https://prolinksystems.com/api/contact?health=1"), env);
  nextSweep();
  await Promise.all([ask(onRequest), ask(other.onRequest), ask(onRequest)]);
  assert.equal(statements().length, 1, "claimed by one of them");
  // One submission every six hours for a year, but a request only every few days: every reference is listed exactly once.
  const refs = [], start = la().day;
  const offsets = new Set();
  for (let i = 0; i < 4 * 370; i++) {
    const ref = "PLS-" + String(100000 + i);
    db.db.exec(`INSERT INTO inquiry (ref, idem, chash, created, hostc, status, kind, next_try, sent_at, confirm) VALUES ('${ref}', 'i${i}', 'c${i}', ${nowSec()}, 'prod', 'sent', 'lead', 0, ${nowSec() + 60}, 'skipped:spam-digest')`);
    refs.push([ref, nowSec()]);
    const p = la(); offsets.add((((Math.floor(nowSec() / 3600) % 24) - p.hour) + 24) % 24);
    advance(6 * 3600);
    if (i % 29 === 0 || i % 7 === 0) await kick(env);
  }
  assert.deepEqual([...offsets].sort(), [7, 8], "the year includes summer and winter time");
  toLA(7); await kick(env);
  const listed = statements().flatMap((m) => m.html.match(/PLS-\d{6}/g) || []);
  const until = la().day;
  const expected = refs.filter(([, at]) => la(at).day < until).map(([r]) => r);
  assert.equal(new Set(listed).size, listed.length, "none twice");
  assert.deepEqual(listed.slice().sort(), expected, "none missing between " + start + " and " + until);
  const spans = statements().map((m) => m.html.match(/Statement (\S+) to (\S+?):/).slice(1));
  for (let i = 1; i < spans.length; i++) {
    const gap = (Date.parse(spans[i][0]) - Date.parse(spans[i - 1][1])) / 86400000;
    assert.equal(gap, 1, "each one starts the day after the last one ended: " + spans[i - 1] + " | " + spans[i]);
  }
});

test("v5.7 STATEMENT: off with CONTACT_STATEMENT=off, never from a preview or without mail settings; a database error in it never disturbs a sweep", async () => {
  resetWorld();
  toLA(8);
  for (const over of [{ CONTACT_STATEMENT: "off" }, { CONTACT_STATEMENT: "No" }]) await kick(fresh(over).env);
  const { env } = withStatement();
  nextSweep(); await get("/api/contact?health=1", { env, host: "staging.plsmain.pages.dev" });
  nextSweep(); await get("/api/contact?health=1", { env: { CONTACT_DB: env.CONTACT_DB } });
  assert.equal(statements().length, 0);
  class Broken extends FakeD1 { prepare(sql) { if (sql.includes("+hostc = ?3")) throw new Error("simulated"); return super.prepare(sql); } }
  const db = new Broken(), benv = envWith(db, { CONTACT_STATEMENT: "" });
  world.sendStatus = 503;
  const ref = (await post(fields(), { env: benv })).json.refNumber;
  assert.equal(row(db, ref).status, "pending");
  world.sendStatus = 202;
  advance(3600); await kick(benv);
  assert.equal(row(db, ref).status, "sent", "the delivery goes on");
  assert.equal(statements().length, 0);
  assert.ok(logs.some((l) => l.includes('"reason":"statement"')));
});

test("v5.7 SENDING AGAIN: the documented command sends the submissions of a missing email once more (single, review, held, spam), in full, and nothing else", async () => {
  resetWorld();
  world.ts = TS_PASS;
  const { db, env } = fresh(withTs({ CONTACT_MAIL_DAY_MAX: "1" }));
  const ok = { "cf-turnstile-response": "TOKEN-ok" };
  const refs = {
    pending: (await post(fields(Object.assign({ message: "single one" }, ok)), { env })).json.refNumber,
    held: (await post(fields(Object.assign({ message: "held one" }, ok)), { env })).json.refNumber,
    review: (await post(fields({ message: "review one" }), { env })).json.refNumber,
    spamq: (await post(tefgm(1, { message: "spam one" }), { env })).json.refNumber,
  };
  const other = (await post(tefgm(2, { message: "another" }), { env })).json.refNumber;
  for (let i = 0; i < 20; i++) { advance(1200); await kick(env); }
  assert.ok(db.rows().every((r) => r.status === "sent"));
  advance(20 * 86400);                                             // found weeks later: the contents are still there
  sent = [];
  for (const [status, ref] of Object.entries(refs)) {
    db.db.exec(`UPDATE inquiry SET status = '${status}'${status === "pending" ? ", next_try = 0" : ""} WHERE ref IN ('${ref}') AND payload IS NOT NULL`);
  }
  await kick(env); await kick(env);
  const all = sent.map((m) => m.subject + textOf(m)).join(" ");
  for (const [status, ref] of Object.entries(refs)) assert.ok(all.includes(ref), status);
  for (const text of ["single one", "held one", "review one", "spam one"]) assert.ok(all.includes(text), text);
  assert.ok(!all.includes(other), "only the ones asked for");
  assert.ok(db.rows().every((r) => r.status === "sent"));
});

test("v5.7 DAILY EMAIL CAP: a digest in several parts counts as one email and the statement as none, so no inquiry is held for the digest sooner than before", async () => {
  resetWorld();
  const { db, env } = withStatement();
  const mailed = () => Number((db.rows("SELECT SUM(n) AS n FROM contact_metric WHERE k = 'prod:gov:mailed'")[0] || {}).n) || 0;
  toLA(7); await kick(env);
  assert.equal(statements().length, 1);
  assert.equal(mailed(), 0, "the statement");
  nextSweep(); await post(tefgm(1), { env });                      // the first digest at once
  const before = mailed();
  assert.equal(before, 1);
  for (let i = 0; i < 230; i++) await post(tefgm(i, { message: "m" + i, email: `n${i}@mail${i}.example.net` }), { env });
  advance(4 * 3600);
  for (let i = 0; i < 6; i++) { advance(120); await kick(env); }
  assert.equal(spamDigests().length, 4, "1, then 100 + 100 + 30");
  assert.equal(mailed() - before, 1);
});
