# CONVENTIONS.md — prolinksystems.com

**Every session (human or AI) must read this file before changing anything in this
repo or in `C:\Googleads`.** It records load-bearing decisions and their reasons.
Violating these breaks things that were deliberately fixed. If you make a new
material decision, append it here in the same format, same commit.

Automated enforcement: `site_guard.py` runs on every push (GitHub Actions) and
fails the build on violations of the checkable rules below. Do not weaken or
bypass the guard; fix the content instead.

---

## Secrets & credentials

- **No secret ever appears in a `.py`, `.html`, `.md`, `.yml`, or prompt/briefing.**
  All credentials live in `C:\Googleads\secrets.env`, loaded via `config.py`
  (`get()` / `get_google_ads_client()`). Reference secrets by location, never by value.
  History: three live credentials were leaked by pasting them into briefings; all
  were rotated and the codebase refactored (June 2026).
- `secrets.env` is never committed, synced, uploaded, or pasted anywhere.
- Google Ads scripts authenticate with the **client account (4318939692) as
  `login_customer_id`** — using the MCC there causes permission errors.
  Exception: `run_campaign_prolink.py`-style account-creation flows used the MCC;
  those scripts are deleted and must not be recreated casually.
- Azure/Microsoft credentials (review agent) are separate from Google credentials.
  Never mix the two; a Google client ID pasted into `MS_CLIENT_ID` broke the agent once.

## Domain & hosting

- **Apex domain only** (`https://prolinksystems.com`). Every canonical, sitemap URL,
  internal link, and schema URL uses apex. No `www.` anywhere in source.
- www → apex is a **301 Redirect Rule in the Cloudflare dashboard**, NOT in
  `_redirects` (Pages `_redirects` cannot match hostnames — a rule there is dead config).
- `_redirects` holds ~42 path rules (`.html` → clean URL canonicalization).
  **Preserve them exactly**; never wipe, reorder, or "clean up" this file.
- `_headers` carries `Strict-Transport-Security: max-age=31536000` — deliberately
  no `includeSubDomains`, no `preload`. Do not add them without explicit approval.
- The repo root is the deploy root, so internal files are served too: every `.py`,
  `.md`, `.json`, `.yml`, `.mjs`, `.sh`, `.pyc` and dotfile (178 on 2026-12-02; no
  page links to any of them). The zone's WAF custom rule **"Block internal repo
  files"** (dashboard → Security → WAF, action Block) stops them on the apex and www,
  and `_headers` marks the same patterns `X-Robots-Tag: noindex` as the in-repo
  backstop. A page that needs a public file of one of these types needs an exception
  in BOTH. Never block or noindex `.txt`/`.xml` (llms.txt, robots.txt, sitemap.xml).
  Rule expression, so it can be rebuilt:
  `(http.host in {"prolinksystems.com" "www.prolinksystems.com"} and (http.request.uri.path.extension in {"md" "py" "pyc" "sh" "ps1" "bat" "mjs" "cjs" "yml" "yaml" "json" "toml" "ini" "cfg" "env" "log" "tmp" "bak" "lock"} or (http.request.uri.path contains "/." and not http.request.uri.path contains "/.well-known/")) and http.request.uri.path ne "/assets/fonts/LICENSES.md")`
- `404.html` in repo root is the custom 404 (Pages serves it with real 404 status).
  It stays `noindex` and out of the sitemap.
- Cloudflare **Email Address Obfuscation is ON** by design; the resulting
  `/cdn-cgi/l/email-protection` "404s" in crawl reports are false alarms.
  `robots.txt` disallows `/cdn-cgi/` for this reason — keep that line.

## HTML / SEO invariants (guard-enforced)

- Meta descriptions ≤ 160 chars (target 120–155), unique per page.
- Titles ≤ 60 chars, primary keyword first.
- Exactly one `<h1>` per page; heading levels never skip (H2→H3, not H2→H4).
  The shared footer uses H3 **by design** (was H4; caused site-wide skips).
- Every page: canonical tag (apex), meta description, valid JSON-LD.
- JSON-LD must parse; `ServiceChannel.servicePhone` must be a ContactPoint object,
  not a string (failed validation once).
- Indexable pages appear in `sitemap.xml`; noindexed pages do not.
- `llms.txt` lists every indexable top-level (non-blog) page and no listed URL
  404s (guard check 18). Blog posts are covered by the single `/blog/` link and
  the homepage is the file header, so both are exempt. `update_site_links.py`
  only auto-syncs LOCATION pages into llms.txt — new service/guide/resource
  pages need a manual llms.txt entry (the guard now enforces this).
- Superseded/duplicate pages are noindexed + canonicaled to their replacement,
  never deleted (links may exist).

## Blog generator (`generate_blog.py` + GitHub Action)

- **Topic tracking (`used_topics.json`) is mandatory** — the generator once wrapped
  around its topic list and republished four posts as duplicates. Never bypass;
  on topic exhaustion it must fail loudly, not recycle.
- **Output validation is mandatory**: model-written HTML is untrusted. The
  sanitize (`normalize_heading_tags`) + `validate_post_html` gate stays; on
  failure the post is not written and the run exits non-zero. History: the model
  emitted `</hh2>`; a legacy footer template left stray `</div>`s in 9 posts.
- New posts are **answer-first**: direct 2–3 sentence answer in the first 40 words,
  question-phrased H2/H3s. The Key Takeaways box comes from the post's registry entry
  (`takeaways`, 3-5 bullets), not from the body (redesign-2026: see "Redesign 2026" below).
- Topic queue focuses on **core managed IT services** (M365, cloud, migrations,
  cybersecurity, network, IT management for 10+ employee companies).
  CMMC/compliance is a secondary vertical, not the lead.

## Content & positioning

- Never claim Pro Link "certifies" CMMC compliance — certification is done only
  by independent C3PAOs. Pro Link prepares and manages environments.
- No fabricated statistics, clients, reviews, or testimonials, ever.
  Named testimonials require documented client permission.
- One CTA per page/post (free discovery/assessment call → /contact). Ad landing pages and
  industry pages may also embed the shared lead form (contact-form.js); buttons still go to /contact.

## Google Ads (`C:\Googleads` scripts)

- RSAs cannot be edited in place: create the new ad **first**, then remove the old,
  so an ad group is never empty.
- High-intent ad groups point to matched landing pages
  (`/managed-it-services`, `/helpdesk-it-support-los-angeles`), never the homepage.
- Permanent scripts: `config.py`, `check_status.py`, `campaign_report.py`,
  `quality_scores.py`, `weekly_optimization.py`, `generate_refresh_token.py`,
  `review_request_agent.py`. Seven one-time setup scripts were deleted July 2026
  (campaign builders, sitelink/negative one-offs) — re-running their logic creates
  duplicates; don't recreate them without checking current account state first.
- `weekly_optimization.py` edits its negatives/pause lists **before** each run;
  as-is it re-applies old changes.

## Review agent

- 5 emails/day max, one follow-up per contact after 10+ days, never a second.
- `reviewed.txt` (one email/line) permanently excludes responders — check it before
  any send-logic change.
- CAN-SPAM footer (physical address + opt-out) stays in every template.

## Infrastructure

- `auto-commit.ps1` + `auto-commit.log` live **outside the repo** deliberately
  (a self-committing log would loop the watcher). Registered as Scheduled Task
  "ProLink Auto-Commit Watcher" (logon trigger, 999 restarts). Uses
  `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, 120s kill-tree timeout —
  it once hung 7.5 hours on a credential prompt. Keep a backed-up copy when edited.
- PowerShell 5.1: `Start-Process -PassThru` ExitCode is unreliable; use
  `System.Diagnostics.Process` for exit codes.
- The GitHub Actions blog cadence is temporarily every-2-days; revert to monthly
  when content base is sufficient.

## Session workflow

- Prompts to implementation sessions are **bounded**: "don't touch anything beyond
  what's specified." Preserving existing material (e.g., the 42 redirects) beats
  literal spec compliance — flag conflicts instead of destroying data.
- Every session reports diffs + verification (curl checks, counts, hashes) back
  for cross-session review before the work is considered done.
- When counting things in reports, state the unit (lines vs rules vs files).

*Last updated: August 2026. Append new decisions below this line.*

## Google Cloud project & API credentials (2026-08-19)

- All Google API OAuth lives in ONE Cloud project: **"ProLink - Sandbox"**
  (being renamed "ProLink Marketing APIs"), project number **6748977141**,
  owned by Brian's personal Google account (exact login: the `login_hint` in
  `C:\Googleads\dashboard\generate_gsc_token.py`, private war-room repo). It
  holds the "ProLink Ads client" OAuth client.
  **Never migrate this client to another project** — OAuth clients can't move,
  and re-minting would touch the working Ads pipeline. Enabled APIs there:
  Google Ads, Search Console, Places (classic).
- Search Console property is **URL-prefix `https://prolinksystems.com/`**
  (NOT sc-domain), owner: the same personal Google account.
- **Dual secret stores**: `C:\Googleads\secrets.env` (local scheduled tasks)
  AND GitHub Actions secrets on `brianshad-usa/prolink-warroom` (cloud
  workflows refresh.yml / cmo-weekly.yml). Any re-minted token or new key
  (esp. GSC_REFRESH_TOKEN, GOOGLE_PLACES_API_KEY) must be updated in BOTH,
  or local and cloud dashboards silently diverge.
- `dashboard/generate_gsc_token.py` pins login_hint to that owner account,
  supports `--no-browser` (paste URL into the right browser profile), and
  prefers GSC_CLIENT_ID/GSC_CLIENT_SECRET when set (falls back to Ads client).

## Review-request agent (2026-08-19)

- Template is approval-locked: gratitude-led opening named to the client's
  company (never "thank you for your business"), ONE Google link only, fixed
  subject "A quick favor, {first}?" (no emoji), two-minute friction line.
  Optional per-contact `relationship` field — ONLY verified tenure (Snitzer
  18yr, Waverly 23yr); never invent history.
- `reviewed.txt` (one email/line) = responders, permanently excluded from
  follow-ups. Check it AND the sent list in review_tracking.json before
  loading any new batch (Batch-4 load caught 2 duplicates).
- Sending runs via Scheduled Task "ProLink Review Requests" (weekdays 9am,
  5/day, self-stops on empty queue). New batches: append to CONTACTS and the
  schedule picks them up — do not create parallel senders.

## War-room coordination (2026-08-19)

- `C:\Googleads` is repo brianshad-usa/prolink-warroom (branch war-room) with
  its OWN auto-sync — assume anything you write there reaches GitHub within
  ~1 minute, and cloud workflows execute the repo's code.
- `dashboard/tasks.yaml`: claim task ids via the "NEXT FREE ID" header line,
  incremented IN THE SAME EDIT that adds tasks (T25/T26 were double-assigned
  by two sessions on 8/11; ads tasks were renumbered T31-T36).
- Every meaningful Google Ads change gets a row in the Change Ledger in
  `ADS_COMMAND_CENTER.md` (§3) with an evaluation date. Auction insights are
  API-gated — refresh the §4c snapshot monthly via the Ads UI.
- Local scheduled tasks on Brian's PC: "ProLink Weekly Conversions" (Mon 8am),
  "ProLink Marketing Dashboard" (Mon 8am, registered 8/18), "ProLink Review
  Requests" (weekdays 9am). Don't duplicate these in new automations.

## Location pages & GBP (2026-10-08)

- **Location-page template = `managed-it-services-glendale.html`** (Sep-2026
  deployment: LocalBusiness+GeoCoordinates, BreadcrumbList, 5-Q FAQPage,
  Organization, Speakable WebPage, "Nearby service areas" section). New city
  pages are built from it with `gen_location_pages.py` (content in CITIES;
  refuses to overwrite without `--force`). Don't hand-fork an older page.
- **Canonical footer city list lives in `gen_location_pages.FOOTER_AREAS`**
  (39 cities as of 10/8: batch 1 = Tarzana, Agoura Hills, Studio City, North
  Hollywood, Santa Clarita, Simi Valley, Downtown LA, West LA; batch 2 = Playa
  Vista, Hollywood, Koreatown, Hawthorne, Manhattan Beach, Sun Valley, San
  Gabriel Valley, Camarillo, Malibu). Meta descriptions must be <=160 chars --
  the guard enforces it; write them to the 120-155 target the first time.
- `site_guard.py` takes ~3 min on the mounted drive from a sandbox but ~2 s
  locally; run it locally or copy the tree to /tmp first. After adding a page, run `update_site_links.py` -- it syncs the
  footer in every root page, every blog post AND `generate_blog.py` (the blog
  template had drifted to a 16-city list, leaving newer pages under-linked),
  plus sitemap, `_redirects` (.html -> clean URL), and `llms.txt`. Idempotent.
- Every location page must have a `_redirects` rule; six pages shipped without
  one (chatsworth, culver-city, long-beach, northridge, van-nuys, west-hills)
  and were fixed 10/8. The sync script now catches this.
- GBP service area is capped at 20 places and is NOT the site's city list;
  site pages can exceed it. GBP read/apply scripts: `gbp_audit.py` (read-only),
  `gbp_apply_batch1.py` / `gbp_apply_batch2.py` (validate-first, backup JSON
  before any write), `gbp_reviews.py` (fetch unreplied -> draft -> post).
  Primary-category changes are made manually in the dashboard, solo.
