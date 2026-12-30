/**
 * /api/contact  —  Cloudflare Pages Function: the website lead forms (56 pages)
 * -----------------------------------------------------------------------------
 * LEAD FORMS v5 (2026-12-15). Standing business policy (owner; CONVENTIONS.md "Lead capture first"):
 * accepting more spam is a far smaller risk than losing one legitimate prospect. Every rule below is tested in
 * tests/contact.test.mjs; the page side (contact-form.js) in tests/contact-form-client.test.mjs.
 * v5.3 (2026-12-18; owner's approval "OPTION C" of 2026-12-18): a FAIL-OPEN Turnstile confidence signal (OFF, not
 * approved), routing of verified automated campaigns to a separate digest (ON since REL-20261218-E, see
 * ROUTE_DEFAULT), and selective confirmation modes (off). With CONTACT_ROUTE=off and nothing else set this file
 * behaves exactly like v5.2.
 * v5.4 (2026-12-18; same approval, sections 4-6): the confirmation eligibility PASS (see issuePass/checkPass;
 * CONTACT_CONFIRM=pass, see CONFIRM_DEFAULT), more outbound safeguards (per network, per company domain, pauses with
 * one alert on the daily limit, on a Microsoft 365 refusal and on repeated failures), confirmations with no links,
 * and the owner's standard thank-you wording in every reply and on the no-JavaScript page.
 * v5.5 (2026-12-19; owner's approval "FINAL LEAD CAPTURE RELIABILITY AND MONITORING IMPROVEMENTS", R1 + R2 + R8; a
 * maintenance release: nothing changes for visitors, no new rule can refuse, hold or label an inquiry):
 *   R1: GET ?health=1 also turns red while the daily storage cap is refusing inquiries ("store-cap-refusing") and while
 *       the daily email cap is holding them for the hourly digest ("mail-cap-holding").
 *   R2: early warnings (health "warnings" + "capacity", in percent; one "[ALERT] Early warning" email per measure and
 *       level per UTC day) at 50 / 75 / 90 % of the storage cap (also 20 %), the email cap, the D1 free plan's rows read,
 *       rows written and database size, and the Workers free plan's requests; plus a burst of submissions, use of the
 *       direct-email fallback, and slow deliveries or long digest queues (health only). See capacity() and
 *       earlyAlerts(). D1's own figures need an API token, so this Function adds up what D1 reports with each answer
 *       (meterD1).
 *   R8: the recurring queries read only what they need (waiting rows, the last day or hour, date ranges, one partial
 *       index), so the database's daily rows read no longer grow with the 400 days of kept records; the held digest no
 *       longer rewrites a value it already has. Every result is the same as before (tests/contact.test.mjs compares).
 * v5.6 (2026-12-20; owner's approval "APPROVED TURNSTILE IMPLEMENTATION AND INBOX PROTECTION" of 2026-12-19): Cloudflare
 * Turnstile ON (fail-open, an Invisible widget; on as soon as CONTACT_TURNSTILE_SECRET is set) and THREE TIERS, decided
 * only AFTER the inquiry is stored (nothing here can refuse, delay storing or drop one):
 *   TIER 1 (A): Turnstile-verified, no campaign signature: one email each, at once, exactly as before. The only visitors
 *     a confirmation can go to (CONFIRM_DEFAULT "pass-verified": verified + a valid form-page pass + every earlier
 *     eligibility rule and outbound limit). A verified one with strong automated signs is B: individual, no confirmation.
 *   TIER 2 (R): not verified (no token, a failed / expired / reused token, Cloudflare unreachable or slow, no JavaScript,
 *     blockers, privacy tools, VPNs, firewalls): stored at once, the usual thank-you and reference on screen, no
 *     confirmation email, then listed in full (contact details, message, page, time, reference, why) in ONE
 *     "[REVIEW REQUIRED] Potential Website Inquiries" email to info@ once the oldest has waited CONTACT_REVIEW_EVERY
 *     (15 minutes). Never mixed with the spam digest. MAXIMUM DELAY: 15 minutes + the gap until the next request to
 *     /api/contact (the uptime monitor's health check comes every 5 minutes) = about 20 minutes; health turns red
 *     ("review-undelivered") at 45 minutes; a failed send is retried at every sweep.
 *   TIER 3 (C): a verified campaign signature (SIGNATURES: the two of 2026-12-18 plus three from the 2026-12-19 mailbox
 *     review, each checked against every stored record), whatever Turnstile said: the 4-hourly "[SPAM DIGEST]". A failed
 *     Turnstile check alone never puts anything here.
 *   Tier 2 runs only while Turnstile is on AND working. Otherwise unverified inquiries are individual again (B, the v5.5
 *   behaviour): CONTACT_TURNSTILE=off or CONTACT_REVIEW=off (+ redeploy), the database switch (contact_state
 *   'switch:review' = 'off': no redeploy, see reviewState), no database, or an automatic FAILOVER (2 hours, renewed while
 *   it lasts, one [ALERT] email; health lists "turnstile-failover"): at once on a configuration error (Cloudflare refuses
 *   our secret; a browser that used the form page reports an invalid site key or an unauthorised domain), or after 2
 *   outage signs in a clock hour (Cloudflare unreachable, slow or failing; the widget not loading in such a browser; its
 *   tokens refused). A failover only ever delivers MORE inquiries individually, so nobody can use it to hide one.
 *
 *   - NO robot check can refuse, delay or drop an inquiry: no CAPTCHA gate, no honeypot that drops anything, no
 *     minimum time, no per-visitor rate limit, no IP / location / VPN / browser / cookie / email-provider rule.
 *     Old pages still cached with the old Turnstile widget or the hidden "botcheck" field are accepted too
 *     (botcheck is only a spam signal now).
 *   - Turnstile (v5.3; ON since v5.6 when CONTACT_TURNSTILE_SECRET is set): it only chooses between Tier 1 and Tier 2.
 *     The page adds a token when one is ready and never waits for it. The server stores the inquiry first and
 *     checks the token alongside (siteverify, 2.5 s limit, hostname and action "contact" checked, no IP sent).
 *     A missing, expired, reused or invalid token, a blocked script, no JavaScript, a Cloudflare outage, wrong keys
 *     or a mismatch all mean "not verified": the inquiry is stored and goes to Tier 2 (or individually, see above).
 *     The result is a grey line in the notification. Health shows Turnstile only as warnings, never as red.
 *   - Routing (v5.3; CONTACT_ROUTE, see ROUTE_DEFAULT): A = Turnstile-verified with no strong automated signs
 *     (individual email; the only visitors a "verified" confirmation can go to; not held by its network's flood
 *     rule); B = everyone else and every uncertain case (individual email, as before); C = a verified CAMPAIGN
 *     SIGNATURE only (SIGNATURES below). The broader "on" mode (any likely-automated verdict) was retired on
 *     2026-12-18: the false-positive validation showed it could route a real prospect retrying without JavaScript,
 *     so "on" now means "signature". Never a verified visitor, a test or a staging submission, never when the
 *     pattern check is off or failed, never for a missing or failed token alone. C rows are stored (status
 *     "spamq") and listed IN FULL in a "[SPAM DIGEST]" email: the first at the next sweep, then at most one every
 *     4 hours, 100 per email (v5.7: with more waiting, the rest follows within minutes, and each subject counts
 *     only what that email lists); nothing is discarded. The sender gets the same reply as anyone. C rows do not count
 *     towards their network's flood rule (they send no individual email), so a person sharing a network with a
 *     campaign is not held because of it. Without D1 there is no digest: C becomes B. Switching CONTACT_ROUTE off
 *     (an emergency stop) makes new submissions individual again and sends anything still queued at the next sweep.
 *   - A submission needs ONE thing: a way to reply. A plausible email address (x@y.z), or a phone number with at
 *     least 7 digits in any format (+44 20 …, (818) 555-0100 x204, 818.555.0100). Name, company, message and
 *     every dropdown are optional. A typo'd email with a phone number is accepted (we can call).
 *   - DURABLE: the submission is written to D1 (CONTACT_DB) BEFORE the visitor is told it was received; then it
 *     is emailed to info@ via Microsoft Graph. If Graph fails, the row stays "pending" and is retried with
 *     backoff (30 s, 2 min, 5 min, 15 min, 30 min, then hourly) whenever /api/contact is used again (any
 *     submission, any form-start beacon, any health check), for 7 days. GET ?health=1 answers 503 while anything
 *     has waited more than 30 minutes or has failed for good, while a held inquiry is more than 2 hours old, while
 *     a suspected-automated one has waited more than 6 hours for its digest (v5.3), while Microsoft refuses
 *     the sign-in (e.g. an expired client secret; checked at most every 30 minutes, even with no inquiry
 *     waiting), and (v5.5) while a daily cap is refusing or holding inquiries; an external uptime monitor on that
 *     URL alerts the owner (the scheduled GitHub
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
 *   - Visitor confirmation email: "pass" mode by default since REL-20261218-G (see CONFIRM_DEFAULT; they were off
 *     from v5.2, after the 2026-12-18 bot-mitigation review found bots typing strangers' addresses so that the form
 *     emailed third parties); CONTACT_CONFIRM=off is the emergency stop. The reply
 *     says confirmation:true only when one was actually sent before the reply, so no page promises an email that
 *     may not come (the pages then show the standard "we have received your inquiry" wording and the reference).
 *     "pass" (v5.4, the owner's approved mode): only a submission carrying a valid, unused pass that this server
 *     issued to the same browser when it started using a form (see issuePass), with no strong automated signs and
 *     not in the suspected-automated digest. "verified" (v5.3): only category A (Turnstile-verified, no strong
 *     automated signs). "script" (v5.3): the page's own two fields (form_version from 2026-12-15 on, plus its
 *     submission_id); easy to fake, superseded by "pass". "on": every eligible visitor. Either way (best-effort,
 *     after the notification, never delaying it): only a plausible address that is not a reserved test domain, not
 *     for suspected spam, held, digest, staging or test submissions (those go to @prolinksystems.com addresses
 *     only), not when a name/company/phone/service field holds a link or an address, never more than 2 hours late;
 *     it repeats nothing the visitor typed (just the reference) and has no links. OUTBOUND safeguards (never
 *     applied to accepting or delivering an inquiry): never to an address used in another submission of the last
 *     24 hours (strict modes: also when that can't be checked); per UTC day at most 1 per address ("on": 2), 2 per
 *     sending network, 3 per company email domain (personal mailboxes exempt) and CONTACT_CONFIRM_DAY_MAX (10)
 *     across visitors. Pauses, each with ONE [ALERT] to info@: a 4th in the same clock hour (6 hours); the daily
 *     limit reached, Microsoft 365 refusing one (HTTP 403/429), or a second failure in a UTC day (24 hours). Nothing
 *     escalates automatically (Turnstile is never switched on by code). Staff tests (@prolinksystems.com) are
 *     exempt from the shared limits. Bounces and blocks arrive later as emails to info@ (this Function cannot read
 *     mail): the genuine-inquiry-alert routine watches for them.
 *   - Pattern check (2026-12-18): a stricter multi-signal check (content, identity pattern, how it was sent,
 *     behaviour of the sending network) records what it says ("likely-automated", "possible", "none" or
 *     "unavailable", with reasons) in the stored row (payload.shadow), one daily counter and a grey line in the
 *     notification. Routing C above reads only its campaign-signature reasons; everything else is OBSERVATION ONLY.
 *     "Likely automated" needs two independent kinds of evidence, one of them in the submission itself; it never
 *     uses location, IP reputation, VPNs, email providers, missing optional fields, short messages, timing,
 *     cookies, JavaScript or language on their own. Its one lookup (the last 100 submissions of the past 24
 *     hours) runs alongside the existing checks with a 300 ms limit; any error or delay records "unavailable"
 *     and the submission goes on exactly as before. CONTACT_SHADOW=off switches it off.
 *   - Privacy: stored rows keep the submission only until 30 days after delivery (v5.7; before: 7), then just the
 *     reference, timestamps, status, page and channel (deleted after 400 days); the IP is kept only as a salted hash
 *     for the flood rule and cleared 7 days after delivery. Advertising opt-out (Sec-GPC: 1, or ad_measurement=off
 *     from the page): ad click ids are dropped, also from inside URLs. Logs never carry the IP, the email or the
 *     message. Nothing here sends anything to Google.
 *   - Monitoring (no personal data): per-day counters in D1 (contact_metric) for form starts, attempts and
 *     errors reported by the page (POST ?beacon=1, 204), and for accepted / duplicate / held / suspected /
 *     delivered / failed submissions (v5.3 adds Turnstile outcomes s:ts:*, categories s:cat:*, digest items).
 *     GET ?health=1 is public (status + queue counts only); GET ?metrics=1 needs Authorization: Bearer
 *     CONTACT_ADMIN_TOKEN (404 without the env var) and lists the switches as this deployment sees them.
 *     GET ?cfg=1 (v5.3) gives the page the public Turnstile site key, or null while Turnstile is off, and (v5.4) a
 *     fresh confirmation pass; never cached. v5.4 counts pass outcomes (s:pass:*) and confirmation pauses
 *     (s:confirm_pause:*).
 *   - Accountability (v5.7): a digest that can't list everything sends the rest within minutes and counts only what it
 *     lists; visitors' links are shown without working links in our emails (see plain); every email that carries an
 *     inquiry is also kept in Sent Items; and once a day one [DAILY STATEMENT] lists every stored reference with the
 *     email that carried it (see statement). None of it changes what a visitor sees, what is accepted or how it is
 *     classified.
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
 *   CONTACT_CONFIRM     Visitor confirmation emails: "pass" (v5.4: a valid form-page pass), "verified" (v5.3:
 *                       Turnstile-verified visitors only), "script" (v5.3) or "on" (every eligible visitor). "off"
 *                       (also 0, false, no, none, disabled) = EMERGENCY STOP; unset or anything else = CONFIRM_DEFAULT.
 *                       Inquiries are stored and delivered either way.
 *   CONTACT_CONFIRM_DAY_MAX / CONTACT_CONFIRM_HOUR_MAX / CONTACT_CONFIRM_NET_MAX / CONTACT_CONFIRM_DOMAIN_MAX
 *                       Outbound confirmation limits (defaults: 10 a day, then a 24-hour pause; more than 3 in an
 *                       hour pauses them for 6 hours; 2 a day per network; 3 a day per company domain).
 *   CONTACT_SHADOW      "off" switches the pattern check off ("test-error" makes it fail: tests only).
 *   v5.3, each independently (unset = off, except CONTACT_ROUTE: ROUTE_DEFAULT; switching one off never needs a code
 *   rollback, only a redeploy):
 *   CONTACT_TURNSTILE_SECRET (Secret) The secret of the DEDICATED Invisible widget (never Managed). v5.6: setting it
 *                       switches Turnstile and Tier 2 on; its public site key is TS_SITEKEY below
 *                       (CONTACT_TURNSTILE_SITEKEY overrides it, e.g. for a new widget).
 *   CONTACT_TURNSTILE   "off" (also 0, false, no, none, disabled) = EMERGENCY STOP: no check, nothing loaded from
 *                       Cloudflare, unverified inquiries individual again (v5.5 + the new campaign signatures; no visitor
 *                       confirmations unless CONTACT_CONFIRM=pass). Unset or "on" = on when the secret is set; "on"
 *                       without a secret = every inquiry "not verified" and delivered individually.
 *                       CONTACT_TURNSTILE_APPEARANCE (always / execute / interaction-only, default interaction-only),
 *                       CONTACT_TURNSTILE_TIMEOUT_MS (default 2500).
 *   CONTACT_REVIEW      v5.6: "off" (the off words above) = unverified inquiries individual again while Turnstile keeps
 *                       running (Tier 1 and confirmations unchanged); the review queue goes out at the next sweep.
 *                       CONTACT_REVIEW_EVERY = seconds an unverified inquiry waits for its digest (default 900).
 *                       The same without a redeploy (Cloudflare dashboard, D1, pls-contact, Console; one line):
 * INSERT INTO contact_state (k, v, exp) VALUES ('switch:review', 'off', 4102444800) ON CONFLICT(k) DO UPDATE SET v = 'off', exp = 4102444800;
 *                       and back on: DELETE FROM contact_state WHERE k = 'switch:review';
 *   CONTACT_STATEMENT   v5.7: "off" (the off words above) = no daily statement email.
 *   CONTACT_ROUTE       "off" (also 0, false, no, none, disabled) = EMERGENCY STOP: every inquiry individual, the
 *                       digest queue released at the next sweep. "signature" (or the retired "on") = verified
 *                       campaigns go to the separate digest. Unset or anything else = ROUTE_DEFAULT.
 *                       CONTACT_SPAM_DIGEST_EVERY = seconds between digests (default 14400).
 * TURNSTILE_SECRET_KEY is no longer read here, but the checkout (functions/api/checkout/start.js) still uses it:
 * never delete it.
 */

const GRAPH = "https://graph.microsoft.com/v1.0";
const VERSION = "2026-12-30-v5.7"; // reported by GET /api/contact?health=1 (release checks); v5.4.1 = REL-20261218-G; v5.4.2 = REL-20261218-H (confirmation wording only: "Free IT Consultation"); v5.5 = REL-20261219-A (capacity checks and query reads; nothing changes for visitors); v5.6 = Turnstile tiers (see the header); v5.6.1 = without JavaScript, the page name comes from the address the browser reports (reportedPage)
const MAIL_REQUIRED = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "SEND_FROM"];
const PROD_HOSTS = new Set(["prolinksystems.com", "www.prolinksystems.com"]);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Reserved test domains (RFC 2606/6761): never mailed (staging and synthetic tests use them).
const RESERVED = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
const LIMIT = { body: 100 * 1024, fields: 60, key: 60, field: 2000, message: 20000 };
const GOV = { ipHour: 10, mailDay: 200, storeDay: 5000, digestEvery: 3600, digestMax: 100, confirmPerAddress: 2,
  // v5.3: the suspected-automated digest, and the outbound limits on visitor confirmations (historical volume: under
  // 1 genuine form inquiry a week, a handful of staff tests a week). v5.4 (owner's approval of 2026-12-18, section 5):
  // per sending network and per recipient company domain, and longer pauses (with one alert) when the daily limit
  // is reached, when Microsoft 365 refuses a confirmation, or when confirmations keep failing.
  spamDigestEvery: 4 * 3600, confirmDay: 10, confirmHour: 3, confirmPause: 6 * 3600,
  confirmNet: 2, confirmDomain: 3, confirmFailDay: 2, confirmLongPause: 24 * 3600,
  // v5.6: Tier 2 waits at most this long for its digest; health turns red this much later; Turnstile failover.
  reviewEvery: 900, reviewLate: 1800, failoverFor: 2 * 3600, failoverAfter: 2, failoverAlert: 6 * 3600 };
// Confirmation eligibility pass (v5.4; see issuePass / checkPass).
const PASS_FIELD = "form_pass";
const PASS_TTL = 6 * 3600;        // older = "expired" (the page asks for a fresh one after 3 hours)
const PASS_MIN_AGE = 2;           // sent back sooner than this after it was issued = "too-fast"
// Personal-mailbox providers: the per-domain limit applies to company domains only (it stops one company's staff
// being targeted, and would otherwise cap Gmail users as a group).
const FREEMAIL = new Set(["gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "rocketmail.com", "outlook.com", "hotmail.com",
  "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com",
  "gmx.us", "mail.com", "zoho.com", "yandex.com", "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "cox.net",
  "charter.net", "earthlink.net", "privaterelay.appleid.com", "duck.com", "fastmail.com", "hey.com"]);
