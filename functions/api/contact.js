/**
 * /api/contact  —  Cloudflare Pages Function: the website lead forms (55 pages)
 * -----------------------------------------------------------------------------
 * LEAD FORMS v5 (2026-12-15). Standing business policy (owner; CONVENTIONS.md "Lead capture first"):
 * accepting more spam is a far smaller risk than losing one legitimate prospect. Every rule below is tested in
 * tests/contact.test.mjs; the page side (contact-form.js) in tests/contact-form-client.test.mjs.
 *
 *   - NO robot checks of any kind: no Turnstile/CAPTCHA, no honeypot that drops anything, no minimum time, no
 *     per-visitor rate limit, no IP / location / VPN / browser / cookie / email-provider rule. Old pages still
 *     cached with the Turnstile widget or the hidden "botcheck" field are accepted too (botcheck is only a spam
 *     signal now).
 *   - A submission needs ONE thing: a way to reply. A plausible email address (x@y.z), or a phone number with at
 *     least 7 digits in any format (+44 20 …, (818) 555-0100 x204, 818.555.0100). Name, company, message and
 *     every dropdown are optional. A typo'd email with a phone number is accepted (we can call).
 *   - DURABLE: the submission is written to D1 (CONTACT_DB) BEFORE the visitor is told it was received; then it
 *     is emailed to info@ via Microsoft Graph. If Graph fails, the row stays "pending" and is retried with
 *     backoff (30 s, 2 min, 5 min, 15 min, 30 min, then hourly) whenever /api/contact is used again (any
 *     submission, any form-start beacon, any health check), for 7 days. GET ?health=1 answers 503 while anything
 *     has waited more than 30 minutes or has failed for good, while a held inquiry is more than 2 hours old, and
 *     while Microsoft refuses the sign-in (e.g. an expired client secret; checked at most every 30 minutes, even
 *     with no inquiry waiting); an external uptime monitor on that URL alerts the owner (the scheduled GitHub
 *     check, .github/workflows/contact-health.yml, is a slow backup). A delayed notification arrives with a
 *     "Delayed" banner.
 *     No D1 (binding missing or failing): the notification is sent directly instead; only if Microsoft refuses
 *     it too is the visitor told it did not go through (503, with the phone number; the page keeps every field).
 *   - Spam is labeled AFTER receipt, never dropped: a content score (links, spam phrases, random-text fields,
 *     the old honeypot, repeat sends). A suspected one still reaches info@, subject "[SUSPECTED SPAM] …" with
 *     the reasons; the sender gets no confirmation email and no ad conversion is counted.
 *   - Not counted as an ad conversion either: internal tests ("[TEST]": an @prolinksystems.com sender, a page
 *     opened with ?pls_test=1, CONTACT_INTERNAL_IPS) and anything sent on a non-production host ("[STAGING]").
 *     The reply's `success` is the only flag on which contact-form.js fires the Google Ads / UET conversion and
 *     GA4 generate_lead. It is true only for a countable lead sent by the v5 script (form_version >= 20261215):
 *     a page opened before v5 runs an old script that would send hashed contact details to Google (enhanced
 *     conversions) on success:true, so it gets success:false + received:true (it shows its thank-you, fires
 *     nothing). Owner 2026-12-15: "Do not transmit personal contact information to Google."
 *   - Extreme automated abuse only (defaults, each overridable by an env var for testing):
 *       more than 10 submissions in an hour from one IP (IPv6 by /64), or more than 200 notification emails in
 *       a UTC day: the extra submissions are stored and "held", and sent to info@ as ONE digest email an hour
 *       (so a flood can't push info@ past Exchange Online's sending limits and block real mail);
 *       more than 5,000 submissions stored in a UTC day: refused with 503 and the phone number — the ONLY
 *       refusal of a well-formed submission (and one alert email that day).
 *     Plus a 100 KB request limit (413) and per-field caps (message 20,000 characters, other fields 2,000:
 *     longer text is shortened and marked, never rejected).
 *   - Duplicates: the page sends a random submission_id with every attempt, so a retry after a network error
 *     gets the same reference and sends nothing twice; the same content again within 10 minutes (two tabs,
 *     a no-JavaScript resend) also gets the first reference. After that, a repeat is a new inquiry whose
 *     notification says which earlier reference it repeats.
 *   - Works without JavaScript: the forms carry action="/api/contact" method="post"; a form-encoded POST that
 *     doesn't ask for JSON gets a 303 to a plain thank-you page (GET ?received=REF), or an HTML page that
 *     explains a missing contact detail and carries a pre-filled form.
 *   - Visitor confirmation email: OFF unless CONTACT_CONFIRM=on (2026-12-18 bot-mitigation review: bots typed
 *     strangers' addresses, so the form was emailing third parties). When off, the reply says
 *     confirmation:false, so no page promises an email (the pages swap in their data-noconfirm wording); the
 *     on-screen reference and the team's personal reply are the receipt. When on (best-effort, after the
 *     notification): only for a plausible address that is not a reserved test domain, not for suspected spam,
 *     held or staging/test submissions (those go to @prolinksystems.com addresses only), not when a
 *     name/company/phone/service field holds a link or an address, at most 2 per address per UTC day, never
 *     more than 2 hours late, and it never repeats the visitor's message. Its echoed fields are clipped.
 *   - Pattern check, OBSERVATION ONLY (2026-12-18): a stricter multi-signal check (content, identity pattern,
 *     how it was sent, behaviour of the sending network) records what it WOULD say ("likely-automated",
 *     "possible", "none" or "unavailable", with reasons) in the stored row (payload.shadow), one daily counter
 *     and a grey line in the notification. It changes nothing: not acceptance, storage, delivery, labels,
 *     holds, confirmations or conversions. "Likely automated" needs two independent kinds of evidence, one of
 *     them in the submission itself; it never uses location, IP reputation, VPNs, email providers, missing
 *     optional fields, short messages, timing, cookies, JavaScript or language on their own. Its one lookup
 *     (the last 100 submissions of the past 24 hours) runs alongside the existing checks with a 300 ms limit;
 *     any error or delay records "unavailable" and the submission goes on exactly as before.
 *     CONTACT_SHADOW=off switches it off.
 *   - Privacy: stored rows keep the submission only until 7 days after delivery, then just the reference,
 *     timestamps, status, page and channel (deleted after 400 days); the IP is kept only as a salted hash for
 *     the flood rule and cleared with the submission. Advertising opt-out (Sec-GPC: 1, or ad_measurement=off
 *     from the page): ad click ids are dropped, also from inside URLs. Logs never carry the IP, the email or the
 *     message. Nothing here sends anything to Google.
 *   - Monitoring (no personal data): per-day counters in D1 (contact_metric) for form starts, attempts and
 *     errors reported by the page (POST ?beacon=1, 204), and for accepted / duplicate / held / suspected /
 *     delivered / failed submissions. GET ?health=1 is public (status + queue counts only); GET ?metrics=1
 *     needs Authorization: Bearer CONTACT_ADMIN_TOKEN (404 without the env var).
 *   - Every user-supplied value is HTML-escaped before it goes into an email or a page; only plain top-level
 *     values are read; D1 queries are parameterized; credentials live only in Pages env vars.
 *
 * Mail is sent from info@ via Microsoft Graph (application permissions) — real DKIM/SPF/DMARC, no relay.
 *
 * Pages configuration (Production; a preview needs the same for an end-to-end test):
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET (Secret), SEND_FROM   Microsoft Graph sending (info@).
 *   CONTACT_DB          D1 database binding; tables are created on first use (inquiry, contact_metric,
 *                       contact_state; the pre-v5 contact_counter / contact_token tables are no longer used).
 * Optional:
 *   LEAD_NOTIFY         Where notifications go (default SEND_FROM).
 *   CONTACT_ADMIN_TOKEN Enables GET ?metrics=1 (Secret).
 *   CONTACT_INTERNAL_IPS  Comma-separated office IPs whose submissions are marked [TEST].
 *   CONTACT_IP_HOUR_MAX / CONTACT_MAIL_DAY_MAX / CONTACT_STORE_DAY_MAX  Override the abuse limits (tests).
 *   CONTACT_CONFIRM     "on" turns visitor confirmation emails back on (default off since 2026-12-18; any other
 *                       value, including the old "off", means off). Inquiries are stored and delivered either way.
 *   CONTACT_SHADOW      "off" switches the observation-only pattern check off ("test-error" makes it fail:
 *                       tests only).
 * TURNSTILE_SECRET_KEY is no longer read here, but the checkout (functions/api/checkout/start.js) still uses it:
 * never delete it.
 */

const GRAPH = "https://graph.microsoft.com/v1.0";
const VERSION = "2026-12-18-v5.2"; // reported by GET /api/contact?health=1 (release checks)
const MAIL_REQUIRED = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "SEND_FROM"];
const PROD_HOSTS = new Set(["prolinksystems.com", "www.prolinksystems.com"]);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Reserved test domains (RFC 2606/6761): never mailed (staging and synthetic tests use them).
const RESERVED = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
const LIMIT = { body: 100 * 1024, fields: 60, key: 60, field: 2000, message: 20000 };
const GOV = { ipHour: 10, mailDay: 200, storeDay: 5000, digestEvery: 3600, digestMax: 100, confirmPerAddress: 2 };
const RETRY = [30, 120, 300, 900, 1800, 3600];   // seconds before the next attempt; then hourly
const GIVE_UP = 7 * 86400;      // a notification still failing after this is marked "failed" (health stays red)
const STALE = 30 * 60;          // health turns red when a delivery has waited longer than this
const HELD_STALE = 2 * 3600;    // held inquiries go out in an hourly digest: one older than this = the digest is failing
const LOGIN_OK_TTL = 30 * 60;   // health asks Microsoft for a sign-in token at most this often while it works...
const LOGIN_BAD_TTL = 5 * 60;   // ...and this often while it is refused or unreachable, so a fix shows quickly
const PURGE_AFTER = 7 * 86400;  // the submission itself is removed this long after delivery
const KEEP_ROWS = 400 * 86400;  // metadata rows and counters are deleted after this
const LEASE = 90;               // seconds a delivery attempt owns its row
const CONFIRM_LATE = 7200;      // no visitor confirmation more than 2 hours after receipt
const DEDUPE_WINDOW = 600;      // the same content within 10 minutes = the same submission
const D1_TIMEOUT_MS = 5000;
const FETCH_TIMEOUT_MS = 10000;
const INLINE_BUDGET_MS = 9000;  // the visitor's reply waits at most this long for the first delivery attempt

const MSG = {
  contact: "Please enter an email address or phone number so we can reply.",
  email: "Please check your email address (for example, jane@company.com), or add a phone number.",
  tooLarge: "Your message is too long to send in one go. Please shorten it, or email it to info@prolinksystems.com.",
  invalid: "We couldn't read that submission. Please try again, or call 1-800-890-6133.",
  unavailable: "We couldn't send your message just now. Your details are still on the page: please try again in a minute, or call 1-800-890-6133 or email info@prolinksystems.com.",
  capped: "Our contact form is receiving unusually heavy traffic right now. Please call 1-800-890-6133 or email info@prolinksystems.com and we'll respond right away.",
  received: "Thank you — your message has been received (Ref {ref}). We'll reply within one business day; if it's urgent, call 1-800-890-6133.",
};