- **GBP blog backfill never posts blind (2026-11-16).** `gbp_backfill.py` lists the posts
  already live on the profile (`gbp_post.list_posts`) and skips any blog URL that is there,
  refusing to post at all if the profile can't be listed; its ledger lives on the
  `social-state` branch (the Actions bot can't push to main). From 10/15 to 11/15 a silently
  failed ledger commit made it re-post the same 5 articles daily (~140 duplicates, deleted
  11/16). Any job that writes state must save it somewhere it can push, and fail loudly
  when it can't.
- **Two posts a week on the Business Profile (2026-12-31, a 60-day experiment to 2027-02-28).** The daily social job and
  `gbp_backfill.py` share the two: both ask `gbp_post.may_post_now()`, which reads the live profile (at most two posts from
  Monday to Sunday, at least three days apart). A day without a post is `[not today] GBP`, never a failed run; a profile
  that can't be read is a failure. LinkedIn, Facebook, Instagram and the article schedule are not affected. Our own links in
  profile posts carry `utm_source=google&utm_medium=organic&utm_campaign=gbp_post` (`gbp_post.tagged`). Tests:
  `tests/test_gbp_pace.py`.
- **GBP post photos must meet Google's photo rules (2026-11-30):** JPG or PNG, 10 KB to 5 MB,
  at least 250x250 px (support.google.com/business/answer/6103862). A photo that fails them gets
  a bare `400 INVALID_ARGUMENT` with no field details. `logo.png` shrank from 1817x464 to 700x179
  on 11/10; the backfill attached each article's og:image (= `/logo.png`), so from 11/15 it failed
  daily, stuck on one article. The few posts that still went up carry Google's stale cached copy
  of the old 1817x464 logo (`logo.png` is served with a 30-day cache header). The backfill now
  attaches one fixed 1200x900 card, `social/gbp/blog-post-card.png` (served from
  raw.githubusercontent.com; override with the Actions variable `GBP_BACKFILL_IMAGE_URL`), and
  checks the photo against those rules before posting. Never use a page's og:image or the site
  logo as a GBP photo. `gbp_post.post_update` never sends a URL with a CALL button (Google
  rejects it: the social job's GBP post failed that way 11/21, 11/22 and 11/25).

## Microsoft UET tag / Bing Ads conversions (2026-10-12)

- **Microsoft UET base tag `ti=97275167`** is on every page, placed DIRECTLY AFTER
  the Google `gtag.js` block in `<head>` (incl. `generate_blog.py`'s post AND index
  templates, so new blog posts carry it). The tag id is public by design — no
  secret. Idempotency marker: `ti:"97275167"`. Deployed site-wide via a one-shot
  content-anchored script (anchor = the gtag include + its inline-config
  `</script>`), 162 pages.
- **Conversion events mirror the Google events and live where the gtag event
  actually fires now**, NOT where `UET_DEPLOYMENT_SPEC.md` (2026-10-12) assumed:
  - Form success `uetq.push('event','submit_lead_form')` → in **`contact-form.js`**
    (the one handler for all lead forms since 2026-12-15; 56 as of 2026-12-17) beside the gtag form-conversion,
    for a countable lead on prolinksystems.com only. The per-page inline
    `gtag_report_conversion()` snippets are **dead** (the capture-phase
    `contact-form.js` overrides submit and fires the conversion itself), so a UET
    push there would never run — do not add one.
  - Phone click `uetq.push('event','phone_call_click')` → beside the gtag
    `tel:` click-conversion (`AW-1068497497/LKCuCL275MkcENn0v_0D`) in the 108
    pages that carry the delegated tel: listener.
- Spec §2c (it-help-desk "UET event goes here" placeholder) was moot:
  `it-help-desk.html` has **no form** — it gets base + phone only, like any page.
- Conversions fire only on prolinksystems.com for a countable lead, so a preview or
  headless test never fires `submit_lead_form` — confirm it with a real human submit or
  the UET Tag Helper. Base-tag `bat.js` load IS verifiable on any page load.

## Lead capture first — PERMANENT BUSINESS POLICY (owner, 2026-12-15)

> "Pro Link Systems accepts the operational inconvenience of additional spam in exchange for maximizing
> legitimate lead capture. Any future proposal introducing submission challenges, additional mandatory
> fields, aggressive spam filtering or automated rejection of inquiries requires my explicit approval."

This supersedes every earlier rule that put spam prevention ahead of lead capture (Turnstile on the lead
forms 2026-09-22 → 2026-12-15, the honeypot, per-IP drops, the `[UNVERIFIED]` caps). In practice:
- **No submission challenge on a lead form, ever, without the owner's explicit approval:** no Turnstile,
  reCAPTCHA or hCaptcha (visible or invisible), no honeypot, no minimum fill time, no behavioral check, nothing
  that depends on cookies, consent, analytics, ad blockers, VPNs, Private Relay, IP reputation or country.
  **Enforced by `site_guard.py` check 19.** The checkout keeps its Turnstile (payment forms, a separate decision).
- **The one exception: a fail-open Cloudflare Turnstile *signal*, ON since v5.6 (owner's approval "APPROVED
  TURNSTILE IMPLEMENTATION AND INBOX PROTECTION", 2026-12-19; v5.3–v5.5 shipped it switched off; live and verified
  in production on 2026-12-20, REL-20261220-B).** **The lead-form architecture is FROZEN** from 2026-12-20 for the
  observation period (owner's instruction): no change to `functions/api/contact.js`, `/contact-form.js`, the forms'
  fields, the tiers, the signatures or the switches without the owner's approval, except to fix a genuine defect.
  The dedicated **Invisible** widget "prolinksystems.com lead forms" (hostnames prolinksystems.com + www; never Managed; the older
  Managed widget "prolinksystems contact" belongs to the checkout). It is not a challenge: `/contact-form.js` never
  waits for it and never shows a checkbox (it hides the widget if Cloudflare ever asks for one); the server stores
  every inquiry whatever the token says (missing, failed, expired, reused, timeout, outage, wrong keys, no
  JavaScript). The token decides only **which inbox path** an inquiry takes (the tiers, "Lead forms" below) and
  **whether a confirmation email may go out**; a missing or failed token is never on its own a reason for the spam
  digest, a hold, a refusal or a lost conversion. The pages still carry no widget or script (check 19): the script
  loads Cloudflare's only when `GET /api/contact?cfg=1` returns a site key, i.e. while the secret
  (`CONTACT_TURNSTILE_SECRET`, the owner's, added 2026-12-20) is set. Like every variable, a new or changed secret
  takes effect only with the next deployment (push a commit, or retry the latest Production deployment), and it is
  never `TURNSTILE_SECRET_KEY` (the checkout's older widget). Its value is the widget's Secret Key, never the Site Key:
  a wrong value makes Cloudflare answer `invalid-input-secret`, the failover below takes over at once (one `[ALERT]`)
  and nothing is lost (seen on 2026-12-20). Every refused check renews the failover for 2 hours, so after the value is
  fixed (and redeployed) the review digest resumes 2 hours after the last refused check. Every switch
  (`CONTACT_TURNSTILE`, `CONTACT_REVIEW`, the
  database switch, `CONTACT_ROUTE`, `CONTACT_CONFIRM`) is documented at the top of `functions/api/contact.js`.
  The privacy policy references Cloudflare's Turnstile Privacy Addendum (a condition of Invisible mode).
  `CONTACT_CONFIRM=script` (v5.3, no third party) instead confirms only submissions sent by the page's own current
  script (its `form_version` and `submission_id`) with no strong automated signs; the December 2026 bots posted
  directly and never sent those fields. They are easy to fake, so the strict outbound limits apply as in "verified".
- **The only requirement is a way to reply:** a plausible email address or a phone number with 7+ digits.
  Everything else is optional; any phone format (extensions, `+44 …`, dots), any email provider (Gmail, iCloud
  Private Relay, …). A typo'd email with a phone number is accepted.
- **Suspected spam is labeled, never dropped:** `[SUSPECTED SPAM]` subject prefix + a banner naming the signals;
  no visitor confirmation; never a conversion. Heavy traffic is **held and delivered** (an hourly `[HELD]` digest),
  not refused. Only a flood beyond 5,000 submissions a day is answered with "please call or email" (+ one
  `[ALERT]` email). During a spam wave, raise or lower the caps (env vars below) or ask the owner — never add a
  "temporary" challenge.
- **Never an artificial success:** the thank-you appears only after `/api/contact` confirms it stored (or
  delivered) the message.
- Never reinstate EmailJS or Web3Forms; never client-side email keys.

## Lead forms — how they work (v5, 2026-12-15; rules since the Sep–Nov 2026 lead drop)

Genuine form leads went 7 (Jul 27–Sep 17) → 0 for 7½ weeks with nobody noticing
(diagnosis: `C:\Googleads\LEAD_DROP_FINDINGS_2026-11-09.md`). Keep the forms simple, durable and measured:
- **Markup (59 forms; 55 until the IT Support Ads landing page, 2026-12-17; 56 until the Cloud Services Ads landing page, 2026-12-20; 57 until the Microsoft 365 Security Assessment Ads landing page, 2026-12-21; 58 until the Google Workspace Security Assessment Ads landing page, 2026-12-25):** every lead form is `<form action="/api/contact" method="post" … novalidate data-lead-form>`,
  so it still works when JavaScript or the script doesn't load: `/api/contact` answers a classic POST with a
  thank-you page (303 → `/api/contact?received=PLS-…`) or, when there is no way to reply, a page that names the
  problem with the form pre-filled. `gen_location_pages.py` emits the same form. Labels (owner, 2026-12-16):
  no field carries an asterisk, `required`, `aria-required`, `pattern` or `minlength`; the email label is "Email"
  (never "Work Email"); static `.form-error` spans stay empty (`/contact-form.js` writes the message); every form has
  BOTH an `email` field and a `phone` field, so a visitor can send with either (the Ads landing page got its phone
  field 2026-12-16); and each form's intro ends "Simply provide an email address or phone number so we can get in
  touch." (The IT Support Ads landing page, `/business-it-support`, uses the owner's 2026-12-17 wording instead:
  "Please provide either your email address or phone number so we can reach you."; so do the Cloud Services Ads
  landing page, `/los-angeles-cloud-services`, owner 2026-12-20, the Microsoft 365 Security Assessment Ads
  landing page, `/microsoft-365-security-assessment-us`, owner 2026-12-21, and the Google Workspace Security
  Assessment Ads landing page, `/google-workspace-security-assessment-us`, owner 2026-12-25.) Never write "name and
  email are required" or "Fields marked * are required" (check 19).
- **One script: `/contact-form.js?v=…` handles all 59 forms** (contact.html's inline handler and
  `assets/js/lead-form-ux.js` were retired 2026-12-15). One press sends at once (button disabled while sending);
  a random `submission_id` is reused for every retry, so the server records an inquiry once; network errors
  are retried automatically (1.5 s, 4 s, 9 s; 20 s per request); offline, the message waits for the connection;
  a reply that isn't our JSON (a proxy or Cloudflare page) falls back to a classic POST; messages are inline
  (never browser alerts) and **the fields are never cleared on an error**. **Success wording (owner, 2026-12-18,
  v5.4; every panel, the no-JavaScript page and the server's own message):** heading "Thank you for contacting Pro
  Link Systems." + "We have received your inquiry and sent a confirmation to your email address. A member of our
  team will contact you within one business day." ONLY when the reply says `confirmation:true`; otherwise "We have
  received your inquiry. A member of our team will contact you within one business day." Then the reference
  (prominent) and the page's own phone line. Never "check your inbox" when nothing was sent. The script writes it
  over each page's own panel text, so the panel markup and design stay as they are.
- **Cache-buster:** pages load `/contact-form.js?v=…`. Browsers keep the script for 24 h + 7 d stale
  (`_headers`), so **bump `?v=` on every page that loads it (64 as of 2026-12-25: the 59 forms + 5 form-less
  pages) whenever `contact-form.js` changes**; `tests/contact-form-client.test.mjs` fails unless every lead page
  loads the script's own `VERSION`, and an unversioned reference fails check 19.
- **Conversions:** the Google Ads conversion (`transaction_id` = the reference, one per inquiry), UET
  `submit_lead_form` and GA4 `generate_lead` fire only for a **countable lead** (reply `success:true`: not suspected
  spam, not a test, not staging) **on prolinksystems.com / www**. **No personal data goes to Google:** enhanced
  conversions (`gtag('set','user_data')`) were removed on 2026-12-15 and the form is emptied before the tags run.
  Everything else that was received fires GA4 `form_received_not_counted` only.
- **Page name without JavaScript (v5.6.1):** `contact-form.js` names the page; a visitor without JavaScript sends only the
  fields in the page, and 55 of the 59 forms carry no `source_page` field. The server then uses the path the browser
  reports (Referer, same site only, only what looks like a page address, never the query string). A label only: nothing
  is required, nothing is scored, and it is never advertising attribution (the channel comes from the first touch).
- **Server: `functions/api/contact.js` (`VERSION` 2026-12-30-v5.7). Durable first:** every submission is written
  to D1 (`CONTACT_DB`, table `inquiry`, created on first use) **before** the reply, then delivered (Microsoft
  Graph, `SEND_FROM` → `LEAD_NOTIFY`). A failed delivery is retried by a sweep (30 s, 2 min, 5 min, 15 min,
  30 min, then hourly) for 7 days, then marked `failed`. The sweep runs on any request to `/api/contact` (form
  posts, page beacons, the health check), at most every 20 s per data center. **Without D1** (binding missing,
  errors, or slower than 5 s) the notification is sent directly (two tries, no visitor confirmation); only when
  that fails too does the visitor get 503 + "call 1-800-890-6133 or email info@" with every field still on the page.
- **Labels (subject prefixes; the rest of the subject is unchanged, the weekly lead ledger parses it):**
  `New Contact Form Submission — Pro Link Systems Website [PLS-XXXXXX]` = a lead; `[SUSPECTED SPAM] ` (score ≥ 3:
  an old page's honeypot field filled, links in the name/phone, a link-heavy message, SEO/crypto pitch phrases,
  random-string fields, 3+ from one network in an hour); `[TEST] ` (an @prolinksystems.com sender, `pls_test=1` on
  the page URL, or "SYNTHETIC TEST" in the message); `[STAGING] ` (any host other than prolinksystems.com / www,
  e.g. a `*.plsmain.pages.dev` preview); `[HELD] …` (the hourly digest); `[DAILY STATEMENT] …` (v5.7, one a day, by
  reference number only, below); `[ALERT] …` (the 5,000-a-day cap, and
  since v5.5 the `[ALERT] Early warning: contact form capacity` emails, below). v5.6 adds
  `[REVIEW REQUIRED] Potential Website Inquiries (N) — Pro Link Systems Website` (Tier 2, below) and
  `[ALERT] Turnstile verification problem: website inquiries are being delivered individually — …` (the failover).
- **Duplicates:** the same `submission_id` → the same reference and one email; the same content within 10 min
  (two tabs, a no-JavaScript resend) → the same reference; later → a new inquiry whose notification names the
  earlier reference.
- **Visitor confirmation emails: `pass-verified` by default since v5.6** (owner's approval of 2026-12-19, section 6;
  `pass` from REL-20261218-G; OFF from v5.2, 2026-12-18 12:00 PT, because bots typed strangers' addresses into the
  forms and the site emailed third parties). Only a **Turnstile-verified Tier 1** visitor whose browser used the form
  page (a valid, unused form-page pass, below) can get one, within every limit below; `CONTACT_CONFIRM=pass` restores
  the v5.5 rule (no Turnstile needed). With Turnstile off or failing, few or none go out. Everyone
  else's reply says `confirmation:false`, so the page shows the "we have received your inquiry" wording (never
  "check your inbox"), and the notification carries an amber banner saying why none went. **Emergency stop:
  `CONTACT_CONFIRM=off`** (also 0/false/no/none/disabled; needs a new deployment), or revert the commit that set
  `CONFIRM_DEFAULT = "pass"`. `CONTACT_CONFIRM=on` restores the earlier every-visitor behaviour: only a lead on
  production with a usable email; never for a reserved/test domain, a link in the name/company/phone, a third one
  to the same address that day, or a delivery more than 2 h late; a staging host or a staff test confirms only
  @prolinksystems.com addresses. Changing this is an owner decision (production email behaviour).
  **Offer wording (REL-20261218-H, owner-approved):** the confirmation says "Free IT Consultation" (the site's
  term, Naming rule below) in its two places, never "discovery call", "complimentary" or "free assessment"; a
  test pins it. Any other change to the template text needs the owner's approval.
  v5.3 adds the selective modes `verified` (Turnstile) and `script` (the page's own script ran), with
  stricter limits: one per address a day, none to an address seen in another submission of the last 24 hours.
  **v5.4 (owner's approval of 2026-12-18, sections 4–5): `pass`, the approved mode.** When a visitor first uses a
  form, `GET /api/contact?cfg=1` (same origin, never cached) hands the page a short-lived pass signed by the server
  (HMAC, key derived from the existing Microsoft secret: no new setting), bound to that browser, valid 2 s to 6 h,
  usable once; the page sends it back as `form_pass` if it is ready and never waits for it. **It decides only
  whether a confirmation email may go out** — never acceptance, storage, notification, routing, holds, labels,
  conversions or recovery (a missing or bad pass is recorded and the inquiry goes on exactly the same). Outbound
  limits (all modes): per UTC day 1 per address, 2 per sending network, 3 per company email domain (personal
  mailboxes exempt) and 10 in all; pauses with ONE `[ALERT]` each: more than 3 in a clock hour (6 h), the daily
  limit reached, a Microsoft 365 refusal (403/429) or a second send failure in a day (24 h). The confirmation
  carries **no links**, nothing the visitor typed except the reference, and goes out after the notification (it can
  never delay it). Nothing escalates automatically: Turnstile is never switched on by code. Bounces / Proofpoint
  blocks arrive as emails in info@ (the Function cannot read mail), so the `genuine-inquiry-alert` routine watches
  for them. Each notification carries two grey lines: whether a confirmation is due, and the pass outcome.
- **Pattern check, observation only (v5.2):** a stricter multi-signal check records what it *would* say
  (`likely-automated` / `possible` / `none` / `unavailable` + reasons) in the stored row (`payload.shadow`), the
  daily counter `s:shadow:<verdict>:<kind>` and a grey line in the notification. **It changes nothing**: acceptance,
  storage, delivery, labels, holds, confirmations and conversions are decided exactly as before. "Likely automated"
  needs two independent kinds of evidence, one of them in the submission itself (never location, IP, VPN, email
  provider, missing optional fields, short messages, timing, cookies, JavaScript or language on their own). Its one
  D1 lookup has a 300 ms limit; an error or delay records `unavailable` and the inquiry goes on as before.
  `CONTACT_SHADOW=off` switches it off. Using its verdict for anything (e.g. routing to the digest) needs the
  owner's approval after the observation period.
- **Campaign routing (v5.3; ON since REL-20261218-E, owner's approval of 2026-12-18, sections 2–3) = TIER 3:** only
  a submission carrying a **verified campaign signature** (`SIGNATURES` in `functions/api/contact.js`: names ending
  "TefGM"; "SCAM SERVICE 24/7" / myxa.cc in the name, company or phone fields; since v5.6, from the 2026-12-19
  mailbox review and validated against every stored record: `xrumer-defaults` (big-brand placeholder company + a
  link in the message + the same single word as first and last name, or forum/HTML link markup), `link-in-name` (a
  full http(s) link in a name field; a bare "www." does not count) and `leadgen-template` (a lead-gen mailer's
  "unsubscribe.aspx?d=" opt-out link)) goes to the separate
  `[SPAM DIGEST]` (stored in full, the first at once, then at most every 4 hours, 100 per email and since v5.7 the
  rest within minutes, never discarded, never confirmed). Since v5.6 that holds **whatever Turnstile said** (a signature is high-confidence; tests and
  staging carry their label into the digest), but a failed or missing token alone never puts anything there.
  Everything else and every uncertain case stays out of it (Tier 1 or Tier 2, below). Never
  by location, IP, missing JavaScript, missing verification, personal email, short or blank messages, missing
  optional fields or speed. Routed rows don't count towards their network's flood rule, so a person sharing a
  network with a campaign is not held because of it. **Adding or widening a signature needs the owner's approval
  and the false-positive validation (tests/contact.test.mjs, "FALSE-POSITIVE VALIDATION") passing first**; the
  broader "on" mode was retired 2026-12-18 ("on" = "signature"). Rollback: revert the commit that set
  `ROUTE_DEFAULT = "signature"` (anything queued goes out at the next sweep), or the owner's emergency stop
  `CONTACT_ROUTE=off` (also 0/false/no/none/disabled) + redeploy. Health stays green while the digest is
  waiting; it turns red only when a routed row has waited more than 6 hours (`spam-digest-undelivered`); the
  30-minute threshold for ordinary inquiries is unchanged.
- **Turnstile tiers (v5.6, owner's approval of 2026-12-19).** TIER 1 = verified with no campaign signature: emailed
  individually at once (unchanged format), the only tier that can get a confirmation. **TIER 2 = not verified**
  (no token: JavaScript off, a blocked or slow widget, a direct POST; or a failed/expired/reused token; or
  siteverify unreachable): stored, then listed **in full** (contact details, message, page, time, reference, why)
  in a separate **`[REVIEW REQUIRED] Potential Website Inquiries`** email once the oldest has waited 15 minutes
  (`CONTACT_REVIEW_EVERY`, seconds); the sweep comes with the 5-minute health check, so **the longest wait is about
  20 minutes** (tested); never held, never combined with the spam digest, no confirmation, the visitor sees the
  usual thank-you and reference; the Ads conversion is unchanged (owner, section 7). Health turns red
  (`review-undelivered`) if one has waited 45 minutes; a failed send is retried at every sweep. TIER 3 = routing
  above. **Switches (each restores individual delivery of unverified inquiries; anything queued goes out at the next
  sweep):** `CONTACT_TURNSTILE=off` + redeploy (Turnstile off entirely: nothing loads; also no confirmations unless
  `CONTACT_CONFIRM=pass`); `CONTACT_REVIEW=off` + redeploy (Turnstile keeps running); **without a redeploy**, in the
  D1 console of `pls-contact`: `INSERT INTO contact_state (k, v, exp) VALUES ('switch:review', 'off', 4102444800)
  ON CONFLICT(k) DO UPDATE SET v = 'off', exp = 4102444800;` (undo: `DELETE FROM contact_state WHERE k =
  'switch:review';`). **Automatic failover:** a set-up error (Cloudflare refuses our secret; a form-page browser's
  widget reports an invalid site key or a domain not on the widget) at once, or 2 Cloudflare failures in a clock
  hour, turns Tier 2 off for 2 hours (renewed while it lasts), flushes the queue and sends ONE `[ALERT] Turnstile
  verification problem` (at most every 6 h); health lists `turnstile-failover` (warnings never change `ok`). The
  failover is per host class: `plsmain.pages.dev` (the production deployment's own address, not on the widget) can
  only trip the `[STAGING]` one. Widening Tier 3 or making a failed check stricter needs the owner's approval.
  **A code rollback to v5.5 or earlier must empty the review queue first** (v5.5 does not know the `review` status):
  set the database switch above, wait for the next sweep (about 5 minutes) to send everything queued in one review
  digest, check `SELECT COUNT(*) FROM inquiry WHERE status = 'review';` returns 0, then roll back (the prepared branch
  `rollback-v56-golive-2026-12-20`, reverts on top of the go-live; `rollback-v56-2026-12-20` is superseded). v5.5
  ignores `CONTACT_TURNSTILE_SECRET`, so the secret can stay. If the queue step was skipped, run once after the rollback:
  `UPDATE inquiry SET status = 'pending', next_try = 0 WHERE status = 'review';` (v5.5 then sends them individually).
- **Abuse safeguards (nothing is dropped):** more than 10 an hour from one network (IPv6 per /64) or more than
  200 notification emails a day (protects info@'s sending limits) → **held** and delivered in one `[HELD]` digest
  an hour (up to 100 per email, since v5.7 the rest within minutes); more than 5,000 stored a day → 503 + one `[ALERT]`. Env overrides
  `CONTACT_IP_HOUR_MAX`, `CONTACT_MAIL_DAY_MAX`, `CONTACT_STORE_DAY_MAX`. Body ≤ 100 KB (413), ≤ 60 fields,
  2,000 characters a field and 20,000 for the message (longer is shortened and marked, never refused), only
  plain top-level values (`__proto__` tricks ignored), everything HTML-escaped in the emails.
- **Privacy:** the IP is stored only as a salted hash (flood counting) and removed 7 days after delivery; a delivered
  submission's contents are purged after 30 days (v5.7, before: 7; 7 again while the database is more than half full;
  reference, status and page stay 400 days). Since v5.5 each clean-up purges by date (up to 14 days further back);
  about once a day a full pass also catches one delivered more than 2 weeks after it arrived (only after a long digest
  backlog or outage), so such a submission can keep its contents up to about a day longer. Logs (`evt: "contact"`, Cloudflare Pages →
  Functions → real-time logs) never carry the email, the IP or the message.
- **Monitoring:** `GET /api/contact?health=1` → `{ok, version, mail, store, login, queue, capacity, warnings}`
  (`ok` stays the first key and the only `"ok":` in the text: the uptime monitor's keyword is `"ok":true`); 503 + `reason` when mail
  or D1 is missing (`mail-not-configured`, `store-missing`, `store-unavailable`), Microsoft refuses the mail sign-in
  (`mail-login-rejected`, e.g. an expired client secret; checked even with no inquiry waiting, at most every 30
  minutes per set of credentials while it works and every 5 while it doesn't, one caller at a time: a new secret is
  checked on the next health check, a flood of checks can't flood Microsoft, and each real check logs
  `health-login`; an outage or throttling shows as `login: "unreachable"` and is not red on its own; it proves the
  sign-in only, so a removed Mail.Send permission or a wrong `SEND_FROM` still shows as `delivery-delayed` once an
  inquiry has waited 30 minutes), a notification has waited more than 30 min (`delivery-delayed`) or failed
  (`delivery-failed`), or a held inquiry has waited more than 2 hours (`held-undelivered`: its hourly digest keeps
  failing, or more than 100 are queued), and (v5.5, R1) while the 5,000-a-day storage cap is refusing submissions
  (`store-cap-refusing`) or the 200-a-day email cap is holding them for the digest (`mail-cap-holding`), until
  midnight UTC; earlier reasons keep their priority. The timely alert is an external uptime monitor on that URL (owner's account, free plan,
  every 5 minutes; each check also runs the retry sweep). `.github/workflows/contact-health.yml` is only a slow
  backup: GitHub has been starting this repo's scheduled jobs 6–21 hours late (Dec 2026). `POST /api/contact?beacon=1` (from the page, no cookies, no personal data) counts
  `form_start`, `validation_error`, `network_error`, `server_error`, `fallback_native`, `offline_wait` and
  `retry_success` per page per day in D1 (`contact_metric`, next to the server's own accepted / duplicate /
  delivered / delivery-failed / held counters). `GET /api/contact?metrics=1` with `Authorization: Bearer
  <CONTACT_ADMIN_TOKEN>` returns those counters and the last 500 inquiries without personal data (404 without
  the token; the secret is optional). GA4 events: `form_submit_attempt`, `form_error` (`reason`: validation /
  network / server_NNN / fallback_native), `generate_lead` (key event), `form_received_not_counted`. The SEO-intel
  collector stores `ga4.form_funnel_7d`; the engine raises `LEADS-form-failing` when attempts ≥ 3 with 0 leads,
  or errors ≥ 3, in 7 days.
- **Capacity and early warnings (v5.5, REL-20261219-A, owner's approval of 2026-12-19, R2).** Health adds
  `capacity` (today's percent of each limit: `stored_pct` of the storage cap, `emails_pct` of the email cap,
  `db_reads_pct` / `db_writes_pct` of D1's free 5,000,000 rows read and 100,000 written a day, `db_size_pct` of
  500 MB, `requests_pct` of the Workers free 100,000 requests a day; `null` without D1) and `warnings` (codes such as
  `stored-20`, `emails-50`, `db-writes-75`, `velocity` = 100+ stored in the last hour, `fallback-used` /
  `fallback-refused`, `delivery-retrying`, `held-backlog`, `spam-digest-backlog`, `capacity-unavailable`). **A
  warning never turns health red and never changes how anything is accepted, stored or delivered.** Levels: 20 / 50
  / 75 / 90 % of the storage cap, 50 / 75 / 90 % of everything else. Each new level sends ONE combined email to
  info@, `[ALERT] Early warning: contact form capacity — Pro Link Systems Website`, opening "Early warning, not an
  outage", at most once per measure and level per UTC day (database size: per week); a failed send is retried by a
  health check 30 minutes later. Database-wide measures are emailed from the live site only. The D1 and request
  figures come from a per-server meter (each D1 answer's own rows read / written / size), added to the day's
  `contact_metric` counters (`db:cap:*`, `db:s:fallback:*`) once an hour, every 15 minutes in heavy use and at once
  after a direct-email fallback: a lower bound, not a bill. Cloudflare's own figures: dashboard → D1 → pls-contact →
  Metrics.
- **Query reads (v5.5, R8): recurring queries read only what they need,** so daily rows read stay about flat as
  the 400 days of records grow (about 2–3 % of the free plan at 400 days, against more than 100 % by about 45 days
  before). The health queue figures and the due-delivery sweep read only waiting statuses (`inquiry_due`), the
  pattern-check lookup reads the last day by date (`inquiry_created`, at most 100 rows), the per-network count stops
  at the rule's 10 through the partial index `inquiry_iph_open` (created by the sweep, `IF NOT EXISTS`; campaign
  rows are not in it, so it costs no write for them and about 2 for each other inquiry), the purge and counter
  clean-ups read a date range, digests count their queue only when due, and the held digest no longer re-assigns
  `confirm` (it was always `skipped:held`). Every result is the same as before: `tests/contact.test.mjs` compares
  each new query with the old one on random databases, and the capacity simulation (owner's private folder,
  `ads/lead-forms-maint-2026-12-19/`) measured both at 30–400 days and in five bot floods. If D1 ever refuses the
  index, everything still works, only with more reads. **Writes are the scarce resource** (100,000 a day; about 14
  per stored submission): about 25,000 POSTs in one UTC day from an unrecognised flood would reach the limit, after
  which inquiries go to the direct-email fallback until midnight UTC. Don't add indexes or per-submission writes
  without counting them.
- **Accountability (v5.7): every stored submission can be found by its reference.** "sent" means that Microsoft 365
  accepted the email; the Function can't see whether it is still in the mailbox. So:
  (1) a digest that is full (100) sends the rest within minutes, and the number in its subject is the number it lists
  ("100; 30 more in the next email");
  (2) what a visitor typed appears in our internal emails without working links (`hxxps://example[.]com`, `plain()`), with
  a note where something was rewritten: a mail filter judges an email by its links, and one bad link could otherwise take
  a whole digest with it. Display only: the stored submission, the address and phone number to reply to and the reply-to
  header keep the original;
  (3) emails that carry an inquiry are saved to Sent Items too, so there are two copies in info@ (alerts and visitor
  confirmations as before);
  (4) `[DAILY STATEMENT]`: one email at the first sweep after 6 AM Pacific, listing every reference stored since the last
  statement once, grouped by the email that carried it, then anything still waiting or undelivered, then one line of
  totals. No names, contact details, messages or links. It comes on days without a submission too. `CONTACT_STATEMENT=off`
  + redeploy switches it off; live site only.
  **If an email named in the statement is not in the mailbox:** within 30 days its submissions can be sent again, in the D1
  console: `UPDATE inquiry SET status = 'spamq' WHERE ref IN ('PLS-…') AND payload IS NOT NULL;` for a spam digest
  (`'review'` or `'held'` for those digests; `status = 'pending', next_try = 0` for a single one). They go out with the
  next digest of that kind, a single one at the next sweep (tested).
- **Recovering an undelivered inquiry.** After 7 days of failed retries an inquiry is marked `failed`; its contents
  are kept (only delivered ones are purged) and the health check stays red. Fix the mail problem, then in Cloudflare
  → Storage & Databases → D1 → the database bound as `CONTACT_DB` → Console run
  `UPDATE inquiry SET status = 'pending', next_try = 0 WHERE status = 'failed';` — the next request to `/api/contact`
  (at the latest the 30-minute health check) delivers them with a "Delayed" banner (tested). To read them directly:
  `SELECT ref, created, payload FROM inquiry WHERE status IN ('pending', 'failed');`.
- **No wording under the forms (owner, 2026-12-16):** "remove any wording under the forms; no need to give any type
  of disclaimer". Nothing follows a lead form's Send button: no privacy notice, no response-time line, no links. The
  site footer keeps the Privacy policy and Your privacy choices links on every page. site_guard check 19 enforces it.
- **Tests: `node --test tests/contact.test.mjs tests/contact-form-client.test.mjs`** (D1 = real SQLite via
  `node:sqlite`, Node 22.5+; Graph mocked, any other outbound call fails the test; the client file runs
  `contact-form.js` in a vm sandbox with a small fake DOM). Then `site_guard.py`, a staging end-to-end test on the
  branch preview (needs the Preview mail variables + a separate D1 `contact-staging` bound as `CONTACT_DB`) and a
  **human** submit on a phone (cellular) and a desktop; confirm the info@ notification shows the attribution block.
- **Old deployments keep their old code and credentials.** Every Cloudflare Pages deployment stays reachable at
  `<hash>.plsmain.pages.dev` with the Functions and environment variables it was built with. Deployments from
  before 2026-12-15 still verify Turnstile (`TURNSTILE_SECRET_KEY` stays: the checkout uses it); the containment
  for those is rotating that secret, then optionally deleting old deployments with the war-room tool
  `seo/reports/program/phase-g/delete-old-pages-deployments.py` (dry run first). Never roll back to a deployment
  built before a rotation. A v5 deployment's `*.pages.dev` address labels everything `[STAGING]` (separate caps).
- **First touch on ad pages without a form (2026-12-07, decision A).** `/it-help-desk`, `/cloud-services`,
  `/cybersecurity-services`, `/ai-automation-services` and the home page load `contact-form.js` only so the first
  touch is recorded; a visitor who goes on to `/contact` keeps the ad attribution. Keep the tag if those pages are
  rebuilt, and add it to any new ad or sitelink destination that has no form. Added 2026-12-28 to `/about`,
  `/backup-disaster-recovery` and `/microsoft-365-support-los-angeles`, and 2026-12-29 to
  `/how-to-choose-managed-it-provider-los-angeles` and `/why-pro-link-systems` (sitelink pages that had been missed).
- **Ad click ids follow advertising consent (2026-12-07; privacy policy section 7).** `contact-form.js` and
  `/api/contact` keep `gclid`/`gbraid`/`wbraid`/`msclkid` (and `_gl`) only while advertising measurement is allowed
  (`plsConsent.ads()`: off for Global Privacy Control, a saved opt-out and the EEA until accepted). Otherwise they
  are not stored, not sent and stripped from the landing page, referrer and other URL fields. The server also
  honors `Sec-GPC: 1` and `ad_measurement=off`. Campaign tags (`utm_*`) are always kept. The form itself never
  depends on consent: it sends either way. **The checkout follows the same rule since 2026-12-29:** `checkout.js`
  drops and strips the ids the same way (a saved opt-out also counts when consent.js did not load or another tab
  saved it), looks again when the order is submitted, and sends `source.ad_measurement` = `on` or `off`; the server
  stores a `gclid` with an order only with an explicit `on` and never with `Sec-GPC: 1` (`cleanSource` in
  `assessment-base.js`, `start.js`). The flag itself is never stored, the order schema is unchanged, and an order
  never depends on attribution. Tests: `tests/checkout-consent.test.mjs`.
- Every notification carries **"How they found us"** (channel, landing page, first referrer, UTMs,
  gclid/msclkid, approx. location, device) from the session's first touch (`sessionStorage.pls_first_touch`).
- Ads landing page (`/managed-it-services`) + home: Hotjar + Clarity load on the
  first scroll/tap/key or after 6 s (main-thread time = Ads landing-page experience).
  Keep `/managed-it-services` LA-focused — it is the Google + Microsoft Ads landing
  page; the LA city page carries organic "managed IT services Los Angeles".
- **City pages carry the shared form (2026-11-11).** All 39 location pages
  (`managed-it-services-*.html` + `it-support-burbank.html`) have the standard lead form in
  a `#talk-to-us` section above the FAQ (styles in `/lead-form.css?v=…`, handler
  `/contact-form.js?v=…`), and their hero / CTA-band "free assessment" buttons
  scroll to it instead of sending people to /contact. `gen_location_pages.py` emits the same
  section and anchors. **Check 19 fails any lead form without `action="/api/contact"` or on a page that
  does not load `/contact-form.js?v=`.**
- **City pages are paid landing pages too (2026-11-14).** Google Ads city keywords
  ("it support pasadena") now land on the matching city page instead of
  `/managed-it-services`. Keep each city page's `#talk-to-us` form, `contact-form.js` and
  Google tag intact, and never rename or delete a city page without updating the ad
  destinations first (the ads team keeps the keyword → page list): a 301 would still
  work but lowers the ads' landing-page score.

## Home page, video and visual standards (2026-11-12)

- **Hero = one message + one proof line + two actions + the form.** Eyebrow, H1, a one-sentence
  verified-facts subhead, "Call 1-800-890-6133" + "Watch our story", and a proof row (4.9 on
  Google · in-house US help desk · 90% first contact). No video, carousel or bullet grid in the
  hero — the old video-first hero showed visitors a blank dark box until the video loaded.
- **Videos live in `#see-us-work`** below the stats strip, every entry has a `poster`
  (`/assets/video/<name>-poster.webp`, 1280×720 frames chosen from the video), the `<video>`
  is `preload="none"`, and the first video only loads when the carousel is about to scroll into
  view (IntersectionObserver) — it used to pull a 19 MB file on every home-page visit. Clicking
  a list item or the poster starts that video with sound. New testimonial video: add an entry
  to `VIDEOS` with `src`, `poster`, `title` (plain characters — titles are set as text, entities
  show literally), `badge`, plus a button in `#see-us-list`.
- **Phones always get a moving video or a play button (2026-11-16).** The poster + play button
  (`#vid-placeholder`, role=button) stay up until the video is actually PLAYING (`playing` or
  advancing `timeupdate`) and come back on any `pause` or refused `play()`; a paused video keeps
  its own frame, dimmed (`.frame-paused`). Never hide the poster on `canplay`/`canplaythrough`:
  that left phones with a still frame and no button whenever autoplay was refused (iPhone Low
  Power Mode, data saver) or slow on cellular. Every tap path (poster, "Tap for sound", list
  items, dots, arrows, "Watch our story") calls `play()` synchronously inside the tap — iOS
  refuses play/sound from a timer.
- **Contact page = form + phone only (2026-11-16).** The Calendly "book a discovery call" option
  was removed (0 client bookings in 5½ months; the subscription is cancelled) and `/thank-you`,
  which only existed as its booking redirect, 301s to `/contact`. Don't reintroduce a
  third-party booking widget without a reason; Microsoft Bookings comes with Microsoft 365.
- **Home reviews carousel = real, current Google reviews.** Rebuilt 2026-11-17 from the Google Business
  Profile API (newest 2026 reviews, 4-5 stars). Every card must match a review on the live profile (on
  11/17, 9 of the 15 old cards didn't). Quote the reviewer's own sentences only; mark cuts with an ellipsis;
  show month + year, never "2 years ago". Skip reviews whose specific claims we can't verify. Refresh
  tooling lives in the private war-room repo (`tools/google-reviews`), not here.
- **Real photos only.** People imagery comes from `assets/photos/` (the 2026 brand shoot,
  registered in `assets/variety_assets.json`) — never stock or AI images of "our team".
  Web copies go in `assets/photos/web/` as WebP with width/height set. `assets/gbp/` frames
  carry a logo watermark: fine for the Business Profile, avoid on the website. **Captions and
  alt text describe only what is visible** (a technician in a Pro Link polo helping someone) —
  never a location, team or role nobody has confirmed: some shoot frames (`lab_consult`,
  `tech_workbench`) were clearly taken in a client's lab, so "our help desk team, Woodland Hills"
  was replaced on 2026-11-12. In use: home why-us card (`techs-at-desks-{720,921}.webp`, since 2026-11-17). Brian rejected there: `team-dual-monitor`,
  the mid-sentence interview still `brian-shad-home-*`, and ANY portrait of himself on the home page, About story top-right
  (`office-woodland-hills-{720,1005}.webp` since 2026-11-17 — Brian didn't like the deskside shot there;
  `deskside-support-*.webp` is now unused).
  **2026-11-17 photo pass (Brian reviewed the folder; he is the man in the portraits and the
  light-blue-shirt video frames; Snitzer, Waverly and Optical Zonu OK'd stills; the Woodland Hills
  building is our office).** In-flow photos use `<figure class="page-photo">` (+ `--wide` in full
  containers, `--top` above the law/manufacturing stat cards); `managed-it-services.html` and
  `case-studies.html` don't load `_shared.css`, so they carry the same rules inline (`.cs-photo`).
  Placed: About (`brian-shad-cto`), help desk, backup & DR, why-us, vCIO, managed IT, law firm,
  manufacturing, education, nonprofit, contact (building) and three case studies. Blog bylines
  carry `post-avatar` = `brian-shad-byline-160.webp` (top square of portrait #4 so the whole face fits
  the circle; generate_blog.py writes it). Brand-video frames have a logo bug top-left —
  crop it; the old site ("one-stop shop") shows on some wall screens — blur or crop it. Never use
  the AI-generated group PNGs, frames with children, or anything showing client labels/IPs or
  security-camera feeds (those sit in the Dropbox `hold` subfolder). City pages: no photos yet.
- **Readable sizes:** body/card copy ≥ 16px (`.card p` 1rem), form inputs 16px (smaller makes
  iPhones zoom the page on tap), labels ≥ .8rem. Bump `?v=` on `lead-form.css` /
  `contact-form.js` when they change (CSS/JS cache 24 h + 7 d stale). **`_shared.css` is versioned
  too since 2026-11-12** — after changing it run `python bump_shared_css.py <yyyymmdd>` (rewrites the
  `?v=` on all ~165 pages + `generate_blog.py`, byte-exact). Cloudflare's edge kept serving a
  27-minute-old copy to the industry pages after a deploy (`cf-cache-status: HIT`); an
  unversioned CSS/JS change can take up to 24 h to reach visitors. The 16px input size is
  enforced site-wide by the last rule in `_shared.css` (`!important`, because many pages style
  their forms inline after it loads) — industry pages were 13px and contact 14.4px before it.
- **No sideways scroll on phones.** Every page must fit a 390px-wide screen. `_shared.css` stacks
  inline two-column grids written `grid-template-columns:1fr 1fr;gap:4x/5x/6x` (the industry pages'
  text + visual blocks) at ≤860px; it matches the inline style text, so write inline grids without
  spaces, or better, use a class with its own media query. Pages that don't load `_shared.css`
  carry their own rule (the Ads landing page: `.lp-section [style*=...]`; `case-studies.html`: a
  ≤700px block). Never put `white-space:nowrap` on a sentence-length link. Check on 2026-11-12:
  7 of 87 pages overflowed (case-studies 120px, manufacturing 157px, technology 101px,
  financial 54px, healthcare 43px, law 32px, home 19px) → 0.
- **Testimonial attribution:** a quote shown under a client's name must be traceable to that
  client (their Google review, their own words in their video, or a written approval). The Ads
  landing page video cards had "first ring… back up in under an hour" (Optical Zonu, "David R.")
  and "a real engineer answers the phone" (Waverly, "Michael T.") with invented initials, and
  Alan B. Snitzer's Google review under "LM" — fixed 2026-11-12 (captions for the videos, the
  Snitzer review credited to him). Check the reviews with the GBP v4 API before quoting anyone.
- **Check 21 (site_guard):** every classic inline `<script>` must parse (one Node process
  compiles them; skipped with a NOTE if Node is missing). Added after a `/* … */` note written
  inside an existing block comment broke the home page's whole script block for a day.

## No compliance advertising + verified claims only (2026-11-09)

Owner (Brian, 2026-11-09): **"I don't want to advertise any compliance work as we mostly
outsource it."** Applies to ads, landing pages, site copy, the Business Profile and every
generator (blog, GBP posts, social, SEO engine).
- **Never** claim a compliance status ("HIPAA-compliant/ready", "SOC 2 aligned", "HITECH
  compliant", "Full compliance") or sell compliance delivery ("BAA included", "CMMC
  documentation", "risk analysis", "we prepare you for audits/assessments", "compliance
  assistance"). Describe the IT side instead (encryption, access controls, MFA, patching,
  monitoring, documented environment, restore-tested backups). At most one honest line per
  page: "we work alongside your compliance advisor and handle the IT side". Informational
  explanations of a regulation (blog, the LA cyber report) are fine. **Pro Link signs BAAs
  with healthcare clients** (Brian, 2026-11-10; verified fact F015) — state it plainly as a
  contractual fact (the healthcare page does), never as a compliance service or in ads.
- **Claims come only from `editorial/verified_facts.json`** (master: war room
  `cmo/verified-facts.json`): F003 is always "average ticket first-response time: 15
  minutes" (never "under 15 minutes", "within 15 minutes", "&lt;15m"); no "500+", "99.9%
  uptime", "uptime SLA/guarantee", "guaranteed response", "Fortune 1000" (except the factual
  Cunico/BWX description), "month-to-month", "no contracts" (there is an MSA). Unsourced
  industry statistics are removed or given a named, dated source. **Confirmed 2026-11-10:**
  unlimited support on managed plans (F016) and same-day on-site support when needed (F017;
  say "when needed", not a promise for every request).
- **Testimonials:** the anonymous "Los Angeles ___ Client" quotes came from
  `build_industries_1.py` template data (fabricated) and were replaced on 2026-11-09 by a
  verified "How our help desk performs" proof block (15 min / 90% / &lt;1 hr / 1999 + link to
  /case-studies). Named real-client quotes are never edited — and a quote is only "real" if
  it can be traced: the quote the site attributed to Alan B. Snitzer ("over 21 years") was
  another client's 2018 Google review with the number changed; it was replaced on 2026-11-10
  with Snitzer's own review text. Snitzer = **client since 2006** (owner, 2026-11-23; the social facts file F011 still says 18-year). Cunico and CR&R
  mention permission granted by Brian 2026-11-10.
- **No `aggregateRating`** anywhere (removed from 10 pages on 2026-11-09).
- **Enforced by `site_guard.py` check 20** (compliance-status claims, response-time wording,
  500+, 99.9% uptime, "no contracts", aggregateRating; the BAA rule was dropped 2026-11-10). Do not
  weaken it to make a page pass — fix the copy. **Added 2026-11-11:** "no annual contracts" (say
  "no long-term contracts") and unconditional same-business-day on-site claims ("technicians are
  dispatched the same business day") — 20 city pages, the Ads landing page and the city
  generator said both; rewritten to F017 "same-day on-site support when needed". Also
  compliance-alignment wording ("SEC/FINRA and GLBA-aligned", "SOC 2 aligned"), and **check 20 now
  scans `llms.txt` too** (it still said "SEC/FINRA and GLBA-aligned IT" because only HTML was
  checked). `llms.txt` carries a "Key Facts" block built only from `verified_facts.json` (citable
  F001–F005, F007, F008, F012–F017) — keep it in sync when a fact changes. Self-test for the
  patterns: they must flag the 11/11 claims and must NOT flag "no long-term contracts",
  "same-day on-site support when needed" or "we work alongside your compliance advisor".
  Check 20 also **renders animated counters** (`data-target` + `data-suffix` + the label after them)
  before matching: the home and about pages counted up to "500+ CA Businesses Served" and "98% Ticket
  Resolution Rate" until 2026-11-11 because the numbers lived in attributes. Counters now show only
  verified facts and carry their final value in the HTML (crawlers and AI readers don't run the animation).
- Google Ads: compliance terms are campaign negatives; ads/callouts/sitelinks use verified
  facts only; campaign-level sitelinks only (ad-group sitelinks override the campaign set);
  each ad group sets `final_url_suffix` with its own `utm_content`.
- Generators: `generate_gbp_post.py` "Compliance Corner" → "Backup Reality Check";
  `editorial/standards.md` carries the rule; `generate_blog.py` compliance topics removed and
  the blog runs weekly (Tuesday 16:00 UTC); `llms.txt` service descriptions are claim-free;
  the SEO engine's content-gap list no longer includes CMMC / NIST / ITAR / GCC High.

## Assessment coverage in words — PERMANENT RULE (owner, 2026-12-28)

Three things are separate measurements and are never mixed up:
1. a **rule definition**: a check that exists in the assessment software;
2. an **evaluated control**: a check that could be carried out in one client's environment. It depends on the client's
   licensing, the permissions granted and the configuration data available, so it differs from client to client;
3. a **finding**: what the client sees in the report.

- **Never advertise numerical assessment coverage** (a count of controls, checks, settings, rules or policies, or how many
  were completed or follow a published baseline) unless the figure is supported by documented evidence AND applies to the
  service being advertised. The one documented figure is the Microsoft 365 assessment's **13 areas**: each area has
  controls that are evaluated at every licence level. It never applies to Google Workspace.
- **Say it in words:** "key security controls across identity, email, sharing and devices". Where it helps, add that what can
  be assessed depends on licensing, permissions and the configuration data available, and that anything that can't be
  assessed is listed as not assessed.
- **CISA SCuBA:** the Google Workspace alignment is partial. "Most of the controls correspond to a policy in the CISA SCuBA
  security baselines" is accurate; never certified, endorsed, complete or guaranteed, and never a count.
- **Scope:** website pages, articles, social posts, ads and ad handoffs, sales material and every generator.
- **How it holds:** `assessment_claims.py` finds a numeric coverage claim and puts it into words. `content_studio.py`,
  `generate_blog.py`, `announce_blog.py` and `gbp_backfill.py` run it before anything is rendered or published, so a stray
  number is reworded and never holds a post back. `site_guard.py` check 25 runs the same detection on every page and on
  the generators' own inputs (facts, standards, backlog, queued announcements, `llms.txt`). Its `COVERAGE_LATER` list
  names the pages that still carried a number on 2026-12-28. The list goes away with the scheduled content release that
  corrects the last of them; never add a page to it to make a build pass.

## Google rating and review count (2026-12-08)

- **One source of truth: `data/google-reviews.json`** (`ratingValue`, `reviewCount`, `placeId`). Never type the
  rating or the count into a page, a meta description or a generator. Pages get them from the data file via
  `python google_reviews.py stamp`; generators call `google_reviews.rating_text()` / `count_text()`
  (`gen_location_pages.py` does).
- **Known phrasings only** (`google_reviews.PHRASES`): "Rated X/5 on Google" / "Rated X on Google", "X · Average
  Google rating", "Google rating … X out of 5", stat blocks "X … Rated on Google", and "N Google reviews" for a
  count. On 2026-12-08: 34 copies of the rating in 26 files (12 visible on 9 pages, 22 meta tags on 18 pages).
  `python google_reviews.py list` prints every copy (file, line, value, visible/meta).
- **Review count on high-intent pages only** (Brian, 2026-12-08): "4.9★ average Google rating from 43 Google
  reviews", the count linked to the Google reviews page (`https://share.google/ab8YpK16DxCYbt1Hd`), on the home page
  (hero fact + reviews block), `/managed-it-services` (hero fact), `/why-pro-link-systems` (testimonials lead),
  and as a `hero-note` line under the hero buttons on `/managed-it-services-pricing-los-angeles`, Woodland Hills,
  Downtown LA and (Brian, 2026-12-14) `/managed-it-services-los-angeles`, plus (Brian, 2026-12-17) the hero badge on
  the IT Support Ads landing page `/business-it-support`, and (Brian's brief, 2026-12-20) the hero badge on the Cloud
  Services Ads landing page `/los-angeles-cloud-services`, and (Brian's briefs, 2026-12-21 and 2026-12-25) the hero
  badges on the two assessment Ads landing pages, `/microsoft-365-security-assessment-us` and
  `/google-workspace-security-assessment-us`. Visible copy only: meta descriptions keep "Rated X/5 on Google" without a count. Never add a
  count or rating to blog posts, legal/privacy pages or the security-assessment / self-service pages (the only
  exceptions are those two Ads landing pages, at Brian's explicit request; `/m365-security-assessment`,
  `/google-workspace-security-assessment`, `/self-service` and their order pages stay without). The star is
  an inline `aria-hidden` SVG directly after the number (a typed ★ there would break the "X average Google
  rating" phrasing). Downtown LA is a `gen_location_pages.py` page, but its body is hand-edited (the generator
  never rewrites an existing page without `--force`).
- **Enforced by `site_guard.py` check 23**: a copy that differs from the data file, an unrecognised phrasing of our
  Google rating or count, or a number in generator code fails the build. Fix with `stamp` or rephrase the copy;
  never weaken the check. Its look-alike detector skips generated `blog/` articles (known phrasings are still
  checked there) so a post about someone else's ratings can't block the blog bot.
- **Daily sync:** `.github/workflows/google-reviews-sync.yml` fetches Google's numbers (Places API (New) when
  `GOOGLE_PLACES_API_KEY` is set, else the Business Profile API with the existing `GBP_*` secrets) and, when they
  changed, opens a PR that auto-merges after `guard`, like the blog bot. More reviews or a new average update
  automatically; FEWER reviews change nothing and fail the run (re-run with `accept_decrease=true` if real).
  Manual update: `python google_reviews.py set --rating R --count N`. Setup: `GOOGLE_REVIEWS_SETUP.md`.
- **Still no `aggregateRating`** (check 20). The markup removed on 2026-11-10 from 10 pages carried a stale
  hardcoded `"reviewCount": "37"`.

## SEO / local-search push (2026-10-14)

- **City-page titles/H1s are dual-intent**: "Managed IT Services & IT Support {City} |
  Pro Link" / H1 "Managed IT Services & IT Support in {City}, CA". GSC + Ahrefs showed
  "it support {city}" and "it services {city}" OUT-volume "managed it services {city}"
  (Pasadena 600 vs 300/mo, Burbank 600, Irvine 700) while every title targeted only
  the latter. `gen_location_pages.py` was synced to the live pages on 2026-10-14
  (CITIES titles/metas = live values; `body()` H1 + the Nearby `/case-studies` proof
  link patched; render-tested), so new CITIES entries and `--force` regenerations
  inherit the formula — write new entries' title/meta in the same dual-intent form
  (<=60 / <=155 rendered chars). Sync method: copy live page values INTO CITIES
  (the live page is the source of truth), never the reverse.
- **SUPERSEDED 2026-12-14** by "Ads landing page vs organic Los Angeles page" (end of this file): the
  Ads landing page is now noindexed and every organic link points to `/managed-it-services-los-angeles`.
  History: **Cannibalization split**: `/managed-it-services` (hub) owns "Managed IT Services
  Los Angeles"; `/managed-it-services-los-angeles` owns "IT Support Los Angeles". The
  hub was **"Crawled – currently not indexed"** (Google treated it as a duplicate of
  the LA page) despite 142 inbound links. Fixed by differentiating it (title/H1, a
  6-Q FAQ section with FAQPage + LocalBusiness + BreadcrumbList schema) and making it
  the FIRST footer "Services" link site-wide plus a homepage link. **Request
  Indexing must be done in the GSC UI** — the API's URL Inspection is read-only.
- Meta descriptions use only verifiable hooks: flat-rate, "no long-term contracts"
  (never "no contracts" — there is an MSA), since 1999, "Rated X/5 on Google"
  (the live Google rating from `data/google-reviews.json`; never type the number, see
  "Google rating and review count" below). No aggregateRating markup: Google ignores
  self-serving review stars on LocalBusiness/Organization.
- Every city page now carries Speakable, office GeoCoordinates (34.1684, -118.5997
  = the HQ; never fake per-city coords), a "Nearby service areas" section and a
  `/case-studies` proof link. `update_site_links.py` NEARBY_ADD only appends to
  existing Nearby blocks; `apply_cs2`-style inserts are needed for pages without one.
- Local pack reality: Pro Link is ABSENT from the Woodland Hills local pack (its own
  city — TeamLogic IT / Intelligent IT / Heed hold it) and Places returns no IT
  category type for the listing. GBP primary/secondary categories are a manual,
  solo dashboard task (see GBP rule above) — the highest-impact lead lever outside
  the site. Pages at organic #3–7 earned ZERO clicks because the local pack + AI
  answers sit above them; measure clicks + position on money queries, not impressions.

## Autonomous SEO/GEO/AEO engine (2026-10-14)

- The engine lives in the PRIVATE war-room repo (`prolink-warroom/seo/`, workflow
  `seo-daily.yml`, 15:15 UTC daily + manual dispatch). It checks this repo out with
  the `SITE_REPO_PAT` secret and **only ever opens pull requests** — it never pushes
  to `main`, so the desktop auto-commit watcher and the engine cannot race.
  LOW-risk fixes → PR labelled `automerge`; MEDIUM → PR labelled `automerge` +
  `medium-risk` (auto-merged too since 2026-10-15 by owner decision — nothing waits
  on a human); HIGH/external → a rolling monthly GitHub issue, never automated.
  Reports, intelligence, ledger and state stay in the war room (this repo is public
  — never put reports or strategy here).
- `pr-checks.yml` runs `site_guard.py` on every pull request as the job `guard`. The
  ruleset `main-protection` REQUIRES the status check named exactly `guard` (GitHub
  Actions); that required check is the only thing standing between an engine PR and
  `main`, so never rename the job, never remove the requirement, and never flip
  `risk_policy.low_auto_pr` / `medium_auto_merge` on without it — GitHub auto-merge
  merges instantly when no checks are required.
- That same required check blocks DIRECT pushes to `main` (`GH013: Required status
  check "guard" is expected`) — the desktop watcher and the editorial engine push
  directly, so the ruleset must keep **Repository admin** on its bypass list
  (*Always allow*). The engine's reconcile step verifies the `guard` check-run on
  the PR head itself before merging, so the bypass never weakens the engine's gate.
- GitHub re-evaluates auto-merge only on events (a check finishing, a push, a
  review), not on a ruleset edit, so an armed PR can sit "clean" and unmerged. The
  engine's reconcile step (daily run + `seo-reconcile.yml` every 4 h) merges clean
  policy-allowed engine PRs through the API — GitHub still enforces `guard` there —
  updates branches behind `main` and closes conflicted ones. It only ever touches
  `seo/auto-*` branches; human PRs are left alone.
- Engine commits are authored `prolink-seo-engine`. If the guard ever fails on
  `main` within 48h of an engine merge, the engine blocks further changes and names
  the commit to revert (rollback = revert PR).
- Daily audits run on the local checkout (complete, quota-free); `site_guard.py`
  remains the invariant gate and must not be weakened to make an engine fix pass.

## Self-service apps: online ordering + checkout (2026-11-19)

Brian: the Microsoft 365 Security Assessment ($2,500) is "our first app of a series of such apps
that I would like to host on our site similarly". Every app follows this one pattern:
- **Pages per app.** `/<slug>` = the product page: a ROOT `.html` file, indexed, in `sitemap.xml`,
  `llms.txt` and `_redirects` (`.html` -> clean), full site nav + footer, scanned by the guard.
  `/<slug>/order` and `/<slug>/thank-you` (plus app-specific pages) live in a `<slug>/` folder:
  `noindex`, not in the sitemap, slim checkout footer (no city list, so nothing drifts). The guard
  only scans root + `blog/`, so check sub-pages by hand to the same rules (one h1, apex canonical,
  valid JSON-LD, alt text, check-20 claims, inline JS parses). Check 19 (lead forms: only
  name/email required) does NOT apply to order forms: a purchase legitimately requires what its
  order contract requires.
- **Hub.** `/self-service` lists every app (a card + an `ItemList` entry). Site-wide links go to the
  hub, never to an individual app. Since the 2026 redesign they live in the shared chrome
  (`chrome/header.html` + `chrome/footer.html`, written into every page by `chrome/apply_chrome.py`):
  the utility bar, the Solutions menu's feature box, the mobile drawer and the footer's Company column,
  all labelled **"Security Assessments"** -> `/self-service` (2026-11-30, with app #2; they pointed at the
  Microsoft 365 page while it was the only app). The two product pages link each other ("On Google
  Workspace instead?" / "On Microsoft 365 instead?" under the hero options). Adding an app = a hub
  card, never a site-wide edit. (The pre-redesign "Assessments" top-menu item of `update_site_links.py`
  step 7 and its footer step 6 belong to the old templates.)
- **One app = no hub (Brian 2026-11-20) -- undone 2026-11-30 with app #2.** While there was a single
  app, `_redirects` sent `/self-service` to it with a 302 and the hub was `noindex` and out of
  `sitemap.xml` + `llms.txt`. Now the hub is `index, follow`, in the sitemap and `llms.txt`,
  `/self-service.html` 301s to `/self-service`, and each app's BreadcrumbList is Home › Self-Service
  Assessments › app. Hub cards are fixed-width and centred (`.app-cards`).
- **Top menu fit.** With 8 items the desktop menu needs ~1,100px, so `_shared.css` tightens it below
  1200px, hides "Home" below 1040px (the logo is the home link) and shows the ☰ menu below 920px
  (measured on home, services, industry and blog pages: no overflow or wrapping at any width).
  Re-measure before adding another menu item; `bump_shared_css.py <date>` after any `_shared.css` change.
- **Where the assessments are promoted (Microsoft 365 2026-11-20; Google Workspace added 2026-11-30 at
  Brian's request: "the home page has a banner about assessment which only displays microsoft").**
  Every claim follows "Assessment coverage in words": Microsoft 365 key security controls across 13
  areas; Google Workspace key security controls, most of them matching a CISA SCuBA policy; both
  read-only, findings by severity, checked by our team, review call, $2,500, remediation quoted separately.
  - BOTH platforms (one button per platform: visible text "Microsoft 365" / "Google Workspace", full
    product name in `aria-label`, so the label never wraps at 360px; equal widths via `min-width:200px`
    in rows, or a `flex-direction:column` wrapper when stacked): home page `.pl-feature-strip` after the
    practices grid (3 + 3 app icons, 28px, like the Solutions menu box), the home Cybersecurity practice
    link (-> hub) and closing note; `services.html` "PAID ASSESSMENTS" `.pl-offer` (icons too);
    the `.assess-callout` above the CTA band on `cybersecurity-services`, `email-security-services` and
    `identity-access-management`; the t4 "Microsoft 365 vs Google Workspace" post; the notes on
    `cloud-services` (checklist) and `contact`; the `about` timeline ("Today"); the "Service of
    interest" dropdown on `managed-it-services` (free text in `/api/contact`, no allowlist); and
    `privacy.html` sections 1, 2, 3, 5 (see below).
  - Microsoft 365 ONLY (the topic is Microsoft-specific): t89 tenant prep, t106 OAuth app grants
    (Entra consent), t49 Copilot, the 2026-11-20 assessment article (Brian-approved wording, plus its
    registry CTA), `microsoft-365-support-los-angeles`. The menu, footer and drawer go to the hub.
  - New CSS stays inline (no `_shared.css` change, so no site-wide `?v=` bump); if the two-button
    pattern spreads, move it into `_shared.css` and run `bump_shared_css.py`.
  - **Privacy policy:** the counsel-approved text (2026-11-25) named only the Microsoft 365 checkout;
    the GWS branch adds the Google Workspace order (incl. the super admin's email) and a change-log
    line, and resets the effective date to "on publication", so `golive_check` 15 fails until the
    release commit runs `python chrome/set_policy_date.py <go-live date>` (also set the sitemap
    `lastmod` of /privacy to that date). Brian approves the wording before go-live.
  - Off the site (Ads, GBP, LinkedIn, Bing) the Google Workspace assessment is not promoted yet: each
    waits for Brian.
  **Naming rule (Brian 2026-11-20):** "assessment" means the PAID products only (Microsoft 365, Google
  Workspace). The free discovery
  offer is the "Free IT Consultation" (or "free security/cloud/network consultation"): renamed from
  "free ... assessment" on 70 pages, the generators (gen_location_pages, generate_gbp_post,
  social_render, social_graphic, build_industries_1) and the Google Ads copy. Never reintroduce
  "free assessment" wording.
- **Shared front end.** `/assets/apps/apps.css` + `/assets/apps/checkout.js` (versioned `?v=`, bump
  on change). The order form is `<form data-checkout-product="<slug>" data-value data-currency>` with
  Turnstile; the thank-you page is `[data-checkout-thankyou]` with `[data-state]` panels. The script
  records first touch exactly like `contact-form.js` (`sessionStorage.pls_first_touch`; ad click ids only while
  advertising measurement is allowed, see "Ad click ids follow advertising consent").
- **Payment is embedded (2026-11-20, Brian: keep customers on our branded page).** After `start`,
  checkout.js hides the form and shows a "Payment" step below it: Authorize.net's hosted form in an
  iframe (token posted into it), the order summary stays beside it. Authorize.net only lets us set
  its accent color, button text and merchant name (no logo), hence the iframe. It talks back through
  the same-origin relay page `/assets/apps/anet-communicator` (URL sent in every token as
  `hostedPaymentIFrameCommunicatorUrl`; never move it): resize and cancel. Brian found the first
  version (Authorize.net's full form in a bordered 640 px frame) ugly, so the box is kept SMALL: the
  billing name/address is collected on OUR form (`bill_first_name`, `bill_last_name`, `bill_address`,
  `bill_city`, `bill_state`, `bill_zip`; required by `start` for every app; sent as `billTo`, never
  stored) and the hosted form shows only card number, expiry, code and Pay (billing block, order
  summary and Cancel button turned off); the iframe is borderless with `scrolling="no"` (as in
  Authorize.net's sample app) and takes exactly the height Authorize.net reports (6 s no-message
  fallback 900/1100 px). The embedded session has NO Authorize.net receipt (it was clipped in the
  frame): on `transactResponse` success the page goes straight to our thank-you page. `start`
  therefore returns two tokens per order: `token` (embedded, `showReceipt:false`, relay page) and
  `full_token` (full-window fallback / redirect mode, with receipt). The step polls
  `/api/checkout/status` and goes to the thank-you page once the webhook has verified the payment;
  the receipt's "Continue" (or "Cancel") page loaded inside the iframe lifts itself to the top window
  (top of checkout.js). Fallback link "Open it full-window" posts the same token to Authorize.net's
  page; `data-checkout-display="redirect"` on a form skips the iframe entirely. The site sends no
  X-Frame-Options/CSP, so no header changes were needed; if a CSP is ever added, allow
  `frame-src https://accept.authorize.net https://test.authorize.net` and let Authorize.net frame the
  relay page.
- **One checkout for every app.** Routes `functions/api/checkout/{start,anet-webhook,status}.js`;
  shared code (not routes) in `functions/_lib/checkout/`: `core.js`, `github.js`, `products.js`
  (registry), `products/<slug>.js`, `schemas/`. Payment = Authorize.net Accept Hosted: the site
  never sees card data. ONE webhook for all apps -> `https://prolinksystems.com/api/checkout/anet-webhook`,
  subscribed to TWO events: `net.authorize.payment.authcapture.created` and
  `net.authorize.payment.fraud.approved`; routed by order-id prefix (`PREFIX-YYMMDD-XXXX`, unique
  prefix per app). It fires for every transaction on the account and ignores anything that isn't a
  pending website order.
- **Secrets / bindings** live only in Cloudflare Pages (entered by Brian; never in source, chat or a
  briefing): `ORDERS` (KV binding), `ANET_ENV` (`production`|`sandbox`; anything else = checkout off),
  `ANET_API_LOGIN_ID`, `ANET_TRANSACTION_KEY`, `ANET_SIGNATURE_KEY`, and each app's hand-off
  credential (M365: `GITHUB_ORDERS_TOKEN`, fine-grained, `brianshad-usa/m365-security-agent` only,
  Issues read/write only). Reuses `TURNSTILE_SECRET_KEY` and the contact form's `MS_*`/`SEND_FROM`
  for failure alerts (one email per problem per 6 h). The webhook verifies every payment with
  getTransactionDetails: newer Authorize.net accounts have the Transaction Details API on with no
  setting (the 2026-11 sandbox shows none in either UI); if an account shows a "Transaction Details
  API" setting under Account > Settings, it must be enabled.
- **Authorize.net account settings that matter:** "Transaction Processing Mode" Enabled (the old
  Test Mode OFF), or payments get no transaction id and no webhook. Fraud Detection Suite >
  **Amount Filter** applies to every card payment on the account: it must not "decline" an app's
  price (and "hold for review" means each order waits for Pro Link's approval). The sandbox default
  is Upper Limit 1,000.00 + "process as normal and report" (an email per order). Sandbox test
  card 4111 1111 1111 1111; billing ZIP 46282 forces a decline; retrying the same card/amount/order
  within ~2 minutes = "duplicate transaction".
- **Rules that keep money and data safe:** Turnstile is strict on `start` (no stale-token pass);
  the price comes only from the product module; the webhook checks the HMAC, then re-reads the
  transaction (captured, exact amount, invoice = a pending order) before any hand-off. By the
  transaction's current status (`core.paymentState`): declined -> a plain "Card declined" email
  naming the customer (sales follow-up; no alarm); held by a fraud filter -> an email to approve or
  decline it in Authorize.net, and approving it (event `fraud.approved`) hands the order off
  automatically; processing error -> log only; anything else or a wrong amount -> "needs a look"
  email; a SECOND, different payment for an already-paid order -> "refund one" email. Every order
  handed off gives Pro Link one "New paid order" email at once, and an order whose payment is verified
  is kept for 45 days even if its hand-off fails (an unpaid one: 7 days). Hand-offs
  are idempotent (paid flag + KV lock + existing-issue check; the M365 agent also closes a second issue
  for an order_id it already has, and blocks concurrent duplicates, without registering or emailing
  anything; agent spec updated to these endpoints in commit ed90fac); the GitHub hand-off refuses to post
  customer details unless the repo is private; sandbox orders carry `"test": true` and never fire
  conversions; customer text is escaped so it can't break the issue's ```json block.
- **Tracking:** GA4 `begin_checkout` (order page) and `purchase` (thank-you; `transaction_id` = order
  id, value, currency) + UET `purchase` (`revenue_value`). The thank-you page fires them only after
  `/api/checkout/status` reports the webhook-verified payment, once per order. The Google Ads purchase
  conversion fires from `data-ads-send-to` on the thank-you page: M365 = conversion action "Purchase -
  M365 Security Assessment" (id 7911721395, Purchase, value from the tag, every conversion, deduped by
  transaction_id) = `AW-1068497497/ySHlCLOTzbwdENn0v_0D` (2026-11-20). A new app gets its own action:
  Google Workspace = "Purchase - Google Workspace Security Assessment" (id 7924513097, same settings, primary)
  = `AW-1068497497/PuDcCMny2cIdENn0v_0D` (2026-11-30). Add each new action to `primary_actions` in the
  war-room `ads/verify_config.py` and to `ACTION_CATEGORY` in `ads_engine/rules.py` ("purchases").
- **Order watch:** `/api/checkout/watch` (logic `functions/_lib/checkout/watch.js`), asked every 5 minutes by
  an outside timer. It compares the payments captured at Authorize.net (hourly), the stored orders and the
  hand-off issue, and emails Pro Link when a paid order wasn't taken in after 15 minutes, 4 hours, 24 hours,
  then once a day. It answers 200, or 503 while an order is late or a check can't run (so the timer warns by
  itself), and never says more. A captured payment whose notification never came, or whose hand-off failed, goes
  through `processPayment` (the webhook's own code) again, hourly; an order can't be handed off twice. No charge,
  intake or customer email ever comes from it. The address is public, so calls must stay cheap: storage list,
  Authorize.net and hand-off attempts run once an hour for the whole site (`hourly`), never once per call.
- **Google Ads (2026-11-20, Brian):** campaign "ProLink M365 Security Assessment US 2026" (id
  24528974813): Search only, US presence, English, Manual CPC max $10, $10/day, 16 exact/phrase
  keywords, 40 negatives (the account's compliance list + DIY/jobs/training), one RSA with product-page
  facts only, suffix `utm_campaign=m365_assessment&utm_content=m365_assessment`. Google's planner:
  ~100 US searches/month, top-of-page bids $16.50-$50, so $10/day buys at most ~1 click/day.
  2026-11-30: the Google Workspace assessment was added to the same campaign as its own ad group (landing
  page `/google-workspace-security-assessment`, suffix `utm_campaign=gws_assessment&utm_content=gws_assessment`).
  Account details stay in the private war-room repo (`ads/CHANGE_2026-11-30_gws_assessment.md`).
- **Shared order contract + code.** One schema for every assessment app, copied VERBATIM from the
  agent's `config/order-schema.json` into `functions/_lib/checkout/schemas/m365-assessment-order-v1.js`
  (keep in sync; unknown fields make the agent reject an order). Its `allOf` / `if` / `then` rules pair
  each `product` with its order-id prefix and `access_method`, and `false` forbids a field (an M365
  order must not carry `google_admin_email`); `core.validate` supports exactly that subset (object
  keywords apply to any object, with or without `type`). `functions/_lib/checkout/products/assessment-base.js`
  holds what the assessment apps share (price, contact/authorization intake, order key order, the
  GitHub hand-off); a product module only adds its id, prefix, pages, access method and own fields.
- **App #1, M365 Security Assessment** (spec: private repo `brianshad-usa/m365-security-agent`,
  `docs/website-integration.md`). `/m365-security-assessment/access-granted` is the redirect URI of
  Pro Link's Microsoft Entra app: never move or rename it. `terms_version` 2026-11 = the
  authorization wording on the order page, approved by Brian 2026-11-19; changing that text
  requires a new `terms_version` (so each order records the wording it accepted). Copy rules: the report lists findings by severity and
  has NO remediation steps; the review call is free with no prices given; remediation pricing never
  appears on the site; calls before ordering are welcome but optional (links marked
  `data-bookings-link="<slug>"`, opening the SHARED Microsoft Bookings page "Pro Link Systems" (mailbox
  ProLinkSystems5@, created 2026-11-30 at Brian's request instead of his personal meeting type), service
  "Security Assessment questions" (30 min, Teams, Mon-Fri 9-5 Pacific, public; staff: Brian, add others in
  Bookings), in a new tab; write the URL's `@` as `%40` so Cloudflare Email Address Obfuscation
  can't rewrite it; clicks = GA4 `book_call_click`); Pro Link approves every engagement (full refund if declined); access is
  read-only by app consent only; never suggest giving us an account or a password. Numbers quoted
  from the sample report are labelled sample data. **Both sample PDFs carry the owner's note (2026-12-29)** as the last
  paragraph of the page-1 introduction: "The figures in this sample describe a fictitious environment. In a real
  assessment, the number of controls evaluated depends on your Microsoft 365 licensing [Workspace: Google Workspace
  edition], permissions granted, available configuration data and environment." The agent's own copies do not have it:
  after a new sample is copied in, add it again. Page pictures (pages 1-3): 110 dpi, 935 and 600 px wide, WebP quality
  82 (Microsoft 365) and 86 (Workspace), same file names; when a picture changes, raise its `?v=` in the four pages'
  `<img>` tags (pictures are cached for 30 days).
- **App #2, Google Workspace Security Assessment (2026-11-30; spec section "Google Workspace Security
  Assessment" of the agent's `docs/website-integration.md`).** Same rules, price, checkout, webhook,
  hand-off and `terms_version` 2026-11 as Microsoft 365 (the order page's authorization text is the
  approved wording with only the product name changed; Brian approved it 2026-11-30, together with the
  hub links and pushing a preview). Differences: product id `gws-security-assessment`
  but pages at `/google-workspace-security-assessment` (+ `/order`, `/thank-you`; NO access-granted
  page: Google has no redirect for this step); order ids `GWS-YYMMDD-XXXX`; `access_method`
  `google_dwd`; a REQUIRED `google_admin_email` (label "Your Google Workspace super admin's email",
  help "The person who will authorize read-only access. We never ask for a password."); domain label
  "Google Workspace email domain". Copy facts (agent spec): key security controls, most of them matching a
  policy in the CISA SCuBA Google Workspace baselines (never a number, see "Assessment coverage in words");
  access in about three minutes: the super admin authorizes Pro
  Link's read-only service account in admin.google.com > Security > Access and data control > API
  controls > Manage Domain Wide Delegation; the client ID and scopes come only in the agent's email
  (never on the site); every permission read-only, no access to email or file content; removing
  access = delete Pro Link's entry; services the client doesn't use are reported as not assessed,
  never guessed. Agent emails (confirmed from the agent's `orders/intake.py` + `orders/lifecycle.py`,
  2026-11-30): the access email and its reminders go To the super admin (`google_admin_email`), Cc the
  buyer (the buyer alone when both addresses are the same); "Access confirmed" and "Your report" go to
  the buyer only. The site is US English (the report template's spelling is the agent's call).
  Sample report: the agent's `docs/examples/website-gws/` (regenerated 2026-11-24:
  39 issues, 2 critical / 8 high / 15 medium / 14 low; older copies said 40 and 9 high -- never use
  them) -> `assets/apps/google-workspace-security-assessment/` + `downloads/prolink-google-workspace-
  security-assessment-sample-report.pdf`. It shares the Bookings link with the Microsoft 365 app
  (`data-bookings-link="gws-security-assessment"`): since 2026-11-30 both go to the shared "Pro Link Systems"
  page's "Security Assessment questions" service (see App #1). Google Ads purchase conversion on the
  thank-you page: `AW-1068497497/PuDcCMny2cIdENn0v_0D` (see Tracking).
- **Platform logos (Brian's decision 2026-11-30).** Microsoft's guidelines require a trademark licence for
  Microsoft 365 app icons (partner-programme membership is not one) and Google limits its product icons
  to its partner programmes; Brian was told and chose to show them anyway ("it really won't matter"),
  after rejecting Pro Link-designed icons as unrecognizable. Neither vendor shows a single suite logo any
  more: both present the suite as a row of app icons, and so do we. Files in `assets/apps/brand/`,
  downloaded 2026-11-30 from the vendors' own sites, artwork UNMODIFIED (never recolour, crop, combine
  or redraw; the only edit is a `viewBox` added to google-drive/-calendar/-chat so they scale in every
  browser): `microsoft-{outlook,teams,sharepoint,onedrive,word,excel}.svg` (microsoft.com
  m365-app-icons-fy26) and `google-{gmail,drive,calendar,chat,docs,meet}.svg` (gstatic.com
  productlogos *_2026). Rows: `<ul class="app-apps" aria-label="Microsoft 365 apps">` with `<img>` alt
  "Microsoft Outlook" etc. (Microsoft wants "Microsoft" before the app name) on the product heroes (six
  icons, on a white strip), hub cards (six), order summaries (four), and three + three in the Solutions
  menu box (`chrome/header.html`, `loading="lazy"`). Each product page and the hub end with a trademark
  notice (`p.app-tm`) naming every product shown. If Microsoft or Google objects, swap the rows back to
  plain product names. Also per Microsoft's guidelines, write "Microsoft 365", not "M365", in visible copy.
- **Adding app #3+:** (1) `functions/_lib/checkout/products/<id>.js` built from `assessment-base.js`
  (id, name, amount, orderPrefix, pages, intake, buildOrder, schema, handoff) + register it in
  `products.js`; the product id may differ from the page slug (checkout.js never derives URLs from it);
  (2) `<slug>.html` + `<slug>/order.html` + `<slug>/thank-you.html` from an existing app, with empty
  `<!-- PL:HEADER -->` / `<!-- PL:FOOTER -->` markers, then `python chrome/apply_chrome.py`; (3) a hub
  card + `ItemList` entry on `self-service.html`; (4) sitemap, `llms.txt`, `_redirects` (static rule
  above the dynamic banner); (5) add the `<slug>` folder to `APP_DIRS` in `chrome/apply_chrome.py`
  and to the globs of `bump_shared_css.py`, `chrome/company_name.py`, `chrome/refine_wording.py` and
  `chrome/update_messaging.py` (product page in its SKIP list); (6) tests: `node --test
  tests/checkout.test.mjs` (app #1: validation, signatures, idempotency, payment states, privacy guard,
  alerts), `tests/checkout-consent.test.mjs` (consent matrix: add the new app to its `PRODUCTS`) and one file per
  app like `tests/checkout-gws.test.mjs`; then `site_guard.py`,
  `chrome/link_check.py`, `chrome/golive_check.py --seo`, and an Authorize.net SANDBOX order end to end
  before production (Cloudflare Pages project `plsmain`: a pushed branch previews at
  `https://<branch>.plsmain.pages.dev` with the Preview variables; the sandbox webhook points there;
  the Turnstile widget allows `plsmain.pages.dev`). Preview's `TURNSTILE_SECRET_KEY` must be the CURRENT
  secret: the 2026-11-27 rotation (release 1b) updated Production only, so preview orders failed with
  "Please complete the security check again" (siteverify `invalid-input-secret`) until Brian copied the
  secret into Preview on 2026-11-30. Variables bind per deployment, so redeploy the preview after any
  change; older previews keep their dead key. A dummy-token probe can't tell a dead secret from a live one.

## Redesign 2026 (branch `redesign-2026`, staging only until Brian approves go-live)

- **Staging:** `https://redesign-2026.plsmain.pages.dev` (Cloudflare Pages preview of this branch), guarded by
  `functions/_middleware.js`: disallow-all robots + noindex, the lead form and checkout APIs answered by the
  middleware (nothing sent, charged or ordered), tracking tags stripped behind no-op stubs. No login since
  2026-11-21 (Brian's request): `REQUIRE_LOGIN = false`; set it to `true` to require Basic auth again (user
  `prolink`, password = the Preview secret `STAGING_PASSWORD`, set by Brian, never in code; no password =
  everything refused). The middleware does nothing on `prolinksystems.com`. **Delete it before the merge.**
- **Rollback:** production `main` is untouched by this branch. Backups: local tag `pre-redesign-2026-11-20`
  (= `de7b063`, not pushed) and a zip of that commit outside the repo; Cloudflare keeps every production
  deployment for one-click rollback.
- **Design system:** `_shared.css` (sections 1-13). Fonts are self-hosted (`assets/fonts/*.woff2`, Inter for
  text, Manrope for headings; no Google Fonts). New components use the `pl-` prefix; the legacy class
  names are restyled in section 6 so unconverted pages still look consistent. Flat surfaces, square corners,
  thin rules; navy primary, amber only as a thin accent.
- **Header + footer = one place each:** `chrome/header.html` and `chrome/footer.html`. Every page carries them
  between `<!-- PL:HEADER -->` / `<!-- PL:FOOTER -->` markers, written by `python chrome/apply_chrome.py`
  (idempotent; `--check` reports drift). It also marks the current menu section, preloads the fonts, loads
  `/assets/js/pl.js` (menus, mobile drawer, reveal-on-scroll) and makes old `getElementById('hamburger' |
  'mobileMenu' | 'mobile-menu')` calls null-safe. The Ads landing page `managed-it-services.html` has
  the new look with its own short header (logo and phone, no menu on purpose); the script only refreshes its footer. After merging `main` into this branch, re-run the script.
- **Rebuilt pages so far:** home, `services` (Solutions), `about`, `case-studies` (Client Success),
  `contact` (the lead form markup, IDs, Turnstile and handler are unchanged), new `support` (Client Support,
  noindex). Their `<head>` metadata, canonicals, tracking and JSON-LD are kept; FAQ JSON-LD always matches
  the visible FAQ. `HOME_BLOG` markers stay on the home page (generate_blog.py rewrites the cards).
- **No URL changes.** Every existing URL, anchor (`services#helpdesk`, `#cybersecurity`, `#cloud`, `#dr`,
  `#consulting`, `#remote`, `#ai`, new `#managed-it`) and the 39 location links (footer + About `#areas`)
  are kept. A URL change needs a full 301 map and Brian's approval first.
- **`Review R#` markers** (`<span class="pl-flag">`) mark copy that waits for Brian's decision; the details
  are in his private review document, never in this public repo.
- **Iteration 2 (2026-11-21):** branch `redesign-2026-v1` (preview `https://redesign-2026-v1.plsmain.pages.dev`)
  freezes iteration 1 for comparison and revert. Typography options live side by side: A = serif display
  (default when `html` has no `data-type`), B = Manrope (`html[data-type="sans"]`); the staging-only "Design
  review" panel (injected by the middleware, so it never ships) switches typography, the homepage headline
  (4 options) and the hero visual (architecture illustration vs headquarters photo; both in `index.html` as
  `data-hero`). Case studies: `python chrome/build_case_pages.py` builds `/case-studies/<slug>` pages and the
  hub `<main>` from its CASES data and adds indexable pages to `sitemap.xml`; `case-studies/crr.html` is
  noindex and ships only with Brian's separate approval. Scroll motion never hides content (transform only).
- **Iteration 3 (2026-11-21):** branch `redesign-2026-v2` freezes iteration 2. Typography B (Manrope headings,
  Inter text) is the only option now. **Insights** is one system:
  - `editorial/blog_registry.json` is the single source of truth: the 7 categories, the practice each maps to,
    authors, the featured lead + 3-4 picks (chosen by hand, not by date), the CTA copy, and one entry per post
    (title, summary, dates, category, local/executive, author, `approved_by`, reviewers, takeaways, overrides).
  - `chrome/insights.py` renders every post, `/blog/` (featured, latest with topic filter + search +
    load-more via `assets/js/insights.js`, archive by topic) and the home cards (max 4), plus profile pages
    (`leadership/brian-shad`). `python chrome/insights.py --rebuild` re-renders everything after a template
    or registry change; `--check` validates the registry. Existing posts keep their head byte-for-byte except
    the BlogPosting author node, the breadcrumb label ("Insights") and the old inline blog `<style>`; the body
    between `<!-- PL:BODY -->` markers is never rewritten. Illustrations are generated SVGs
    (`chrome/insight_art.py` -> `assets/insights/<slug>.svg`); og:image stays `/logo.png` (social link
    previews need a raster image; since 2026-11-30 the GBP backfill no longer uses og:image at all).
  - **Attribution rule (Brian):** a post shows Brian Shad as author only when its entry has `"author":
    "brian-shad"` AND `approved_by`; everything else is published under the organization. New posts default to
    the organization.
  - `generate_blog.py` asks the model for CATEGORY and TAKEAWAYS (falls back to `insights.guess_category`),
    adds the registry entry, renders the post with the shared chrome, and rebuilds `/blog/` and the home cards.
    The workflow commits `editorial/blog_registry.json` and `assets/insights/` too. Filters/search never create
    URLs; `/category/*` and `/author/*` still 301 to `/blog`.
- **Iteration 4 (2026-11-21):** branch `redesign-2026-v3` freezes iteration 3 (preview
  `https://redesign-2026-v3.plsmain.pages.dev`). What is permanent from it:
  - **Illustrations:** every article has its own line-art scene in `chrome/art_scenes/` (registered per slug with an alt
    text; style guide in that package's docstring), built from `chrome/art_kit.py`. `python chrome/art_preview.py --out DIR
    [slug ...]` renders contact sheets. New posts without a scene get a category motif until a scene is added.
  - **Insights page:** compact hero, one lead analysis + four picks (chosen in the registry), Latest (9 shown, up to 24) and
    a **Library** with every article by topic in `<details>` sections, keyword search and topic filter
    (`assets/js/insights.js`). No category URLs; everything is in the HTML without JavaScript.
  - **Article page:** headline beside a 3:2 illustration, contents list with reading position (`assets/js/article.js`),
    takeaways first, and components usable in any article body: `table.pl-compare`, `ul.pl-checklist`, `ol.pl-process`,
    `div.pl-framework`, `div.pl-callout`, `figure.pl-flow` and a `References` list (`h2.pl-refs-h` + `ul.pl-refs`).
  - **Client portfolio:** `editorial/clients.json` is the single source for the 20 company profiles: name, industry,
    summary, description, ownership, status, engagement, group, logo. `python chrome/build_case_pages.py` renders the portfolio on
    `/case-studies#portfolio`, the profile on each `/case-studies/<slug>` page and the eight featured clients on the home
    page (`<!-- PL:CLIENTS -->`); `python chrome/clients.py --check` enforces the organizations in `order` without duplicates, the two
    fixed orders (never alphabetical, no CSS reordering), the links between profiles and case studies, displayed counts
    computed from the entries shown, and that nobody in `removed` appears. Labels are only Current client, Past engagement
    or Project engagement, and only where verified. A profile leads with what we did (engagement, outcome, case study);
    `summary` is the short company line and the full `description` appears on the case study page. Supplied
    descriptions (`"text": "supplied"`) are used word for word. `"include": false` removes a client everywhere. A parent
    company is named under Ownership only; nothing may suggest that Pro Link Systems manages the parent's environment.
    Name plates show the name in one style until an approved logo file is set in `logo`. The earlier `/case-studies#1-cunico-corp`
    style anchors are kept on the profiles.
  - **Client quotes:** `figure.pl-quote.pl-quote--inline.pl-quote--side` beside other content (inside `.pl-split`), or two
    in `div.pl-quotes-2`. Words are never edited; the caption names the client only; no stars, no review markup.
  - **Privacy policy:** it must name every analytics, advertising, page-recording and payment service the site loads. Adding or
    removing one means updating `privacy.html` (sections 2 to 6, effective date, change note) in the same change.
  - **Editorial bar:** no sales copy in article bodies (the template adds the CTA), no statistic without a primary source
    that was opened, references to primary sources only, "Pro Link Systems" at most once per article, no
    compliance-service claims, stale years corrected. Original publication dates never change; a substantive revision sets
    `date_modified` in the registry, which shows "Updated ..." on the page and updates `dateModified` and the sitemap.
    `dek` (registry) is the standfirst shown on the page; the meta description tag is not edited by that.
  - **Name:** the company is always "Pro Link Systems" (`python chrome/company_name.py`); only titles that would pass 60
    characters keep the short brand. Verbatim reviews are never edited. **Business hours:** "Monday through Friday,
    9 AM–5 PM Pacific" (footer, contact page, structured data); the 24/7 help desk is for managed-service clients under contract.
  - **Call handling (owner, 2026-11-22):** calls are answered live by the in-house, US-based team during business hours;
    after hours, managed-service clients press 1 to reach the on-call help desk, with a backup answering service. Never
    write "no phone tree", "answered live 24/7" or "staffed around the clock"; scope 24/7 to managed-service clients; the
    15-minute figure is always the "average ticket first-response time" and is not tied to "24 hours a day"; same-day
    on-site support is "when needed"; unlimited support belongs to managed IT plans. Applies to generators too
    (`gen_location_pages.py`). The social pipeline's `editorial/verified_facts.json` F007 still says "no phone tree".
  - **Landmarks:** `apply_chrome.py` gives every page without its own `<main>` one (opened at the end of the header block,
    closed at the start of the footer block). Do not add a second `<main>` to those pages.
  - **Ads landing page (`/managed-it-services`):** rebuilt on `_shared.css` (about 55 KB lighter, no Google Fonts). Unchanged:
    every head tag and tracking call, the form fields and ids (`lpForm`, `fi-*`, `formBody`, `formSuccess`, `successName`,
    `successRef`), Turnstile, `contact-form.js`, title, meta, H1 wording, FAQ and structured data. On phones the headline
    now comes before the form.
  - **Pages rebuilt on verified facts:** `why-pro-link-systems` (seven questions to ask any provider; no competitor claims),
    `ai-automation-services`, `la-business-cybersecurity-report-2026` (figures from Verizon's 2026 DBIR and the FBI's 2025
    IC3 report; update it from the primary PDFs each year). Section 15 of `_shared.css` carries the older templates
    (resource pages, vCIO guides, legal pages, `.cmp` / `.sev-table` tables, `.trust-panel`).
  - **Quotes:** only verbatim Google reviews, a client's own video, or text with written approval may be quoted. Reference
    claims on industry pages match the approved case-study notes.
  - **Authorship:** the three guide pages (report, how-to-choose, pricing) name the organization as author in their
    structured data until Brian records an approval (A1).
  - **Offer wording:** "assessment" means the paid assessment products only (Microsoft 365, Google Workspace), also in form confirmation messages.
  - **Site checks:** `chrome/link_check.py`, `form_labels.py`, `refine_wording.py`, `company_name.py --check` and
    `insights.py --check` are part of `golive_check.py`.
- **Iteration 5 (2026-11-22):** branch `redesign-2026-v4` freezes iteration 4 (preview `https://redesign-2026-v4.plsmain.pages.dev`).
  Positioning for organizations of about 10 to 100 users without dropping the enterprise proof:
  - **Home order:** hero (who we serve, the 10-100 user note, consultation + phone), featured clients (enterprise and
    growing businesses, `editorial/clients.json` `home`), who we work with, value, practices, client success (Waverly,
    Cooke's, Optical Zonu, Cunico, Snitzer, LISI), framework, perspectives, industries, Insights, consultation + FAQ.
  - **Calls to action:** the header and footer say "Talk to Our Team"; the main action stays "Schedule a Technology
    Consultation" (free, no obligation); a tap-to-call button shows in the header below 920px. The consultation is never
    called an assessment; the Microsoft 365 and Google Workspace Security Assessments are the separately priced products.
  - **Lead forms:** contact page and the Ads landing page have an optional "Number of users" select named `firm_size`,
    which `functions/api/contact.js` already writes into the lead email. Only an email address or a phone number is
    needed (2026-12-16).
  - **Service pages:** the hero sentence leads with the business benefit; titles, H1 keywords, technical sections and
    structured data are unchanged. Small-business questions sit in the home and outsourced IT FAQs (structured data equal
    to the visible text).
- **Iteration 6 (2026-11-22):** branch `redesign-2026-v5` freezes iteration 5 (preview `https://redesign-2026-v5.plsmain.pages.dev`).
  - **Portfolio:** Marriott Hotels removed (`removed` in clients.json); CR&R kept as a past engagement with its own,
    indexable case study written neutrally about scope; Cunico leads with its own name ("A BWX Technologies company"
    beneath) and "since 2012" replaces elapsed-year figures; a jump-to-industry filter (seven groups, `group`) sits above
    the profiles and is hidden without JavaScript.
  - **Home:** featured clients "Selected Clients & Engagements" (LISI, Cunico, M13, Fralock, VEEV, Optical Zonu, Cochise,
    FSC); "Who we work with" shows the three engagement models of `/services#models`; "Why growing businesses choose us"
    has six reasons without repeats.
  - **Headline (owner, 2026-11-23):** back to the earlier approved "Technology leadership for an increasingly complex world."
    with the supporting line it carried in iteration 5. Tenure is written as a start year: Waverly since 2003, Snitzer since
    2006, Cunico since 2012, Cooke's since 2022 (no elapsed-year counts that go stale).
  - **Insights:** the t90 Copilot governance article was merged into t49 and 301s to it; t89 stays (owner/CFO decision).
  - **Link labels:** "Fully Managed IT" means `/services#managed-it`; "Managed IT Services" means
    `/managed-it-services-los-angeles` (since 2026-12-14; `/managed-it-services` is the noindexed Ads landing page);
    "Outsourced IT department" means `/outsourced-it-services-los-angeles`.
  - **_redirects order:** every static rule above the first splat/placeholder rule (Cloudflare: 2,000 static + 100
    dynamic). Mixed in higher up, Cloudflare silently ignored every rule after the 100th (62 rules, live site included).
    Add new static rules above the "DYNAMIC RULES" banner; verify with a per-rule request sweep after deploying.
  - **Robots on staging:** the guard rewrites each page's own robots tag to noindex (one tag, one X-Robots-Tag).
    `python chrome/golive_check.py --seo` runs the cutover checks (one robots tag, canonicals, sitemap, every production
    URL resolving in at most one hop, no staging labels) on its own.
- **Before go-live (checklist):** `python chrome/golive_check.py` must pass: no `pl-flag` left, no
  `functions/_middleware.js`, a new `_shared.css?v=` (`bump_shared_css.py` now covers `case-studies/`,
  `leadership/`, `m365-security-assessment/` and `google-workspace-security-assessment/`), and `gen_location_pages.py` / `update_site_links.py`
  emitting the new header/footer markers (`generate_blog.py` does). Merge `main` into this branch first, then
  run `python chrome/build_blog_registry.py <classification.json>` only for posts published since (or add their
  registry entries by hand) and `python chrome/insights.py --rebuild`, because Tuesday posts arrive in the old
  design. SEO engine (`C:\Googleads\seo`) prerequisites: `audit.py` must know subdirectory pages
  (`/case-studies/*`, `/leadership/*`) or it reverts change-sets for "broken" links; strip the new header from
  word counts; rename its breadcrumb label to "Insights". Ship the generator and the migration together, not on
  a Tuesday. Then a PR to `main`, merged only on Brian's explicit approval.

## SEO program 2026-11 (branch `seo-growth-2026-11`, staging only until Brian approves)

- **Staging:** `https://seo-growth-2026-11.plsmain.pages.dev`, guarded by `functions/_middleware.js` (same guard as the
  redesign: noindex + robots disallow, form/checkout answered by the guard, tracking stripped, no login per Brian's
  2026-11-21 choice, plus a "Compare with live page" link). Delete the guard before any merge (`golive_check.py` fails
  while it exists). Re-stamp the sitemap `lastmod` of the changed static pages with the release date.
- **Client evidence blocks** (`<!-- PL:PROOF -->` … `<!-- /PL:PROOF -->`, CSS `.pl-proof*`, `_shared.css` section 20):
  only the owner-approved `engagement` wording from `editorial/clients.json`, relationship labels from `clients.py`
  (Current client / Former client / Past engagement, never invented), links to the client's case study or its portfolio
  anchor (`/case-studies#<slug>`). Heading id `client-proof-heading` (industry pages already use `proof-heading`).
- **Service checklists** (`ul.pl-check`, `<!-- PL:CHECKLIST -->`): general practice only, no client claims; the visible
  question/answer pair is repeated in the page's FAQ JSON-LD word for word.
- **Case studies:** body section headings are `h2.pl-study-h` (same look as the old h3; fixes the h1->h3 skip) and each
  case links its industry page and, where the model was co-managed, `/co-managed-it-services` (`TOPIC_LINKS` in
  `chrome/build_case_pages.py`). A rebuild still drops the SEO engine's Speakable blocks: restore them from HEAD.
- **Profiles:** `profile_page.links` in the registry renders extra profile links; `insights.py` skips the unmarked
  `consent.js` from about.html (apply_chrome adds the marked one) and keeps Speakable on the ProfilePage node.
- **Redirects added here** (static rules above the dynamic banner; owner approval needed at release): `/insights` and
  `/insights/` -> `/blog/`; three legacy articles -> the pricing guide, the provider-selection guide and `/cloud-services`;
  `/2023/*`, `/2024/*`, `/author/*`, `/category/*` now target `/blog/` directly (the slash-less target added a 308 hop).
- **Chamber membership** (owner-confirmed 2026-11-25, facts F019): Pro Link Systems is a member of the West Valley ·
  Warner Center Chamber of Commerce. Say "member" only: never imply the Chamber endorses, ranks or recommends Pro Link,
  and never use the Chamber seal or logo. Visible mentions (/about history, the Woodland Hills intro) link the member
  profile `https://woodlandhillscc.net/members/pro-link-systems-inc`; those two pages carry `memberOf` on the
  `#organization` node. Not in `sameAs` (that list is for profiles that identify Pro Link itself).
- **Facts mirror:** `editorial/verified_facts.json` v2 adds F018 (cloud and Azure migrations, capability only) and F019,
  synced by hand from `cmo/verified-facts.json` v9 after Brian's 2026-11-25 confirmations; it ships with this branch.
- **Call flow (Phase G, owner-verified 2026-11-25):** calls in business hours (Mon-Fri 9 AM-5 PM Pacific) are answered
  by our in-house, US-based team; after hours a short phone prompt reaches on-call support; 24/7 response availability is
  for managed-services clients; 15-minute average ticket first response. Never imply every call reaches an engineer
  immediately, never "24/7 live", never name the answering service. `site_guard.py` check 20 (CALL_FLOW_PATTERNS) enforces
  it on site pages (Insights articles excluded; client quotes in `<blockquote>` are the client's words). The same rules
  are in `gen_location_pages.py`, `social_graphic.py`, `social_variety.py`, `generate_gbp_post.py` and the facts mirror
  (F001 scoped).
- **Business entity:** every LocalBusiness/ProfessionalService node uses `"@id": "https://prolinksystems.com/#business"`
  with `"parentOrganization": {"@id": "https://prolinksystems.com/#organization"}` and the Woodland Hills NAP only (the
  one physical location; never a node per city). `sameAs` uses the canonical profile URLs
  (clutch.co/profile/pro-link-systems, cloudtango.net/providers/8076/pro-link-systems).
- **Legacy redirects:** URL by URL to the most relevant current page, both slash forms (Pages static rules match exactly);
  never blanket directory redirects to the hub or the homepage. `/2023/*`, `/2024/*`, `/author/*`, `/category/*` were
  retired on purpose (RETIRED_WILDCARDS in `chrome/golive_check.py`); unmapped legacy URLs 404. Map and evidence:
  war-room `seo/reports/program/phase-g/redirect-map-2026-11-25.md`.
- **Reports and data stay private:** the program report, baseline and audits live in the war-room repo
  (`seo/reports/program/`, `seo/baseline/`), never in this public repo.

## Ads landing page vs organic Los Angeles page (2026-12-14, Brian)

- **`/managed-it-services` is the Google Ads landing page only.** `<meta name="robots" content="noindex, follow">`
  with its self-referencing canonical kept (never noindex plus a canonical to another page). It is not in
  `sitemap.xml` or `llms.txt` (guard checks 11 and 18 enforce both) and nothing organic links to it: not the footer,
  the menu, page or post bodies, or the generators. Ads keep it as their final URL; noindex does not stop ads from
  serving or AdsBot from checking the page. Never delete it or its `_redirects` rule, and tell the Ads session
  (war-room `ADS_HANDOFF_FROM_WEBSITE.md`) before changing its URL, form or tags.
- **`/managed-it-services-los-angeles` is the one organic page** for "managed IT services Los Angeles" and "IT support
  Los Angeles": `index, follow`, self canonical, in `sitemap.xml` and in `llms.txt` (Services "Managed IT Services" and
  Locations "Los Angeles (flagship)"). Keep "Managed IT Services" in its title so the term keeps an indexable page.
- **Where links point:** the footer "Managed IT Services" link (`chrome/footer.html`); city pages' "See all Los Angeles
  managed IT service areas" -> `/managed-it-services-los-angeles#areas-heading` (`gen_location_pages.py`); "Schedule a
  Technology Consultation" buttons on pages without a form -> `/managed-it-services-los-angeles#talk-to-us`; contextual
  "managed IT" links in pages and posts -> the LA page (`generate_blog.py` link list). On the LA page itself the
  "Managed IT & Help Desk" card links `/it-help-desk` and "See all" jumps to `#areas-heading`.
- **Social CTAs:** `content_studio.CTA_ALIASES` sends a CTA aimed at `/managed-it-services` to the LA page.
- **LA page copy:** clients of "about 10 to 200 employees, with or without internal IT staff" (the positioning on
  `/managed-it-services` and the batch 1 pages); the review count as a `hero-note` (see "Google rating and review
  count"); the block listing Downtown LA, Hollywood, Koreatown and West LA is headed "Neighborhoods & Business Districts
  We Serve Across Los Angeles" (they are inside the city, so never "beyond" or "just outside" it).
- Supersedes the 2026-10-14 "Cannibalization split".

## IT Support Ads landing page (2026-12-17, Brian's brief; released 2026-12-18 with his approval)

- **`/business-it-support` is the Google Ads landing page for the "IT Support - Problem Aware" ad group**, built the
  same way as `/managed-it-services` (rules above apply word for word): `noindex, follow` with its self canonical, not
  in `sitemap.xml` or `llms.txt`, nothing organic links to it, its own focused header and footer (`OWN_CHROME` in
  `chrome/apply_chrome.py`; never add `pl.js` or the shared menu), and the Ads session is told before its URL, form
  or tags change. Brian approved (2026-12-18) pointing ad 817871909747 here once the live page passed verification;
  only the Ads session makes that change.
- **`/it-help-desk` stays the organic help desk page** (`index, follow`, in the shared menu and footer, the Phase H
  keyword-map owner for "IT help desk"). The Ads page was split off rather than rewriting it so its rankings, internal
  links, redirects and backlink are untouched (organic baseline: war-room `ads/it-support-lp-2026-12-17/`).
- **Owner-approved hero copy (2026-12-17):** H1 "Fast Business IT Support & Help Desk in Los Angeles"; subheadline
  "Tired of waiting hours for ticket callbacks or offshore escalations? Get fast US-based engineering
  support—built for LA businesses with 10 to 200 employees."; proof strip "15-minute average ticket first-response
  time", "90% first-contact resolution", "24/7 response for managed-service clients" (F003, F004, F001; Brian approved
  showing all three in full); the synced Google rating badge with "Serving LA since 1999"; "Call Now: 1-800-890-6133".
- **Form:** the standard v5 lead form (one per page, `/contact-form.js`, `/api/contact`): Full name (optional),
  Company name (optional), Email, Phone, Message (optional); email OR phone is the only requirement; button "Speak
  With an IT Expert". No employee-count, business-email or qualification questions on this page.
- **Tags:** the same set as `/it-help-desk` (consent, Google tag for Ads + GA4, UET, the click-to-call conversion). No
  Hotjar or Clarity. SiteFootprint loads through `consent.js` here as on every page (next section).

## Cloud Services Ads landing page (2026-12-20, Brian's brief; released 2026-12-20, REL-20261220-C)

- **Reference implementation (Brian, 2026-12-20):** `/los-angeles-cloud-services` and `/business-it-support` are the two
  standardized PPC landing pages. The remaining Ads landing-page projects copy their structure: own header and footer,
  hero with the form beside it, trust strip, three problem/delivery/benefit cards, pain-to-resolution table, approved
  local proof, FAQ, closing CTA, the unchanged v5.6 form with a hidden `source_page`, and the same tags.
- **`/los-angeles-cloud-services` is the Google Ads landing page for the "Cloud Services LA" ad group**, built the same
  way as `/business-it-support` and `/managed-it-services` (rules above apply word for word): `noindex, follow` with its
  self canonical, not in `sitemap.xml` or `llms.txt`, nothing organic links to it, its own focused header and footer
  (`OWN_CHROME` in `chrome/apply_chrome.py`; never add `pl.js` or the shared menu), and the Ads session is told before
  its URL, form or tags change. Only the Ads session moves the ad's final URL, and only after Brian approves.
- **`/cloud-services` stays the organic cloud page** (`index, follow`, in the menu, footer, `sitemap.xml` and
  `llms.txt`); its content, metadata, structured data, links and redirects are untouched, and the campaign sitelink
  "Cloud Solutions LA" keeps pointing there. `/cloud-migration-services-la` was rejected as the URL: the `_redirects`
  rule `/cloud-migration*` sends it to `/cloud-services`.
- **Owner's hero copy (2026-12-20):** H1 "Los Angeles Cloud Services, Migration & Management"; subheadline "Secure
  Microsoft 365, Azure, hybrid cloud infrastructure, and restore-tested cloud backups for Los Angeles and Woodland
  Hills businesses with 10 to 200 employees."; "Call Now: 1-800-890-6133"; CTA "Request a Free Cloud Consultation"
  (never a free assessment or a free migration plan); trust strip "15-minute average ticket first-response time"
  (F003: a ticket metric, never a response promise for new inquiries), "Since 1999" (F012), "24/7 response for
  managed-service clients" (F001); the synced Google rating badge.
- **Claims:** capability cards in the order cloud & hybrid migration, Microsoft 365 & Azure administration, cloud
  backup & disaster recovery (Azure infrastructure leads; Microsoft 365 licensing never does). No zero-downtime promise
  (the only "zero downtime" is the Cooke's engagement wording F018 approves), no "immutable" (Brian 2026-12-20: only
  for a backup service that a verified fact says is configured that way; no fact does yet), no recovery-time
  guarantee, no pricing, no savings figures; products named exactly as F021. Client proof: CR&R, Snitzer and Cooke's in
  their `editorial/clients.json` wording (F018), with no links off the page. Snitzer's card also gives its approved
  `metric` ("over 90% of the firm's environment runs on Microsoft Azure"; Brian 2026-12-20): one client's result,
  never a promise to a prospect.
- **Form:** the standard v5.6 lead form (`/contact-form.js`, `/api/contact`, both unchanged): Full name (optional),
  Email, Phone, Company name (optional), Message (optional; placeholder "Tell us about your cloud environment, migration
  plans or current IT challenges."); email OR phone is the only requirement; button "Request a Free Cloud
  Consultation". A hidden `source_page` = `los-angeles-cloud-services` (the contact page's pattern) names the page in
  the notification and the database even when JavaScript is off.
- **Tags:** the same set as `/cloud-services` and `/business-it-support` (consent, Google tag for Ads + GA4, UET, the
  click-to-call conversion). No Hotjar or Clarity; SiteFootprint through `consent.js` as on every page.
- **Release decisions (Brian, 2026-12-20):** the visitor confirmation email keeps the frozen "Free IT Consultation"
  wording (no cloud-specific template); inquiries from this page are the `cloud_services` family in the war-room lead
  ledger (no change to conversion definitions or form processing).

## Microsoft 365 Security Assessment Ads landing page (2026-12-21, Brian's brief; live since 2026-12-22, REL-20261221-A)

- **`/microsoft-365-security-assessment-us` is the nationwide Google Ads landing page for the "ProLink M365 Security
  Assessment US 2026" campaign's Microsoft 365 ads** (live since 2026-12-22; moving the ads' final URLs needs
  Brian's separate approval). Built like the two reference pages above (those rules apply word for word): `noindex,
  follow` with its self canonical, not in `sitemap.xml` or `llms.txt`, nothing organic links to it, its own focused
  header and footer (`OWN_CHROME` in `chrome/apply_chrome.py`; never add `pl.js` or the shared menu), and the Ads
  session is told before its URL, form or tags change. Only the Ads session moves the ads' final URLs, and only after
  Brian approves.
- **`/m365-security-assessment` stays the organic product page** (`index, follow`, in the menu, footer, `/self-service`,
  `sitemap.xml` and `llms.txt`): its content, metadata, Service structured data, canonical, links, redirects and its
  order, thank-you and access-granted pages are untouched. `/m365-security-assessment-us` was rejected as the URL: it
  starts with the product page's path, so GA4 and landing-page filters (and any future `/m365-security-assessment*`
  rule) would lump the two together; the chosen URL matches the H1 and the "microsoft 365 security ..." keywords.
- **Purchase first.** Unlike the consultation pages, the main action is buying: every order button is a same-tab link
  to the existing `/m365-security-assessment/order` (price, form, Turnstile, Authorize.net, webhook, admin consent and
  automation all unchanged). The page never copies the checkout, never fires `begin_checkout` or `purchase`, and never
  makes the inquiry form a step before buying. Attribution: `/contact-form.js` writes the session's first touch
  (`pls_first_touch`, consent rules included) on this page, and the order page sends it with the order, so the order
  records this landing page, its UTMs and the gclid. `/assets/apps/checkout.js` (same version as the product page)
  loads here only to count Bookings clicks (`book_call_click`). Second action: "Discuss Your Assessment" (the same
  Bookings link as the product page, a free 30-minute Teams call); third: the inquiry form and the phone.
- **Owner's hero copy (2026-12-21):** H1 "Microsoft 365 Security Assessment for US Organizations"; subheadline
  "Identify security gaps across Microsoft 365, Microsoft Entra ID, Conditional Access, MFA and Exchange Online before
  they become business risks." (the brief's "Entra ID" with Microsoft's full product name); "A comprehensive,
  read-only security assessment built for organizations with 10 to 200 employees across the United States." ("built
  for": never an eligibility limit; the order form takes every size at one price, and the FAQ says so); the order card
  "$2,500 One-Time Assessment" (never $1,999, discounts, financing, urgency or guarantees). Trust strip: the 13
  areas and read-only (F022), since 1999 (F012), the synced Google rating, "In-house, US-based engineering team"
  (F002/F007/F008), "Detailed security report included". Nationwide and remote, no site visit: never Los Angeles,
  the 15-minute figure or 24/7 on this page; the headquarters address appears in the footer only, and the
  Organization structured data is the site-wide block, unchanged.
- **Claims (F022's publishing rule applies in full):** five categories group the product page's 13 areas; no
  number of controls (owner, 2026-12-28; see "Assessment coverage in words"; never quote the sample report's counts or
  the number of rules); deliverables as the
  product page and the report template show them: "Executive summary and overall risk rating" (never "Executive Risk
  Scorecard"), "findings prioritized by severity" (never "prioritized recommendations", fix instructions, a
  remediation plan or a roadmap); a configuration review, never a penetration test, compliance audit or
  certification; never a "free assessment" (only the review call is complimentary; the consultation is free and
  separate); the Microsoft trademark and non-endorsement notice in the footer. No testimonials: none is documented
  for the assessment. "Office 365" appears only in the FAQ "Is this an Office 365 security assessment?" (for the
  campaign's "office 365 ..." keywords) and in the footer's trademark notice. The FAQ says "many" Microsoft plans that
  were called Office 365 now carry the Microsoft 365 name, because Office 365 E1, E3 and E5 keep the name (Microsoft
  Learn, "Microsoft 365 and Office 365 plan options"), and it makes no claim about which plans the assessment supports.
  Elsewhere the copy says Microsoft 365, never M365 or O365.
- **Form:** the standard v5.6 lead form (`/contact-form.js`, `/api/contact`, both unchanged), below the sample report
  for visitors with questions: Full name (optional), Email, Phone, Company name (optional), Message (optional;
  placeholder "Tell us about your Microsoft 365 environment or security concerns."); email OR phone is the only
  requirement; the intro ends "Please provide either your email address or phone number so we can reach you.";
  button "Request a Consultation"; hidden `source_page` = `microsoft-365-security-assessment-us`. It never asks for
  tenant details or credentials. The visitor confirmation email keeps the frozen "Free IT Consultation" wording.
- **Tags:** the same set as `/m365-security-assessment` and the other Ads landing pages (consent, Google tag for Ads +
  GA4, UET, the click-to-call conversion). The page has no checkout form, thank-you or consent markers, so it needs no
  `pls-recording` meta (check 24); SiteFootprint loads through `consent.js` as on every page.

## Google Workspace Security Assessment Ads landing page (2026-12-25, Brian's brief; staging, not released)

- **`/google-workspace-security-assessment-us` is the nationwide Google Ads landing page for the "Google Workspace
  Security Assessment" ad group** (staging until Brian approves a release). Built like the Microsoft 365 page above and
  the other Ads landing pages (those rules apply word for word): `noindex, follow` with its self canonical, not in
  `sitemap.xml` or `llms.txt`, nothing organic links to it, its own focused header and footer (`OWN_CHROME` in
  `chrome/apply_chrome.py`; never add `pl.js` or the shared menu), and the Ads session is told before its URL, form or
  tags change.
- **`/google-workspace-security-assessment` stays the organic product page** (content, metadata, Service structured data,
  canonical, links, `sitemap.xml`, `llms.txt`, order and thank-you pages untouched). The Ads page's URL is Brian's choice
  and **starts with the product page's path, so every report, goal or redirect rule must match the exact path** (GA4:
  "exactly matches", never "begins with" or "contains"). `_redirects` has only exact rules for the product page: keep it so.
- **Purchase first**, exactly as on the Microsoft 365 page: every order button is a same-tab link to the existing
  `/google-workspace-security-assessment/order` (price, form, Turnstile, Authorize.net, webhook, access step and
  automation unchanged), never the Microsoft 365 order page. `/contact-form.js` writes the first touch the order page
  sends with the order; `/assets/apps/checkout.js` loads only to count Bookings clicks (`book_call_click`,
  `data-bookings-link="gws-security-assessment"`). Second action "Discuss Your Assessment" (a free 30-minute online call;
  this page never says "Teams call"), third the inquiry form and the phone.
- **No Microsoft wording on this page** (visible text, alt and aria text, metadata, structured data): no Microsoft 365,
  Entra ID, Conditional Access, Exchange Online, SharePoint, OneDrive, Teams, Defender, Purview, Intune or Global
  Administrator, and no link to the Microsoft 365 assessment. The Bookings address is the one functional exception.
- **Owner's hero copy (2026-12-25):** H1 "Google Workspace Security Assessment for US Organizations"; the brief's
  subheadline with "external Google Drive sharing" for "exposure" (the assessment reads sharing settings, not files); "A
  comprehensive, read-only security assessment for organizations with 10 to 200 employees across the United States."
  (positioning, never an eligibility limit: the FAQ says so); "$2,500 One-Time Assessment". Nationwide and remote: never
  Los Angeles, the 15-minute figure or 24/7; the headquarters address appears in the footer only.
- **Claims (F022's publishing rule applies in full).** Six categories; no number of controls or areas (owner, 2026-12-28;
  see "Assessment coverage in words"). The note "When a control can't be assessed" says that coverage depends on the
  edition, the permissions approved and the settings Google makes available. Add a capability only after
  checking it against the assessment's current rules; the verified scope, and what to leave out, is in the private war-room
  report (`ads/GWS_ASSESSMENT_LP_2026-12-25.md`). Drive means organization-wide sharing settings, never individual files or
  their permissions. "Assessment aligned with applicable CISA SCuBA security baselines for Google Workspace" describes
  partial alignment, so the copy says "most" and "does not cover every SCuBA policy"; never a CISA seal, endorsement or
  certification, and never that the report lists SCuBA policies. The client reference (The Waverly School) uses its approved
  `editorial/clients.json` wording and says it is separate from the assessment.
- **Access wording:** the Super Admin authorizes read-only access in the Google Admin console (domain-wide delegation, about
  three minutes; that figure is the access step only, never the assessment or the report). No access to the content of
  email or files; it does read users, groups, admin roles, settings and the last 30 days of sign-in, admin and app activity.
- **Icons:** Google's Gmail, Drive, Calendar and Chat icons from `assets/apps/brand` (artwork unmodified, on white, only
  services the assessment covers) with the product page's trademark notice in the footer.
- **Form, tags:** as on the Microsoft 365 page (standard v5.6 form, unchanged; hidden `source_page` =
  `google-workspace-security-assessment-us`; placeholder "Tell us about your Google Workspace environment or security
  concerns."; button "Request a Consultation"; the same tags; no `pls-recording` meta).

## SiteFootprint session replay (2026-12-17, Brian; live since 2026-12-17, REL-20261217-A)

SiteFootprint is Brian's own session-replay analytics (`https://sitefootprint.brian-shad.workers.dev/t.js`, public
site key `bbc7d26683b74373e4a89882`; the key is not a secret). Brian chose (2026-12-17): every page, staged first,
checkout pages excluded, privacy page unchanged.
- **Loaded only by `/assets/js/consent.js`**, never by a tag pasted into a page (site_guard check 24). That puts it
  on every page that carries consent defaults (all of them, generators included) and keeps it under the visitor's
  analytics choice, the same rule as Hotjar and Clarity: on by default in the US, off in the EEA/UK/CH until the
  visitor allows analytics, off after an opt-out in Your Privacy Choices, and never with Global Privacy Control.
- **Ad click ids never reach SiteFootprint:**
  - SiteFootprint's own script (live 2026-12-17, sha256 `1bfea255…`) keeps only the path and `utm_*` tags of page
    addresses and referrers. In place of `gclid`, `gbraid`, `wbraid`, `dclid`, `msclkid` or `fbclid` it sends the ad
    network's name (`meta.click`), and it records hidden form fields only as empty placeholders.
  - The loader therefore no longer skips ad-click pages when advertising measurement is off: Brian lifted that rule on
    2026-12-17.
  - If SiteFootprint's script ever stops stripping click ids, put the rule back (ads consent off + a click id in the
    address or referrer = skip the page). The forms keep their own rule (see "Ad click ids follow advertising
    consent").
- **Late:** it loads on the first scroll / tap / key press, or 6 s after the page has loaded, so it never competes with
  the page (Core Web Vitals, Ads landing-page experience). It is injected with `data-require-consent="true"` and told
  to start (`siteFootprint.consent()`) only after a fresh consent check; a choice that no longer allows it calls
  `optOut()` at once and removes SiteFootprint's own `sf_optout` flag, so the visitor's saved site choice stays the
  one source of truth.
- **Masking:** SiteFootprint masks every form field. Text is recorded as shown, so the loader adds class `sf-mask` to
  the lead-form thank-you panels (`.form-success` and the success-name elements), which show the visitor's first
  name. Any new place that shows what a visitor typed needs `sf-mask` (asterisks) or `sf-block` (grey box).
- **Checkout flow excluded:** a page with a checkout form (`data-checkout-product`), an order thank-you panel
  (`data-checkout-thankyou`) or the Microsoft 365 access-approval step (`admin_consent`) carries
  `<meta name="pls-recording" content="off">` (check 24): card payment happens there, and the order number and the
  client's tenant ID ride in those addresses. The product pages (`/self-service`, the two assessment pages) record.
- **Data:** SiteFootprint refuses `*.pages.dev` previews (its owner, 2026-12-17), so previews do not reach its data.
  Bump `CONSENT_VERSION` in `chrome/apply_chrome.py` and run it whenever `consent.js` changes.
- **Releasing a new `?v=`:** never request the new versioned script address on prolinksystems.com until a page's HTML
  shows the new version. Pages ignores the query, so an early request returns the OLD file, and Cloudflare then caches
  it under the new address for a day (`max-age=86400`). This happened at the 2026-12-17 release and was fixed with
  `20261217b`.
- **Privacy page:** left unchanged by Brian's decision (2026-12-17), although it names only Clarity and Hotjar as page
  recorders "on some pages". Do not edit the privacy wording without his request.
- Tests: `node --test tests/consent.test.mjs` (consent defaults unchanged + every loader rule).