// Cloudflare Turnstile, FAIL-OPEN (v5.3; v5.6: on when CONTACT_TURNSTILE_SECRET is set): it chooses Tier 1 or 2, never a gate.
const TS_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// The public site key of the dedicated Invisible widget "prolinksystems.com lead forms" (Cloudflare dashboard,
// Turnstile; hostnames prolinksystems.com + www.prolinksystems.com). Public by design: every page that runs the widget
// shows it. Its secret is only ever the CONTACT_TURNSTILE_SECRET env var (Secret type). Created 2026-12-20 (owner's
// approval of 2026-12-19, section 9). The older "prolinksystems contact" widget (Managed) belongs to the checkout pages.
const TS_SITEKEY = "0x4AAAAAAG4b4g4A9zHneZPX";
const TS_TIMEOUT_MS = 2500;        // slower than this = "could not be checked" (unverified), never a refusal
const TS_ACTION = "contact";
const TS_FIELDS = ["cf-turnstile-response", "ts_token"];
const TS_TEST_SECRET = /^[123]x0+AA$/;   // Cloudflare's published test secrets (they report example.com, no action)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RETRY = [30, 120, 300, 900, 1800, 3600];   // seconds before the next attempt; then hourly
const GIVE_UP = 7 * 86400;      // a notification still failing after this is marked "failed" (health stays red)
const STALE = 30 * 60;          // health turns red when a delivery has waited longer than this
const HELD_STALE = 2 * 3600;    // held inquiries go out in an hourly digest: one older than this = the digest is failing
const LOGIN_OK_TTL = 30 * 60;   // health asks Microsoft for a sign-in token at most this often while it works...
const LOGIN_BAD_TTL = 5 * 60;   // ...and this often while it is refused or unreachable, so a fix shows quickly
// The submission itself is removed this long after delivery. v5.7: 30 days (it was 7), so that an inquiry whose email is
// missing can still be read and sent again when the monthly reconciliation finds it; 7 days again while the database is
// more than half full, so a flood can never fill it. The network hash (iph) goes after 7 days either way.
const PURGE_AFTER = 30 * 86400;
const PURGE_SOON = 7 * 86400;
const KEEP_ROWS = 400 * 86400;  // metadata rows and counters are deleted after this
const LEASE = 90;               // seconds a delivery attempt owns its row
const CONFIRM_LATE = 7200;      // no visitor confirmation more than 2 hours after receipt
const DEDUPE_WINDOW = 600;      // the same content within 10 minutes = the same submission
const D1_TIMEOUT_MS = 5000;
const FETCH_TIMEOUT_MS = 10000;
const INLINE_BUDGET_MS = 9000;  // the visitor's reply waits at most this long for the first delivery attempt
// v5.5 early warnings (R2). The Cloudflare free plans' daily limits (D1: per account, reset 00:00 UTC; Workers: per
// account, shared with the account's other Workers, so this Function's own count is a lower bound).
const PLATFORM = { d1ReadsDay: 5000000, d1WritesDay: 100000, d1Bytes: 500 * 1024 * 1024, requestsDay: 100000 };
const WARN_LEVELS = [0.5, 0.75, 0.9];
const STORE_WARN_LEVELS = [0.2, 0.5, 0.75, 0.9];   // 20 % of 5,000 = about 8 times a busy day: worth a look at once
const VELOCITY_HOUR = 100;      // submissions stored in the last 60 minutes at or above this = "velocity" (a usual hour: under 20)
const VELOCITY_SCAN = 200;      // the velocity count reads at most this many rows (the warning needs 100; above 200 it says "at least 200")
const METER_FLUSH = 3600;       // seconds between adding an isolate's usage figures to the day's counters (about 3 rows written each time) ...
const METER_SOON = { gap: 900, w: 1000, r: 100000, req: 1000 };   // ... or every 15 minutes while at least this much waits (1 % of a day's free D1 writes, 2 % of its reads, 1 % of its requests)

const MSG = {
  contact: "Please enter an email address or phone number so we can reply.",
  email: "Please check your email address (for example, jane@company.com), or add a phone number.",
  tooLarge: "Your message is too long to send in one go. Please shorten it, or email it to info@prolinksystems.com.",
  invalid: "We couldn't read that submission. Please try again, or call 1-800-890-6133.",
  unavailable: "We couldn't send your message just now. Your details are still on the page: please try again in a minute, or call 1-800-890-6133 or email info@prolinksystems.com.",
  capped: "Our contact form is receiving unusually heavy traffic right now. Please call 1-800-890-6133 or email info@prolinksystems.com and we'll respond right away.",
  // The owner's standard wording (approval of 2026-12-18, section 6), the same on every form, plus the reference and
  // the phone number. "Sent" only when the confirmation actually went out before this reply.
  received: "Thank you for contacting Pro Link Systems. We have received your inquiry. A member of our team will contact you within one business day. Your reference: {ref}. If it's urgent, call 1-800-890-6133.",
  receivedSent: "Thank you for contacting Pro Link Systems. We have received your inquiry and sent a confirmation to your email address. A member of our team will contact you within one business day. Your reference: {ref}. If it's urgent, call 1-800-890-6133.",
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
  unverified: "only Turnstile-verified visitors get one, and this visitor was not verified",
  "no-script": "only submissions sent from the form page itself get one, and this one was not (no JavaScript, an old page, or a direct post)",
  "auto-signs": "the automated-pattern check found strong signs, or could not run, so it could not be shown to be a person",
  "spam-digest": "it looked automated and went to the suspected-automated digest",
  review: "it could not be verified automatically, so it was listed in the [REVIEW REQUIRED] digest",
  "address-cap": "this address already got a confirmation today",
  "repeat-target": "the same address was used in another submission in the last 24 hours",
  "day-cap": "today's limit for visitor confirmations was reached",
  paused: "visitor confirmations are paused for a while after unusual activity (see the [ALERT] email)",
  "no-pass": "only visitors whose browser used the form page get one, and this submission had no valid pass (no JavaScript, an old page, a direct post, or a pass that was missing, expired or from another browser)",
  "pass-reused": "the form page's pass was already used for another submission",
  "net-cap": "two confirmations already went to submissions from this network today",
  "domain-cap": "three confirmations already went to this company's email domain today",
  late: "the confirmation would have been more than 2 hours late",
  failed: "Microsoft 365 did not accept the confirmation email",
};