// Text a mail client would turn into a link (or an address): no visitor confirmation echoes it.
const LINKISH = /https?:\/\/|www\.|@|\b[a-z0-9-]{2,}\.(?:com|net|org|info|biz|io|co|ru|cn|xyz|top|site|online|link|click|live|shop|app|me|us|uk)\b/i;
const URLISH = /https?:\/\/|www\./i;
const DOMAINISH = /\b[a-z0-9-]{2,}\.(?:com|net|org|info|biz|io|co|ru|cn|xyz|top|site|online|link|click|live|shop|app|me|us|uk)\b/i;
const SPAM_PHRASES = /\b(seo|search engine optimi[sz]ation|backlinks?|guest posts?|link building|rank(?:ing)? (?:your (?:site|website)|on google)|first page of google|crypto(?:currency)?|bitcoin|forex|casino|gambling|betting|payday loans?|viagra|cialis|porn|escort|adult dating|dating site)\b/gi;
const REASON_TEXT = {
  honeypot: "a hidden field that people can't see was filled in (typical of bots; an old cached page)",
  "link-in-name-or-phone": "a link or web address in the name or phone field",
  "link-in-company": "a link in the company field",
  "many-links": "three or more links in the message",
  "link-in-message": "a link in the message",
  "spam-phrases": "several phrases typical of spam (SEO, backlinks, crypto and similar)",
  "spam-phrase": "a phrase typical of spam (SEO, backlinks, crypto and similar)",
  "random-text": "random-looking text in the name, company or message",
  "repeat-sender": "several submissions from the same network within an hour",
};
const CONFIRM_TEXT = {
  "no-email": "no usable email address was given",
  "reserved-domain": "the address is a reserved test domain",
  "suspected-spam": "it was flagged as possible spam",
  linkish: "a link or address in the name, company, phone or service field",
  staging: "staging submissions are only confirmed to @prolinksystems.com addresses",
  test: "tests are only confirmed to @prolinksystems.com addresses",
  held: "it was held during heavy traffic",
  "store-unavailable": "the database was unavailable, so the per-address limit could not be checked",
  disabled: "visitor confirmation emails are turned off",
};

// Attribution fields the page adds (contact-form.js); ad click ids (+ Google's linker parameter) and URL fields.
const ATTRIBUTION = ["source_page", "page_url", "referrer", "landing_page", "first_referrer",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "msclkid"];
const CLICK_IDS = ["gclid", "gbraid", "wbraid", "msclkid", "_gl"];
const URL_FIELDS = ["page_url", "referrer", "landing_page", "first_referrer"];
// Fields the notification already shows (or that are technical); everything else is listed under "Other fields".
const SHOWN = new Set(["first_name", "last_name", "name", "email", "phone", "company", "firm_name", "organization",
  "interest", "firm_type", "challenge", "firm_size", "message", "botcheck", "cf-turnstile-response", "turnstile_token",
  "g-recaptcha-response", "h-captcha-response", "submission_id", "form_version", "test", "ad_measurement", ...ATTRIBUTION]);
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

// ---------------------------------------------------------------- small helpers
function nowSec() { return Math.floor(Date.now() / 1000); }

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function json(status, obj, headers) {
  return new Response(JSON.stringify(obj), {
    status, headers: Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, headers || {}),
  });
}

function makeRef() {
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 6; i++) out += alpha[bytes[i] % alpha.length];
  return "PLS-" + out;
}

async function sha(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pls-contact:" + s));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The client IP as counted: IPv4 as is, IPv6 by its /64 (a client can rotate addresses inside it).
function clientId(request) {
  const ip = String(request.headers.get("CF-Connecting-IP") || "").trim().toLowerCase();
  if (!ip || !ip.includes(":")) return ip;
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);   // IPv4-mapped IPv6 -> the IPv4
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return full.slice(0, 4).map((x) => x.padStart(4, "0")).join(":") + "::/64";
}

function log(evt) {
  // Cloudflare Pages -> Functions -> real-time logs. Never the IP, the email address or the message.
  try { console.log(JSON.stringify(Object.assign({ evt: "contact", v: VERSION }, evt))); } catch (e) {}
}

function slug(s) {
  return String(s || "").toLowerCase().replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "unknown";
}