// Attribution fields the page adds (contact-form.js); ad click ids (+ Google's linker parameter) and URL fields.
const ATTRIBUTION = ["source_page", "page_url", "referrer", "landing_page", "first_referrer",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid", "msclkid"];
const CLICK_IDS = ["gclid", "gbraid", "wbraid", "msclkid", "_gl"];
const URL_FIELDS = ["page_url", "referrer", "landing_page", "first_referrer"];
// Fields the notification already shows (or that are technical); everything else is listed under "Other fields".
const SHOWN = new Set(["first_name", "last_name", "name", "email", "phone", "company", "firm_name", "organization",
  "interest", "firm_type", "challenge", "firm_size", "message", "botcheck", "cf-turnstile-response", "turnstile_token", "ts_token", "ts_state", "ts_err",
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

// True when the submission has anything typed or chosen in it (our own notes start with "__").
function hasContent(f) {
  return Object.keys(f).some((k) => !k.startsWith("__") && String(f[k] == null ? "" : f[k]).trim() !== "");
}

// The form script adds the page's name; without JavaScript most pages send none, and the inquiry said "unknown". The
// browser reports the page by itself (Referer), so its path gives the same name. Only a page of this same site counts,
// and only the path is read: never the query string, so no ad click id is kept. Anyone can send any address, so this is
// a label for the notification and the record, never advertising attribution: the channel comes only from the
// first-touch fields. It is never required, takes no part in the spam checks, and stays "unknown" when the browser
// reports nothing, only the site's address (no lead form is on the home page) or an address that doesn't look like a page.
const PAGE_PATH = /^\/(?!api(?:\/|$))[a-z0-9\/-]{1,100}$/i;
function reportedPage(request, origin) {
  try {
    const u = new URL(request.headers.get("Referer") || "");
    const name = u.origin === origin && PAGE_PATH.test(u.pathname) ? slug(u.pathname) : "unknown";
    return name === "unknown" ? "" : name;
  } catch (e) { return ""; }
}

function envNum(env, k, dflt) {
  const n = Number(env && env[k]);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

function hostClass(hostname) { return PROD_HOSTS.has(String(hostname || "").toLowerCase()) ? "prod" : "stage"; }

function mailConfigured(env) { return !!env && MAIL_REQUIRED.every((k) => env[k]); }

// The D1 binding, metered (v5.5): every call goes to D1 exactly as before; the wrapper only adds up the usage figures
// D1 returns with each answer (see meterD1). first() is answered through all(): D1's first() runs the same query but
// returns no figures.
const METERED = new WeakMap();     // per database binding: its metered wrapper (one per binding, so schemaReady holds)
const RAW = Symbol("d1-statement");
function d1(env) {
  const d = env && env.CONTACT_DB;
  if (!(d && typeof d.prepare === "function" && typeof d.batch === "function")) return null;
  let m = METERED.get(d);
  if (!m) {
    const note = (res) => meterD1(d, res);
    const wrap = (s) => ({
      [RAW]: s,
      bind: (...a) => wrap(s.bind(...a)),
      all: () => s.all().then(note),
      run: () => s.run().then(note),
      first: () => s.all().then((res) => { note(res); const r = res && res.results; return Array.isArray(r) && r.length ? r[0] : null; }),
    });
    m = {
      prepare: (sql) => wrap(d.prepare(sql)),
      batch: (list) => d.batch(list.map((x) => (x && x[RAW]) || x)).then((out) => { if (Array.isArray(out)) out.forEach(note); return out; }),
    };
    METERED.set(d, m);
  }
  return m;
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
    // A Turnstile token (at most 2,048 characters) is kept whole, never "shortened"; one character more is kept so an
    // over-long one is recognised as invalid without asking Cloudflare.
    const token = TS_FIELDS.includes(k);
    const max = k === "message" ? LIMIT.message : token ? 2049 : LIMIT.field;
    let v = String(v0).replace(/\u0000/g, "");
    if (v.length > max) { v = v.slice(0, max); if (!token) { v += " …[shortened]"; f.__cut = true; } }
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

// Visitor confirmations (CONTACT_CONFIRM): "pass" (v5.4, the owner's approved mode and the DEFAULT since
// REL-20261218-G: only a submission carrying a valid server-issued pass from the form page, see checkPass),
// "verified" (v5.3: only Turnstile-verified visitors, category A), "script" (v5.3: the page's own script's two
// fields; easy to fake, superseded by "pass"), "on" (every eligible visitor, the v5.1 behaviour) or "off" (also 0,
// false, no, none, disabled: the EMERGENCY STOP). Unset or unknown = CONFIRM_DEFAULT. Confirmations were off from
// v5.2 (2026-12-18 12:00 PT) until REL-20261218-G, which set this default after v5.4 had been verified in production
// (owner's approval of 2026-12-18, sections 1 and 4). Rollback: revert that commit (default "off" again).
// v5.6 (owner's approval of 2026-12-19, section 6): "pass-verified" = a valid pass AND Turnstile verification (Tier 1)
// AND everything "pass" needs. While Turnstile is off nobody is verified, so no confirmations go out;
// CONTACT_CONFIRM=pass restores the v5.5 rule.
const CONFIRM_DEFAULT = "pass-verified";
const CONFIRM_OFF = new Set(["off", "0", "false", "no", "none", "disabled", "disable"]);
const CONFIRM_MODES = new Set(["on", "pass", "verified", "script", "pass-verified"]);
function confirmMode(env) {
  const m = String((env && env.CONTACT_CONFIRM) || "").trim().toLowerCase();
  if (CONFIRM_OFF.has(m)) return "off";
  return CONFIRM_MODES.has(m) ? m : CONFIRM_DEFAULT;
}
function confirmOn(env) { return confirmMode(env) !== "off"; }
// The strict modes: none to an address seen in another recent submission even when that can't be checked, and at
// most 1 per address per day.
const strictConfirm = (mode) => mode === "pass" || mode === "verified" || mode === "script" || mode === "pass-verified";
const needsPass = (mode) => mode === "pass" || mode === "pass-verified";

// Sent by the page's own CURRENT script: a form_version from 2026-12-15 on AND its random submission_id. Only
// CONTACT_CONFIRM=script reads this (who may get a visitor confirmation); it never affects accepting or delivering.
function pageScriptRan(f) {
  const v = String((f && f.form_version) || "");
  return /^\d{8}/.test(v) && v.slice(0, 8) >= "20261215" && /^[A-Za-z0-9_-]{8,64}$/.test(String((f && f.submission_id) || ""));
}

// cat = the routing category ("A" verified, "B" everyone else, "C" suspected-automated digest); autoOk = the pattern
// check ran and found no strong automated signs (the strict modes need it); pass = checkPass()'s answer.
// Eligibility in "pass" mode (owner's approval, section 4): an email address, a valid pass (browser interaction),
// not in the suspected-automated digest, no strong automated signs, not suspected spam, not a duplicate or a repeat
// target (confirmVisitor), an internal test only to @prolinksystems.com, and capacity left (confirmVisitor).
function confirmPlan(f, kind, reach, env, cat, autoOk, pass) {
  const mode = confirmMode(env);
  if (mode === "off") return "skipped:disabled";
  if (cat === "C") return "skipped:spam-digest";
  if (cat === "R") return "skipped:review";
  if (!reach.emailOk) return "skipped:no-email";
  if (RESERVED.test(f.email.split("@").pop())) return "skipped:reserved-domain";
  if (kind === "suspected") return "skipped:suspected-spam";
  if ((kind === "staging" || kind === "test") && !/@prolinksystems\.com$/i.test(f.email)) return "skipped:" + kind;
  if (["first_name", "last_name", "company", "phone", "interest"].some((k) => LINKISH.test(String(f[k] || "")))) return "skipped:linkish";
  if (needsPass(mode) && !(pass && pass.s === "ok")) return "skipped:no-pass";
  if (mode === "verified" && (cat !== "A" || !autoOk)) return "skipped:unverified";
  if (mode === "pass-verified" && cat !== "A") return "skipped:unverified";
  if (mode === "script" && !pageScriptRan(f)) return "skipped:no-script";
  if ((mode === "script" || needsPass(mode)) && !autoOk) return "skipped:auto-signs";
  return "pending";
}

// ---------------------------------------------------------------- confirmation eligibility pass (v5.4)
// The server's own proof that a submission came from a browser that loaded one of our pages and started using a
// form (owner's approval of 2026-12-18, section 4: a client-supplied flag or hidden field is not enough on its own).
// The page asks GET /api/contact?cfg=1 on the first focus or keystroke in a form; the reply (never cached) carries a
// pass, which the page sends back with the form as form_pass. A pass:
//   - is signed by this server: HMAC-SHA256 with a key derived from MS_CLIENT_SECRET (no new setting; never stored
//     or sent anywhere), so it cannot be made up or altered;
//   - says when it was issued: it counts from 2 seconds to 6 hours after that;
//   - is bound to the browser (a keyed tag of its User-Agent); the network it was issued to is recorded, not required
//     (a phone moving from Wi-Fi to mobile data keeps its pass);
//   - is used at most once (claimed when a confirmation is due).
// It is read for ONE thing: whether the visitor may get a confirmation email (CONTACT_CONFIRM=pass). It never
// affects accepting, storing, labelling, delivering or recovering an inquiry, and any error in checking it only
// means "no confirmation". What it cannot prove is that a person, rather than a program that first asks ?cfg=1, is
// behind it: such a program meets the outbound limits (confirmVisitor), and a confirmation carries only our text and
// the reference.
const passKeys = new Map();       // per isolate: secret -> CryptoKey
async function passKey(env) {
  const secret = String((env && env.MS_CLIENT_SECRET) || "");
  if (!secret || typeof crypto === "undefined" || !crypto.subtle) return null;
  if (passKeys.has(secret)) return passKeys.get(secret);
  const enc = new TextEncoder();
  const root = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const raw = await crypto.subtle.sign("HMAC", root, enc.encode("pls-confirm-pass-v1"));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  passKeys.clear();
  passKeys.set(secret, key);
  return key;
}
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function passMac(key, s, n) { return b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s))).slice(0, n); }
const passUa = (request) => String(request.headers.get("User-Agent") || "").slice(0, 512);

// "p1.<issued, base 36>.<nonce>.<browser tag>.<network tag>.<signature>", or null (no key: a preview without the
// Microsoft settings). Never throws.
async function issuePass(env, request) {
  try {
    const key = await passKey(env);
    if (!key) return null;
    const iat = nowSec().toString(36);
    const nb = new Uint8Array(12);
    crypto.getRandomValues(nb);
    const nonce = b64u(nb);
    const ua = await passMac(key, "ua|" + passUa(request), 8);
    const net = await passMac(key, "net|" + clientId(request), 8);
    const sig = await passMac(key, ["p1", iat, nonce, ua, net].join("|"), 22);
    return ["p1", iat, nonce, ua, net, sig].join(".");
  } catch (e) { return null; }
}

// What a submission's pass says. Never throws. s: "ok" | "missing" | "invalid" | "expired" | "too-fast" |
// "other-browser" | "unavailable" (no key) | "error"; with n (its nonce, for the single-use claim), age (seconds)
// and net ("same" | "changed": the network it was issued to, recorded only).
async function checkPass(env, request, token, now) {
  if (!token) return { s: "missing" };
  try {
    const key = await passKey(env);
    if (!key) return { s: "unavailable" };
    const p = String(token).split(".");
    if (p.length !== 6 || p[0] !== "p1" || !/^[0-9a-z]{1,8}$/.test(p[1]) || !/^[A-Za-z0-9_-]{16}$/.test(p[2])
      || !/^[A-Za-z0-9_-]{8}$/.test(p[3]) || !/^[A-Za-z0-9_-]{8}$/.test(p[4])) return { s: "invalid" };
    if (!sameText(await passMac(key, p.slice(0, 5).join("|"), 22), p[5])) return { s: "invalid" };
    const age = now - parseInt(p[1], 36);
    if (age < -60) return { s: "invalid" };
    const out = { n: p[2], age, net: p[4] === (await passMac(key, "net|" + clientId(request), 8)) ? "same" : "changed" };
    if (age > PASS_TTL) return { ...out, s: "expired" };
    if (age < PASS_MIN_AGE) return { ...out, s: "too-fast" };
    if (p[3] !== (await passMac(key, "ua|" + passUa(request), 8))) return { ...out, s: "other-browser" };
    return { ...out, s: "ok" };
  } catch (e) { return { s: "error" }; }
}

const PASS_TEXT = {
  ok: "valid (this browser used the form page)",
  missing: "none (no JavaScript, an old page, a direct post, or the page's request did not finish)",
  invalid: "invalid (made up or altered)",
  expired: "expired (the page was open more than 6 hours)",
  "too-fast": "sent back within 2 seconds of being issued (too soon to count; speed alone says nothing about the sender)",
  "other-browser": "issued to a different browser",
  unavailable: "could not be checked (this deployment has no signing key)",
  error: "could not be checked",
};
const ago = (secs) => (secs < 90 ? `${Math.max(0, Math.round(secs))} seconds` : secs < 5400 ? `${Math.round(secs / 60)} minutes` : `${(secs / 3600).toFixed(1)} hours`);

// Takes the pass out of the fields (it is never shown in an email). "" when none was sent.
function takePass(f) {
  const t = typeof f[PASS_FIELD] === "string" ? f[PASS_FIELD].trim().slice(0, 200) : "";
  delete f[PASS_FIELD];
  return t;
}

// ---------------------------------------------------------------- Turnstile: FAIL-OPEN (v5.3; tiers since v5.6)
// The dedicated Invisible widget (TS_SITEKEY, or CONTACT_TURNSTILE_SITEKEY) + CONTACT_TURNSTILE_SECRET. Nothing here can
// refuse, delay storage of, or drop an inquiry: a missing, expired, reused or invalid token, a blocked script, a
// Cloudflare outage, wrong keys or a hostname/action mismatch all just mean "not verified" (Tier 2, or individual
// while Tier 2 is off), and the inquiry is stored like any other.
// "on" = the secret and a site key are set and CONTACT_TURNSTILE is not an off word; "incomplete" = CONTACT_TURNSTILE=on
// without them (every inquiry "not verified", delivered individually); "off" otherwise.
function tsSitekey(env) { return String((env && env.CONTACT_TURNSTILE_SITEKEY) || TS_SITEKEY || "").trim(); }
function tsMode(env) {
  const m = String((env && env.CONTACT_TURNSTILE) || "").trim().toLowerCase();
  if (CONFIRM_OFF.has(m)) return "off";
  const keys = !!(env && env.CONTACT_TURNSTILE_SECRET && tsSitekey(env));
  if (keys) return "on";
  return m === "on" ? "incomplete" : "off";
}

// What the page reports about its widget (v5.6; observation only, read for the failover): state = idle | cfg-pending |
// cfg-failed | off | loading | load-failed | waiting | token | expired | error | timeout | unsupported | interactive;
// err = the widget's error code. Taken out of the fields (never shown as "Other fields"). null when the page sent none.
function takeTsClient(f) {
  const state = String(f.ts_state || "").trim().toLowerCase();
  const err = String(f.ts_err || "").trim();
  delete f.ts_state;
  delete f.ts_err;
  const out = { state: /^[a-z-]{2,20}$/.test(state) ? state : "", err: /^[0-9A-Za-z_-]{1,12}$/.test(err) ? err : "" };
  return out.state || out.err ? out : null;
}

// Takes the token out of the fields (it is never stored or shown). "" when none was sent.
function takeToken(f) {
  let t = "";
  for (const k of TS_FIELDS) {
    if (!t && typeof f[k] === "string" && f[k].trim()) t = f[k].trim();
    delete f[k];
  }
  return t;
}

// What we know without asking Cloudflare: null while a token still has to be checked.
function tsKnown(env, token) {
  const m = tsMode(env);
  if (m === "off") return { s: "off", codes: [] };
  if (m === "incomplete") return { s: "error", codes: ["not-configured"] };
  return token ? null : { s: "missing", codes: [] };
}

// The siteverify idempotency key for a submission: the page's submission_id itself when it is a UUID, otherwise a UUID
// made from it (SHA-256), so a retried POST of the same submission re-checks its token without "duplicate".
async function tsIdem(idem) {
  idem = String(idem || "");
  if (UUID.test(idem)) return idem;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(idem)) return "";
  try {
    const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pls-ts-idem:" + idem))).slice(0, 16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  } catch (e) { return ""; }
}

// Resolves (never rejects) to { s: "verified" | "failed" | "error" | "timeout", codes, config? }. "failed" = Cloudflare
// rejected the token (expired, reused, invalid, another site or form): people cause this too, so it is never treated
// as proof of automation. "error"/"timeout" = it could not be checked (our keys, Cloudflare trouble, slowness);
// config: true = Cloudflare refused OUR secret (every check would fail: an immediate failover).
async function verifyTurnstile(env, token, idem, host) {
  if (token.length > 2048) return { s: "failed", codes: ["token-too-long"] };
  const body = { secret: env.CONTACT_TURNSTILE_SECRET, response: token };
  const key = await tsIdem(idem);
  if (key) body.idempotency_key = key;                       // a retried POST re-checks its token without "duplicate"
  // remoteip is deliberately not sent: relays, mobile carriers and office proxies change it between widget and POST.
  let r, j;
  try {
    r = await timedFetch(TS_VERIFY, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      envNum(env, "CONTACT_TURNSTILE_TIMEOUT_MS", TS_TIMEOUT_MS));
  } catch (e) { return { s: e && e.name === "AbortError" ? "timeout" : "error", codes: ["network"] }; }
  try { j = await r.json(); } catch (e) { return { s: "error", codes: ["http-" + r.status] }; }
  const codes = Array.isArray(j && j["error-codes"]) ? j["error-codes"].map((c) => String(c).slice(0, 40)).slice(0, 4) : [];
  if (!j || j.success !== true) {
    // Cloudflare's documented codes: missing-/invalid-input-secret (our key), bad-request (our request) and
    // internal-error (Cloudflare) = could not be checked; missing-/invalid-input-response and timeout-or-duplicate
    // (the visitor's token) = failed. Anything new or no code at all = could not be checked.
    const known = /^(?:missing-input-response|invalid-input-response|timeout-or-duplicate)$/;
    const config = codes.some((c) => /^(?:missing|invalid)-input-secret$/.test(c));
    if (config) return { s: "error", codes, config: true };
    return { s: codes.length && codes.every((c) => known.test(c)) ? "failed" : "error", codes };
  }
  if (!TS_TEST_SECRET.test(String(env.CONTACT_TURNSTILE_SECRET))) {
    const h = String(j.hostname || "").toLowerCase(), me = String(host || "").toLowerCase();
    if (!(h === me || (PROD_HOSTS.has(h) && PROD_HOSTS.has(me)))) return { s: "failed", codes: ["hostname-mismatch"] };
    if (String(j.action || "") !== TS_ACTION) return { s: "failed", codes: ["action-mismatch"] };
  }
  return { s: "verified", codes: [] };
}

// ---------------------------------------------------------------- routing (v5.3; CONTACT_ROUTE)
// "off": every inquiry is delivered individually (the v5.2 behaviour, with the flood hold).
// "signature": only submissions matching a verified campaign signature go to the suspected-automated digest.
// The broader "on" mode (also a likely-automated verdict) was RETIRED on 2026-12-18 after the false-positive
// validation (tests/contact.test.mjs, "FALSE-POSITIVE VALIDATION"): "on" now means "signature". Widening routing
// beyond verified signatures needs the owner's approval and its own validation first.
// The switch is the owner's emergency stop, so every plain way of saying "off" stops it; unset or anything else
// means ROUTE_DEFAULT (code, released and rolled back like any change).
// ON since REL-20261218-E (owner's approval of 2026-12-18, section 2, after the section 3 validation). Rollback =
// revert the commit that set this (CONVENTIONS.md), or CONTACT_ROUTE=off in Cloudflare Pages + redeploy.
const ROUTE_DEFAULT = "signature";
const ROUTE_OFF = new Set(["off", "0", "false", "no", "none", "disabled", "disable"]);
function routeMode(env) {
  const m = String((env && env.CONTACT_ROUTE) || "").trim().toLowerCase();
  if (ROUTE_OFF.has(m)) return "off";
  if (m === "signature" || m === "on") return "signature";
  return ROUTE_DEFAULT;
}

// v5.6: is Tier 2 (the review digest) running? Only while Turnstile is on, CONTACT_REVIEW is not off, the database
// switch is not off and no failover is running. rows = the contact_state rows 'switch:review' and 'ts-failover:<host>'
// (readSwitches); null = they could not be read (then the env switches decide). Returns { on, why }.
const REVIEW_SWITCH = "switch:review";
function reviewState(env, rows, now, hostc) {
  const m = tsMode(env);
  if (m !== "on") return { on: false, why: "turnstile-" + m };
  if (CONFIRM_OFF.has(String((env && env.CONTACT_REVIEW) || "").trim().toLowerCase())) return { on: false, why: "env" };
  for (const r of rows || []) {
    if (r.k === REVIEW_SWITCH && CONFIRM_OFF.has(String(r.v || "").trim().toLowerCase()) && Number(r.exp) > now) return { on: false, why: "switch" };
    if (r.k === "ts-failover:" + hostc && Number(r.exp) > now) return { on: false, why: "failover", detail: String(r.v || "").slice(0, 60) };
  }
  return { on: true, why: "on" };
}
function switchesStmt(d, hostc) {
  return d.prepare("SELECT k, v, exp FROM contact_state WHERE k IN (?1, ?2)").bind(REVIEW_SWITCH, "ts-failover:" + hostc);
}
async function readSwitches(env, d, hostc) {
  try { const r = await inTime(switchesStmt(d, hostc).all(), env); return (r && r.results) || []; } catch (e) { return null; }
}

// "A" (TIER 1) = Turnstile-verified with no strong automated signs (individual, immediate; the only confirmation-
// eligible category). "R" (TIER 2, v5.6) = not verified while Tier 2 runs (stored, then listed in the 15-minute
// [REVIEW REQUIRED] digest; never with the spam digest). "C" (TIER 3) = a validated campaign signature, whatever
// Turnstile said (a signature is a high-confidence spam indicator, so a verified submission with one is not Tier 1;
// stored, then listed in the suspected-automated digest; never discarded). Until v5.5 a Turnstile-verified submission,
// a staff test and a staging submission were never "C". "B" = everyone else and
// the default whenever anything is uncertain or unavailable: a verified submission with strong automated signs, and
// every unverified one while Tier 2 is off (individual, immediate, as v5.5).
// C needs routing on, a working pattern check and a campaign signature in the submission itself (any kind: a staff
// test can check the digest; tests and staging stay labelled and are never counted). Never on its own: a missing or
// failed token, location, network, VPN, timing, missing JavaScript, a short or blank message, unusual names, personal
// email providers, missing optional fields, or any other automated sign (owner's approvals of 2026-12-18, section 2,
// and 2026-12-19, section 2: "A failed Turnstile verification alone must never qualify an inquiry for Tier 3").
// ts = null while a token is still being checked: then neither A nor R yet (decided once the check is done).
// rv = reviewState(): R only while it is on.
function categorize(env, s, kind, ts, shadow, rv) {
  const verified = !!ts && ts.s === "verified";
  const sh = shadow && shadow.verdict !== "unavailable" && Array.isArray(shadow.reasons) ? shadow : null;
  const mode = routeMode(env);
  if (mode !== "off" && sh && sh.reasons.some((r) => String(r).startsWith("known-campaign:"))) return { cat: "C", why: "campaign-signature", mode };
  if (verified) return sh && sh.verdict === "likely-automated" ? { cat: "B", why: "verified-with-automated-signs", mode } : { cat: "A", why: "verified", mode };
  if (ts && rv && rv.on) return { cat: "R", why: "unverified:" + ts.s, mode };
  return { cat: "B", why: ts ? ts.s : "pending", mode };
}

// ---------------------------------------------------------------- Turnstile failover (v5.6)
// Signs that Turnstile itself is failing (never a visitor's own token, and never a bot's doing on its own):
//   "config" (an immediate failover): Cloudflare refuses our secret; or a browser that used the form page (a valid
//     pass) reports a configuration error (110100 / 110110 invalid site key, 110200 domain not authorised, 4000xx
//     invalid parameters or a disabled site key).
//   "outage" (a failover at GOV.failoverAfter in one clock hour): siteverify unreachable, slow, failing or answering
//     garbage; in a browser with a valid pass, the widget not loading (blocked or down: 200500, or its script failing)
//     or its token refused as invalid.
// While a failover runs (GOV.failoverFor, renewed by every new sign), unverified inquiries go out individually again.
const TS_CONFIG_CLIENT = /^(?:110100|110110|110200|4000\d\d)$/;
function tsTrouble(s, ts) {
  if (ts && ts.s === "error" && (ts.codes || []).includes("not-configured")) return null;     // "incomplete": Tier 2 is off anyway
  if (ts && ts.s === "error" && ts.config) return { kind: "config", code: String((ts.codes || [])[0] || "secret") };
  if (ts && (ts.s === "error" || ts.s === "timeout")) return { kind: "outage", code: ts.s === "timeout" ? "timeout" : String((ts.codes || [])[0] || "error") };
  const c = s.tsc || {};
  if (s.pass && s.pass.s === "ok") {
    if (TS_CONFIG_CLIENT.test(c.err || "")) return { kind: "config", code: "widget-" + c.err };
    if (c.state === "load-failed" || c.err === "200500") return { kind: "outage", code: "widget-" + (c.err || "load-failed") };
    if (ts && ts.s === "failed" && (ts.codes || []).includes("invalid-input-response")) return { kind: "outage", code: "token-refused" };
  }
  return null;
}

// Records a sign; returns true when a failover is (now) running. running = one was already running (it is renewed;
// only a new one is logged and counted; the alert repeats at most every GOV.failoverAlert while it lasts). Never throws.
async function noteTrouble(ctx, d, s, t, running) {
  const { env } = ctx;
  let trip = t.kind === "config";
  try {
    if (!trip) {
      const r = await inTime(metricStmt(d, s.hostc, "tsx:" + (Math.floor(s.now / 3600) % 24)).first(), env, 1500);
      trip = (Number(r && r.n) || 0) >= GOV.failoverAfter;
    }
    metricLater(ctx, d, s.hostc, `s:ts_trouble:${t.kind}:${t.code}`);
    if (!trip) return false;
    await inTime(d.prepare("INSERT INTO contact_state (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE " +
      "SET v = excluded.v, exp = MAX(contact_state.exp, excluded.exp)").bind("ts-failover:" + s.hostc, `${t.kind}:${t.code}`, s.now + GOV.failoverFor).run(), env, 1500);
    if (!running) {
      log({ outcome: "ts-failover", why: t.kind, code: t.code });
      metricLater(ctx, d, s.hostc, "s:ts_failover:" + t.kind);
    }
    later(ctx, failoverAlert(env, d, s.hostc, t));
  } catch (e) {}
  return trip;
}

async function failoverAlert(env, d, hostc, t) {
  try {
    if (!mailConfigured(env) || !(await claimState(env, d, "alert:ts-failover:" + hostc, GOV.failoverAlert))) return;
    const what = t.kind === "config"
      ? `Cloudflare Turnstile is not set up correctly (${esc(t.code)}): ${t.code.startsWith("widget-")
        ? "a visitor's browser reported that the widget's site key is invalid or not allowed on this domain"
        : "Cloudflare refused the secret key (CONTACT_TURNSTILE_SECRET)"}.`
      : `Cloudflare Turnstile checks are failing (${esc(t.code)}): Cloudflare did not answer, answered with an error, or the widget did not load in visitors' browsers.`;
    const token = await graphToken(env);
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[ALERT] Turnstile verification problem: website inquiries are being delivered individually — Pro Link Systems Website`,
      `<p>${what}</p><p><strong>No inquiry is lost or refused.</strong> For the next ${GOV.failoverFor / 3600} hours (longer while the problem ` +
      `lasts) inquiries that could not be verified are emailed to info@ one by one, as before Turnstile, instead of in the 15-minute ` +
      `[REVIEW REQUIRED] digest; anything already waiting for that digest goes out now. Confirmed automated campaigns still go to the ` +
      `[SPAM DIGEST]. Visitor confirmation emails need a verified visitor, so few or none go out meanwhile.</p>` +
      `<p>To check: Cloudflare dashboard → Turnstile → the "prolinksystems.com lead forms" widget (hostnames prolinksystems.com and ` +
      `www.prolinksystems.com; mode Invisible), the CONTACT_TURNSTILE_SECRET value in Pages → Settings → Variables and Secrets, and ` +
      `www.cloudflarestatus.com. Nothing else changes automatically; it switches back by itself once checks work again. To switch ` +
      `Turnstile off entirely: CONTACT_TURNSTILE = off in Pages (Production) and redeploy.</p>`);
  } catch (e) {}
}

// Was this email address used in another submission of the last 24 hours (the pattern check's lookup)? null = unknown.
function repeatTargetOf(f, reach, recent) {
  if (!reach.emailOk) return false;
  if (!Array.isArray(recent)) return null;
  const me = String(f.email).trim().toLowerCase();
  return recent.some((r) => String(r.e || "").trim().toLowerCase() === me);
}

// Resolves to `p`'s value, or to `fallback` after `ms` (never rejects).
function bounded(p, ms, fallback) {
  let t;
  return Promise.race([Promise.resolve(p).catch(() => fallback), new Promise((r) => { t = setTimeout(() => r(fallback), ms); })])
    .finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------- pattern check (2026-12-18)
// Records what a stricter, multi-signal classifier says. With CONTACT_ROUTE off (the default) nothing reads the
// verdict to decide anything; with routing on, categorize() above may send the clearest cases to the digest.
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
// Campaigns verified in the D1 records of 2026-12-16..18 (C:\Googleads\ads\BOT_MITIGATION_2026-12-18.md). Both put
// their marker in the NAME fields, so only the name, company and phone fields are read: a prospect quoting scammers
// in a message ("calls from a scam service 24/7") never matches (false-positive validation of 2026-12-18, case E3).
// v5.6 (owner's approval of 2026-12-19, section 3): three more, from the review of every individual info@
// notification of 2026-12-19. These exact rules were run (read-only) over all 407 production records stored
// 2026-12-16 19:41 to 2026-12-20 03:55 UTC: 45 matches (xrumer-defaults 32, link-in-name 7, leadgen-template 6; the 6
// scam-service records also carry a link in the name), every one an automated campaign; no staff test or form-page
// visitor matched, and the 8 genuine inquiries of Jul-Sep 2026 (tests, FP_HISTORICAL) never do. They catch 14 of the
// 17 individual notifications of 2026-12-19 (the other 3 were sales pitches). Each needs the campaign's own
// combination, never one ordinary trait:
//   xrumer-defaults: a big-brand placeholder company ("google") + a link in the message + either the same single word
//     as first AND last name, or forum/HTML link markup: the defaults of a link-spam tool (casino, darknet, pharma).
//   link-in-name: a full link (http:// or https://) pasted into the first or last name (the "$3k PROMOCODE" lure). A
//     bare "www.…" there does not count: real prospects type their web address into odd fields (case I12, below).
//   leadgen-template: a lead-generation mailer's opt-out link ("unsubscribe.aspx?d=") in the message.
// A company field holding a web address (a real prospect's habit: false-positive case I12), "Google" as a freelancer's
// company with no link (case E5), or one link to the visitor's own site (case E2) never match.
const SIGNATURES = [
  ["tefgm", (f) => /[a-z]TefGM$/.test(f.first_name) || /[a-z]TefGM$/.test(f.last_name)],
  ["scam-service", (f) => /myxa\.cc|SCAM SERVICE 24\/7/i.test([f.first_name, f.last_name, f.company, f.phone].join(" "))],
  ["xrumer-defaults", (f) => {
    const first = String(f.first_name || "").trim(), last = String(f.last_name || "").trim(), msg = String(f.message || "");
    return FILLER_COMPANY.test(String(f.company || "").trim()) && /https?:\/\/|www\./i.test(msg)
      && ((first.length >= 4 && !/\s/.test(first) && first.toLowerCase() === last.toLowerCase()) || MARKUP_LINK.test(msg));
  }],
  ["link-in-name", (f) => /https?:\/\//i.test(String(f.first_name || "")) || /https?:\/\//i.test(String(f.last_name || ""))],
  ["leadgen-template", (f) => /unsubscribe\.aspx\?d=/i.test(String(f.message || ""))],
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
const TS_TEXT = { verified: "verified",
  missing: "not verified: no token (the check did not run in the browser: a blocked script, no JavaScript, privacy tools, or an automated sender)",
  failed: "not verified: Cloudflare did not accept the token (expired, already used, or from another page)",
  error: "not verified: the check could not be done (Cloudflare unavailable, or the keys are not set up)",
  timeout: "not verified: Cloudflare did not answer in time", pending: "not verified: the check did not finish" };
// v5.6: why an unverified inquiry was delivered individually instead of in the review digest.
const REVIEW_OFF_TEXT = { env: "the review digest is switched off (CONTACT_REVIEW)", switch: "the review digest is switched off (database switch)",
  failover: "Turnstile itself is failing right now (automatic failover; see the [ALERT] email)", "no-db": "the database was unavailable",
  "turnstile-incomplete": "Turnstile is only partly set up (CONTACT_TURNSTILE=on without its keys)" };
// Each stored record keeps its own text fingerprint (payload.shadow.t), so this lookup reads no message text.
// v5.5 (R8): "+hostc" (the same comparison) keeps SQLite on the date index, newest first, stopping after 100 rows;
// with "hostc" it chose the host index, read every kept record and sorted them (about 500 rows a submission at 12/19).
const SQL_RECENT = "SELECT iph, json_extract(payload, '$.f.email') AS e, json_extract(payload, '$.f.phone') AS ph, " +
  "json_extract(payload, '$.f.first_name') AS fn, json_extract(payload, '$.f.last_name') AS ln, " +
  "json_extract(payload, '$.shadow.t') AS t FROM inquiry WHERE +hostc = ?1 AND created > ?2 ORDER BY created DESC LIMIT 100";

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

// A short fingerprint (FNV-1a) of the template: compared, never reversed; purged with the payload.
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
  return { v: SHADOW_V, verdict, score, kinds, content: capped.content, identity: capped.identity, reasons, lookup: o.lookup, t };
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

// v5.5 (R8): one PARTIAL index (D1 supports them) for the per-network count: it holds only the rows that count for it,
// so a campaign sending thousands an hour from one network (its rows go to the digest and are left out of the index)
// no longer makes each new submission read all of that network's rows. It costs about 2 rows written per other
// submission (added when stored, removed by the purge; rewritten when a confirmation's outcome is recorded) and none
// for campaign rows: D1's free plan allows 50 times fewer rows written than read a day, so no other index is added
// (the purge reads by date instead, see sweep) and no statement assigns confirm without a change (see digest).
// Created in the background by the sweep, apart from SCHEMA: if this database refused it, every query still works and
// gives the same results (reading more rows), and the next isolate tries again.
const EXTRA_INDEXES = [
  "CREATE INDEX IF NOT EXISTS inquiry_iph_open ON inquiry (iph, created, confirm) " +
    "WHERE iph IS NOT NULL AND (confirm IS NULL OR confirm <> 'skipped:spam-digest')",
];
const extraTried = new WeakSet();   // per isolate and database binding
async function extraIndexes(env, d) {
  if (extraTried.has(d)) return;
  extraTried.add(d);
  try { await inTime(d.batch(EXTRA_INDEXES.map((s) => d.prepare(s))), env, 15000); }
  catch (e) { log({ outcome: "error", reason: "extra-indexes", detail: String((e && e.message) || e).slice(0, 80) }); }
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

// ---------------------------------------------------------------- usage meter (v5.5, R2)
// Per isolate and UTC day: requests this Function handled, D1 rows read and written (from each answer's meta), and
// uses of the direct-email fallback. Added to the day's counters (keys "db:...", for the whole database, whichever
// host asked) once an hour, every 15 minutes while heavy use is waiting (METER_SOON), and at once after a fallback,
// always in the background: about 75 rows written a day per isolate in normal traffic, at most about 300 in a flood.
// A lower bound (an isolate can stop before it adds its last figures), used only for warnings: it never refuses,
// delays or changes anything else.
// Kept per database binding (one in production; a different binding, as in the tests, starts afresh).
let meter = null;
function meterOf(env) { return meterFor((env && env.CONTACT_DB) || null); }
function meterFor(db) {
  if (!meter || meter.db !== db) meter = { db, days: new Map(), size: 0, sizeSent: 0, at: 0, tried: 0, busy: false };
  return meter;
}
function usageOn(m, now) {
  const day = Math.floor((now || nowSec()) / 86400);
  let u = m.days.get(day);
  if (!u) { u = { req: 0, r: 0, w: 0, fb: 0, fbx: 0 }; m.days.set(day, u); }
  return u;
}
function meterD1(db, res) {
  try {
    const x = res && res.meta;
    if (x) {
      const m = meterFor(db), u = usageOn(m);
      u.r += Number(x.rows_read) || 0;
      u.w += Number(x.rows_written) || 0;
      if (Number(x.size_after) > 0) m.size = Number(x.size_after);
    }
  } catch (e) {}
  return res;
}
const SQL_GAUGE = "INSERT INTO contact_metric (day, k, n) VALUES (?1, ?2, ?3) ON CONFLICT(day, k) DO UPDATE SET n = MAX(n, excluded.n)";
const USAGE_KEYS = [["req", "cap:req"], ["r", "cap:d1r"], ["w", "cap:d1w"], ["fb", "s:fallback:direct"], ["fbx", "s:fallback:refused"]];
// Never throws; what could not be added is kept for the next try (at most one try a minute while D1 fails).
async function flushUsage(env, d, force) {
  const m = meterOf(env);
  if (!d || m.busy) return;
  const now = nowSec();
  const fallback = [...m.days.values()].some((u) => u.fb || u.fbx);
  const heavy = [...m.days.values()].some((u) => u.w >= METER_SOON.w || u.r >= METER_SOON.r || u.req >= METER_SOON.req);
  if (!force && now - m.tried < 60) return;
  if (!force && !fallback && now - m.at < (heavy ? METER_SOON.gap : METER_FLUSH)) return;
  m.busy = true;
  m.tried = now;
  try {
    const stmts = [], taken = [];
    for (const [day, u] of m.days) {
      const t = { ...u };
      for (const [f, k] of USAGE_KEYS) if (t[f] > 0) stmts.push(d.prepare(SQL_METRIC).bind(day, "db:" + k, t[f]));
      taken.push([day, t]);
    }
    const size = m.size;
    if (size > 0 && size !== m.sizeSent) stmts.push(d.prepare(SQL_GAUGE).bind(Math.floor(now / 86400), "db:cap:size", size));
    if (stmts.length) {
      await inTime(ready(d), env);
      await inTime(d.batch(stmts), env);
    }
    const today = Math.floor(now / 86400);
    for (const [day, t] of taken) {
      const u = m.days.get(day);
      if (!u) continue;
      for (const [f] of USAGE_KEYS) u[f] = Math.max(0, u[f] - t[f]);
      if (day < today && USAGE_KEYS.every(([f]) => !u[f])) m.days.delete(day);
    }
    m.sizeSent = size;
    m.at = now;
  } catch (e) {
    // kept for the next try
  } finally { m.busy = false; }
}
// Counts one request and, now and then, adds the figures (background).
function meterRequest(ctx) {
  try {
    usageOn(meterOf(ctx && ctx.env)).req++;
    const d = d1(ctx && ctx.env);
    if (d) later(ctx, flushUsage(ctx.env, d));
  } catch (e) {}
}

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

// v5.7: what a visitor typed is shown in OUR internal emails without working links ("hxxps://example[.]com"): a mail
// filter judges an email by its links, and one bad link could otherwise make it remove a whole digest, or the message of a
// genuine customer asking about a suspicious link. Nobody can click one by mistake either. Only the display changes:
// the stored submission keeps the original text; the email address and phone number to reply to are never touched.
// Linear in the length of the text (each "@" is looked at with a bounded neighbourhood), whatever is typed.
const ADDRESS = /^[\p{L}\p{N}_.+%'-]{1,64}@[\p{L}\p{N}_-]{1,63}(?:\.[\p{L}\p{N}_-]{1,63}){1,8}$/u;
const ADDRESS_CHAR = /[\p{L}\p{N}_.+%'-]/u;
function noLinks(s) {
  return s.replace(/\bhttp(s?):\/\//gi, "hxxp$1://").replace(/\b(?!hxxps?:)([a-z][a-z0-9+-]{1,20}):\/\//gi, "$1[:]//")
    .replace(/([\p{L}\p{N}-])\.(?=(?:\p{Ll}{2,24}|\p{Lu}{2,24}|xn--[a-z0-9-]{2,59})(?![\p{L}\p{N}]))/gu, "$1[.]");
}
function plain(v) {
  const s = String(v == null ? "" : v);
  let out = "", at = 0;
  for (let i = s.indexOf("@"); i >= 0; i = s.indexOf("@", Math.max(i + 1, at))) {
    let a = i, b = i + 1;
    while (a > at && i - a < 64 && ADDRESS_CHAR.test(s[a - 1])) a--;
    while (b < s.length && b - i < 255 && ADDRESS_CHAR.test(s[b])) b++;
    while (b > i + 1 && /[.+%'-]/.test(s[b - 1])) b--;               // the full stop after an address isn't part of it
    // An address inside a link ("https://name@host/...") is part of the link, not somebody's address.
    const link = /[/\\]/.test(s.charAt(a - 1)) || (/[/\\:?#]/.test(s.charAt(b)) && /\S/.test(s.charAt(b + 1)));
    if (!link && ADDRESS.test(s.slice(a, b))) { out += noLinks(s.slice(at, a)) + s.slice(a, b); at = b; }
  }
  return out + noLinks(s.slice(at));
}
// Where a visitor came from: our own pages and the usual search engines and networks stay as they are (the text after our
// own address is still checked); any other address is shown without a working link.
const OUR_SITE = /^https:\/\/(?:www\.)?prolinksystems\.com(?=[/?#]|$)/i;
const USUAL_SITE = /^https?:\/\/(?:[a-z0-9-]{1,63}\.){0,4}(?:google|bing|duckduckgo|yahoo|linkedin|facebook|instagram|youtube|thomasnet)\.com\/?$/i;
function place(u) {
  const s = String(u == null ? "" : u), own = (s.match(OUR_SITE) || [""])[0];
  return USUAL_SITE.test(s) ? s : own + plain(s.slice(own.length));
}
// A digest shows the first part of a long message and says so (v5.7); the whole text stays in the database (PURGE_AFTER).
function digestText(m, max) {
  const s = String(m == null ? "" : m).trim();
  return `<div style="white-space:pre-wrap;color:#333;margin-top:4px">${esc(plain(clip(s, max)))}</div>` +
    (s.length > max ? `<div style="color:#888;font-size:12px">Shortened: the first ${max} of ${s.length} characters.</div>` : "");
}
const LINK_NOTE = `<p style="color:#888;font-size:12px">Links are written as hxxp and [.] on purpose, so that nobody opens one by mistake and ` +
  `the mail filter leaves this email alone. Don't open links from people you don't know.</p>`;
const linkNote = (html) => (/hxxps?:\/\/|\[\.\]|\[:\]\/\//.test(html) ? LINK_NOTE : "");

function pt(sec) {
  try {
    return new Date(sec * 1000).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit" }) + " PT";
  } catch (e) { return new Date(sec * 1000).toISOString(); }
}

function confirmationHtml(ref) {
  // The prior EmailJS confirmation design, with NOTHING the visitor typed in it (v5.3): it goes to whatever address
  // was entered, so no name, company or other field is echoed (bots put advertising in name fields). Only our text
  // and the reference. NO LINKS of any kind (v5.4, owner's approval of 2026-12-18, section 4; a test checks it):
  // the phone number is plain text, and questions go by replying to this email.
  return `<table style="background:#f0f4f9;padding:40px 20px"><tbody><tr><td><table style="max-width:600px;width:100%"><tbody><tr><td style="background:#0b3d6b;border-radius:12px 12px 0 0;padding:36px 48px;text-align:center"><div style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.5px">PRO LINK SYSTEMS</div><div style="font-size:11px;color:rgba(255,255,255,0.6);margin-top:5px;letter-spacing:1.5px;text-transform:uppercase">Managed IT  ·  Cybersecurity  ·  Cloud</div></td></tr><tr><td style="background:#fff;padding:48px 48px 40px;border:1px solid #dde5f0;border-top:none"><div style="text-align:center;margin-bottom:28px">✓  Inquiry Confirmed</div><h1 style="font-size:24px;font-weight:800;color:#0d1117;margin:0 0 14px;letter-spacing:-0.5px">You're in good hands.</h1><p style="font-size:15px;color:#4a5568;line-height:1.7;margin:0 0 28px">Thank you for reaching out to Pro Link Systems. We've received your inquiry and a member of our team will contact you within <strong style="color:#0b3d6b">one business day</strong> to schedule your Free IT Consultation.</p><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 24px;margin-bottom:32px;text-align:center"><div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Confirmation Reference</div><div style="font-size:20px;font-weight:700;color:#0b3d6b;font-family:'Courier New',monospace;letter-spacing:3px">${esc(ref)}</div></div><div style="margin-bottom:36px"><div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#0d1117;margin-bottom:16px">What Happens Next</div><table><tbody><tr><td style="padding-bottom:14px"><table><tbody><tr><td style="vertical-align:top;padding-right:12px"><div style="width:26px;height:26px;background:rgba(11,61,107,0.08);border-radius:50%;text-align:center;line-height:26px;font-size:11px;font-weight:800;color:#0b3d6b">1</div></td><td style="font-size:13px;color:#4a5568;line-height:1.6;vertical-align:middle"><strong style="color:#1a202c">We review your inquiry.</strong> Your request is already with our team.</td></tr></tbody></table></td></tr><tr><td style="padding-bottom:14px"><table><tbody><tr><td style="vertical-align:top;padding-right:12px"><div style="width:26px;height:26px;background:rgba(11,61,107,0.08);border-radius:50%;text-align:center;line-height:26px;font-size:11px;font-weight:800;color:#0b3d6b">2</div></td><td style="font-size:13px;color:#4a5568;line-height:1.6;vertical-align:middle"><strong style="color:#1a202c">A specialist reaches out.</strong> Within 1 business day to schedule your Free IT Consultation.</td></tr></tbody></table></td></tr><tr><td><table><tbody><tr><td style="vertical-align:top;padding-right:12px"><div style="width:26px;height:26px;background:rgba(11,61,107,0.08);border-radius:50%;text-align:center;line-height:26px;font-size:11px;font-weight:800;color:#0b3d6b">3</div></td><td style="font-size:13px;color:#4a5568;line-height:1.6;vertical-align:middle"><strong style="color:#1a202c">We assess your needs.</strong> No obligation — just an honest conversation about your IT environment.</td></tr></tbody></table></td></tr></tbody></table></div><div style="text-align:center;margin-bottom:36px"><div style="display:inline-block;background:#0b3d6b;color:#fff;padding:14px 36px;border-radius:8px;font-size:14px;font-weight:700">Need Help Now?  1-800-890-6133</div></div><div style="height:1px;background:#e5eaf2;margin-bottom:24px"></div><p style="font-size:12px;color:#94a3b8;line-height:1.6;margin:0;text-align:center">If you did not submit this form, please disregard this email.<br />Questions? Reply to this email or call <strong style="color:#0b3d6b">1-800-890-6133</strong>.</p></td></tr><tr><td style="background:#0b3d6b;border-radius:0 0 12px 12px;padding:24px 48px;text-align:center"><p style="font-size:11px;color:rgba(255,255,255,0.5);margin:0;line-height:1.7">© 2026 Pro Link Systems, Inc.  ·  21241 Ventura Blvd, Woodland Hills, CA 91364<br />Southern California's trusted managed IT partner since 1999.</p></td></tr></tbody></table></td></tr></tbody></table>`;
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
  if (!p.reach || !p.reach.emailOk) b.push(banner("amber", `<strong>No usable email address</strong> was given${f.email ? ` (they typed "${esc(plain(clip(f.email, 80)))}")` : ""} — call them: <strong>${esc(plain(f.phone))}</strong>.`));
  else if (r.kind === "lead" && String(p.confirm || "").startsWith("skipped:") && p.confirm !== "skipped:disabled") {
    const why = String(p.confirm).slice(8);
    b.push(banner("amber", `<strong>No confirmation email was sent to this visitor</strong> (${esc(CONFIRM_TEXT[why] || why)}), so reply personally.`));
  }
  if (p.repeatOf) b.push(banner("grey", `The same message was sent earlier as Ref ${esc(p.repeatOf)}.`));
  const sh = p.shadow && typeof p.shadow === "object" ? p.shadow : null;
  const routed = p.routeMode === "signature" || p.routeMode === "on";
  const shadowLine = sh ? `<p style="margin-top:10px;color:#888;font-size:12px">Pattern check ${routed
    ? "(used only to send clear automated campaigns to the separate digest; this one was delivered individually)"
    : "(observation only, it changes nothing)"}: ` +
    `${esc(SHADOW_TEXT[sh.verdict] || sh.verdict)}${Array.isArray(sh.reasons) && sh.reasons.length ? " · " + esc(sh.reasons.join(", ")) : ""}</p>` : "";
  const ts = p.ts && typeof p.ts === "object" && p.ts.s !== "off" ? p.ts : null;
  // v5.6: an unverified one delivered individually says why it skipped the review digest (switched off, failover...).
  const offWhy = ts && ts.s !== "verified" && p.review && p.review !== "on" ? REVIEW_OFF_TEXT[p.review] || "" : "";
  const tsLine = ts ? `<p style="margin-top:6px;color:#888;font-size:12px">Cloudflare Turnstile (a confidence signal only, it never blocks an inquiry): ` +
    `${esc(TS_TEXT[ts.s] || ts.s)}${Array.isArray(ts.codes) && ts.codes.length ? " · " + esc(ts.codes.join(", ")) : ""}` +
    `${offWhy ? " · delivered individually because " + esc(offWhy) : ""}</p>` : "";
  // The notification goes out first and is never delayed by the confirmation's checks, so it cannot know the outcome.
  const dueLine = p.confirm === "pending" ? `<p style="margin-top:6px;color:#888;font-size:12px">Confirmation email: due to go to the ` +
    `visitor right after this notice, unless an outbound limit stops it (the ones that went are in info@ Sent Items).</p>` : "";
  const ps = p.pass && typeof p.pass === "object" ? p.pass : null;
  const passLine = ps ? `<p style="margin-top:6px;color:#888;font-size:12px">Form-page pass (decides only whether a confirmation email may go out; ` +
    `it never affects delivery): ${esc(PASS_TEXT[ps.s] || ps.s)}${ps.s === "ok" && Number.isFinite(ps.age) ? ` · issued ${esc(ago(ps.age))} before sending` : ""}` +
    `${ps.s === "ok" && ps.net === "changed" ? " · network changed since (normal for phones)" : ""}</p>` : "";
  if (p.cut) b.push(banner("grey", "Part of the message was longer than the form allows and was shortened (marked …[shortened])."));
  const others = otherFields(f).map(([k, v]) => [plain(k), plain(v)]);
  const name = plain((f.first_name + " " + f.last_name).trim()), company = plain(f.company), service = plain(f.interest), text = plain(f.message);
  const heading = r.kind === "suspected" ? "Possible spam — website inquiry" : "New website inquiry";
  return `<div style="font-family:system-ui,Arial,sans-serif;font-size:14px;color:#111">
<h2 style="margin:0 0 4px">${heading} — ${esc(name || "(no name given)")}</h2>
<p style="color:#666;margin:0 0 14px">Ref ${esc(r.ref)}${p.page ? " · from " + esc(p.page) : ""}${a.channel ? " · " + esc(a.channel) : ""} · received ${esc(pt(r.created))}</p>
${b.join("\n")}<table>${row("Name", name || "(not given)")}${row("Company", company)}${row("Email", plain(f.email) || "(not given)")}${row("Phone", plain(f.phone) || "(not given)")}${row("Service", service || "(not specified)")}</table>
${others.length ? `<p style="margin:16px 0 4px;color:#666">Other fields</p>
<table>${others.map(([k, v]) => row(k, v)).join("")}</table>
` : ""}<p style="margin:16px 0 4px;color:#666">Message</p>
<div style="white-space:pre-wrap;background:#f6f8fb;border:1px solid #e2e8f0;border-radius:6px;padding:12px 14px">${esc(text)}</div>
${linkNote([name, company, service, text, plain(f.email), plain(f.phone), ...others.flat()].join(" "))}<p style="margin:16px 0 4px;color:#666">How they found us</p>
<table>${row("Channel", a.channel || "unknown")}${a.landing_page ? row("Landed on", place(a.landing_page)) : ""}${a.first_referrer ? row("Came from", place(a.first_referrer)) : ""}${row("Form page", place(a.page_url || p.page))}${utm ? row("Campaign", plain(utm)) : ""}${a.gclid ? row("Google click id (gclid)", plain(a.gclid)) : ""}${a.gbraid ? row("Google click id (gbraid)", plain(a.gbraid)) : ""}${a.wbraid ? row("Google click id (wbraid)", plain(a.wbraid)) : ""}${a.msclkid ? row("Microsoft click id (msclkid)", plain(a.msclkid)) : ""}${a.ads_off ? row("Ad click id", "not kept: the visitor turned off advertising measurement (privacy choice or Global Privacy Control)") : ""}${a.location ? row("Location (approx.)", a.location) : ""}${row("Device", a.device || "")}</table>
${(a.gclid || a.gbraid || a.wbraid) && r.kind === "lead" ? `<p style="margin-top:10px;color:#666;font-size:12px">Ads lead-quality loop: when this lead qualifies (or becomes a client), record it with this click id in the war room <em>ads/lead_ledger.csv</em> (or tell Claude) so Google Ads learns which clicks produce real business.</p>` : ""}
${shadowLine}${tsLine}${passLine}${dueLine}<p style="margin-top:16px;color:#666;font-size:12px">${p.reach && p.reach.emailOk ? `Reply directly to reach the sender (${esc(plain(f.email))}).` : "There is no address to reply to: use the phone number."}</p></div>`;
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
  // v5.7: every email that carries an inquiry leaves a second copy in Sent Items, so it can still be read there if the
  // delivered one is ever removed from the inbox (by a mail filter, or by mistake).
  return { message: msg, saveToSentItems: true };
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

// keep (v5.7): a second copy in Sent Items, for the digests (they carry inquiries); alerts need none.
async function sendAlert(env, token, subject, html, keep) {
  const from = env.SEND_FROM;
  await sendMail(token, from, { message: {
    subject, body: { contentType: "HTML", content: `<div style="font-family:system-ui,Arial,sans-serif;font-size:14px;color:#111">${html}</div>` },
    toRecipients: [{ emailAddress: { address: env.LEAD_NOTIFY || from } }],
    from: { emailAddress: { address: from, name: "Pro Link Systems Website" } },
  }, saveToSentItems: !!keep });
}

// ---------------------------------------------------------------- delivery (inline, retries, digests)
function backoff(attempts) { return RETRY[Math.min(Math.max(attempts, 1) - 1, RETRY.length - 1)]; }

// One delivery attempt for a claimed row (status "sending", lease held): the notification, then the visitor
// confirmation. Never throws. Returns { ok, error, confirm } (confirm = the confirmation's outcome when one was due).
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
    const outcome = await confirmVisitor(env, d, r, p, now, token);
    if (d) {
      try {
        await inTime(d.batch([
          d.prepare("UPDATE inquiry SET confirm = ?2 WHERE ref = ?1").bind(r.ref, outcome),
          metricStmt(d, r.hostc || "prod", "s:confirmation:" + outcome),
        ]), env);
      } catch (e) {}
    }
    return { ok: true, confirm: outcome };
  }
  return { ok: true, confirm: p.confirm };
}

// The visitor confirmation email, after the notification. OUTBOUND safeguards only (owner's approval of 2026-12-18,
// sections 4-5): they never touch how an inquiry is accepted, stored or delivered to the team, and never delay it
// (the notification has already gone).
//   - "pass" mode: a valid pass, used once (claimed here); no strong automated signs; not in the digest.
//   - Never more than 2 hours late; never to an address used in another submission of the last 24 hours (strict
//     modes: also when that can't be checked), except our own domain.
//   - Per UTC day: 1 per address (strict modes; 2 in "on" mode), 2 per sending network, 3 per company email domain
//     (personal-mailbox providers excepted), CONTACT_CONFIRM_DAY_MAX (10) across all visitors.
//   - PAUSES, each with one [ALERT] to info@: more than CONTACT_CONFIRM_HOUR_MAX (3) due in one clock hour (6 hours);
//     the daily limit reached (24 hours); Microsoft 365 refusing one with HTTP 403 or 429 (24 hours); a second failed
//     one in a UTC day (24 hours). One failure (e.g. a mistyped address) pauses nothing. Turnstile is never switched
//     on automatically: escalating is the owner's decision.
// Tests and staging go to @prolinksystems.com only and don't count against the shared limits. Returns the outcome:
// "sent", "failed" or "skipped:<why>". Never throws.
async function confirmVisitor(env, d, r, p, now, token) {
  const mode = confirmMode(env);
  const hostc = r.hostc || "prod";
  if (mode === "off") return "skipped:disabled";          // e.g. stored while on, delivered after it was turned off
  if (p.cat === "C") return "skipped:spam-digest";
  if (p.cat === "R") return "skipped:review";
  if (needsPass(mode) && !(p.pass && p.pass.s === "ok" && p.pass.n)) return "skipped:no-pass";
  if (mode === "verified" && (p.cat !== "A" || !p.autoOk)) return "skipped:unverified";
  if (mode === "pass-verified" && p.cat !== "A") return "skipped:unverified";
  if (mode === "script" && !pageScriptRan(p.f)) return "skipped:no-script";
  if ((mode === "script" || needsPass(mode)) && !p.autoOk) return "skipped:auto-signs";
  if (now - r.created > CONFIRM_LATE) return "skipped:late";
  const own = /@prolinksystems\.com$/i.test(p.f.email);
  if (!own && (p.repeatTarget === true || (strictConfirm(mode) && p.repeatTarget !== false))) return "skipped:repeat-target";
  if (!d) return "skipped:store-unavailable";
  const shared = r.kind === "lead" || r.kind === "suspected";
  const domain = String(p.f.email.split("@").pop() || "").toLowerCase();
  const company = !FREEMAIL.has(domain);
  let outcome = "sent";
  try {
    if (needsPass(mode) && !(await claimState(env, d, "pass:" + p.pass.n, PASS_TTL + 3600))) return "skipped:pass-reused";
    const stmts = [metricStmt(d, hostc, "confirm-addr:" + (await sha("to:" + p.f.email.toLowerCase())))];
    if (shared) {
      stmts.push(metricStmt(d, hostc, "gov:confirm_try"), metricStmt(d, hostc, "confirm-hour:" + (Math.floor(now / 3600) % 24)),
        d.prepare("SELECT exp FROM contact_state WHERE k = ?1").bind("confirm-pause:" + hostc),
        metricStmt(d, hostc, "confirm-net:" + (r.iph || "none")),
        metricStmt(d, hostc, "confirm-dom:" + (company ? await sha("dom:" + domain) : "personal")));
    }
    const res = await inTime(d.batch(stmts), env);
    const n = (i) => Number((rowsOf(res, i)[0] || {}).n) || 0;
    const pause = shared ? rowsOf(res, 3)[0] : null;
    if (n(0) > (strictConfirm(mode) ? 1 : GOV.confirmPerAddress)) outcome = "skipped:address-cap";
    else if (pause && Number(pause.exp) > now) outcome = "skipped:paused";
    else if (shared && n(1) > envNum(env, "CONTACT_CONFIRM_DAY_MAX", GOV.confirmDay)) {
      outcome = "skipped:day-cap";
      await pauseConfirmations(env, d, hostc, now, token, "day-cap", GOV.confirmLongPause, n(1) - 1);
    } else if (shared && n(2) > envNum(env, "CONTACT_CONFIRM_HOUR_MAX", GOV.confirmHour)) {
      outcome = "skipped:paused";
      await pauseConfirmations(env, d, hostc, now, token, "burst", GOV.confirmPause, n(2));
    } else if (shared && r.iph && n(4) > envNum(env, "CONTACT_CONFIRM_NET_MAX", GOV.confirmNet)) outcome = "skipped:net-cap";
    else if (shared && company && n(5) > envNum(env, "CONTACT_CONFIRM_DOMAIN_MAX", GOV.confirmDomain)) outcome = "skipped:domain-cap";
  } catch (e) { return "skipped:store-unavailable"; }
  if (outcome !== "sent") return outcome;
  try {
    await sendMail(token, env.SEND_FROM, { message: {
      subject: `Your inquiry has been received — Pro Link Systems [Ref: ${r.ref}]`,
      body: { contentType: "HTML", content: confirmationHtml(r.ref) },
      toRecipients: [{ emailAddress: { address: p.f.email } }],
      from: { emailAddress: { address: env.SEND_FROM, name: "Pro Link Systems" } },
    }, saveToSentItems: true });
  } catch (e) {
    if (shared) await confirmFailed(env, d, hostc, now, token, e);
    return "failed";
  }
  return "sent";
}

// A confirmation Microsoft 365 did not accept. HTTP 403 or 429 (a sending restriction or throttling on info@): pause
// for 24 hours at once. Anything else only counts; the second in a UTC day pauses too. Never throws.
async function confirmFailed(env, d, hostc, now, token, e) {
  try {
    const status = Number(e && e.status) || 0;
    if (status === 403 || status === 429) {
      await pauseConfirmations(env, d, hostc, now, token, "refused", GOV.confirmLongPause, status);
      return;
    }
    const row = await inTime(metricStmt(d, hostc, "confirm-fail").first(), env);
    const n = Number(row && row.n) || 0;
    if (n >= GOV.confirmFailDay) await pauseConfirmations(env, d, hostc, now, token, "failures", GOV.confirmLongPause, n);
  } catch (x) {}
}

// Pauses visitor confirmations for `secs` (an existing longer pause is kept) and tells info@ once per pause and
// reason. Inquiries and their notifications are never affected. Never throws.
async function pauseConfirmations(env, d, hostc, now, token, why, secs, count) {
  const until = now + secs;
  const why1 = {
    burst: `More than ${envNum(env, "CONTACT_CONFIRM_HOUR_MAX", GOV.confirmHour)} visitor confirmation emails were due within one hour ` +
      `(${count} so far), which genuine inquiries don't produce: someone may be using the form to send our confirmations to other people's addresses.`,
    "day-cap": `Today's limit of ${envNum(env, "CONTACT_CONFIRM_DAY_MAX", GOV.confirmDay)} visitor confirmation emails was reached. Genuine ` +
      `inquiries produce about one a week, so someone may be using the form to send our confirmations to other people's addresses.`,
    refused: `Microsoft 365 refused to send a visitor confirmation (HTTP ${count}). That can mean throttling or a sending restriction on ` +
      `info@. Check that new inquiry notifications still arrive in info@; if they don't, check Microsoft 365 Defender → Restricted entities.`,
    failures: `${count} visitor confirmation emails could not be sent today (Microsoft 365 did not accept them).`,
  }[why] || why;
  try {
    await inTime(d.prepare("INSERT INTO contact_state (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE " +
      "SET v = excluded.v, exp = MAX(contact_state.exp, excluded.exp)").bind("confirm-pause:" + hostc, why, until).run(), env);
    await inTime(metricStmt(d, hostc, "s:confirm_pause:" + why).run(), env);
    log({ outcome: "confirm-pause", why, count, until });
    if (!(await claimState(env, d, `alert:confirm-pause:${why}:${hostc}`, secs))) return;
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[ALERT] Visitor confirmation emails paused for ${secs / 3600} hours — Pro Link Systems Website`,
      `<p>${esc(why1)}</p>` +
      `<p>Confirmations are paused until ${esc(pt(until))}. <strong>Inquiries are not affected</strong>: every one is still stored and sent to info@ as usual.</p>` +
      `<p>Nothing else changes automatically (Turnstile is not switched on). Nothing to do unless this repeats. To stop confirmations ` +
      `entirely, set CONTACT_CONFIRM to off in Cloudflare Pages (Settings → Variables) and redeploy.</p>`);
  } catch (e) {}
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
    await extraIndexes(env, d);                       // v5.5: once per isolate; never throws
    const waiting = await inTime(d.prepare("SELECT status FROM inquiry WHERE hostc = ?1 AND status IN ('pending', 'sending', 'held', 'review', 'spamq') LIMIT 1")
      .bind(hostc).first(), env);
    if (waiting) {
      // 1) Deliveries that are due (oldest first); a "sending" row whose lease expired is taken over.
      //    v5.5 (R8): "status IN (...)" repeats what the condition already says, so SQLite reads only the open rows
      //    through the host + status index instead of every kept record (about 300 rows a sweep at 12/19).
      const due = await inTime(d.prepare(
        "UPDATE inquiry SET status = 'sending', lease = ?1, attempts = attempts + 1 WHERE ref IN (" +
        "SELECT ref FROM inquiry WHERE hostc = ?2 AND status IN ('pending', 'sending') AND ((status = 'pending' AND next_try <= ?3) OR (status = 'sending' AND lease < ?3)) " +
        "ORDER BY created LIMIT 5) RETURNING ref, kind, created, attempts, spam, reasons, hostc, iph, payload").bind(now + LEASE, hostc, now).all(), env);
      for (const r of (due && due.results) || []) await deliverRow(env, d, r);
      // 2) Held submissions -> one digest email at most every GOV.digestEvery seconds.
      await digest(env, d, hostc, now);
      // 3) v5.6: unverified submissions (Tier 2) -> the [REVIEW REQUIRED] digest once the oldest has waited 15 minutes.
      await reviewDigest(env, d, hostc, now);
      // 4) Suspected-automated submissions (only with CONTACT_ROUTE on) -> their own digest, every 4 hours.
      await spamDigest(env, d, hostc, now);
    }
    // 5) v5.7: once a day, the statement that accounts for every stored submission (also when nothing is waiting).
    try { await statement(env, d, hostc, now); } catch (e) { log({ outcome: "error", reason: "statement", detail: String((e && e.message) || e).slice(0, 80) }); }
    // 6) Now and then: remove delivered submissions' contents after PURGE_AFTER, and old rows and counters.
    //    v5.5 (R8): the same removals, read through the date indexes instead of every kept record. A submission
    //    delivered more than PURGE_AFTER ago was received before that too (and at most 7 days before its delivery),
    //    so the contents still to remove are found among the submissions received in the 14 days before that; the
    //    counters older than 400 days and the per-address / per-hour confirmation counters (deleted the day after)
    //    by date (the primary key), the last week's. About 1 sweep in 400 (and a forced one) still looks at every
    //    record and every day, as before v5.5, in case clean-ups were ever missed for a week.
    //    v5.7: the contents after PURGE_AFTER, or after PURGE_SOON while the database is more than half full (the window
    //    then reaches back over the longer period too); the network hash after PURGE_SOON, as before.
    if (force || Math.random() < 0.05) {
      const today = Math.floor(now / 86400), all = force || Math.random() < 0.05;
      const full = meterOf(env).size > PLATFORM.d1Bytes / 2, keep = full ? PURGE_SOON : PURGE_AFTER;
      await inTime(d.batch([
        all
          ? d.prepare("UPDATE inquiry SET payload = NULL, iph = NULL WHERE status = 'sent' AND sent_at < ?1 AND payload IS NOT NULL").bind(now - keep)
          : d.prepare("UPDATE inquiry SET payload = NULL, iph = NULL WHERE created >= ?2 AND created < ?1 AND status = 'sent' AND sent_at < ?1 AND payload IS NOT NULL")
            .bind(now - keep, now - PURGE_AFTER - 14 * 86400),
        all
          ? d.prepare("UPDATE inquiry SET iph = NULL WHERE status = 'sent' AND sent_at < ?1 AND iph IS NOT NULL").bind(now - PURGE_SOON)
          : d.prepare("UPDATE inquiry SET iph = NULL WHERE created >= ?2 AND created < ?1 AND status = 'sent' AND sent_at < ?1 AND iph IS NOT NULL")
            .bind(now - PURGE_SOON, now - PURGE_SOON - 14 * 86400),
        d.prepare("DELETE FROM inquiry WHERE created < ?1").bind(now - KEEP_ROWS),
        d.prepare("DELETE FROM contact_metric WHERE day < ?1").bind(Math.floor((now - KEEP_ROWS) / 86400)),
        all
          ? d.prepare("DELETE FROM contact_metric WHERE day < ?1 AND (k LIKE '%:confirm-addr:%' OR k LIKE '%:confirm-hour:%')").bind(today - 1)
          : d.prepare("DELETE FROM contact_metric WHERE day >= ?2 AND day < ?1 AND (k LIKE '%:confirm-addr:%' OR k LIKE '%:confirm-hour:%')").bind(today - 1, today - 8),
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

// True when claimState(key) could succeed now (no claim, or an expired one), read by primary key. v5.5 (R8): a digest
// that is not due yet doesn't count its queue first (the claim would refuse it anyway; the claim still decides).
async function stateDue(env, d, key) {
  const row = await inTime(d.prepare("SELECT exp FROM contact_state WHERE k = ?1").bind(key).first(), env);
  return !row || Number(row.exp) <= nowSec();      // the same test as claimState's
}

// v5.7: a digest email lists at most GOV.digestMax submissions. When more are waiting, its subject and text count only
// the ones IN that email and say how many follow, and its claim is shortened to a minute (in the same write that marks
// the listed ones), so the next part goes out at the next sweep (minutes) instead of with the next digest (hours).
// Such a series counts once towards the daily email cap, like the one digest it replaces (countOnce), so an inquiry is
// never held for the digest sooner than before.
const moreFollow = (left) => (left > 0 ? ` (${left} more in the next email)` : "");
const moreFollowText = (left) => (left > 0
  ? ` <strong>${left} more ${left === 1 ? "is waiting and follows" : "are waiting and follow"} in the next email, within minutes.</strong>` : "");
const nextPart = (d, key, now) => d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind(key, now + 60);
const countOnce = (d, hostc, left) => (left > 0 ? [] : [metricStmt(d, hostc, "gov:mailed")]);

async function digest(env, d, hostc, now) {
  if (!(await stateDue(env, d, "digest:" + hostc))) return;
  const held = await inTime(d.prepare("SELECT COUNT(*) AS n FROM inquiry WHERE hostc = ?1 AND status = 'held'").bind(hostc).first(), env);
  if (!Number(held && held.n)) return;
  if (!(await claimState(env, d, "digest:" + hostc, GOV.digestEvery))) return;
  const res = await inTime(d.prepare("SELECT ref, kind, created, spam, reasons, payload FROM inquiry WHERE hostc = ?1 AND status = 'held' " +
    "ORDER BY created LIMIT ?2").bind(hostc, GOV.digestMax).all(), env);
  const rows = (res && res.results) || [];
  if (!rows.length) return;
  const total = Math.max(Number(held.n) || 0, rows.length), left = total - rows.length;
  const items = rows.map((r) => {
    let p = null;
    try { p = JSON.parse(r.payload || "null"); } catch (e) {}
    const f = (p && p.f) || {};
    const flags = [r.kind !== "lead" ? r.kind : "", Number(r.spam) >= 3 ? "possible spam: " + String(r.reasons || "").replace(/,/g, ", ") : "",
      p && p.shadow && p.shadow.verdict === "likely-automated" ? "pattern check (observation only): looks automated" : ""].filter(Boolean).join(" · ");
    return `<tr><td style="padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top;white-space:nowrap">${esc(r.ref)}<br><span style="color:#666">${esc(pt(r.created))}</span></td>` +
      `<td style="padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top"><strong>${esc(plain((f.first_name + " " + f.last_name).trim()) || "(no name)")}</strong>` +
      `${f.company ? " · " + esc(plain(f.company)) : ""}<br>${esc(plain(f.email))}${f.phone ? " · " + esc(plain(f.phone)) : ""}<br><span style="color:#666">${esc(p && p.page)}${flags ? " · " + esc(flags) : ""}</span>` +
      `${digestText(f.message, 1500)}</td></tr>`;
  });
  const html = `<h2 style="margin:0 0 6px">${rows.length} website ${rows.length === 1 ? "inquiry was" : "inquiries were"} held during unusually heavy traffic</h2>` +
    `<p>The contact form received more submissions than usual (more than ${GOV.ipHour} in an hour from one network, or more than ${GOV.mailDay} emails today), ` +
    `so instead of one email each they are listed here.${moreFollowText(left)} Nothing was discarded. ` +
    `<strong>Scan for real prospects and reply to them personally</strong>: none of them got a confirmation email.</p>` +
    `<table style="border-collapse:collapse;font-size:13px">${items.join("")}</table>${linkNote(items.join(""))}`;
  try {
    const token = await graphToken(env);
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[HELD] ${rows.length} website ${rows.length === 1 ? "inquiry" : "inquiries"} held during heavy traffic${moreFollow(left)} — Pro Link Systems Website`, html, true);
  } catch (e) {
    log({ outcome: "error", reason: "digest-send", code: (e && e.code) || "error", held: total });
    try { await inTime(d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind("digest:" + hostc, now).run(), env); } catch (x) {}
    return;
  }
  const refs = rows.map((r) => r.ref);
  // v5.5 (R8): a held row already carries confirm = 'skipped:held' (it is only ever held with it: decide() in
  // acceptDurable), so it is not assigned again: assigning it would rewrite the row's entry in inquiry_iph_open, about
  // 2 rows written per held inquiry in a flood, for no change.
  const stmts = refs.map((ref) => d.prepare("UPDATE inquiry SET status = 'sent', sent_at = ?2 WHERE ref = ?1 AND status = 'held'").bind(ref, now));
  stmts.push(metricStmt(d, hostc, "s:digest_items", refs.length), ...countOnce(d, hostc, left));
  if (left > 0) stmts.push(nextPart(d, "digest:" + hostc, now));
  try { await inTime(d.batch(stmts), env); } catch (e) {}
  log({ outcome: "digest", items: refs.length, held: total });
}

// The [REVIEW REQUIRED] digest (v5.6, Tier 2): unverified submissions that may well be genuine, each listed in full
// (contact details, message, page, time, reference, why it is here), apart from the spam digest. Sent once the oldest
// has waited CONTACT_REVIEW_EVERY (15 minutes), so the longest wait is that plus the gap to the next request to
// /api/contact (the uptime monitor's health check comes every 5 minutes): about 20 minutes. While Tier 2 is off
// (switched off, a failover) whatever is queued goes out at once. A failed send is tried again at the next sweep
// (health turns red after 45 minutes). A one-minute claim keeps two isolates from sending the same rows at once.
async function reviewDigest(env, d, hostc, now) {
  const q = await inTime(d.prepare("SELECT COUNT(*) AS n, MIN(created) AS oldest FROM inquiry WHERE hostc = ?1 AND status = 'review'")
    .bind(hostc).first(), env);
  const total = Number(q && q.n) || 0;
  if (!total) return;
  const rv = reviewState(env, await readSwitches(env, d, hostc), now, hostc);
  if (rv.on && now - Number(q.oldest) < envNum(env, "CONTACT_REVIEW_EVERY", GOV.reviewEvery)) return;   // not due yet
  if (!(await claimState(env, d, "reviewdigest:" + hostc, 60))) return;
  const res = await inTime(d.prepare("SELECT ref, kind, created, spam, reasons, payload FROM inquiry WHERE hostc = ?1 AND status = 'review' " +
    "ORDER BY created LIMIT ?2").bind(hostc, GOV.digestMax).all(), env);
  const rows = (res && res.results) || [];
  if (!rows.length) return;
  const left = Math.max(0, total - rows.length);
  const cell = "padding:3px 12px 3px 0;color:#666;vertical-align:top;white-space:nowrap";
  const line = (k, v) => (v ? `<tr><td style="${cell}">${esc(k)}</td><td style="font-weight:600">${esc(v)}</td></tr>` : "");
  const items = rows.map((r, i) => {
    let p = null;
    try { p = JSON.parse(r.payload || "null"); } catch (e) {}
    const f = (p && p.f) || {}, a = (p && p.attr) || {};
    const name = (String(f.first_name || "") + " " + String(f.last_name || "")).trim();
    const sh = p && p.shadow && typeof p.shadow === "object" ? p.shadow : null;
    const ts = p && p.ts && typeof p.ts === "object" ? p.ts : null;
    const ps = p && p.pass && typeof p.pass === "object" ? p.pass : null;
    const label = r.kind === "test" ? "INTERNAL TEST (not a lead) · " : r.kind === "staging" ? "STAGING · " : "";
    const why = [ts ? "Turnstile: " + (TS_TEXT[ts.s] || ts.s) + (Array.isArray(ts.codes) && ts.codes.length ? " (" + ts.codes.join(", ") + ")" : "") : "",
      ps ? "form-page pass: " + (PASS_TEXT[ps.s] || ps.s).split(" (")[0] : "",
      sh ? "pattern check: " + (SHADOW_TEXT[sh.verdict] || sh.verdict) + (Array.isArray(sh.reasons) && sh.reasons.length ? " (" + sh.reasons.join(", ") + ")" : "") : "",
      Number(r.spam) >= 3 ? "possible spam: " + String(r.reasons || "").split(",").filter(Boolean).map((x) => REASON_TEXT[x] || x).join("; ") : ""].filter(Boolean).join(" · ");
    const msg = String(f.message || "");
    return `<div style="border:1px solid #d9e2ec;border-left:4px solid #b7791f;border-radius:6px;padding:12px 14px;margin:0 0 14px">` +
      `<div style="font-size:15px;font-weight:700;margin-bottom:2px">${i + 1}. ${esc(label)}${esc(plain(name) || "(no name given)")}${f.company ? " · " + esc(plain(f.company)) : ""}</div>` +
      `<div style="color:#666;font-size:12px;margin-bottom:8px">Ref ${esc(r.ref)} · received ${esc(pt(r.created))} · from ${esc((p && p.page) || "unknown")}` +
      `${a.channel ? " · " + esc(a.channel) : ""}</div><table style="font-size:13px">` +
      line("Email", plain(f.email) || "(not given)") + line("Phone", plain(f.phone) || "(not given)") + line("Service", plain(f.interest)) +
      line("Form page", place(a.page_url || (p && p.page))) + line("Landed on", place(a.landing_page)) + line("Came from", place(a.first_referrer)) +
      line("Location (approx.)", a.location) + line("Device", a.device) +
      line("Google click id (gclid)", plain(a.gclid)) + line("Microsoft click id (msclkid)", plain(a.msclkid)) + `</table>` +
      `<div style="white-space:pre-wrap;background:#f6f8fb;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px;margin-top:8px">${esc(plain(clip(msg, 6000))) || "(no message)"}</div>` +
      `${msg.length > 6000 ? `<div style="color:#666;font-size:12px">The message was longer; the full text is kept in the website's database for ${PURGE_AFTER / 86400} days (Ref ${esc(r.ref)}).</div>` : ""}` +
      `<div style="color:#888;font-size:12px;margin-top:6px">Why it is here: ${esc(why || "it could not be verified")}</div></div>`;
  });
  const html = `<h2 style="margin:0 0 6px">${rows.length} website ${rows.length === 1 ? "inquiry needs" : "inquiries need"} a quick review</h2>` +
    `<p>These came through the website forms but could not be verified automatically (Cloudflare Turnstile did not confirm a browser: ` +
    `no JavaScript, a privacy blocker or firewall, a very quick send, a direct post, or an automated sender). <strong>They are not ` +
    `confirmed spam and some may be genuine prospects:</strong> please read each one and reply personally to any real prospect ` +
    `(none of them got a confirmation email; each saw the usual thank-you and their reference on screen). Confirmed automated campaigns ` +
    `are never listed here: they go to the separate [SPAM DIGEST].${moreFollowText(left)}</p>` +
    items.join("") + linkNote(items.join("")) +
    `<p style="color:#888;font-size:12px">Unverified inquiries are collected for up to ${Math.round(envNum(env, "CONTACT_REVIEW_EVERY", GOV.reviewEvery) / 60)} minutes ` +
    `and sent together (at most about 20 minutes after the first arrived). Reply-to is not set on this email: reply to each sender's own address.</p>`;
  try {
    const token = await graphToken(env);
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[REVIEW REQUIRED] Potential Website Inquiries (${rows.length}${left > 0 ? `; ${left} more in the next email` : ""}) — Pro Link Systems Website`, html, true);
  } catch (e) {
    log({ outcome: "error", reason: "review-digest-send", code: (e && e.code) || "error", queued: total });
    try {
      await inTime(d.batch([d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind("reviewdigest:" + hostc, now),
        metricStmt(d, hostc, "s:review_digest_failed")]), env);
    } catch (x) {}
    return;
  }
  const refs = rows.map((r) => r.ref);
  const stmts = refs.map((ref) => d.prepare("UPDATE inquiry SET status = 'sent', sent_at = ?2 WHERE ref = ?1 AND status = 'review'").bind(ref, now));
  // + the longest wait in this digest, for the monitoring reviews (a gauge: the day's maximum, in minutes), and the
  // claim released with the same write, so anything left (more than 100) goes out at the next sweep.
  stmts.push(metricStmt(d, hostc, "s:review_items", refs.length), ...countOnce(d, hostc, left),
    d.prepare(SQL_GAUGE).bind(Math.floor(now / 86400), hostc + ":s:review_wait_max_min",
      Math.max(0, Math.floor((now - Math.min(...rows.map((r) => Number(r.created)))) / 60))),
    d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind("reviewdigest:" + hostc, now));
  try { await inTime(d.batch(stmts), env); } catch (e) {}
  log({ outcome: "review-digest", items: refs.length, queued: total, why: rv.on ? "due" : "flush:" + rv.why });
}

// The suspected-automated digest (v5.3; only rows that categorize() put in "C", so only with CONTACT_ROUTE on): every
// submission is listed with its full details and the reasons, at most every CONTACT_SPAM_DIGEST_EVERY seconds (4 h),
// 100 per email (more waiting: the next part follows within minutes, v5.7). Nothing is discarded: a real prospect found
// here is answered personally.
async function spamDigest(env, d, hostc, now) {
  // Routing switched off (e.g. an emergency stop): whatever is still queued goes out at the next sweep (at most one
  // flush a minute) instead of waiting for the 4-hour digest.
  const flush = routeMode(env) === "off";
  if (!(await stateDue(env, d, (flush ? "spamflush:" : "spamdigest:") + hostc))) return;   // v5.5, see stateDue
  const q = await inTime(d.prepare("SELECT COUNT(*) AS n FROM inquiry WHERE hostc = ?1 AND status = 'spamq'").bind(hostc).first(), env);
  const total = Number(q && q.n) || 0;
  if (!total) return;
  if (!(await claimState(env, d, (flush ? "spamflush:" : "spamdigest:") + hostc,
    flush ? 60 : envNum(env, "CONTACT_SPAM_DIGEST_EVERY", GOV.spamDigestEvery)))) return;
  const res = await inTime(d.prepare("SELECT ref, kind, created, spam, reasons, payload FROM inquiry WHERE hostc = ?1 AND status = 'spamq' " +
    "ORDER BY created LIMIT ?2").bind(hostc, GOV.digestMax).all(), env);
  const rows = (res && res.results) || [];
  if (!rows.length) return;
  const left = Math.max(0, total - rows.length);
  const items = rows.map((r) => {
    let p = null;
    try { p = JSON.parse(r.payload || "null"); } catch (e) {}
    const f = (p && p.f) || {}, a = (p && p.attr) || {};
    const sh = p && p.shadow && Array.isArray(p.shadow.reasons) ? p.shadow.reasons.join(", ") : "";
    const why = [r.kind === "test" ? "INTERNAL TEST (not a lead)" : r.kind === "staging" ? "STAGING" : "",
      p && p.route === "campaign-signature" ? "matches a known automated campaign" : "looks automated (several independent signs; retired rule)",
      sh ? "signs: " + sh : "", p && p.ts && p.ts.s !== "off" ? "Turnstile: " + (TS_TEXT[p.ts.s] || p.ts.s).split(":")[0] : ""].filter(Boolean).join(" · ");
    return `<tr><td style="padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top;white-space:nowrap">${esc(r.ref)}<br><span style="color:#666">${esc(pt(r.created))}</span></td>` +
      `<td style="padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top"><strong>${esc(plain((f.first_name + " " + f.last_name).trim()) || "(no name)")}</strong>` +
      `${f.company ? " · " + esc(plain(f.company)) : ""}<br>${esc(plain(f.email))}${f.phone ? " · " + esc(plain(f.phone)) : ""}<br>` +
      `<span style="color:#666">${esc(p && p.page)}${a.channel ? " · " + esc(a.channel) : ""}${a.location ? " · " + esc(a.location) : ""}</span><br>` +
      `<span style="color:#7a4b00">${esc(why)}</span>${digestText(f.message, 400)}</td></tr>`;
  });
  const html = `<h2 style="margin:0 0 6px">${rows.length} website ${rows.length === 1 ? "submission looks" : "submissions look"} automated</h2>` +
    `<p>These matched a known automated campaign, so instead of one email each ` +
    `they are listed here.${moreFollowText(left)} Nothing was discarded, and none of them got a confirmation email. ` +
    `<strong>If one is a real prospect, reply to them personally</strong> (and tell Claude, so the rule can be corrected).</p>` +
    `<table style="border-collapse:collapse;font-size:13px">${items.join("")}</table>${linkNote(items.join(""))}`;
  try {
    const token = await graphToken(env);
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[SPAM DIGEST] ${rows.length} website ${rows.length === 1 ? "submission that looks" : "submissions that look"} automated${moreFollow(left)} — Pro Link Systems Website`, html, true);
  } catch (e) {
    log({ outcome: "error", reason: "spam-digest-send", code: (e && e.code) || "error", queued: total });
    try { await inTime(d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind("spamdigest:" + hostc, now).run(), env); } catch (x) {}
    return;
  }
  const refs = rows.map((r) => r.ref);
  const stmts = refs.map((ref) => d.prepare("UPDATE inquiry SET status = 'sent', sent_at = ?2, confirm = 'skipped:spam-digest' WHERE ref = ?1 AND status = 'spamq'").bind(ref, now));
  stmts.push(metricStmt(d, hostc, "s:spam_digest_items", refs.length), ...countOnce(d, hostc, left));
  if (left > 0) stmts.push(nextPart(d, (flush ? "spamflush:" : "spamdigest:") + hostc, now));
  try { await inTime(d.batch(stmts), env); } catch (e) {}
  log({ outcome: "spam-digest", items: refs.length, queued: total });
}

// ---------------------------------------------------------------- the daily statement (v5.7)
// "sent" in the database means that Microsoft 365 accepted the email; this Function cannot see whether it is still in the
// mailbox. So once a day, at the first sweep after 6 AM Pacific, ONE email to info@ accounts for every submission stored
// since the last statement (normally the day before, midnight to midnight Pacific): each reference once, grouped by
// the email that carried it, plus anything older that still waits. An email named here and not found in the mailbox is a gap
// that shows the same day, by reference. It holds no name, contact detail, message or link. It comes on quiet days too:
// a morning without one is itself a warning. A failed send is tried again half an hour later; days without any request
// to /api/contact are covered by the next one. CONTACT_STATEMENT=off switches it off. Live site only.
const STATEMENT = { hour: 6, days: 14, rows: 6000, retry: 1800 };
const STATEMENT_WAYS = [["failed", "NOT DELIVERED: please tell Claude"], ["waiting", "Still waiting to be sent"], ["single", "Its own email"],
  ["review", "[REVIEW REQUIRED] digest"], ["held", "[HELD] digest"], ["spam", "[SPAM DIGEST]"]];
let laFormat = null;
// The Pacific calendar day of a moment, "2026-12-30"; and the first second of such a day, in summer and winter time.
function laDay(sec) {
  laFormat = laFormat || new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
  const o = {};
  for (const x of laFormat.formatToParts(new Date(sec * 1000))) o[x.type] = x.value;
  return `${o.year}-${o.month}-${o.day}`;
}
function laMidnight(day) {
  const t = Date.parse(day + "T00:00:00Z") / 1000;
  for (const h of [7, 8]) if (laDay(t + h * 3600) === day && laDay(t + h * 3600 - 1) !== day) return t + h * 3600;
  return t + 8 * 3600;
}
const shortDay = (day) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