function envNum(env, k, dflt) {
  const n = Number(env && env[k]);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

function hostClass(hostname) { return PROD_HOSTS.has(String(hostname || "").toLowerCase()) ? "prod" : "stage"; }

function mailConfigured(env) { return !!env && MAIL_REQUIRED.every((k) => env[k]); }

function d1(env) {
  const d = env && env.CONTACT_DB;
  return d && typeof d.prepare === "function" && typeof d.batch === "function" ? d : null;
}

// Rejects when `p` takes longer than `ms` (CONTACT_DB_TIMEOUT_MS overrides the D1 limit; tests only).
function inTime(p, env, ms) {
  const limit = ms || Number(env && env.CONTACT_DB_TIMEOUT_MS) || D1_TIMEOUT_MS;
  let t;
  return Promise.race([p, new Promise((_, reject) => { t = setTimeout(() => reject(new Error("timeout")), limit); })])
    .finally(() => clearTimeout(t));
}

function later(ctx, p) {
  const q = Promise.resolve(p).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(q);
  return q;
}

// ---------------------------------------------------------------- reading a submission
function wantsJson(request) { return /application\/json/i.test(request.headers.get("Accept") || ""); }

// Returns { pairs, formPost } or { error: "too-large" | "unreadable" }.
async function readBody(request) {
  const ct = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (Number(request.headers.get("Content-Length") || 0) > LIMIT.body) return { error: "too-large" };
  if (ct.includes("multipart/form-data")) {
    let fd;
    try { fd = await request.formData(); } catch (e) { return { error: "unreadable" }; }
    const pairs = [];
    for (const [k, v] of fd.entries()) if (typeof v === "string") pairs.push([k, v]);
    return { pairs, formPost: true };
  }
  let text;
  try { text = await request.text(); } catch (e) { return { error: "unreadable" }; }
  if (text.length > LIMIT.body) return { error: "too-large" };
  const t = text.trim();
  if (ct.includes("json") || (t.startsWith("{") && !ct.includes("x-www-form-urlencoded"))) {
    let o;
    try { o = JSON.parse(t); } catch (e) { return { error: "unreadable" }; }
    if (!o || typeof o !== "object" || Array.isArray(o)) return { error: "unreadable" };
    return { pairs: Object.entries(o), formPost: false };
  }
  return { pairs: [...new URLSearchParams(text)], formPost: true };
}

// Plain top-level values only, capped in number and length (longer text is shortened and marked, never refused).
function sanitize(pairs) {
  const f = {};
  let n = 0;
  for (const [k0, v0] of pairs) {
    const k = String(k0).slice(0, LIMIT.key);
    if (!k || k.startsWith("__") || BAD_KEYS.has(k) || Object.prototype.hasOwnProperty.call(f, k)) continue;
    if (v0 == null || typeof v0 === "object") continue;
    if (++n > LIMIT.fields) break;
    const max = k === "message" ? LIMIT.message : LIMIT.field;
    let v = String(v0).replace(/\u0000/g, "");
    if (v.length > max) { v = v.slice(0, max) + " …[shortened]"; f.__cut = true; }
    f[k] = v;
  }
  return f;
}

// The pages use varied field names (name / firm_name / firm_size / firm_type / challenge); map them to the set the
// emails use. "challenge" is a VISIBLE dropdown on the industry pages, never a bot signal.
function normalize(f) {
  if (!f.first_name && f.name) {
    const parts = String(f.name).trim().split(/\s+/);
    f.first_name = parts.shift() || "";
    if (!f.last_name) f.last_name = parts.join(" ");
  }
  f.first_name = String(f.first_name || "").trim();
  f.last_name = String(f.last_name || "").trim();
  f.company = String(f.company || f.firm_name || f.organization || "").trim();
  f.interest = String(f.interest || f.firm_type || f.challenge || "").trim();
  f.phone = String(f.phone || "").trim();
  f.message = String(f.message || "");
  const extra = [];
  if (f.firm_size) extra.push("Firm size: " + f.firm_size);
  if (f.firm_type && f.firm_type !== f.interest) extra.push("Type: " + f.firm_type);
  if (f.challenge && f.challenge !== f.interest) extra.push("IT challenge: " + f.challenge);
  if (extra.length) f.message = (f.message ? f.message + "\n\n" : "") + extra.join(" · ");
  return f;
}

// People paste addresses with spaces, "mailto:", angle brackets or a trailing full stop.
function cleanEmail(s) {
  return String(s == null ? "" : s).replace(/\s+/g, "").replace(/^mailto:/i, "").replace(/^<+|>+$/g, "")
    .replace(/[.,;:]+$/, "");
}

function reachability(f) {
  const emailOk = EMAIL_RE.test(f.email) && f.email.length <= 254;
  const phoneOk = String(f.phone || "").replace(/\D/g, "").length >= 7;
  return { emailOk, phoneOk, ok: emailOk || phoneOk };
}

function contentKey(f) {
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  return [norm(f.email), String(f.phone || "").replace(/\D/g, ""), norm(f.first_name), norm(f.last_name),
    norm(f.company), norm(f.interest), norm(f.message)].join("\n");
}

// ---------------------------------------------------------------- after receipt: spam, tests, attribution
function randomish(s) {
  s = String(s || "").trim();
  if (s.length < 8 || !/^[A-Za-z]+$/.test(s)) return false;
  let changes = 0;
  for (let i = 1; i < s.length; i++) {
    if ((s[i - 1] >= "a" && s[i - 1] <= "z") !== (s[i] >= "a" && s[i] <= "z")) changes++;
  }
  return changes >= 5;
}

// A label, never a filter: score >= 3 = suspected spam (still delivered).
function spamCheck(f, ipHourCount) {
  const reasons = [];
  let score = 0;
  const add = (n, code) => { score += n; reasons.push(code); };
  if (f.botcheck) add(3, "honeypot");
  if (["first_name", "last_name", "phone"].some((k) => URLISH.test(f[k] || "") || DOMAINISH.test(f[k] || ""))) add(2, "link-in-name-or-phone");
  if (URLISH.test(f.company || "")) add(1, "link-in-company");
  const links = (String(f.message || "").match(/https?:\/\/|www\./gi) || []).length;
  if (links >= 3) add(2, "many-links"); else if (links) add(1, "link-in-message");
  const phrases = new Set((String(f.message || "") + " " + String(f.company || "")).toLowerCase().match(SPAM_PHRASES) || []);
  if (phrases.size >= 2) add(2, "spam-phrases"); else if (phrases.size) add(1, "spam-phrase");
  const rnd = ["first_name", "last_name", "company", "message"].filter((k) => randomish(f[k])).length;
  if (rnd >= 2) add(3, "random-text"); else if (rnd) add(1, "random-text");
  if (ipHourCount >= 3) add(1, "repeat-sender");
  return { score, reasons, suspected: score >= 3 };
}

function internalTest(f, ipId, env) {
  if (/@prolinksystems\.com$/i.test(f.email)) return "sent from a prolinksystems.com address";
  if (String(f.test || "") === "1") return "the page was opened with ?pls_test=1";
  if (/\b(SYNTHETIC TEST|PLS-TEST)\b/i.test(f.message || "")) return "the message is marked as a test";
  const ips = String(env.CONTACT_INTERNAL_IPS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (ipId && ips.includes(ipId)) return "sent from the office network";
  return "";
}

// A URL or path with the click ids removed from its query string.
function stripIds(u) {
  u = String(u || "");
  const h = u.indexOf("#");
  const tail = h < 0 ? "" : u.slice(h);
  if (h >= 0) u = u.slice(0, h);
  const i = u.indexOf("?");
  if (i < 0) return u + tail;
  const keep = u.slice(i + 1).split("&").filter((p) => p && !CLICK_IDS.includes(p.split("=")[0].toLowerCase()));
  return u.slice(0, i) + (keep.length ? "?" + keep.join("&") : "") + tail;
}

// Advertising measurement off for this visitor: Global Privacy Control, or the page reports an opt-out.
function adsOff(f, request) {
  return request.headers.get("Sec-GPC") === "1" || String(f.ad_measurement || "") === "off";
}

function attribution(f, request) {
  const a = {};
  const off = adsOff(f, request);
  for (const k of ATTRIBUTION) {
    if (!f[k] || (off && CLICK_IDS.includes(k))) continue;
    const v = off && URL_FIELDS.includes(k) ? stripIds(f[k]) : String(f[k]);
    if (v) a[k] = v.slice(0, 500);
  }
  if (off) a.ads_off = true;
  const cf = request.cf || {};
  if (cf.city || cf.region) a.location = [cf.city, cf.region, cf.country].filter(Boolean).join(", ");
  const ua = request.headers.get("User-Agent") || "";
  a.device = /iPhone|iPad|Android|Mobile/i.test(ua) ? "mobile" : "desktop";
  const ref = a.first_referrer || a.referrer || "";
  a.channel = a.gclid || a.gbraid || a.wbraid || (/google/i.test(a.utm_source || "") && /cpc|paid/i.test(a.utm_medium || "")) ? "Google Ads"
    : a.msclkid || (/bing|microsoft/i.test(a.utm_source || "") && /cpc|paid/i.test(a.utm_medium || "")) ? "Microsoft Ads"
    : /google\.|bing\.|duckduckgo\.|yahoo\./i.test(ref) ? "Organic search"
    : /chatgpt|openai|perplexity|claude\.ai|copilot|gemini/i.test(ref) ? "AI assistant"
    : ref && !/prolinksystems\.com/i.test(ref) ? "Referral"
    : "Direct / unknown";
  return a;
}

// Visitor confirmations are off unless CONTACT_CONFIRM is exactly "on" (2026-12-18).
function confirmOn(env) { return String((env && env.CONTACT_CONFIRM) || "").trim().toLowerCase() === "on"; }

function confirmPlan(f, kind, reach, env) {
  if (!confirmOn(env)) return "skipped:disabled";
  if (!reach.emailOk) return "skipped:no-email";
  if (RESERVED.test(f.email.split("@").pop())) return "skipped:reserved-domain";
  if (kind === "suspected") return "skipped:suspected-spam";
  if ((kind === "staging" || kind === "test") && !/@prolinksystems\.com$/i.test(f.email)) return "skipped:" + kind;
  if (["first_name", "last_name", "company", "phone", "interest"].some((k) => LINKISH.test(String(f[k] || "")))) return "skipped:linkish";
  return "pending";
}

// ---------------------------------------------------------------- pattern check: OBSERVATION ONLY (2026-12-18)
// Records what a stricter, multi-signal classifier WOULD say; nothing reads the verdict to decide anything.
// Families of evidence: content (links, markup, spam or sales wording, verified campaign signatures), identity
// pattern (bot-style names, placeholder company), origin (sent without the current form script, the old hidden
// field) and behaviour (bursts, many identities from one network, one address under several names, the same text
// from different senders). "likely-automated" = score >= 5 from at least two families, at least 2 of it from the
// submission's own content or identity pattern. Never a signal on its own terms: location, IP reputation, VPN,
// email provider, missing optional fields, short or blank message, unusual names alone, speed, privacy settings,
// cookies, JavaScript, assistive technology, language.
const SHADOW_V = 1;
const SHADOW_LOOKUP_MS = 300;      // the one lookup; runs alongside the existing D1 checks
const SHADOW_WINDOW = 86400;       // it reads at most the 100 most recent submissions of the last 24 hours
const SHADOW_CAPS = { content: 4, identity: 3, origin: 1, behaviour: 4 };
// Campaigns verified in the D1 records of 2026-12-16..18 (C:\Googleads\ads\BOT_MITIGATION_2026-12-18.md).
const SIGNATURES = [
  ["tefgm", (f) => /[a-z]TefGM$/.test(f.first_name) || /[a-z]TefGM$/.test(f.last_name)],
  ["scam-service", (f) => /myxa\.cc|SCAM SERVICE 24\/7/i.test([f.first_name, f.last_name, f.company, f.message].join(" "))],
];
// Vendor-pitch wording only (prospects also write "I'm reaching out" or "would you be open to a call", so those
// are deliberately not here).
const SALES_PITCH = /\b(?:virtual assistants?|lead gen(?:eration)?|appointment setting|white[- ]label(?:ed)?|(?:are|is) (?:you|this) the right person|guest posts?|sponsored posts?|sending you a private message)\b/i;
const MONEY_LURE = /\bproof of payment\b|\bearn \$\s?[\d,]{3,}|\$\s?[\d,]{7,}\s+(?:per|a)\s+(?:month|week|day)\b/i;
const MARKUP_LINK = /\[url=|<a\s+href/i;
const FILLER_COMPANY = /^(?:google|facebook|microsoft|amazon|apple|yahoo|gmail|youtube|instagram|tiktok)$/i;
const BOT_NAME = /^[A-Za-z]{4,}[a-z][A-Z]{2,4}$/;       // e.g. "AlexTefGM", "SamplenameQX" (not McDonald, DeShawn)
const SHADOW_TEXT = { "likely-automated": "looks automated", possible: "some automated signs", none: "no automated signs",
  unavailable: "not available this time" };
// Each stored record keeps its own text fingerprint (payload.shadow.t), so this lookup reads no message text.
const SQL_RECENT = "SELECT iph, json_extract(payload, '$.f.email') AS e, json_extract(payload, '$.f.phone') AS ph, " +
  "json_extract(payload, '$.f.first_name') AS fn, json_extract(payload, '$.f.last_name') AS ln, " +
  "json_extract(payload, '$.shadow.t') AS t FROM inquiry WHERE hostc = ?1 AND created > ?2 ORDER BY created DESC LIMIT 100";

function shadowMode(env) { return String((env && env.CONTACT_SHADOW) || "").trim().toLowerCase(); }

// The message without the dropdown line normalize() appends, links, addresses and digits; "" when too short to
// be a template. Reads the first 600 characters only and uses only linear-time steps (word filters, no
// backtracking patterns), so a hostile 20,000-character message costs microseconds.
function textTemplate(m) {
  const t = String(m || "").slice(0, 600).split("\n").filter((l) => !/^[ \t]*(?:Firm size|Type|IT challenge):/.test(l))
    .join(" ").toLowerCase().split(/\s+/).filter((w) => w && !w.includes("@") && !/^(?:https?:|www\.)/.test(w)).join(" ")
    .replace(/\d+/g, "#").replace(/[^a-z#\u00c0-\uffff]+/g, " ").trim().slice(0, 160);
  return t.length >= 40 ? t : "";
}

// A short fingerprint (FNV-1a) of the template: compared, never reversed; purged with the payload after 7 days.
function fingerprint(s) {
  if (!s) return "";
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

function identityOf(email, phone) {
  const e = String(email || "").trim().toLowerCase();
  if (EMAIL_RE.test(e)) return "e:" + e;
  const p = String(phone || "").replace(/\D/g, "");
  return p.length >= 7 ? "p:" + p : "";
}

// Pure: f = the normalized fields; o = { ipCount, script, iph, recent (rows | null), lookup }.
function shadowCheck(f, o) {
  const fam = { content: 0, identity: 0, origin: 0, behaviour: 0 };
  const reasons = [];
  const add = (family, n, code) => { fam[family] += n; reasons.push(code); };
  const msg = String(f.message || "");
  const first = String(f.first_name || "").trim(), last = String(f.last_name || "").trim();

  for (const [name, hit] of SIGNATURES) if (hit(f)) add("content", 3, "known-campaign:" + name);
  const links = (msg.match(/https?:\/\/|www\./gi) || []).length;
  if (links >= 3) add("content", 2, "3+-links"); else if (links) add("content", 1, "link");
  if (MARKUP_LINK.test(msg)) add("content", 2, "markup-link");
  if ([first, last, f.phone].some((v) => URLISH.test(v || "") || DOMAINISH.test(v || "")) || URLISH.test(f.company || "")) add("content", 2, "link-in-name");
  const phrases = new Set((msg + " " + String(f.company || "")).toLowerCase().match(SPAM_PHRASES) || []);
  if (phrases.size) add("content", Math.min(2, phrases.size), "spam-terms");
  if (SALES_PITCH.test(msg)) add("content", 1, "sales-pitch");
  if (MONEY_LURE.test(msg)) add("content", 1, "money-lure");
  const rnd = ["first_name", "last_name", "company", "message"].filter((k) => randomish(f[k])).length;
  if (rnd) add("content", Math.min(2, rnd), "random-text");

  if (first.length >= 4 && !/\s/.test(first) && first.toLowerCase() === last.toLowerCase()) add("identity", 1, "same-first-last");
  if (BOT_NAME.test(first) || BOT_NAME.test(last)) add("identity", 1, "bot-style-name");
  if (FILLER_COMPANY.test(String(f.company || "").trim())) add("identity", 1, "placeholder-company");

  if (!o.script) add("origin", 1, "no-form-script");
  if (f.botcheck) add("origin", 1, "hidden-field");

  const n = Number(o.ipCount) || 0;
  if (n >= 6) add("behaviour", 2, "burst-6+/h"); else if (n >= 3) add("behaviour", 1, "burst-3+/h");
  const t = fingerprint(textTemplate(msg));
  if (Array.isArray(o.recent)) {
    const me = identityOf(f.email, f.phone);
    const myName = (first + " " + last).trim().toLowerCase().slice(0, 200);
    const ids = new Set(me ? [me] : []);
    let otherName = false, sameText = false;
    for (const r of o.recent) {
      const id = identityOf(String(r.e || "").slice(0, 254), String(r.ph || "").slice(0, 60));
      if (o.iph && r.iph === o.iph && id) ids.add(id);
      const name = (String(r.fn || "").slice(0, 100) + " " + String(r.ln || "").slice(0, 100)).trim().toLowerCase();
      if (me && id === me && myName && name && name !== myName) otherName = true;
      if (t && r.t === t && id !== me) sameText = true;
    }
    if (ids.size >= 3) add("behaviour", 2, "many-identities-one-network");
    if (otherName) add("behaviour", 2, "one-address-several-names");
    if (sameText) add("behaviour", 2, "same-text-other-senders");
  }

  let score = 0, kinds = 0;
  const capped = {};
  for (const k of Object.keys(fam)) { capped[k] = Math.min(fam[k], SHADOW_CAPS[k]); score += capped[k]; if (capped[k]) kinds++; }
  // "likely-automated" also needs evidence in the submission itself (its content or identity pattern), so how it
  // was sent and the sending network (no JavaScript, a shared office, a VPN or Tor exit) can never decide it alone.
  const verdict = score >= 5 && kinds >= 2 && capped.content + capped.identity >= 2 ? "likely-automated"
    : score >= 2 ? "possible" : "none";
  return { v: SHADOW_V, verdict, score, kinds, reasons, lookup: o.lookup, t };
}

// The recent-submissions lookup. Never rejects: null on any error, or after SHADOW_LOOKUP_MS.
function shadowLookup(env, d, s) {
  if (!d || shadowMode(env) === "off") return Promise.resolve(null);
  try {
    return inTime(d.prepare(SQL_RECENT).bind(s.hostc, s.now - SHADOW_WINDOW).all(), env, SHADOW_LOOKUP_MS)
      .then((r) => (r && Array.isArray(r.results) ? r.results : null), () => null);
  } catch (e) { return Promise.resolve(null); }
}

// The verdict for one submission, or null when switched off. Never throws.
async function shadowFor(env, s, ipCount, look) {
  const mode = shadowMode(env);
  if (mode === "off") return null;
  try {
    if (mode === "test-error") throw new Error("simulated pattern-check failure");
    const recent = look ? await look : null;
    return shadowCheck(s.f, { ipCount, script: s.script, iph: s.iph, recent, lookup: !look ? "none" : recent ? "ok" : "unavailable" });
  } catch (e) {
    return { v: SHADOW_V, verdict: "unavailable", score: 0, kinds: 0, reasons: ["error"], lookup: "error" };
  }
}

// ---------------------------------------------------------------- D1
const schemaReady = new WeakMap(); // per isolate and database binding: creates the tables once

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS inquiry (ref TEXT PRIMARY KEY, idem TEXT UNIQUE, chash TEXT, created INTEGER NOT NULL, " +
    "hostc TEXT NOT NULL, status TEXT NOT NULL, kind TEXT NOT NULL, spam INTEGER NOT NULL DEFAULT 0, reasons TEXT, " +
    "attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0, lease INTEGER NOT NULL DEFAULT 0, " +
    "last_error TEXT, sent_at INTEGER, confirm TEXT, iph TEXT, page TEXT, channel TEXT, payload TEXT)",
  "CREATE INDEX IF NOT EXISTS inquiry_due ON inquiry (hostc, status, next_try)",
  "CREATE INDEX IF NOT EXISTS inquiry_iph ON inquiry (iph, created)",
  "CREATE INDEX IF NOT EXISTS inquiry_chash ON inquiry (chash, created)",
  "CREATE INDEX IF NOT EXISTS inquiry_created ON inquiry (created)",
  "CREATE TABLE IF NOT EXISTS contact_metric (day INTEGER NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, k))",
  "CREATE TABLE IF NOT EXISTS contact_state (k TEXT PRIMARY KEY, v TEXT, exp INTEGER NOT NULL)",
];

function ready(d) {
  let p = schemaReady.get(d);
  if (!p) {
    p = d.batch(SCHEMA.map((s) => d.prepare(s))).catch((e) => { schemaReady.delete(d); throw e; });
    schemaReady.set(d, p);
  }
  return p;
}

const SQL_METRIC = "INSERT INTO contact_metric (day, k, n) VALUES (?1, ?2, ?3) ON CONFLICT(day, k) DO UPDATE SET n = n + excluded.n RETURNING n";
function metricStmt(d, hostc, key, n) {
  return d.prepare(SQL_METRIC).bind(Math.floor(nowSec() / 86400), hostc + ":" + key, n || 1);
}
// Fire-and-forget counter (monitoring must never cost a submission).
function metricLater(ctx, d, hostc, key) {
  if (!d) return;
  later(ctx, ready(d).then(() => metricStmt(d, hostc, key).run()));
}

const rowsOf = (res, i) => (res && res[i] && Array.isArray(res[i].results) ? res[i].results : []);

// ---------------------------------------------------------------- Microsoft Graph
async function timedFetch(url, init, ms) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const t = setTimeout(() => { if (ctrl) ctrl.abort(); }, ms || FETCH_TIMEOUT_MS);
  try { return await fetch(url, Object.assign({}, init, ctrl ? { signal: ctrl.signal } : {})); }
  finally { clearTimeout(t); }
}

function mailError(code, status) { const e = new Error(code); e.code = code; e.status = status || 0; return e; }

async function graphToken(env) {
  if (!mailConfigured(env)) throw mailError("not-configured");
  const body = new URLSearchParams({
    grant_type: "client_credentials", client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET,
    scope: "https://graph.microsoft.com/.default",
  });
  let r;
  try {
    r = await timedFetch(`https://login.microsoftonline.com/${env.MS_TENANT_ID}/oauth2/v2.0/token`,
      { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  } catch (e) { throw mailError("token-network"); }
  if (!r.ok) throw mailError("token-" + r.status, r.status);
  let j;
  try { j = await r.json(); } catch (e) { throw mailError("token-bad-json"); }
  if (!j || !j.access_token) throw mailError("token-missing");
  return j.access_token;
}

async function sendMail(token, from, message) {
  let r;
  try {
    r = await timedFetch(`${GRAPH}/users/${encodeURIComponent(from)}/sendMail`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(message),
    });
  } catch (e) { throw mailError("send-network"); }
  if (r.status !== 202) throw mailError("send-" + r.status, r.status);
}

// ---------------------------------------------------------------- email bodies
function clip(s, n) {
  s = String(s == null ? "" : s).trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function pt(sec) {
  try {
    return new Date(sec * 1000).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit" }) + " PT";
  } catch (e) { return new Date(sec * 1000).toISOString(); }
}

function confirmationHtml(f0, ref) {
  // The prior EmailJS confirmation design; every value HTML-escaped and clipped (it goes to the typed address).
  const f = { first_name: clip(f0.first_name, 40), last_name: clip(f0.last_name, 60), company: clip(f0.company, 100),
    phone: clip(f0.phone, 40), interest: clip(f0.interest, 100) };
  return `<table style="background:#f0f4f9;padding:40px 20px"><tbody><tr><td><table style="max-width:600px;width:100%"><tbody><tr><td style="background:#0b3d6b;border-radius:12px 12px 0 0;padding:36px 48px;text-align:center"><div style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.5px">PRO LINK SYSTEMS</div><div style="font-size:11px;color:rgba(255,255,255,0.6);margin-top:5px;letter-spacing:1.5px;text-transform:uppercase">Managed IT  ·  Cybersecurity  ·  Cloud</div></td></tr><tr><td style="background:#fff;padding:48px 48px 40px;border:1px solid #dde5f0;border-top:none"><div style="text-align:center;margin-bottom:28px">✓  Inquiry Confirmed</div><h1 style="font-size:24px;font-weight:800;color:#0d1117;margin:0 0 14px;letter-spacing:-0.5px">You're in good hands${f.first_name ? ", " + esc(f.first_name) : ""}.</h1><p style="font-size:15px;color:#4a5568;line-height:1.7;margin:0 0 28px">Thank you for reaching out to Pro Link Systems. We've received your inquiry and a member of our team will contact you within <strong style="color:#0b3d6b">one business day</strong> to schedule your complimentary IT discovery call.</p><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 24px;margin-bottom:32px;text-align:center"><div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Confirmation Reference</div><div style="font-size:20px;font-weight:700;color:#0b3d6b;font-family:'Courier New',monospace;letter-spacing:3px">${esc(ref)}</div></div><div style="background:#f8fafc;border-left:3px solid #0b3d6b;border-radius:0 8px 8px 0;padding:20px 24px;margin-bottom:32px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#0b3d6b;margin-bottom:14px">Your Inquiry Summary</div><table><tbody><tr><td style="font-size:13px;color:#94a3b8;padding:3px 16px 3px 0;width:90px">Name</td><td style="font-size:13px;color:#2d3748;font-weight:600">${esc(f.first_name)} ${esc(f.last_name)}</td></tr><tr><td style="font-size:13px;color:#94a3b8;padding:3px 16px 3px 0">Company</td><td style="font-size:13px;color:#2d3748;font-weight:600">${esc(f.company)}</td></tr><tr><td style="font-size:13px;color:#94a3b8;padding:3px 16px 3px 0">Phone</td><td style="font-size:13px;color:#2d3748;font-weight:600">${esc(f.phone)}</td></tr><tr><td style="font-size:13px;color:#94a3b8;padding:3px 16px 3px 0">Service</td><td style="font-size:13px;color:#2d3748;font-weight:600">${esc(f.interest || "General inquiry")}</td></tr></tbody></table></div><div style="margin-bottom:36px"><div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#0d1117;margin-bottom:16px">What Happens Next</div><table><tbody><tr><td style="padding-bottom:14px"><table><tbody><tr><td style="vertical-align:top;padding-right:12px"><div style="width:26px;height:26px;background:rgba(11,61,107,0.08);border-radius:50%;text-align:center;line-height:26px;font-size:11px;font-weight:800;color:#0b3d6b">1</div></td><td style="font-size:13px;color:#4a5568;line-height:1.6;vertical-align:middle"><strong style="color:#1a202c">We review your inquiry.</strong> Your request is already with our team.</td></tr></tbody></table></td></tr><tr><td style="padding-bottom:14px"><table><tbody><tr><td style="vertical-align:top;padding-right:12px"><div style="width:26px;height:26px;background:rgba(11,61,107,0.08);border-radius:50%;text-align:center;line-height:26px;font-size:11px;font-weight:800;color:#0b3d6b">2</div></td><td style="font-size:13px;color:#4a5568;line-height:1.6;vertical-align:middle"><strong style="color:#1a202c">A specialist reaches out.</strong> Within 1 business day to schedule your free discovery call.</td></tr></tbody></table></td></tr><tr><td><table><tbody><tr><td style="vertical-align:top;padding-right:12px"><div style="width:26px;height:26px;background:rgba(11,61,107,0.08);border-radius:50%;text-align:center;line-height:26px;font-size:11px;font-weight:800;color:#0b3d6b">3</div></td><td style="font-size:13px;color:#4a5568;line-height:1.6;vertical-align:middle"><strong style="color:#1a202c">We assess your needs.</strong> No obligation — just an honest conversation about your IT environment.</td></tr></tbody></table></td></tr></tbody></table></div><div style="text-align:center;margin-bottom:36px"><a href="tel:18008906133" style="display:inline-block;background:#0b3d6b;color:#fff;text-decoration:none;padding:14px 36px;border-radius:8px;font-size:14px;font-weight:700">Need Help Now?  1-800-890-6133</a></div><div style="height:1px;background:#e5eaf2;margin-bottom:24px"></div><p style="font-size:12px;color:#94a3b8;line-height:1.6;margin:0;text-align:center">If you did not submit this form, please disregard this email.<br /><a href="mailto:info@prolinksystems.com" style="color:#0b3d6b;text-decoration:none;font-weight:600">info@prolinksystems.com</a>  ·  <a href="tel:18008906133" style="color:#0b3d6b;text-decoration:none;font-weight:600">1-800-890-6133</a></p></td></tr><tr><td style="background:#0b3d6b;border-radius:0 0 12px 12px;padding:24px 48px;text-align:center"><p style="font-size:11px;color:rgba(255,255,255,0.5);margin:0;line-height:1.7">© 2026 Pro Link Systems, Inc.  ·  21241 Ventura Blvd, Woodland Hills, CA 91364<br />Southern California's trusted managed IT partner since 1999.</p></td></tr></tbody></table></td></tr></tbody></table>`;
}

function otherFields(f) {
  return Object.keys(f)
    .filter((k) => !SHOWN.has(k) && !k.startsWith("__") && f[k] != null && typeof f[k] !== "object" && String(f[k]).trim() !== "")
    .slice(0, 20)
    .map((k) => [k.slice(0, 60), String(f[k]).slice(0, 500)]);
}

const SUBJECT_PREFIX = { lead: "", suspected: "[SUSPECTED SPAM] ", test: "[TEST] ", staging: "[STAGING] " };

function banner(color, html) {
  const c = { red: ["#fdecea", "#e5a0a0", "#7a1414"], amber: ["#fff7e6", "#f5c26b", "#7a4b00"],
    blue: ["#eaf2fd", "#9cc0ee", "#123f7a"], grey: ["#f1f3f5", "#c9ced4", "#333"] }[color];
  return `<div style="background:${c[0]};border:1px solid ${c[1]};border-radius:6px;padding:10px 12px;margin:0 0 10px;color:${c[2]}">${html}</div>`;
}

// r = the stored row (ref, kind, spam, reasons, attempts, created); p = the stored payload.
function notifyHtml(r, p, now) {
  const f = p.f, a = p.attr || {};
  const row = (k, v) => `<tr><td style="padding:4px 16px 4px 0;color:#666">${esc(k)}</td><td style="font-weight:600">${esc(v)}</td></tr>`;
  const utm = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"].filter((k) => a[k]).map((k) => k.slice(4) + "=" + a[k]).join(" · ");
  const reasons = String(r.reasons || "").split(",").filter(Boolean);
  const b = [];
  if (r.kind === "staging") b.push(banner("grey", `<strong>STAGING</strong> — sent from ${esc(p.host || "a preview")}, not the live site. Not a real lead unless you sent it yourself. No ad conversion was counted.`));
  if (r.kind === "test") b.push(banner("grey", `<strong>Internal test</strong> (${esc(p.test)}). Not counted as an ad conversion.`));
  if (r.kind === "suspected" || (r.kind === "staging" && Number(r.spam) >= 3)) {
    b.push(banner("red", `<strong>Possible spam</strong> (score ${esc(r.spam)}): ${esc(reasons.map((x) => REASON_TEXT[x] || x).join("; "))}. ` +
      `It was delivered anyway so nothing is lost. <strong>If it is genuine, reply personally</strong>: no confirmation email went to the sender and no ad conversion was counted.`));
  }
  if (now - r.created > 15 * 60) {
    b.push(banner("blue", `<strong>Delayed delivery</strong>: received ${esc(pt(r.created))}, delivered after ${esc(r.attempts)} attempts because sending email was failing. Please reply soon.`));
  }
  if (!p.reach || !p.reach.emailOk) b.push(banner("amber", `<strong>No usable email address</strong> was given${f.email ? ` (they typed "${esc(clip(f.email, 80))}")` : ""} — call them: <strong>${esc(f.phone)}</strong>.`));
  else if (r.kind === "lead" && String(p.confirm || "").startsWith("skipped:") && p.confirm !== "skipped:disabled") {
    const why = String(p.confirm).slice(8);
    b.push(banner("amber", `<strong>No confirmation email was sent to this visitor</strong> (${esc(CONFIRM_TEXT[why] || why)}), so reply personally.`));
  }
  if (p.repeatOf) b.push(banner("grey", `The same message was sent earlier as Ref ${esc(p.repeatOf)}.`));
  const sh = p.shadow && typeof p.shadow === "object" ? p.shadow : null;
  const shadowLine = sh ? `<p style="margin-top:10px;color:#888;font-size:12px">Pattern check (observation only, it changes nothing): ` +
    `${esc(SHADOW_TEXT[sh.verdict] || sh.verdict)}${Array.isArray(sh.reasons) && sh.reasons.length ? " · " + esc(sh.reasons.join(", ")) : ""}</p>` : "";
  if (p.cut) b.push(banner("grey", "Part of the message was longer than the form allows and was shortened (marked …[shortened])."));
  const others = otherFields(f);
  const name = (f.first_name + " " + f.last_name).trim();
  const heading = r.kind === "suspected" ? "Possible spam — website inquiry" : "New website inquiry";
  return `<div style="font-family:system-ui,Arial,sans-serif;font-size:14px;color:#111">
<h2 style="margin:0 0 4px">${heading} — ${esc(name || "(no name given)")}</h2>
<p style="color:#666;margin:0 0 14px">Ref ${esc(r.ref)}${p.page ? " · from " + esc(p.page) : ""}${a.channel ? " · " + esc(a.channel) : ""} · received ${esc(pt(r.created))}</p>
${b.join("\n")}<table>${row("Name", name || "(not given)")}${row("Company", f.company)}${row("Email", f.email || "(not given)")}${row("Phone", f.phone || "(not given)")}${row("Service", f.interest || "(not specified)")}</table>
${others.length ? `<p style="margin:16px 0 4px;color:#666">Other fields</p>
<table>${others.map(([k, v]) => row(k, v)).join("")}</table>
` : ""}<p style="margin:16px 0 4px;color:#666">Message</p>
<div style="white-space:pre-wrap;background:#f6f8fb;border:1px solid #e2e8f0;border-radius:6px;padding:12px 14px">${esc(f.message)}</div>
<p style="margin:16px 0 4px;color:#666">How they found us</p>
<table>${row("Channel", a.channel || "unknown")}${a.landing_page ? row("Landed on", a.landing_page) : ""}${a.first_referrer ? row("Came from", a.first_referrer) : ""}${row("Form page", a.page_url || p.page || "")}${utm ? row("Campaign", utm) : ""}${a.gclid ? row("Google click id (gclid)", a.gclid) : ""}${a.gbraid ? row("Google click id (gbraid)", a.gbraid) : ""}${a.wbraid ? row("Google click id (wbraid)", a.wbraid) : ""}${a.msclkid ? row("Microsoft click id (msclkid)", a.msclkid) : ""}${a.ads_off ? row("Ad click id", "not kept: the visitor turned off advertising measurement (privacy choice or Global Privacy Control)") : ""}${a.location ? row("Location (approx.)", a.location) : ""}${row("Device", a.device || "")}</table>
${(a.gclid || a.gbraid || a.wbraid) && r.kind === "lead" ? `<p style="margin-top:10px;color:#666;font-size:12px">Ads lead-quality loop: when this lead qualifies (or becomes a client), record it with this click id in the war room <em>ads/lead_ledger.csv</em> (or tell Claude) so Google Ads learns which clicks produce real business.</p>` : ""}
${shadowLine}<p style="margin-top:16px;color:#666;font-size:12px">${p.reach && p.reach.emailOk ? `Reply directly to reach the sender (${esc(f.email)}).` : "There is no address to reply to: use the phone number."}</p></div>`;
}

function notificationMessage(env, r, p, now, opts) {
  const from = env.SEND_FROM;
  const msg = {
    subject: `${SUBJECT_PREFIX[r.kind] || ""}New Contact Form Submission — Pro Link Systems Website [${r.ref}]`,
    body: { contentType: "HTML", content: notifyHtml(r, p, now) },
    toRecipients: [{ emailAddress: { address: env.LEAD_NOTIFY || from } }],
    from: { emailAddress: { address: from, name: "Pro Link Systems Website" } },
  };
  if (p.reach && p.reach.emailOk && !(opts && opts.noReplyTo)) msg.replyTo = [{ emailAddress: { address: p.f.email } }];
  return { message: msg, saveToSentItems: false };
}

async function sendNotification(env, token, r, p, now) {
  try {
    await sendMail(token, env.SEND_FROM, notificationMessage(env, r, p, now));
  } catch (e) {
    // Microsoft can refuse a message over the visitor's address as reply-to: send it without one (the address
    // is still in the body) rather than lose it.
    if (e.status === 400 && p.reach && p.reach.emailOk) await sendMail(token, env.SEND_FROM, notificationMessage(env, r, p, now, { noReplyTo: true }));
    else throw e;
  }
}

async function sendAlert(env, token, subject, html) {
  const from = env.SEND_FROM;
  await sendMail(token, from, { message: {
    subject, body: { contentType: "HTML", content: `<div style="font-family:system-ui,Arial,sans-serif;font-size:14px;color:#111">${html}</div>` },
    toRecipients: [{ emailAddress: { address: env.LEAD_NOTIFY || from } }],
    from: { emailAddress: { address: from, name: "Pro Link Systems Website" } },
  }, saveToSentItems: false });
}

// ---------------------------------------------------------------- delivery (inline, retries, digests)
function backoff(attempts) { return RETRY[Math.min(Math.max(attempts, 1) - 1, RETRY.length - 1)]; }

// One delivery attempt for a claimed row (status "sending", lease held): the notification, then the visitor
// confirmation. Never throws. Returns { ok, error }.
async function deliverRow(env, d, r) {
  const now = nowSec();
  let p;
  try { p = JSON.parse(r.payload || "null"); } catch (e) { p = null; }
  if (!p || !p.f) {
    if (d) { try { await inTime(d.prepare("UPDATE inquiry SET status = 'failed', lease = 0, last_error = 'no-payload' WHERE ref = ?1").bind(r.ref).run(), env); } catch (e) {} }
    return { ok: false, error: "no-payload" };
  }
  let token, error = "";
  try {
    token = await graphToken(env);
    await sendNotification(env, token, r, p, now);
  } catch (e) { error = (e && e.code) || "error"; }

  if (error) {
    const gaveUp = now - r.created > GIVE_UP;
    log({ outcome: gaveUp ? "failed" : "retry", reason: error, attempts: r.attempts, ref: r.ref, page: p.page });
    if (d) {
      try {
        await inTime(d.batch([
          d.prepare("UPDATE inquiry SET status = ?2, lease = 0, last_error = ?3, next_try = ?4 WHERE ref = ?1")
            .bind(r.ref, gaveUp ? "failed" : "pending", error, now + backoff(r.attempts)),
          metricStmt(d, r.hostc || "prod", "s:delivery_failed:" + error),
        ]), env);
      } catch (e) {}
    }
    return { ok: false, error };
  }

  log({ outcome: "delivered", kind: r.kind, attempts: r.attempts, ref: r.ref, page: p.page, late: now - r.created > 900 || undefined });
  if (d) {
    try {
      await inTime(d.batch([
        d.prepare("UPDATE inquiry SET status = 'sent', sent_at = ?2, lease = 0, last_error = NULL WHERE ref = ?1").bind(r.ref, now),
        metricStmt(d, r.hostc || "prod", "gov:mailed"),
        metricStmt(d, r.hostc || "prod", "s:delivered:" + r.kind),
      ]), env);
    } catch (e) {}
  }

  // Visitor confirmation: best-effort; the lead is already with the team.
  if (p.confirm === "pending") {
    let outcome = "sent";
    if (!confirmOn(env)) outcome = "skipped:disabled";     // e.g. stored while on, delivered after it was turned off
    else if (now - r.created > CONFIRM_LATE) outcome = "skipped:late";
    else if (d) {
      try {
        const res = await inTime(metricStmt(d, r.hostc || "prod", "confirm-addr:" + (await sha("to:" + p.f.email.toLowerCase()))).first(), env);
        if (Number(res && res.n) > GOV.confirmPerAddress) outcome = "skipped:address-cap";
      } catch (e) { outcome = "skipped:store-unavailable"; }
    }
    if (outcome === "sent") {
      try {
        await sendMail(token, env.SEND_FROM, { message: {
          subject: `Your inquiry has been received — Pro Link Systems [Ref: ${r.ref}]`,
          body: { contentType: "HTML", content: confirmationHtml(p.f, r.ref) },
          toRecipients: [{ emailAddress: { address: p.f.email } }],
          from: { emailAddress: { address: env.SEND_FROM, name: "Pro Link Systems" } },
        }, saveToSentItems: true });
      } catch (e) { outcome = "failed"; }
    }
    if (d) {
      try {
        await inTime(d.batch([
          d.prepare("UPDATE inquiry SET confirm = ?2 WHERE ref = ?1").bind(r.ref, outcome),
          metricStmt(d, r.hostc || "prod", "s:confirmation:" + outcome),
        ]), env);
      } catch (e) {}
    }
  }
  return { ok: true };
}

const lastSweep = new Map();       // per isolate: host class -> last sweep (seconds)

// Retries due deliveries, sends the digest of held submissions, and tidies up. Throttled per isolate; never throws.
async function sweep(env, d, hostc, force) {
  if (!d) return;
  const now = nowSec();
  if (!force && (lastSweep.get(hostc) || 0) > now - 20) return;
  lastSweep.set(hostc, now);
  try {
    await inTime(ready(d), env);
    const waiting = await inTime(d.prepare("SELECT status FROM inquiry WHERE hostc = ?1 AND status IN ('pending', 'sending', 'held') LIMIT 1")
      .bind(hostc).first(), env);
    if (waiting) {
      // 1) Deliveries that are due (oldest first); a "sending" row whose lease expired is taken over.
      const due = await inTime(d.prepare(
        "UPDATE inquiry SET status = 'sending', lease = ?1, attempts = attempts + 1 WHERE ref IN (" +
        "SELECT ref FROM inquiry WHERE hostc = ?2 AND ((status = 'pending' AND next_try <= ?3) OR (status = 'sending' AND lease < ?3)) " +
        "ORDER BY created LIMIT 5) RETURNING ref, kind, created, attempts, spam, reasons, hostc, payload").bind(now + LEASE, hostc, now).all(), env);
      for (const r of (due && due.results) || []) await deliverRow(env, d, r);
      // 2) Held submissions -> one digest email at most every GOV.digestEvery seconds.
      await digest(env, d, hostc, now);
    }
    // 3) Now and then: remove delivered submissions' contents after PURGE_AFTER, and old rows and counters.
    if (force || Math.random() < 0.05) {
      await inTime(d.batch([
        d.prepare("UPDATE inquiry SET payload = NULL, iph = NULL WHERE status = 'sent' AND sent_at < ?1 AND payload IS NOT NULL").bind(now - PURGE_AFTER),
        d.prepare("DELETE FROM inquiry WHERE created < ?1").bind(now - KEEP_ROWS),
        d.prepare("DELETE FROM contact_metric WHERE day < ?1 OR (k LIKE '%:confirm-addr:%' AND day < ?2)")
          .bind(Math.floor((now - KEEP_ROWS) / 86400), Math.floor(now / 86400) - 1),
        d.prepare("DELETE FROM contact_state WHERE exp < ?1").bind(now - 86400),
      ]), env);
    }
  } catch (e) {
    log({ outcome: "error", reason: "sweep", detail: String((e && e.message) || e).slice(0, 80) });
  }
}

async function claimState(env, d, key, ttl) {
  const now = nowSec();
  const row = await inTime(d.prepare("INSERT INTO contact_state (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE " +
    "SET v = excluded.v, exp = excluded.exp WHERE contact_state.exp <= ?4 RETURNING k").bind(key, String(now), now + ttl, now).first(), env);
  return !!row;
}

async function digest(env, d, hostc, now) {
  const held = await inTime(d.prepare("SELECT COUNT(*) AS n FROM inquiry WHERE hostc = ?1 AND status = 'held'").bind(hostc).first(), env);
  if (!Number(held && held.n)) return;
  if (!(await claimState(env, d, "digest:" + hostc, GOV.digestEvery))) return;
  const res = await inTime(d.prepare("SELECT ref, kind, created, spam, reasons, payload FROM inquiry WHERE hostc = ?1 AND status = 'held' " +
    "ORDER BY created LIMIT ?2").bind(hostc, GOV.digestMax).all(), env);
  const rows = (res && res.results) || [];
  const total = Number(held.n);
  const items = rows.map((r) => {
    let p = null;
    try { p = JSON.parse(r.payload || "null"); } catch (e) {}
    const f = (p && p.f) || {};
    const flags = [r.kind !== "lead" ? r.kind : "", Number(r.spam) >= 3 ? "possible spam: " + String(r.reasons || "").replace(/,/g, ", ") : "",
      p && p.shadow && p.shadow.verdict === "likely-automated" ? "pattern check (observation only): looks automated" : ""].filter(Boolean).join(" · ");
    return `<tr><td style="padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top;white-space:nowrap">${esc(r.ref)}<br><span style="color:#666">${esc(pt(r.created))}</span></td>` +
      `<td style="padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top"><strong>${esc((f.first_name + " " + f.last_name).trim() || "(no name)")}</strong>` +
      `${f.company ? " · " + esc(f.company) : ""}<br>${esc(f.email || "")}${f.phone ? " · " + esc(f.phone) : ""}<br><span style="color:#666">${esc(p && p.page)}${flags ? " · " + esc(flags) : ""}</span>` +
      `<div style="white-space:pre-wrap;color:#333;margin-top:4px">${esc(clip(f.message, 400))}</div></td></tr>`;
  });
  const html = `<h2 style="margin:0 0 6px">${total} website ${total === 1 ? "inquiry was" : "inquiries were"} held during unusually heavy traffic</h2>` +
    `<p>The contact form received more submissions than usual (more than ${GOV.ipHour} in an hour from one network, or more than ${GOV.mailDay} emails today), ` +
    `so instead of one email each they are listed here${total > rows.length ? ` (the first ${rows.length}; the next digest lists the rest)` : ""}. Nothing was discarded. ` +
    `<strong>Scan for real prospects and reply to them personally</strong>: none of them got a confirmation email.</p>` +
    `<table style="border-collapse:collapse;font-size:13px">${items.join("")}</table>`;
  try {
    const token = await graphToken(env);
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[HELD] ${total} website ${total === 1 ? "inquiry" : "inquiries"} held during heavy traffic — Pro Link Systems Website`, html);
  } catch (e) {
    log({ outcome: "error", reason: "digest-send", code: (e && e.code) || "error", held: total });
    try { await inTime(d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind("digest:" + hostc, now).run(), env); } catch (x) {}
    return;
  }
  const refs = rows.map((r) => r.ref);
  const stmts = refs.map((ref) => d.prepare("UPDATE inquiry SET status = 'sent', sent_at = ?2, confirm = 'skipped:held' WHERE ref = ?1 AND status = 'held'").bind(ref, now));
  stmts.push(metricStmt(d, hostc, "s:digest_items", refs.length), metricStmt(d, hostc, "gov:mailed"));
  try { await inTime(d.batch(stmts), env); } catch (e) {}
  log({ outcome: "digest", items: refs.length, held: total });
}

// ---------------------------------------------------------------- replies (JSON for the page, HTML without JavaScript)
function receivedBody(ref, kind, confirm, v5client) {
  const countable = kind === "lead";
  return { success: countable && !!v5client, received: true, countable, refNumber: ref,
    confirmation: confirm === "pending" || confirm === "sent", message: MSG.received.replace("{ref}", ref) };
}

function safeBack(s) {
  s = String(s || "");
  try { if (/^https?:\/\//i.test(s)) s = new URL(s).pathname; } catch (e) { s = ""; }
  return /^\/[A-Za-z0-9/_.-]{0,200}$/.test(s) && !s.startsWith("//") ? s : "/";
}

function htmlPage(status, title, inner) {
  const doc = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} — Pro Link Systems</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;background:#f0f4f9;color:#0d1117}
main{max-width:620px;margin:40px auto;background:#fff;border:1px solid #dde5f0;border-radius:12px;padding:32px 28px}
h1{font-size:1.5rem;margin:0 0 12px;color:#0b3d6b}p{line-height:1.6}.ref{font-family:'Courier New',monospace;font-size:1.1rem}
.err{background:#fdecea;border:1px solid #e5a0a0;border-left-width:4px;color:#7a1414;padding:10px 12px;border-radius:6px}
label{display:block;font-weight:600;margin:14px 0 4px}input,textarea{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid #c9d3df;border-radius:6px}
textarea{min-height:120px}button{margin-top:18px;background:#0b3d6b;color:#fff;border:0;border-radius:8px;padding:12px 24px;font:inherit;font-weight:700;cursor:pointer}
a{color:#0b3d6b}</style></head><body><main>${inner}</main></body></html>`;
  return new Response(doc, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

function thanksPage(url) {
  const ref = /^PLS-[A-Z0-9]{6}$/.test(url.searchParams.get("received") || "") ? url.searchParams.get("received") : "";
  const back = safeBack(url.searchParams.get("back"));
  return htmlPage(200, "Message received", `<h1>Thank you — your message has been received.</h1>` +
    (ref ? `<p>Reference: <strong class="ref">${esc(ref)}</strong></p>` : "") +
    `<p>A member of our team will reply within one business day. If it's urgent, call <a href="tel:18008906133">1-800-890-6133</a>.</p>` +
    `<p><a href="${esc(back)}">&larr; Back to Pro Link Systems</a></p>`);
}

// Without JavaScript: the problem in words, plus a pre-filled form that sends straight back here.
function fixPage(status, f, message, back) {
  const visible = ["first_name", "last_name", "name", "email", "phone", "company", "firm_name", "message"];
  const hidden = Object.keys(f).filter((k) => !visible.includes(k) && !k.startsWith("__") && k !== "botcheck" &&
    !/turnstile|captcha/.test(k) && typeof f[k] !== "object")
    .map((k) => `<input type="hidden" name="${esc(k)}" value="${esc(f[k])}">`).join("");
  const name = String((f.first_name || "") + " " + (f.last_name || "")).trim();
  // Whenever we have what they typed (a detail to fix, or an outage), give it back in a form they can send again.
  const keep = !!f && Object.keys(f).some((k) => !k.startsWith("__") && String(f[k] == null ? "" : f[k]).trim() !== "");
  const form = keep ? `<form method="post" action="/api/contact">${hidden}
<label for="n">Your name</label><input id="n" name="name" value="${esc(name)}" autocomplete="name">
<label for="e">Email</label><input id="e" name="email" type="email" value="${esc(f.email)}" autocomplete="email">
<label for="p">Phone</label><input id="p" name="phone" type="tel" value="${esc(f.phone)}" autocomplete="tel">
<label for="c">Company</label><input id="c" name="company" value="${esc(f.company)}" autocomplete="organization">
<label for="m">Message</label><textarea id="m" name="message">${esc(f.__message || "")}</textarea>
<button type="submit">Send my message</button></form>` : "";
  return htmlPage(status, "Please check your details", `<h1>${status === 400 ? "Please check one detail" : "Your message was not sent"}</h1>` +
    `<p class="err" role="alert">${esc(message)}</p>${form}<p><a href="${esc(back)}">&larr; Back to Pro Link Systems</a> · Call <a href="tel:18008906133">1-800-890-6133</a></p>`);
}

// ---------------------------------------------------------------- POST /api/contact
export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  if (url.searchParams.has("beacon")) return beacon(context);

  const hostc = hostClass(url.hostname);
  const d = d1(env);
  const body = await readBody(request);
  const html = !!body.formPost && !wantsJson(request);
  const back = safeBack(request.headers.get("Referer") || "/");

  if (body.error) {
    const tooLarge = body.error === "too-large";
    log({ outcome: "rejected", reason: body.error });
    metricLater(context, d, hostc, "s:rejected:" + body.error);
    const message = tooLarge ? MSG.tooLarge : MSG.invalid;
    return html ? fixPage(tooLarge ? 413 : 400, {}, message, back) : json(tooLarge ? 413 : 400, { success: false, received: false, message });
  }

  const raw = sanitize(body.pairs);
  const f = normalize(Object.assign({}, raw));
  f.__message = raw.message || "";                     // the visitor's own text, for the no-JavaScript fix page
  f.email = cleanEmail(f.email);
  const page = slug(f.source_page || f.page_url || "unknown");
  const reach = reachability(f);

  // The one requirement: a way to reply.
  if (!reach.ok) {
    const message = f.email ? MSG.email : MSG.contact;
    log({ outcome: "rejected", reason: f.email ? "email-format" : "no-contact", page });
    metricLater(context, d, hostc, `s:validation:${page}:${f.email ? "email-format" : "no-contact"}`);
    return html ? fixPage(400, f, message, safeBack(f.page_url || back))
      : json(400, { success: false, received: false, message, errors: { email: message } });
  }

  const mailOk = mailConfigured(env);
  if (!d && !mailOk) {
    // Neither storage nor mail settings (a misconfigured deployment, or a preview without settings). The visitor
    // gets the same plain "call or email us" message as any outage, with their details kept; the cause is in
    // `reason` and in GET ?health=1, never shown to visitors.
    log({ outcome: "refused", reason: "not-configured", page });
    return html ? fixPage(503, f, MSG.unavailable, back)
      : json(503, { success: false, received: false, message: MSG.unavailable, reason: "not-configured" });
  }

  const now = nowSec();
  const ipId = clientId(request);
  const s = {
    f, reach, page, hostc, now, host: url.hostname,
    attr: attribution(f, request),
    iph: ipId ? await sha("ip:" + ipId) : "",
    idem: /^[A-Za-z0-9_-]{8,64}$/.test(String(f.submission_id || "")) ? "u:" + (await sha("sid:" + f.submission_id)) : null,
    chash: await sha("c:" + contentKey(f)),
    test: internalTest(f, ipId, env),
    // Sent by the current form script (it adds form_version and a submission_id); a pattern-check signal only.
    script: !!(String(f.form_version || "").trim() || /^[A-Za-z0-9_-]{8,64}$/.test(String(f.submission_id || ""))),
    v5client: /^\d{8}/.test(String(f.form_version || "")) && String(f.form_version).slice(0, 8) >= "20261215",
  };

  let out = null;
  if (d) {
    try {
      out = await acceptDurable(context, d, s);       // every D1 call inside has its own time limit
    } catch (e) {
      log({ outcome: "store-unavailable", detail: String((e && e.message) || e).slice(0, 80), page });
      out = null;                                       // not stored: deliver directly instead
    }
  }
  if (!out) {
    out = await acceptDirect(context, s);
  } else if (out.row) {
    // Stored. First delivery attempt now: the visitor waits at most INLINE_BUDGET_MS; the attempt finishes in the
    // background if it takes longer, and a failure is retried by later sweeps. (Outside the D1 time limit on
    // purpose: a slow Graph call must never look like a D1 failure, which would send the notification twice.)
    const job = deliverRow(env, d, out.row);
    later(context, job);
    await withBudget(job, INLINE_BUDGET_MS);
    later(context, sweep(env, d, hostc));
  } else if (!out.refused) {
    later(context, sweep(env, d, hostc));
  }

  if (out.refused) {
    return html ? fixPage(out.status, f, out.message, back) : json(out.status, { success: false, received: false, message: out.message },
      out.status === 503 ? { "Retry-After": "300" } : null);
  }
  if (html) {
    return new Response(null, { status: 303, headers: { Location: `/api/contact?received=${out.ref}&back=${encodeURIComponent(safeBack(f.page_url || back))}`,
      "Cache-Control": "no-store" } });
  }
  return json(200, receivedBody(out.ref, out.kind, out.confirm, s.v5client));
}

// Stores the submission. Returns { ref, kind, confirm, row } (row = what to deliver now; none for a duplicate or a
// held submission) or { refused, status, message }. Throws when D1 fails before the submission is stored (the caller
// then delivers directly).
async function acceptDurable(ctx, d, s) {
  const { env } = ctx;
  await inTime(ready(d), env);
  const day = Math.floor(s.now / 86400);
  const look = shadowLookup(env, d, s);       // observation only; runs alongside, never rejects
  const res = await inTime(d.batch([
    d.prepare("SELECT ref, kind, confirm FROM inquiry WHERE idem = ?1").bind(s.idem || "-"),
    d.prepare("SELECT ref, kind, confirm, created FROM inquiry WHERE chash = ?1 AND hostc = ?2 AND created > ?3 ORDER BY created DESC LIMIT 1")
      .bind(s.chash, s.hostc, s.now - 86400),
    d.prepare("SELECT COUNT(*) AS n FROM inquiry WHERE iph = ?1 AND created > ?2").bind(s.iph || "-", s.now - 3600),
    d.prepare("SELECT k, n FROM contact_metric WHERE day = ?1 AND k IN (?2, ?3)").bind(day, s.hostc + ":gov:stored", s.hostc + ":gov:mailed"),
  ]), env);
  const byIdem = rowsOf(res, 0)[0];
  const byContent = rowsOf(res, 1)[0];
  const prior = byIdem || (byContent && Number(byContent.created) > s.now - DEDUPE_WINDOW ? byContent : null);
  if (prior) {
    log({ outcome: "duplicate", ref: prior.ref, page: s.page, by: byIdem ? "submission-id" : "content" });
    metricLater(ctx, d, s.hostc, "s:duplicate:" + s.page);
    return { ref: prior.ref, kind: prior.kind, confirm: prior.confirm };
  }
  const counts = {};
  for (const r of rowsOf(res, 3)) counts[String(r.k).split(":").pop()] = Number(r.n) || 0;
  const ipCount = s.iph ? Number((rowsOf(res, 2)[0] || {}).n) || 0 : 0;

  // The only refusal of a well-formed submission: a flood beyond the daily storage cap.
  if ((counts.stored || 0) >= envNum(env, "CONTACT_STORE_DAY_MAX", GOV.storeDay)) {
    log({ outcome: "refused", reason: "daily-store-cap", page: s.page });
    metricLater(ctx, d, s.hostc, "s:refused:daily-store-cap");
    later(ctx, capAlert(env, d, s.hostc, day));
    return { refused: true, status: 503, message: MSG.capped };
  }

  const spam = spamCheck(s.f, ipCount);
  const kind = s.hostc !== "prod" ? "staging" : s.test ? "test" : spam.suspected ? "suspected" : "lead";
  const hold = ipCount >= envNum(env, "CONTACT_IP_HOUR_MAX", GOV.ipHour) ? "ip-flood"
    : (counts.mailed || 0) >= envNum(env, "CONTACT_MAIL_DAY_MAX", GOV.mailDay) ? "daily-email-cap" : "";
  const confirm = hold ? "skipped:held" : confirmPlan(s.f, kind, s.reach, env);
  const repeatOf = byContent ? byContent.ref : "";
  const ref = makeRef();
  const shadow = await shadowFor(env, s, ipCount, look);       // never throws; null when switched off
  const payload = { f: s.f, attr: s.attr, page: s.page, reach: s.reach, test: s.test, repeatOf, confirm, host: s.host, cut: !!s.f.__cut,
    ...(shadow ? { shadow } : {}) };
  delete payload.f.__message;
  const status = hold ? "held" : "sending";
  try {
    await inTime(d.batch([
      d.prepare("INSERT INTO inquiry (ref, idem, chash, created, hostc, status, kind, spam, reasons, attempts, next_try, lease, confirm, iph, page, channel, payload) " +
        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?4, ?11, ?12, ?13, ?14, ?15, ?16)")
        .bind(ref, s.idem, s.chash, s.now, s.hostc, status, kind, spam.score, spam.reasons.join(","), hold ? 0 : 1,
          hold ? 0 : s.now + LEASE, confirm, s.iph || null, s.page, s.attr.channel || "", JSON.stringify(payload)),
      metricStmt(d, s.hostc, "gov:stored"),
      metricStmt(d, s.hostc, `s:accepted:${s.page}:${kind}`),
      ...(hold ? [metricStmt(d, s.hostc, "s:held:" + hold)] : []),
    ]), env);
  } catch (e) {
    if (s.idem && /UNIQUE/i.test(String(e && e.message))) {        // the same submission, a moment earlier
      const again = await inTime(d.prepare("SELECT ref, kind, confirm FROM inquiry WHERE idem = ?1").bind(s.idem).first(), env);
      if (again) return { ref: again.ref, kind: again.kind, confirm: again.confirm };
    }
    throw e;
  }
  log({ outcome: "accepted", kind, hold: hold || undefined, spam: spam.score || undefined, store: "d1", page: s.page, ref, channel: s.attr.channel });
  if (shadow) metricLater(ctx, d, s.hostc, `s:shadow:${shadow.verdict}:${kind}`);   // separate, after storage
  const row = hold ? null
    : { ref, kind, created: s.now, attempts: 1, spam: spam.score, reasons: spam.reasons.join(","), hostc: s.hostc, payload: JSON.stringify(payload) };
  return { ref, kind, confirm, row };
}

// Waits for `p` at most `ms` (the timer is cleared as soon as `p` settles).
function withBudget(p, ms) {
  let t;
  return Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => { t = setTimeout(r, ms); })])
    .finally(() => clearTimeout(t));
}

// No usable D1: send the notification now. Told "received" only if Microsoft accepted it.
const directCount = new Map();     // per isolate: hour -> notifications sent without D1 (flood guard during an outage)
async function acceptDirect(ctx, s) {
  const { env } = ctx;
  const hour = Math.floor(s.now / 3600);
  const n = (directCount.get(hour) || 0) + 1;
  directCount.clear();
  directCount.set(hour, n);
  if (!mailConfigured(env)) return { refused: true, status: 503, message: MSG.unavailable };
  if (n > 50) {
    log({ outcome: "refused", reason: "direct-flood", page: s.page });
    return { refused: true, status: 503, message: MSG.unavailable };
  }
  const spam = spamCheck(s.f, 0);
  const kind = s.hostc !== "prod" ? "staging" : s.test ? "test" : spam.suspected ? "suspected" : "lead";
  const plan = confirmPlan(s.f, kind, s.reach, env);
  const confirm = plan === "pending" ? "skipped:store-unavailable" : plan;   // the per-address cap needs D1
  const ref = makeRef();
  const shadow = await shadowFor(env, s, 0, null);             // no D1: content, identity and origin only
  const payload = { f: s.f, attr: s.attr, page: s.page, reach: s.reach, test: s.test, repeatOf: "", confirm, host: s.host, cut: !!s.f.__cut,
    ...(shadow ? { shadow } : {}) };
  delete payload.f.__message;
  const row = { ref, kind, created: s.now, attempts: 1, spam: spam.score, reasons: spam.reasons.join(","), hostc: s.hostc };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const token = await graphToken(env);
      await sendNotification(env, token, row, payload, s.now);
      log({ outcome: "accepted", kind, store: "none", page: s.page, ref, channel: s.attr.channel });
      return { ref, kind, confirm };
    } catch (e) {
      log({ outcome: attempt === 2 ? "error" : "retry", reason: (e && e.code) || "error", store: "none", page: s.page });
      if (attempt === 1) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  return { refused: true, status: 503, message: MSG.unavailable };
}

async function capAlert(env, d, hostc, day) {
  try {
    if (!(await claimState(env, d, `alert:store-cap:${hostc}:${day}`, 86400))) return;
    const token = await graphToken(env);
    await sendAlert(env, token, `[ALERT] Contact form safety limit reached — submissions are being refused (${hostc})`,
      `<p>The website contact form has stored more than ${envNum(env, "CONTACT_STORE_DAY_MAX", GOV.storeDay)} submissions today (UTC), ` +
      `which only an automated flood produces. Until midnight UTC new submissions are refused with a message asking people to call ` +
      `1-800-890-6133 or email info@. Held submissions keep arriving in the hourly digest. Check Cloudflare (Security → Events) for the source.</p>`);
  } catch (e) {}
}

// ---------------------------------------------------------------- monitoring
const BEACON_EVENTS = new Set(["form_start", "validation_error", "network_error", "server_error", "fallback_native", "offline_wait", "retry_success"]);
const beaconSeen = new Map();      // per isolate: ip hash -> { n, exp }

// POST /api/contact?beacon=1 — what the page saw (no personal data: event, page slug, reason). Always 204.
async function beacon(ctx) {
  const { request, env } = ctx;
  const done = new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  try {
    if (Number(request.headers.get("Content-Length") || 0) > 2048) return done;
    const o = JSON.parse(((await request.text()) || "{}").slice(0, 2048));
    const e = String((o && o.e) || "");
    if (!BEACON_EVENTS.has(e)) return done;
    const now = nowSec();
    const ip = clientId(request);
    if (ip) {
      const k = await sha("b:" + ip);
      const m = beaconSeen.get(k);
      const cur = m && m.exp > now ? m : { n: 0, exp: now + 600 };
      cur.n++;
      beaconSeen.set(k, cur);
      if (beaconSeen.size > 5000) beaconSeen.clear();
      if (cur.n > 40) return done;
    }
    const d = d1(env);
    if (!d) return done;
    const hostc = hostClass(new URL(request.url).hostname);
    const r = String((o && o.r) || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    metricLater(ctx, d, hostc, `c:${e}:${slug(o && o.p)}${r ? ":" + r : ""}`);
    later(ctx, sweep(env, d, hostc));
  } catch (err) {}
  return done;
}

async function queueStatus(env, d, hostc) {
  const q = await inTime(d.prepare("SELECT SUM(CASE WHEN status IN ('pending','sending') THEN 1 ELSE 0 END) AS pending, " +
    "SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status = 'held' THEN 1 ELSE 0 END) AS held, " +
    "MIN(CASE WHEN status IN ('pending','sending') THEN created END) AS oldest, " +
    "MIN(CASE WHEN status = 'held' THEN created END) AS oldest_held FROM inquiry WHERE hostc = ?1").bind(hostc).first(), env);
  const age = (t) => (t == null ? 0 : Math.floor((nowSec() - Number(t)) / 60));
  return { pending: Number(q && q.pending) || 0, failed: Number(q && q.failed) || 0, held: Number(q && q.held) || 0,
    oldest_pending_min: age(q && q.oldest), oldest_held_min: age(q && q.oldest_held) };
}

// Microsoft sign-in check for the health monitor, so a broken mail login shows even when no inquiry is waiting:
// "ok", "rejected" (Microsoft refused the tenant / app / secret, e.g. an expired client secret: health turns red)
// or "unreachable" (network trouble, a Microsoft outage or throttling: not red on its own; an inquiry that cannot be
// delivered still turns health red after 30 minutes). Sends no email. The answer is cached in contact_state under a
// short fingerprint of the credentials (never the secret itself), so a new secret is checked on the very next health
// check, and however often monitors call, Microsoft is asked at most every 30 minutes while it works and every 5
// minutes while it doesn't. One caller asks at a time (a 60-second claim): a check arriving meanwhile reports the
// last answer, or "checking" before the first one, so a burst of checks can't become a burst of sign-ins.
async function loginStatus(env, d) {
  const now = nowSec();
  const key = "health:login:" + (await sha([env.MS_TENANT_ID, env.MS_CLIENT_ID, env.MS_CLIENT_SECRET].join("\n"))).slice(0, 8);
  const known = await inTime(d.prepare("SELECT v, exp FROM contact_state WHERE k = ?1").bind(key).first(), env);
  if (known && known.v && Number(known.exp) > now) return String(known.v);
  if (!(await claimState(env, d, key + ":ask", 60))) return known && known.v ? String(known.v) : "checking";
  let v = "ok", code = "";
  try { await graphToken(env); } catch (e) {
    const s = Number(e && e.status) || 0;
    v = s >= 400 && s < 500 && s !== 408 && s !== 429 ? "rejected" : "unreachable";
    code = (e && e.code) || "error";
  }
  log({ outcome: "health-login", login: v, code });
  await inTime(d.prepare("INSERT INTO contact_state (k, v, exp) VALUES (?1, ?2, ?3) " +
    "ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp").bind(key, v, now + (v === "ok" ? LOGIN_OK_TTL : LOGIN_BAD_TTL)).run(), env);
  return v;
}

// GET /api/contact?health=1 — release checks and the uptime monitor. Sends no email itself (it does start a retry
// sweep, and asks Microsoft for a sign-in token at most every 30 minutes). 200 only when mail is configured and
// Microsoft accepts the sign-in, D1 answers, nothing has waited more than 30 minutes, no held inquiry is more than
// 2 hours old and nothing has failed for good.
async function health(ctx) {
  const { request, env } = ctx;
  const d = d1(env);
  const hostc = hostClass(new URL(request.url).hostname);
  const out = { ok: false, version: VERSION, mail: mailConfigured(env), store: d ? "d1" : "missing" };
  if (d) {
    try {
      await inTime(ready(d), env);
      out.queue = await queueStatus(env, d, hostc);
      if (out.mail) out.login = await loginStatus(env, d);
      later(ctx, sweep(env, d, hostc));
    } catch (e) { out.store = "unavailable"; }
  }
  const q = out.queue;
  out.ok = out.mail && out.store === "d1" && !!q && q.failed === 0 && out.login !== "rejected"
    && q.oldest_pending_min * 60 < STALE && q.oldest_held_min * 60 < HELD_STALE;
  if (!out.ok) out.reason = !out.mail ? "mail-not-configured" : out.store !== "d1" ? "store-" + out.store
    : q.failed ? "delivery-failed" : out.login === "rejected" ? "mail-login-rejected"
    : q.oldest_pending_min * 60 >= STALE ? "delivery-delayed" : "held-undelivered";
  return json(out.ok ? 200 : 503, out);
}

function sameText(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// GET /api/contact?metrics=1&days=14 with Authorization: Bearer CONTACT_ADMIN_TOKEN — counters and recent
// deliveries (references and statuses only, no personal data).
async function metrics(ctx) {
  const { request, env } = ctx;
  const want = String(env.CONTACT_ADMIN_TOKEN || "");
  const got = String(request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const d = d1(env);
  if (!want || !d || !sameText(want, got)) return json(404, { success: false, message: "Not found." });
  const url = new URL(request.url);
  const hostc = hostClass(url.hostname);
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 14));
  const since = Math.floor(nowSec() / 86400) - days + 1;
  await inTime(ready(d), env);
  const m = await inTime(d.prepare("SELECT day, k, n FROM contact_metric WHERE day >= ?1 AND k LIKE ?2 AND k NOT LIKE '%:confirm-addr:%' ORDER BY day, k")
    .bind(since, hostc + ":%").all(), env);
  const list = await inTime(d.prepare("SELECT ref, created, status, kind, spam, attempts, last_error, sent_at, confirm, page, channel FROM inquiry " +
    "WHERE hostc = ?1 AND created >= ?2 ORDER BY created DESC LIMIT 500").bind(hostc, since * 86400).all(), env);
  return json(200, { version: VERSION, host: hostc, days,
    queue: await queueStatus(env, d, hostc),
    metrics: ((m && m.results) || []).map((r) => ({ day: new Date(r.day * 86400000).toISOString().slice(0, 10), k: String(r.k).slice(hostc.length + 1), n: r.n })),
    inquiries: (list && list.results) || [] });
}

// ---------------------------------------------------------------- other methods
export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  if (request.method === "POST") return onRequestPost(context);
  if (request.method === "GET" || request.method === "HEAD") {
    if (url.searchParams.has("health")) return health(context);
    if (url.searchParams.has("received")) return thanksPage(url);
    if (url.searchParams.has("metrics")) return metrics(context);
  }
  return json(405, { success: false, message: "Method not allowed." });
}