async function statement(env, d, hostc, now) {
  if (hostc !== "prod" || !mailConfigured(env) || CONFIRM_OFF.has(String(env.CONTACT_STATEMENT || "").trim().toLowerCase())) return;
  const key = "statement:" + hostc;                    // v = accounted for up to the start of this day; exp = the next one is due
  const st = await inTime(d.prepare("SELECT v, exp FROM contact_state WHERE k = ?1").bind(key).first(), env);
  if (st && Number(st.exp) > now) return;
  const today = laDay(now), end = laMidnight(today);
  if (!st && now < end + STATEMENT.hour * 3600) return;
  if (!(await claimState(env, d, key + ":claim", STATEMENT.retry))) return;
  const since = st && /^\d{4}-\d\d-\d\d$/.test(String(st.v)) ? laMidnight(String(st.v)) : laMidnight(laDay(end - 1));
  const from = Math.max(since, end - STATEMENT.days * 86400);
  const cols = "SELECT ref, kind, created, status, sent_at, confirm FROM inquiry WHERE ";
  const res = await inTime(d.batch([
    d.prepare(cols + "created >= ?1 AND created < ?2 AND +hostc = ?3 ORDER BY created LIMIT ?4").bind(from, end, hostc, STATEMENT.rows + 1),
    d.prepare(cols + "hostc = ?1 AND status IN ('pending', 'sending', 'failed', 'held', 'review', 'spamq') AND created < ?2 ORDER BY created LIMIT 200").bind(hostc, from),
  ]), env);
  const rows = rowsOf(res, 0).slice(0, STATEMENT.rows), older = rowsOf(res, 1), cut = rowsOf(res, 0).length > rows.length;
  const n = { failed: 0, waiting: 0, single: 0, review: 0, held: 0, spam: 0 };
  let tests = 0;
  const emails = new Map();                            // one line per email; the single ones and the waiting ones together
  const wayOf = (r) => (r.status === "failed" ? "failed" : r.status !== "sent" ? "waiting" : r.confirm === "skipped:spam-digest" ? "spam"
    : r.confirm === "skipped:held" ? "held" : r.confirm === "skipped:review" ? "review" : "single");
  const add = (r, old) => {
    const way = wayOf(r), digestOf = way === "review" || way === "held" || way === "spam", k = way + (digestOf ? ":" + r.sent_at : "");
    if (!old) { n[way]++; if (r.kind !== "lead" && r.kind !== "suspected") tests++; }
    if (!emails.has(k)) emails.set(k, { way, at: digestOf ? Number(r.sent_at) : 0, refs: [] });
    emails.get(k).refs.push(r.ref + (r.kind === "test" || r.kind === "staging" ? " (test)" : "") + (old ? ` (from ${pt(r.created)})` : ""));
  };
  for (const r of older) add(r, true);
  for (const r of rows) add(r, false);
  const total = rows.length, open = n.failed + n.waiting, first = laDay(from), last = laDay(end - 1);
  const span = first === last ? shortDay(last) : `${shortDay(first)} to ${shortDay(last)}`;
  const heading = `${total}${cut ? "+" : ""} received, ${total - open} handed over${open ? `, ${open} still waiting` : ""}${older.length ? `, ${older.length} older still waiting` : ""}`;
  const order = STATEMENT_WAYS.map((w) => w[0]), cell = "padding:6px 10px;border-top:1px solid #e2e8f0;vertical-align:top";
  const lines = [...emails.values()].sort((a, b) => order.indexOf(a.way) - order.indexOf(b.way) || a.at - b.at)
    .map((e) => `<tr><td style="${cell};white-space:nowrap">${esc(STATEMENT_WAYS[order.indexOf(e.way)][1])}${e.at ? `<br><span style="color:#666">sent ${esc(pt(e.at))}</span>` : ""}</td>` +
      `<td style="${cell};text-align:right">${e.refs.length}</td><td style="${cell}">${esc(e.refs.join(", "))}</td></tr>`);
  const html = `<h2 style="margin:0 0 6px">Website submissions of ${esc(span)}: ${esc(heading)}</h2>` +
    `<p>Every submission the website stored, by reference number, with the email that carried it. Names and messages are left out on purpose.</p>` +
    (lines.length ? `<table style="border-collapse:collapse;font-size:13px">${lines.join("")}</table>` : `<p><strong>None were received.</strong></p>`) +
    (cut ? `<p><strong>More than ${STATEMENT.rows} were received; the rest are only in the website's database.</strong></p>` : "") +
    `<p>Each email named here should be in this mailbox, with a second copy in Sent Items. If one is missing, nothing is lost: the website keeps ` +
    `the contents for ${PURGE_AFTER / 86400} days and can send them again.</p>` +
    `<p style="color:#888;font-size:12px">Statement ${first} to ${last}: stored ${total}, single ${n.single}, review ${n.review}, held ${n.held}, spam ${n.spam}, ` +
    `waiting ${n.waiting}, failed ${n.failed}, tests ${tests}</p>`;
  try {
    const token = await graphToken(env);
    await sendAlert(env, token, `[DAILY STATEMENT] Website submissions of ${span}: ${heading} — Pro Link Systems Website`, html, true);
  } catch (e) {
    log({ outcome: "error", reason: "statement-send", code: (e && e.code) || "error" });
    return;                                            // the claim runs out in half an hour: tried again then
  }
  const next = laMidnight(laDay(end + 36 * 3600)) + STATEMENT.hour * 3600;
  await inTime(d.batch([
    d.prepare("INSERT INTO contact_state (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp").bind(key, today, next),
    metricStmt(d, hostc, "s:statement")]), env);      // not counted towards the daily email cap
  log({ outcome: "statement", days: first + ".." + last, items: total, waiting: open + older.length });
}

// ---------------------------------------------------------------- replies (JSON for the page, HTML without JavaScript)
// confirmSent: the visitor confirmation email was actually sent before this reply (v5.3: never a promise of one
// still to come, so no page says "check your inbox" for an email that may not arrive).
function receivedBody(ref, kind, confirmSent, v5client) {
  const countable = kind === "lead";
  return { success: countable && !!v5client, received: true, countable, refNumber: ref,
    confirmation: !!confirmSent, message: (confirmSent ? MSG.receivedSent : MSG.received).replace("{ref}", ref) };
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
h1{font-size:1.5rem;margin:0 0 12px;color:#0b3d6b}p{line-height:1.6}.ref{font-family:'Courier New',monospace;font-size:1.25rem;letter-spacing:.04em}
.ref-line{background:#f0f4f9;border:1px solid #dde5f0;border-radius:8px;padding:10px 14px;font-size:1.05rem}
.err{background:#fdecea;border:1px solid #e5a0a0;border-left-width:4px;color:#7a1414;padding:10px 12px;border-radius:6px}
label{display:block;font-weight:600;margin:14px 0 4px}input,textarea{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid #c9d3df;border-radius:6px}
textarea{min-height:120px}button{margin-top:18px;background:#0b3d6b;color:#fff;border:0;border-radius:8px;padding:12px 24px;font:inherit;font-weight:700;cursor:pointer}
a{color:#0b3d6b}</style></head><body><main>${inner}</main></body></html>`;
  return new Response(doc, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// The no-JavaScript thank-you page: the owner's standard wording (2026-12-18, section 6). c=1 only when the
// confirmation was actually sent before the redirect (changing it by hand changes only what that visitor reads).
function thanksPage(url) {
  const ref = /^PLS-[A-Z0-9]{6}$/.test(url.searchParams.get("received") || "") ? url.searchParams.get("received") : "";
  const sent = url.searchParams.get("c") === "1";
  const back = safeBack(url.searchParams.get("back"));
  return htmlPage(200, "Inquiry received", `<h1>Thank you for contacting Pro Link Systems.</h1>` +
    `<p>We have received your inquiry${sent ? " and sent a confirmation to your email address" : ""}. ` +
    `A member of our team will contact you within one business day.</p>` +
    (ref ? `<p class="ref-line">Your reference: <strong class="ref">${esc(ref)}</strong></p>` : "") +
    `<p>If it's urgent, call <a href="tel:18008906133">1-800-890-6133</a>.</p>` +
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
  const keep = !!f && hasContent(f);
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
  meterRequest(context);                                // v5.5 usage meter (counts only; background)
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
  const tsToken = takeToken(f);                        // a Turnstile token: checked below, never stored or shown
  const tsClient = takeTsClient(f);                    // v5.6: what the page says about its widget (observation)
  const passToken = takePass(f);                       // the confirmation pass: checked below, never stored or shown
  // No JavaScript (v5.6.1): name the page the way the form script would have. An empty submission is answered as before.
  if (html && !f.source_page && !f.page_url && hasContent(f)) {
    const named = reportedPage(request, url.origin);
    if (named) f.source_page = named;
  }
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
  // Turnstile (fail-open; on while the secret is set, see tsMode): the check starts now, alongside the database work, and
  // is never awaited before the inquiry is stored. It resolves (never rejects) within about TS_TIMEOUT_MS.
  const tsNow = tsKnown(env, tsToken);
  const tsP = tsNow ? Promise.resolve(tsNow) : bounded(verifyTurnstile(env, tsToken, String(f.submission_id || ""), url.hostname),
    envNum(env, "CONTACT_TURNSTILE_TIMEOUT_MS", TS_TIMEOUT_MS) + 500, { s: "timeout", codes: ["no-answer"] });
  const s = {
    f, reach, page, hostc, now, host: url.hostname, ts: tsNow, tsP, tsc: tsClient,
    attr: attribution(f, request),
    iph: ipId ? await sha("ip:" + ipId) : "",
    idem: /^[A-Za-z0-9_-]{8,64}$/.test(String(f.submission_id || "")) ? "u:" + (await sha("sid:" + f.submission_id)) : null,
    chash: await sha("c:" + contentKey(f)),
    test: internalTest(f, ipId, env),
    // Sent by the current form script (it adds form_version and a submission_id); a pattern-check signal only.
    script: !!(String(f.form_version || "").trim() || /^[A-Za-z0-9_-]{8,64}$/.test(String(f.submission_id || ""))),
    v5client: /^\d{8}/.test(String(f.form_version || "")) && String(f.form_version).slice(0, 8) >= "20261215",
    // Confirmation eligibility only (never acceptance, storage or delivery); checkPass never throws.
    pass: await checkPass(env, request, passToken, now),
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
  let confirmSent = !!out && out.confirm === "sent";    // a duplicate of an inquiry whose confirmation already went
  if (!out) {
    out = await acceptDirect(context, s);
  } else if (out.row) {
    // Stored. First delivery attempt now: the visitor waits at most INLINE_BUDGET_MS; the attempt finishes in the
    // background if it takes longer, and a failure is retried by later sweeps. (Outside the D1 time limit on
    // purpose: a slow Graph call must never look like a D1 failure, which would send the notification twice.)
    const job = deliverRow(env, d, out.row);
    later(context, job);
    const done = await withBudget(job, INLINE_BUDGET_MS);
    confirmSent = !!done && done.confirm === "sent";
    later(context, sweep(env, d, hostc));
  } else if (!out.refused) {
    later(context, sweep(env, d, hostc));
  }

  if (out.refused) {
    return html ? fixPage(out.status, f, out.message, back) : json(out.status, { success: false, received: false, message: out.message },
      out.status === 503 ? { "Retry-After": "300" } : null);
  }
  if (html) {
    return new Response(null, { status: 303, headers: { Location: `/api/contact?received=${out.ref}${confirmSent ? "&c=1" : ""}` +
      `&back=${encodeURIComponent(safeBack(f.page_url || back))}`, "Cache-Control": "no-store" } });
  }
  return json(200, receivedBody(out.ref, out.kind, confirmSent, s.v5client));
}

// Stores the submission. Returns { ref, kind, confirm, row } (row = what to deliver now; none for a duplicate or a
// held submission) or { refused, status, message }. Throws when D1 fails before the submission is stored (the caller
// then delivers directly).
const capSeen = new Map();         // per isolate (v5.5): host class -> the UTC day its storage cap was last found reached
async function acceptDurable(ctx, d, s) {
  const { env } = ctx;
  await inTime(ready(d), env);
  const day = Math.floor(s.now / 86400);
  // Observation only; runs alongside, never rejects. v5.5 (R8): when this isolate has already seen today's storage cap
  // reached, it would only serve a refusal, so it waits for the cap check below (a flood past the cap then costs a
  // few rows a submission, not a hundred).
  const capped = capSeen.get(s.hostc) === day;
  let look = capped ? null : shadowLookup(env, d, s);
  const res = await inTime(d.batch([
    d.prepare("SELECT ref, kind, confirm FROM inquiry WHERE idem = ?1").bind(s.idem || "-"),
    d.prepare("SELECT ref, kind, confirm, created FROM inquiry WHERE chash = ?1 AND hostc = ?2 AND created > ?3 ORDER BY created DESC LIMIT 1")
      .bind(s.chash, s.hostc, s.now - 86400),
    // The network's submissions in the last hour (flood rule, repeat-sender score, pattern check), not counting those
    // routed to the suspected-automated digest: they send no individual email, so a person on a network a campaign
    // also uses is not held because of the campaign. (Without routing no row is marked so: the v5.2 count.)
    // v5.5 (R8): counted only as far as the rules look (they compare it with at most CONTACT_IP_HOUR_MAX, default 10;
    // the scores with 3 and 6), through the partial index inquiry_iph_open where it exists.
    d.prepare("SELECT COUNT(*) AS n FROM (SELECT 1 FROM inquiry WHERE iph = ?1 AND created > ?2 AND (confirm IS NULL OR confirm <> 'skipped:spam-digest') LIMIT ?3)")
      .bind(s.iph || "-", s.now - 3600, Math.max(envNum(env, "CONTACT_IP_HOUR_MAX", GOV.ipHour), 10)),
    d.prepare("SELECT k, n FROM contact_metric WHERE day = ?1 AND k IN (?2, ?3)").bind(day, s.hostc + ":gov:stored", s.hostc + ":gov:mailed"),
    switchesStmt(d, s.hostc),                                     // v5.6: the review switch and any running failover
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
    capSeen.set(s.hostc, day);
    log({ outcome: "refused", reason: "daily-store-cap", page: s.page });
    metricLater(ctx, d, s.hostc, "s:refused:daily-store-cap");
    later(ctx, capAlert(env, d, s.hostc, day));
    return { refused: true, status: 503, message: MSG.capped };
  }
  if (capped) { capSeen.delete(s.hostc); look = shadowLookup(env, d, s); }   // not reached after all (a new setting)

  const spam = spamCheck(s.f, ipCount);
  const kind = s.hostc !== "prod" ? "staging" : s.test ? "test" : spam.suspected ? "suspected" : "lead";
  const hold = ipCount >= envNum(env, "CONTACT_IP_HOUR_MAX", GOV.ipHour) ? "ip-flood"
    : (counts.mailed || 0) >= envNum(env, "CONTACT_MAIL_DAY_MAX", GOV.mailDay) ? "daily-email-cap" : "";
  const repeatOf = byContent ? byContent.ref : "";
  const ref = makeRef();
  const shadow = await shadowFor(env, s, ipCount, look);       // never throws; null when switched off
  const recent = look ? await look : null;                      // the same lookup, already settled; null = unavailable
  const autoOk = !!shadow && shadow.verdict !== "unavailable" && shadow.verdict !== "likely-automated";
  const rv0 = reviewState(env, rowsOf(res, 4), s.now, s.hostc);   // v5.6: is Tier 2 running?
  // Where it goes, from the Turnstile result (ts = null while the token is still being checked: never A or R then).
  // A verified visitor (A) is not held because its network flooded (the daily email cap still applies); Tier 2 (R) is
  // never held either: it already goes out as one digest.
  const decide = (ts, rv) => {
    const c = categorize(env, s, kind, ts, shadow, rv);
    const status = c.cat === "C" ? "spamq" : c.cat === "R" ? "review" : hold && !(hold === "ip-flood" && c.cat === "A") ? "held" : "sending";
    const confirm = c.cat === "C" ? "skipped:spam-digest" : c.cat === "R" ? "skipped:review" : status === "held" ? "skipped:held"
      : confirmPlan(s.f, kind, s.reach, env, c.cat, autoOk, s.pass);
    return { c, status, confirm };
  };
  const tsPending = { s: "pending", codes: [] };
  const first = decide(s.ts, rv0);
  const payload = { f: s.f, attr: s.attr, page: s.page, reach: s.reach, test: s.test, repeatOf, confirm: first.confirm, host: s.host, cut: !!s.f.__cut,
    ...(shadow ? { shadow } : {}), ts: s.ts || tsPending, cat: first.c.cat, route: first.c.why, routeMode: first.c.mode, autoOk,
    repeatTarget: repeatTargetOf(s.f, s.reach, recent), pass: s.pass, review: rv0.why, ...(s.tsc ? { tsc: s.tsc } : {}) };
  delete payload.f.__message;
  const sending = (st) => (st === "sending" ? [1, s.now + LEASE] : [0, 0]);   // [attempts, lease]
  try {
    await inTime(d.batch([
      d.prepare("INSERT INTO inquiry (ref, idem, chash, created, hostc, status, kind, spam, reasons, attempts, next_try, lease, confirm, iph, page, channel, payload) " +
        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?4, ?11, ?12, ?13, ?14, ?15, ?16)")
        .bind(ref, s.idem, s.chash, s.now, s.hostc, first.status, kind, spam.score, spam.reasons.join(","), ...sending(first.status),
          first.confirm, s.iph || null, s.page, s.attr.channel || "", JSON.stringify(payload)),
      metricStmt(d, s.hostc, "gov:stored"),
      metricStmt(d, s.hostc, `s:accepted:${s.page}:${kind}`),
      ...(first.status === "held" ? [metricStmt(d, s.hostc, "s:held:" + hold)] : []),
    ]), env);
  } catch (e) {
    if (s.idem && /UNIQUE/i.test(String(e && e.message))) {        // the same submission, a moment earlier
      const again = await inTime(d.prepare("SELECT ref, kind, confirm FROM inquiry WHERE idem = ?1").bind(s.idem).first(), env);
      if (again) return { ref: again.ref, kind: again.kind, confirm: again.confirm };
    }
    throw e;
  }
  // Stored. A token sent with it has been checked alongside: its answer (at most ~3 s) may change where it goes; so may
  // a sign that Turnstile itself is failing (v5.6: then Tier 2 stops and this one goes out individually at once).
  // The update only applies while the row is still as stored, so it can never undo a delivery or a digest.
  let final = first, taken = false;
  const tsFinal = s.ts || await s.tsP;
  let rv = rv0;
  // Recorded whenever Turnstile is on (a running failover is renewed while the problem lasts; the alert also matters
  // with Tier 2 switched off, as confirmations need verification); it changes where this one goes only while Tier 2 runs.
  const trouble = tsMode(env) === "on" ? tsTrouble(s, tsFinal) : null;
  if (trouble && (await noteTrouble(ctx, d, s, trouble, rv0.why === "failover")) && rv0.on) rv = { on: false, why: "failover", detail: `${trouble.kind}:${trouble.code}` };
  if (!s.ts || rv !== rv0) {
    const ts = tsFinal;
    const next = decide(ts, rv);
    const before = { ts: payload.ts, cat: payload.cat, route: payload.route, confirm: payload.confirm, review: payload.review };
    Object.assign(payload, { ts, cat: next.c.cat, route: next.c.why, confirm: next.confirm, review: rv.why });
    let applied = false;
    try {
      applied = !!(await inTime(d.prepare("UPDATE inquiry SET status = ?2, confirm = ?3, payload = ?4, attempts = ?5, lease = ?6 " +
        "WHERE ref = ?1 AND status = ?7 RETURNING ref").bind(ref, next.status, next.confirm, JSON.stringify(payload), ...sending(next.status), first.status).first(), env));
    } catch (e) {}
    if (applied) final = next;
    else {
      Object.assign(payload, before, { ts });                       // as stored (the answer itself is still shown)
      taken = first.status !== "sending";                           // already taken by a digest (no inline delivery)
    }
    if (first.status === "held" && final.status === "sending") metricLater(ctx, d, s.hostc, "s:released:verified");
  }
  if (final.status === "spamq") metricLater(ctx, d, s.hostc, "s:spamq:" + final.c.why);
  log({ outcome: "accepted", kind, hold: final.status === "held" ? hold : undefined, cat: final.c.cat, ts: payload.ts.s, spam: spam.score || undefined,
    store: "d1", page: s.page, ref, channel: s.attr.channel, review: rv.on ? undefined : rv.why });
  if (shadow) metricLater(ctx, d, s.hostc, `s:shadow:${shadow.verdict}:${kind}`);   // separate, after storage
  if (payload.ts.s !== "off") metricLater(ctx, d, s.hostc, `s:ts:${payload.ts.s}:${kind}`);
  if (payload.ts.s !== "off" || final.c.mode !== "off") metricLater(ctx, d, s.hostc, `s:cat:${final.c.cat}:${kind}`);
  if (s.pass) metricLater(ctx, d, s.hostc, `s:pass:${s.pass.s}:${kind}`);   // observation: how often real visitors carry one
  // v5.6 observation: what the page's widget was doing when the form was sent (a token, still working, blocked...).
  if (payload.ts.s !== "off" && s.tsc) metricLater(ctx, d, s.hostc, `s:tsclient:${s.tsc.state || "none"}${s.tsc.err ? ":" + s.tsc.err : ""}:${kind}`);
  if (final.c.cat === "B" && payload.ts.s !== "off" && payload.ts.s !== "verified" && !rv.on) metricLater(ctx, d, s.hostc, `s:review_off:${rv.why}`);
  if (taken) return { ref, kind, confirm: first.confirm };
  const row = final.status !== "sending" ? null
    : { ref, kind, created: s.now, attempts: 1, spam: spam.score, reasons: spam.reasons.join(","), hostc: s.hostc, iph: s.iph || null,
      payload: JSON.stringify(payload) };
  return { ref, kind, confirm: final.confirm, row };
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
  // v5.5 (R2): each use is counted (usage meter), added to the day's counters once D1 answers again, and reported by
  // the health check and one early-warning email.
  const used = usageOn(meterOf(env), s.now);
  if (!mailConfigured(env)) { used.fbx++; return { refused: true, status: 503, message: MSG.unavailable }; }
  if (n > 50) {
    used.fbx++;
    log({ outcome: "refused", reason: "direct-flood", page: s.page });
    return { refused: true, status: 503, message: MSG.unavailable };
  }
  const spam = spamCheck(s.f, 0);
  const kind = s.hostc !== "prod" ? "staging" : s.test ? "test" : spam.suspected ? "suspected" : "lead";
  const ref = makeRef();
  const shadow = await shadowFor(env, s, 0, null);             // no D1: content, identity and origin only
  // Turnstile: only an answer that is already in (this path never waits more than 300 ms for it).
  const ts = s.ts || await bounded(s.tsP, 300, { s: "pending", codes: [] });
  const c = categorize(env, s, kind, ts, shadow, null);        // no database = no Tier 2 either (rv null: never R)
  const cat = c.cat === "C" ? "B" : c.cat;                     // no database = no digest: delivered individually
  const autoOk = !!shadow && shadow.verdict !== "unavailable" && shadow.verdict !== "likely-automated";
  const plan = confirmPlan(s.f, kind, s.reach, env, cat, autoOk, s.pass);
  const confirm = plan === "pending" ? "skipped:store-unavailable" : plan;   // the per-address cap needs D1
  const payload = { f: s.f, attr: s.attr, page: s.page, reach: s.reach, test: s.test, repeatOf: "", confirm, host: s.host, cut: !!s.f.__cut,
    ...(shadow ? { shadow } : {}), ts, cat, route: c.cat === "C" ? "digest-unavailable" : c.why, routeMode: c.mode, autoOk, repeatTarget: null,
    pass: s.pass, review: tsMode(env) === "on" ? "no-db" : "turnstile-" + tsMode(env), ...(s.tsc ? { tsc: s.tsc } : {}) };
  delete payload.f.__message;
  const row = { ref, kind, created: s.now, attempts: 1, spam: spam.score, reasons: spam.reasons.join(","), hostc: s.hostc };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const token = await graphToken(env);
      await sendNotification(env, token, row, payload, s.now);
      used.fb++;
      log({ outcome: "accepted", kind, store: "none", page: s.page, ref, channel: s.attr.channel });
      return { ref, kind, confirm };
    } catch (e) {
      log({ outcome: attempt === 2 ? "error" : "retry", reason: (e && e.code) || "error", store: "none", page: s.page });
      if (attempt === 1) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  used.fbx++;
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

// v5.5 (R8): "status IN (...)" lists exactly the statuses the sums and minimums look at, so SQLite reads only those
// rows through the host + status index (the sent ones only ever added 0). Every figure is the same as before: an
// empty selection gives NULL sums, read below as 0, as before.
async function queueStatus(env, d, hostc) {
  const q = await inTime(d.prepare("SELECT SUM(CASE WHEN status IN ('pending','sending') THEN 1 ELSE 0 END) AS pending, " +
    "SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN status = 'held' THEN 1 ELSE 0 END) AS held, " +
    "SUM(CASE WHEN status = 'spamq' THEN 1 ELSE 0 END) AS spamq, SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END) AS review, " +
    "MIN(CASE WHEN status IN ('pending','sending') THEN created END) AS oldest, " +
    "MIN(CASE WHEN status = 'held' THEN created END) AS oldest_held, " +
    "MIN(CASE WHEN status = 'review' THEN created END) AS oldest_review, " +
    "MIN(CASE WHEN status = 'spamq' THEN created END) AS oldest_spamq FROM inquiry " +
    "WHERE hostc = ?1 AND status IN ('pending', 'sending', 'failed', 'held', 'review', 'spamq')").bind(hostc).first(), env);
  const age = (t) => (t == null ? 0 : Math.floor((nowSec() - Number(t)) / 60));
  const out = { pending: Number(q && q.pending) || 0, failed: Number(q && q.failed) || 0, held: Number(q && q.held) || 0,
    oldest_pending_min: age(q && q.oldest), oldest_held_min: age(q && q.oldest_held) };
  // v5.6: the Tier 2 review queue: listed only while Turnstile is on or something is waiting in it.
  if (Number(q && q.review) || tsMode(env) === "on") Object.assign(out, { review: Number(q && q.review) || 0, oldest_review_min: age(q && q.oldest_review) });
  // The suspected-automated digest queue: listed only while routing is on or something is waiting in it.
  if (Number(q && q.spamq) || routeMode(env) !== "off") Object.assign(out, { spam_digest: Number(q && q.spamq) || 0, oldest_spam_digest_min: age(q && q.oldest_spamq) });
  return out;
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
  // v5.5: today's figures (never throws; null when they can't be read, which changes nothing above).
  const cap = d && out.store === "d1" ? await capacity(env, d, hostc) : null;
  const q = out.queue;
  // Turnstile itself plays no part in "ok": an outage only means "not verified" (and a failover, a warning below), never
  // "the form is down". v5.6: the Tier 2 review digest must go out: red once the oldest has waited 15 + 30 minutes.
  const spamStale = envNum(env, "CONTACT_SPAM_DIGEST_EVERY", GOV.spamDigestEvery) + HELD_STALE;
  const reviewStale = envNum(env, "CONTACT_REVIEW_EVERY", GOV.reviewEvery) + GOV.reviewLate;
  // R1 (v5.5): red while the daily storage cap is refusing new inquiries, or the daily email cap is holding them for
  // the hourly digest, so the uptime monitor alerts the owner. Checked after every earlier reason, which keep their
  // order and wording.
  const refusing = !!cap && cap.stored >= envNum(env, "CONTACT_STORE_DAY_MAX", GOV.storeDay);
  const holding = !!cap && cap.mailed >= envNum(env, "CONTACT_MAIL_DAY_MAX", GOV.mailDay);
  out.ok = out.mail && out.store === "d1" && !!q && q.failed === 0 && out.login !== "rejected"
    && q.oldest_pending_min * 60 < STALE && q.oldest_held_min * 60 < HELD_STALE && (q.oldest_review_min || 0) * 60 < reviewStale
    && (q.oldest_spam_digest_min || 0) * 60 < spamStale && !refusing && !holding;
  if (!out.ok) out.reason = !out.mail ? "mail-not-configured" : out.store !== "d1" ? "store-" + out.store
    : q.failed ? "delivery-failed" : out.login === "rejected" ? "mail-login-rejected"
    : q.oldest_pending_min * 60 >= STALE ? "delivery-delayed" : q.oldest_held_min * 60 >= HELD_STALE ? "held-undelivered"
    : (q.oldest_review_min || 0) * 60 >= reviewStale ? "review-undelivered"
    : (q.oldest_spam_digest_min || 0) * 60 >= spamStale ? "spam-digest-undelivered" : refusing ? "store-cap-refusing" : "mail-cap-holding";
  // R2 (v5.5): early warnings never change "ok". Percentages only (no counts), and no key named "ok" in them, so a
  // keyword monitor looking for "ok":true can only ever match the top-level answer.
  if (d && out.store === "d1") {
    const w = capWarnings(env, q, cap);
    out.capacity = cap ? w.shares : null;
    out.warnings = w.codes;
    // v5.6: Tier 2 switched off or failing over (warnings only; the inquiries are then delivered individually).
    const tm = tsMode(env);
    if (tm === "incomplete") out.warnings.push("turnstile-incomplete");
    else if (tm === "on") {
      const rv = reviewState(env, await readSwitches(env, d, hostc), nowSec(), hostc);
      if (!rv.on) out.warnings.push(rv.why === "failover" ? "turnstile-failover" : "review-switched-off");
    }
    if (w.alerts.length) later(ctx, earlyAlerts(env, d, hostc, w.alerts));
  }
  return json(out.ok ? 200 : 503, out);
}

// v5.5 (R1, R2): today's figures: one read of today's counters (primary key) and the number of submissions stored in
// the last hour (date index, at most VELOCITY_SCAN rows). The database figures add this isolate's own, not yet added.
// Never throws: null when the database doesn't answer.
async function capacity(env, d, hostc) {
  try {
    const now = nowSec(), day = Math.floor(now / 86400);
    const keys = [hostc + ":gov:stored", hostc + ":gov:mailed", "db:cap:req", "db:cap:d1r", "db:cap:d1w", "db:cap:size",
      "db:s:fallback:direct", "db:s:fallback:refused"];
    const res = await inTime(d.batch([
      d.prepare("SELECT k, n FROM contact_metric WHERE day = ?1 AND k IN (" + keys.map((_, i) => "?" + (i + 2)).join(", ") + ")").bind(day, ...keys),
      d.prepare("SELECT COUNT(*) AS n FROM (SELECT 1 FROM inquiry WHERE created > ?1 AND +hostc = ?2 LIMIT ?3)").bind(now - 3600, hostc, VELOCITY_SCAN),
    ]), env);
    const v = {};
    for (const r of rowsOf(res, 0)) v[String(r.k)] = Number(r.n) || 0;
    const m = meterOf(env), u = usageOn(m, now);
    return { stored: v[keys[0]] || 0, mailed: v[keys[1]] || 0, requests: (v["db:cap:req"] || 0) + u.req,
      reads: (v["db:cap:d1r"] || 0) + u.r, writes: (v["db:cap:d1w"] || 0) + u.w, bytes: Math.max(v["db:cap:size"] || 0, m.size),
      direct: (v["db:s:fallback:direct"] || 0) + u.fb, directRefused: (v["db:s:fallback:refused"] || 0) + u.fbx,
      hour: Number((rowsOf(res, 1)[0] || {}).n) || 0 };
  } catch (e) { return null; }
}

// v5.5 (R2): shares = percent of each limit; codes = the warnings; alerts = those that email info@ (earlyAlerts).
const CAP_MEASURES = [
  // [code, capacity key, figure, limit, levels]
  ["stored", "stored_pct", (c) => c.stored, (env) => envNum(env, "CONTACT_STORE_DAY_MAX", GOV.storeDay), STORE_WARN_LEVELS],
  ["emails", "emails_pct", (c) => c.mailed, (env) => envNum(env, "CONTACT_MAIL_DAY_MAX", GOV.mailDay), WARN_LEVELS],
  ["db-reads", "db_reads_pct", (c) => c.reads, () => PLATFORM.d1ReadsDay, WARN_LEVELS],
  ["db-writes", "db_writes_pct", (c) => c.writes, () => PLATFORM.d1WritesDay, WARN_LEVELS],
  ["db-size", "db_size_pct", (c) => c.bytes, () => PLATFORM.d1Bytes, WARN_LEVELS],
  ["requests", "requests_pct", (c) => c.requests, () => PLATFORM.requestsDay, WARN_LEVELS],
];
const DB_WIDE = new Set(["db-reads", "db-writes", "db-size", "requests", "fallback"]);
function capWarnings(env, q, cap) {
  const codes = [], alerts = [], shares = {};
  if (!cap) codes.push("capacity-unavailable");
  else {
    for (const [code, key, figure, limitOf, levels] of CAP_MEASURES) {
      const n = figure(cap), limit = limitOf(env), share = limit > 0 ? n / limit : 0;
      shares[key] = Math.min(999, Math.floor(share * 100));
      const hit = levels.filter((l) => share >= l).pop();
      if (hit !== undefined) {
        codes.push(`${code}-${Math.round(hit * 100)}`);
        alerts.push({ name: code, level: Math.round(hit * 100), n, limit });
      }
    }
    if (cap.hour >= VELOCITY_HOUR) { codes.push("velocity"); alerts.push({ name: "velocity", level: VELOCITY_HOUR, n: cap.hour }); }
    if (cap.direct || cap.directRefused) {
      codes.push(cap.directRefused ? "fallback-refused" : "fallback-used");
      alerts.push({ name: "fallback", level: cap.directRefused ? 2 : 1, n: cap.direct, x: cap.directRefused });
    }
  }
  if (q) {
    if (q.pending && q.oldest_pending_min >= 10 && q.oldest_pending_min * 60 < STALE) codes.push("delivery-retrying");
    if (q.held > GOV.digestMax) codes.push("held-backlog");
    if ((q.review || 0) > GOV.digestMax) codes.push("review-backlog");
    if ((q.spam_digest || 0) > GOV.digestMax) codes.push("spam-digest-backlog");
  }
  return { codes, alerts, shares };
}

// v5.5 (R2): ONE "[ALERT] Early warning" email to info@ listing what newly crossed a level: at most once per measure
// and level per UTC day (database size: per week). Never refuses, holds or changes anything. Never throws; a send that
// fails is tried again by a health check 30 minutes later.
async function earlyAlerts(env, d, hostc, alerts) {
  if (!mailConfigured(env)) return;
  const now = nowSec(), day = Math.floor(now / 86400);
  const fresh = [];
  for (const a of alerts) {
    // The database and request measures are the same for both host classes: emailed once, from the live site's checks.
    const shared = DB_WIDE.has(a.name);
    if (shared && hostc !== "prod") continue;
    const weekly = a.name === "db-size";
    const key = `alert:early:${shared ? "db" : hostc}:${a.name}:${a.level}:${weekly ? "w" + Math.floor(day / 7) : day}`;
    try { if (await claimState(env, d, key, weekly ? 7 * 86400 : 86400)) fresh.push({ a, key }); } catch (e) {}
  }
  if (!fresh.length) return;
  const fmt = (n) => Number(n || 0).toLocaleString("en-US");
  const reset = "until midnight UTC (4 PM Pacific; 5 PM in summer)";
  const text = (a) => ({
    stored: `Submissions stored today: ${fmt(a.n)}, ${a.level}% of the daily cap of ${fmt(a.limit)}. At the cap the form refuses new submissions ${reset} and asks visitors to call or email; health then turns red. Usually an automated flood: Cloudflare → Security → Events shows the source.`,
    emails: `Notification emails today: ${fmt(a.n)}, ${a.level}% of the daily cap of ${fmt(a.limit)}. At the cap new inquiries are still stored, but arrive in one [HELD] digest an hour instead of one email each, with no confirmation email; health then turns red.`,
    "db-reads": `Database rows read today: about ${fmt(a.n)}, ${a.level}% of the Cloudflare D1 free plan's ${fmt(a.limit)} a day. At the limit the database stops answering ${reset}: each inquiry is then emailed straight to info@ (up to 50 an hour per Cloudflare server), without the queue, retries, digests or confirmations, and health turns red.`,
    "db-writes": `Database rows written today: about ${fmt(a.n)}, ${a.level}% of the D1 free plan's ${fmt(a.limit)} a day. At the limit the database stops answering ${reset}, with the same effect.`,
    "db-size": `Database size: about ${fmt(Math.round(a.n / 1048576))} MB, ${a.level}% of the ${fmt(Math.round(a.limit / 1048576))} MB a D1 database can hold. Records are kept 400 days; submissions themselves are removed ${PURGE_AFTER / 86400} days after delivery, and ${PURGE_SOON / 86400} days after it while the database is more than half full.`,
    requests: `Requests to the contact form today: about ${fmt(a.n)}, ${a.level}% of the Workers free plan's ${fmt(a.limit)} a day (shared with the account's other Workers). At the limit Cloudflare stops running the form ${reset}.`,
    velocity: `${a.n >= VELOCITY_SCAN ? "At least " : ""}${fmt(a.n)} submissions in the last hour (a usual hour has under 20). The flood rules hold or digest what they should; check info@ for real prospects among them.`,
    fallback: `${fmt(a.n)} ${a.n === 1 ? "inquiry was" : "inquiries were"} emailed straight to info@ today because the database did not answer (they are in info@ but not in the database, and got no confirmation email).` +
      (a.x ? ` ${fmt(a.x)} ${a.x === 1 ? "visitor was" : "visitors were"} asked to call or email instead, because that email could not be sent or the hourly fallback limit was reached.` : ""),
  })[a.name] || a.name;
  const html = `<p><strong>Early warning, not an outage.</strong> The website contact form is still accepting and delivering inquiries ` +
    `unless a line below says otherwise. These figures crossed a warning level:</p><ul>` +
    fresh.map(({ a }) => `<li style="margin-bottom:6px">${esc(text(a))}</li>`).join("") + `</ul>` +
    `<p style="color:#555">Figures are for today (UTC). Database and request figures are this website's own count, so the real figure can be a ` +
    `little higher. Each warning is sent once per level per day. Live status: GET https://prolinksystems.com/api/contact?health=1 ("warnings"). ` +
    `Nothing changes automatically.</p>`;
  try {
    const token = await graphToken(env);
    await sendAlert(env, token, `${hostc === "prod" ? "" : "[STAGING] "}[ALERT] Early warning: contact form capacity — Pro Link Systems Website`, html);
    log({ outcome: "early-warning", items: fresh.map(({ a }) => a.name + ":" + a.level).join(",") });
  } catch (e) {
    log({ outcome: "error", reason: "early-warning-send", code: (e && e.code) || "error" });
    for (const { key } of fresh) {
      try { await inTime(d.prepare("UPDATE contact_state SET exp = ?2 WHERE k = ?1").bind(key, now + 1800).run(), env); } catch (x) {}
    }
  }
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
  const m = await inTime(d.prepare("SELECT day, k, n FROM contact_metric WHERE day >= ?1 AND k LIKE ?2 AND k NOT LIKE '%:confirm-addr:%' " +
    "AND k NOT LIKE '%:confirm-net:%' AND k NOT LIKE '%:confirm-dom:%' ORDER BY day, k")
    .bind(since, hostc + ":%").all(), env);
  const list = await inTime(d.prepare("SELECT ref, created, status, kind, spam, attempts, last_error, sent_at, confirm, page, channel FROM inquiry " +
    "WHERE hostc = ?1 AND created >= ?2 ORDER BY created DESC LIMIT 500").bind(hostc, since * 86400).all(), env);
  return json(200, { version: VERSION, host: hostc, days,
    // The independent switches (v5.3), as this deployment sees them. Never the keys themselves.
    config: { turnstile: tsMode(env), review: reviewState(env, await readSwitches(env, d, hostc), nowSec(), hostc).why, route: routeMode(env),
      confirm: confirmMode(env), pattern_check: shadowMode(env) === "off" ? "off" : "on" },
    queue: await queueStatus(env, d, hostc),
    metrics: ((m && m.results) || []).map((r) => ({ day: new Date(r.day * 86400000).toISOString().slice(0, 10), k: String(r.k).slice(hostc.length + 1), n: r.n })),
    inquiries: (list && list.results) || [] });
}

// GET /api/contact?cfg=1 — asked by the page when a visitor starts using a form: the public Turnstile site key (null
// while Turnstile is off or its secret is missing: then the page loads nothing from Cloudflare) and, since v5.4, a fresh confirmation
// eligibility pass (see issuePass; null on a preview without the Microsoft settings). Never cached: a pass is per
// browser. Nothing is stored and nothing is counted.
const TS_APPEARANCE = new Set(["always", "execute", "interaction-only"]);
async function pageConfig(env, request) {
  const on = tsMode(env) === "on";
  const look = String(env.CONTACT_TURNSTILE_APPEARANCE || "").trim().toLowerCase();
  return json(200, { ts: on ? { sitekey: tsSitekey(env), action: TS_ACTION,
    appearance: TS_APPEARANCE.has(look) ? look : "interaction-only" } : null, pass: await issuePass(env, request) },
  { "Cache-Control": "no-store" });
}

// ---------------------------------------------------------------- other methods
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  if (request.method === "POST") return onRequestPost(context);
  meterRequest(context);                                // v5.5 usage meter (counts only; background)
  if (request.method === "GET" || request.method === "HEAD") {
    if (url.searchParams.has("health")) return health(context);
    if (url.searchParams.has("received")) return thanksPage(url);
    if (url.searchParams.has("metrics")) return metrics(context);
    if (url.searchParams.has("cfg")) return pageConfig(env || {}, request);
  }
  return json(405, { success: false, message: "Method not allowed." });
}
