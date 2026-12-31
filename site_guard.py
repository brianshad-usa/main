#!/usr/bin/env python3
"""
site_guard.py -- whole-site source validator for prolinksystems.com.

Enforces the checkable invariants in CONVENTIONS.md. Exits non-zero with a
file-by-file report on any violation, so CI (and the blog generator) refuse to
publish content that breaks a site-wide rule.

Usage:
  python site_guard.py                 # validate; exit 1 if any violation
  python site_guard.py --fix-report    # report only (advisory), always exit 0

Only dependency beyond the stdlib is beautifulsoup4.

Interpretations (documented so they can be calibrated, not silently changed):
  * Per-page checks 1-10 run on every .html EXCEPT 404.html and thank-you.html
    (the two utility pages named in the spec's per-page group). 404.html is
    covered by check 14; both are exempt from the sitemap presence check (11).
  * Meta-description and title length are measured on the RENDERED text
    (HTML entities decoded) -- i.e. what Google counts -- not the raw attribute.
  * Checks 1 (meta description) and 2 (title) BOTH skip noindexed pages:
    canonicaled duplicates never surface in search, so their lengths are moot.
  * Directory-index URLs resolve the standard way: /blog/ <-> blog/index.html.
"""
import sys
import os
import re
import json
import glob
import html as _html

from bs4 import BeautifulSoup, Comment

ROOT = os.path.dirname(os.path.abspath(__file__))
APEX = "https://prolinksystems.com"
PER_PAGE_EXEMPT = {"404.html", "thank-you.html"}       # spec: per-page group
SITEMAP_EXEMPT = {"404.html", "thank-you.html"}        # spec: check 11

violations = []  # (check_num, path, detail)


def V(num, path, detail):
    violations.append((num, path, detail))


def rel(p):
    return os.path.relpath(p, ROOT).replace("\\", "/")


def read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def meta_desc(soup):
    m = soup.find("meta", attrs={"name": re.compile(r"^description$", re.I)})
    return (m.get("content", "").strip() if m else "")


def is_noindex(soup):
    m = soup.find("meta", attrs={"name": re.compile(r"^robots$", re.I)})
    return bool(m and "noindex" in m.get("content", "").lower())


def canonical_href(soup):
    for l in soup.find_all("link"):
        rels = [r.lower() for r in (l.get("rel") or [])]
        if "canonical" in rels:
            return (l.get("href") or "").strip()
    return None


def url_to_file(u):
    """Map a sitemap <loc> to the repo-relative file it should serve."""
    path = u.strip()
    for pre in ("https://prolinksystems.com", "http://prolinksystems.com",
                "https://www.prolinksystems.com"):
        if path.startswith(pre):
            path = path[len(pre):]
            break
    path = path.split("?")[0].split("#")[0]
    if path in ("", "/"):
        return "index.html"
    if path.endswith("/"):                    # directory-index: /blog/ -> blog/index.html
        return path.strip("/") + "/index.html"
    path = path.lstrip("/")
    return path if path.endswith(".html") else path + ".html"


def page_url(name):
    """The canonical URL a repo file is expected to appear as in the sitemap."""
    if name == "index.html":
        return APEX + "/"
    if name.endswith("/index.html"):     # directory-index: blog/index.html -> /blog/
        return f"{APEX}/{name[:-len('index.html')]}"
    if name.startswith("blog/"):
        return f"{APEX}/{name}"          # blog posts canonicalize WITH .html
    return f"{APEX}/{name[:-5]}"          # root pages use clean URLs


# --------------------------------------------------------------------------- #
# Parse every page once
# --------------------------------------------------------------------------- #
all_html = sorted(glob.glob(os.path.join(ROOT, "*.html"))) + \
           sorted(glob.glob(os.path.join(ROOT, "blog", "*.html")))
pages = {}  # name -> {src, soup, noindex, desc}
for p in all_html:
    src = read(p)
    soup = BeautifulSoup(src, "html.parser")
    pages[rel(p)] = {"src": src, "soup": soup,
                     "noindex": is_noindex(soup), "desc": meta_desc(soup)}

# --------------------------------------------------------------------------- #
# Per-page checks (1-10)
# --------------------------------------------------------------------------- #
desc_index = {}  # rendered desc -> [pages]  (check 16)
for name, pg in pages.items():
    base = os.path.basename(name)
    if base in PER_PAGE_EXEMPT:
        continue
    soup, src, noindex = pg["soup"], pg["src"], pg["noindex"]

    # 1: meta description present + <=160 rendered chars (skip noindexed)
    if not noindex:
        if not pg["desc"]:
            V(1, name, "meta description missing")
        else:
            dlen = len(_html.unescape(pg["desc"]))
            if dlen > 160:
                V(1, name, f"meta description {dlen} chars (>160)")
    if pg["desc"]:
        desc_index.setdefault(_html.unescape(pg["desc"]), []).append(name)

    # 2: title present + <=60 rendered chars (skips noindexed, same exemption as check 1 --
    #    canonicaled duplicate/tombstone pages never appear in search, so title length is moot)
    if not noindex:
        t = soup.find("title")
        ttext = t.get_text() if t else ""
        if not ttext.strip():
            V(2, name, "title missing")
        else:
            tlen = len(_html.unescape(ttext))
            if tlen > 60:
                V(2, name, f"title {tlen} chars (>60): {ttext.strip()[:70]!r}")

    # 3: exactly one <h1>
    h1s = soup.find_all("h1")
    if len(h1s) != 1:
        V(3, name, f"{len(h1s)} <h1> tags (must be exactly 1)")

    # 4: heading levels never skip downward
    prev = None
    for h in soup.find_all(re.compile(r"^h[1-6]$")):
        lvl = int(h.name[1])
        if prev is not None and lvl > prev + 1:
            V(4, name, f"heading level skips H{prev} -> H{lvl}")
            break
        prev = lvl

    # 5: canonical present + apex (no www)   [404 already exempt above]
    can = canonical_href(soup)
    if not can:
        V(5, name, "canonical missing")
    elif not can.startswith(APEX):
        V(5, name, f"canonical not apex: {can}")
    elif "www.prolinksystems.com" in can:
        V(5, name, f"canonical uses www: {can}")

    # 6: no www.prolinksystems.com in any internal href
    seen_www = set()
    for tag in soup.find_all(href=True):
        h = tag["href"]
        if "www.prolinksystems.com" in h and h not in seen_www:
            seen_www.add(h)
            V(6, name, f"www in href: {h}")

    # 7: no malformed heading tags (raw source)
    for pat in (r"<hh", r"</hh", r"<h\d\d", r"</h\d\d"):
        if re.search(pat, src, re.I):
            V(7, name, f"malformed heading tag matching /{pat}/")

    # 8 + 9: JSON-LD valid + ServiceChannel.servicePhone is a ContactPoint
    for i, s in enumerate(soup.find_all("script",
                                        attrs={"type": "application/ld+json"})):
        raw = s.string if s.string is not None else s.get_text()
        try:
            data = json.loads(raw)
        except Exception as e:
            V(8, name, f"JSON-LD block #{i} invalid JSON: {e}")
            continue

        def walk(obj):
            if isinstance(obj, dict):
                if obj.get("@type") == "ServiceChannel":
                    sp = obj.get("servicePhone")
                    if not (isinstance(sp, dict) and sp.get("@type") == "ContactPoint"):
                        V(9, name, f"ServiceChannel.servicePhone is not a "
                                   f"ContactPoint object (got {type(sp).__name__})")
                for v in obj.values():
                    walk(v)
            elif isinstance(obj, list):
                for v in obj:
                    walk(v)
        walk(data)

    # 10: every <img> has non-empty alt
    for img in soup.find_all("img"):
        if not (img.get("alt") and img.get("alt").strip()):
            V(10, name, f"<img> missing alt (src={img.get('src', '?')})")

# --------------------------------------------------------------------------- #
# Cross-file checks (11-16)
# --------------------------------------------------------------------------- #
# 11: sitemap integrity
sm_path = os.path.join(ROOT, "sitemap.xml")
if not os.path.exists(sm_path):
    V(11, "sitemap.xml", "missing")
else:
    locs = re.findall(r"<loc>\s*([^<]+?)\s*</loc>", read(sm_path))
    sitemap_files = set()
    for u in locs:
        f = url_to_file(u)
        sitemap_files.add(f)
        if not os.path.exists(os.path.join(ROOT, f)):
            V(11, "sitemap.xml", f"URL maps to a missing file: {u} -> {f}")
        elif f in pages and pages[f]["noindex"]:
            V(11, "sitemap.xml", f"noindexed page present in sitemap: {u}")
    for name, pg in pages.items():
        if os.path.basename(name) in SITEMAP_EXEMPT or pg["noindex"]:
            continue
        if name not in sitemap_files:
            V(11, name, f"indexable page missing from sitemap (expected {page_url(name)})")

# 12: _redirects -- no hostname rules, >=40 path rules
rd_path = os.path.join(ROOT, "_redirects")
if not os.path.exists(rd_path):
    V(12, "_redirects", "missing")
else:
    lines = read(rd_path).splitlines()
    for l in lines:
        if l.strip().startswith("http"):
            V(12, "_redirects", f"hostname-based rule (starts with http): {l.strip()}")
    rules = [l for l in lines if l.strip() and not l.strip().startswith("#")]
    if len(rules) < 40:
        V(12, "_redirects", f"only {len(rules)} path rules (<40 -- possible wipe)")

# 13: _headers exists + HSTS
hd_path = os.path.join(ROOT, "_headers")
if not os.path.exists(hd_path):
    V(13, "_headers", "missing")
elif "Strict-Transport-Security" not in read(hd_path):
    V(13, "_headers", "missing Strict-Transport-Security")

# 14: 404.html exists + noindex
f404 = os.path.join(ROOT, "404.html")
if not os.path.exists(f404):
    V(14, "404.html", "missing")
elif "noindex" not in read(f404).lower():
    V(14, "404.html", "missing noindex")

# 15: robots.txt disallows /cdn-cgi/
rob = os.path.join(ROOT, "robots.txt")
if not os.path.exists(rob):
    V(15, "robots.txt", "missing")
elif "Disallow: /cdn-cgi/" not in read(rob):
    V(15, "robots.txt", "missing 'Disallow: /cdn-cgi/'")

# 16: no two pages share an identical meta description
for desc, pgs in desc_index.items():
    if len(pgs) > 1:
        V(16, pgs[0], f"identical meta description shared with "
                      f"{', '.join(pgs[1:])}: {desc[:70]!r}")

# --------------------------------------------------------------------------- #
# 17: secrets scan (all text files)
# --------------------------------------------------------------------------- #
SECRET_PATS = [
    ("Google OAuth client secret", re.compile(r"GOCSPX-[A-Za-z0-9_-]{20,}")),
    ("Anthropic API key",          re.compile(r"sk-ant-[A-Za-z0-9-]{20,}")),
    ("Google refresh token",       re.compile(r"1//0[A-Za-z0-9_-]{30,}")),
]
ASSIGN = re.compile(
    r"(client_secret|AZURE_CLIENT_SECRET|ANTHROPIC_API_KEY)"
    r"['\"]?\s*[:=]\s*['\"]?([A-Za-z0-9~._+/-]{30,})", re.I)
PLACEHOLDER = re.compile(
    r"(PASTE|YOUR[_-]|XXXX|EXAMPLE|CHANGE|REPLACE|_HERE|PLACEHOLDER|\$\{|<[^>]+>|"
    r"secrets\.|env\.|process\.env|os\.environ|getenv)", re.I)
SKIP_EXT = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".svg", ".mp4",
            ".mov", ".woff", ".woff2", ".ttf", ".otf", ".eot", ".pyc", ".zip",
            ".pdf", ".lock"}
GUARD = os.path.basename(__file__)

for dirpath, dirnames, filenames in os.walk(ROOT):
    dirnames[:] = [d for d in dirnames if d not in (".git", "__pycache__", "node_modules")]
    for fn in filenames:
        if os.path.splitext(fn)[1].lower() in SKIP_EXT or fn == GUARD:
            continue
        fp = os.path.join(dirpath, fn)
        try:
            text = open(fp, encoding="utf-8", errors="ignore").read()
        except Exception:
            continue
        r = rel(fp)
        for label, pat in SECRET_PATS:
            if pat.search(text):
                V(17, r, f"possible {label} (matched /{pat.pattern}/)")
        for m in ASSIGN.finditer(text):
            key, val = m.group(1), m.group(2)
            if not PLACEHOLDER.search(val):
                V(17, r, f"possible {key} literal (value starts {val[:6]}...)")

# --------------------------------------------------------------------------- #
# 18: llms.txt integrity -- every indexable root (non-blog) page is listed, no
#     listed URL 404s, and no noindexed page is listed. llms.txt is a CURATED
#     index: the homepage is its header and blog POSTS are covered by the single
#     /blog/ link, so both are exempt. Only location pages are auto-synced
#     (update_site_links.py), so service/guide/resource pages used to drift --
#     this guards against that.
# --------------------------------------------------------------------------- #
LLMS_EXEMPT = {"index.html", "404.html", "thank-you.html"}
llms_path = os.path.join(ROOT, "llms.txt")
if not os.path.exists(llms_path):
    V(18, "llms.txt", "missing")
else:
    llms_src = read(llms_path)
    llms_files = set()
    for u in re.findall(r"\((https?://(?:www\.)?prolinksystems\.com[^)]*)\)", llms_src):
        f = url_to_file(u)
        llms_files.add(f)
        if not os.path.exists(os.path.join(ROOT, f)):
            V(18, "llms.txt", f"link maps to a missing file: {u} -> {f}")
        elif f in pages and pages[f]["noindex"]:
            V(18, "llms.txt", f"noindexed page listed: {u}")
    for name, pg in pages.items():
        if "/" in name:                      # blog posts etc. -> covered by the /blog/ link
            continue
        if os.path.basename(name) in LLMS_EXEMPT or pg["noindex"]:
            continue
        if name not in llms_files:
            V(18, name, f"indexable page missing from llms.txt (expected a link to {page_url(name)})")

# --------------------------------------------------------------------------- #
# 19: lead forms. PERMANENT BUSINESS POLICY (owner, 2026-12-15; CONVENTIONS.md
#     "Lead capture first"): accepting more spam is far better than losing one
#     legitimate prospect. Any submission challenge, extra mandatory field or
#     automated rejection needs the owner's explicit approval. So every lead form
#     (action="/api/contact" or data-lead-form; before v5: a Turnstile widget):
#       - posts to /api/contact with method="post" (it still works when
#         JavaScript or /contact-form.js doesn't load);
#       - carries NO challenge or honeypot: no Turnstile / reCAPTCHA / hCaptcha
#         widget, no hidden "botcheck"-style field, and its page loads none of
#         their scripts;
#       - marks NO field as required: no asterisk, `required` or
#         `aria-required` (owner, 2026-12-16: the one rule, an email address
#         or a phone number, is checked by /contact-form.js and /api/contact);
#         labels its email field "Email", not "Work Email"; keeps its static
#         .form-error spans empty (the script writes the message); and has no
#         pattern= / minlength= rules (any phone format, any email provider);
#       - offers BOTH ways to reply: a field named "email" and a field named
#         "phone" (owner, 2026-12-16: every visitor, including the paid Ads
#         landing page's, can send with an email address OR a phone number);
#       - sits on a page that never says "name and email are required",
#         "Fields marked * are required" or "required fields" (the forms say
#         "Simply provide an email address or phone number so we can get in
#         touch.");
#       - is on a page that loads /contact-form.js with a ?v= cache-buster
#         (browsers keep it 24 h + 7 d stale; bump it whenever it changes);
#       - has NO wording under its Send button (owner, 2026-12-16: "remove any
#         wording under the forms; no need to give any type of disclaimer").
#         The footer carries the privacy policy and privacy-choices links.
#     History: 2026-11-09 only name/email required (leads 7 -> 0 for 7 weeks);
#     2026-11-26 Turnstile action rule; 2026-12-15 v5 removed every challenge;
#     2026-12-16 no field is marked required, and every form has email + phone.
#     2026-12-18 v5.3 (staged; owner approval before it is switched on): an
#     optional FAIL-OPEN Turnstile signal that /contact-form.js loads only when
#     /api/contact?cfg=1 returns a site key; never waited for, never blocking.
#     The pages themselves still carry no widget or script (this check).
#     The checkout (checkout.js, data-action="checkout") keeps its Turnstile.
# --------------------------------------------------------------------------- #
REQUIRED_WORDING = re.compile(r"name and email (?:are|is) required|fields? marked\b.{0,60}?\brequired|"
                              r"\brequired fields?\b|\(required\)", re.I)
CHALLENGE_CLASSES = ["cf-turnstile", "g-recaptcha", "h-captcha"]
CHALLENGE_SCRIPTS = re.compile(r"challenges\.cloudflare\.com/turnstile|google\.com/recaptcha|gstatic\.com/recaptcha|hcaptcha\.com", re.I)
HONEYPOT_NAMES = re.compile(r"^(botcheck|honeypot|hp|hp_field|website_url|leave_blank|_gotcha)$", re.I)


def is_lead_form(form, page_srcs):
    if (form.get("action") or "").strip() == "/api/contact" or form.has_attr("data-lead-form"):
        return True
    # A challenge widget on a non-checkout page = a pre-v5 lead form.
    checkout = any(re.search(r"(^|/)checkout\.js", x) for x in page_srcs)
    return not checkout and any(form.find(class_=c) for c in CHALLENGE_CLASSES)


for name, pg in pages.items():
    srcs = [sc["src"] for sc in pg["soup"].find_all("script", src=True)]
    lead_forms = [f for f in pg["soup"].find_all("form") if is_lead_form(f, srcs)]
    for form in lead_forms:
        if (form.get("action") or "").strip() != "/api/contact" or (form.get("method") or "").strip().lower() != "post":
            V(19, name, 'lead form without action="/api/contact" method="post" (without JavaScript it would post to the page itself and the lead is lost)')
        for c in CHALLENGE_CLASSES:
            if form.find(class_=c):
                V(19, name, f"lead form carries a {c} challenge -- lead-capture policy: submission challenges need the owner's explicit approval")
        for fld in form.find_all("input"):
            hidden_style = re.search(r"display\s*:\s*none|visibility\s*:\s*hidden", fld.get("style") or "", re.I)
            if HONEYPOT_NAMES.match(fld.get("name") or "") or (hidden_style and (fld.get("type") or "text").lower() != "hidden"):
                V(19, name, f"lead form carries a honeypot-style hidden field '{fld.get('name')}' -- lead-capture policy forbids silent filters")
        for fld in form.find_all(["input", "textarea"]):
            for attr in ("pattern", "minlength"):
                if fld.has_attr(attr):
                    V(19, name, f"lead form field '{fld.get('name')}' has {attr}= -- extra validation needs the owner's approval")
        for want in ("email", "phone"):
            if form.find(["input", "textarea"], attrs={"name": want}) is None:
                V(19, name, f"lead form has no '{want}' field -- owner 2026-12-16: every lead form lets the visitor "
                            "reply with an email address OR a phone number, so it needs both fields")
        for el in form.find_all("label"):
            text = el.get_text(" ", strip=True)
            if el.find("span", class_="req") is not None or text.endswith("*"):
                V(19, name, f"lead form label '{text[:40]}' carries a required asterisk -- owner 2026-12-16: no field "
                            "is required (only an email address or a phone number)")
            if re.search(r"\bwork\s*e-?mail\b", text, re.I):
                V(19, name, f"lead form label '{text[:40]}' -- owner 2026-12-16: the email label is 'Email', "
                            "not 'Work Email'")
        for fld in form.find_all(["input", "select", "textarea"]):
            if fld.has_attr("required") or (fld.get("aria-required") or "").strip().lower() == "true":
                V(19, name, f"lead form field '{fld.get('name')}' is marked required (required / aria-required) -- "
                            "owner 2026-12-16: no field is required")
        for e in form.find_all(class_="form-error"):
            if e.get_text(strip=True):
                V(19, name, f"lead form has error text '{e.get_text(strip=True)[:40]}' written in the page -- keep "
                            ".form-error empty; /contact-form.js writes the right message")
        btn = (form.find("button", attrs={"type": "submit"}) or form.find("input", attrs={"type": "submit"})
               or form.find("button"))
        if btn is not None:
            tail = " ".join(s.strip() for s in btn.find_all_next(string=True)
                            if s.strip() and not isinstance(s, Comment) and s.find_parent("form") is form
                            and btn not in s.parents and not s.find_parent(["script", "style", "noscript"]))
            if tail:
                V(19, name, f"wording under a lead form's Send button ('{tail[:70]}') -- owner decision 2026-12-16: "
                            "no disclaimer or other text under the forms")
    for x in srcs:
        if re.search(r"(^|/)contact-form\.js$", x):
            V(19, name, "contact-form.js referenced without a ?v= cache-buster (bump it whenever the script changes)")
    if lead_forms:
        shown = " ".join(t.strip() for t in pg["soup"].find_all(string=True) if t.strip() and not isinstance(t, Comment)
                         and not t.find_parent(["script", "style", "noscript", "template"]))
        m = REQUIRED_WORDING.search(shown)
        if m:
            V(19, name, f"lead-form page says '{m.group(0)[:60]}' -- owner 2026-12-16: only an email address or a "
                        "phone number is needed (say 'Simply provide an email address or phone number so we can get "
                        "in touch.')")
        if not any(re.search(r"(^|/)contact-form\.js\?v=", x) for x in srcs):
            V(19, name, "lead form on a page that does not load /contact-form.js?v=... (no inline messages, retries or attribution)")
        for x in srcs:
            if CHALLENGE_SCRIPTS.search(x):
                V(19, name, f"lead-form page loads a challenge script ({x}) -- lead-capture policy: needs the owner's explicit approval")
    # The checkout keeps Cloudflare Turnstile (payment forms; its own Function verifies action "checkout").
    if any(re.search(r"(^|/)checkout\.js", x) for x in srcs):
        for f in pg["soup"].find_all("form"):
            for w in f.find_all(class_="cf-turnstile"):
                if w.get("data-action") != "checkout":
                    V(19, name, 'checkout Turnstile widget without data-action="checkout"')

# --------------------------------------------------------------------------- #
# 20: verified claims only (2026-11-09). Brian: "I don't want to advertise any
#     compliance work as we mostly outsource it." Pro Link copy may state only the
#     owner-confirmed facts in editorial/verified_facts.json. These patterns catch
#     the specific false/unverified claims removed site-wide on 2026-11-09 so the
#     SEO engine, the blog/GBP generators or a hand edit can't reintroduce them.
#     Informational text about a regulation is fine; claims about Pro Link are not.
#     (2026-11-10: Brian confirmed Pro Link signs BAAs, so a plain BAA statement is allowed.)
# --------------------------------------------------------------------------- #
CLAIM_PATTERNS = [
    (re.compile(r"(?i)\b(?:we are|we're|pro link(?: systems)? is)\s+(?:fully\s+)?(?:hipaa|soc ?2|pci|cmmc)[^.<\"]{0,40}\bcompliant\b"),
     "compliance-status claim (owner: no compliance advertising)"),
    (re.compile(r"(?i)\bhipaa[- ](?:compliant|ready)\s+(?:it|managed it|infrastructure|it services|it support|managed services|help desk|healthcare it)\b"),
     "compliance-status claim (owner: no compliance advertising)"),
    (re.compile(r"(?i)\b(?:hipaa|soc ?2)\s*(?:&amp;|&|and|,)\s*(?:soc ?2|hipaa|pci)[^.<\"]{0,20}\bcompliant\b"),
     "compliance-status claim (owner: no compliance advertising)"),
    (re.compile(r"(?i)under[- ]15[- ]min|&lt;15\s?m(?:in)?\b|<15\s?m\b|in under 15 minutes|(?:support|response|respond)[^.<\"]{0,40}within 15 minutes"),
     "response-time wording; use 'average ticket first-response time: 15 minutes' (verified fact F003)"),
    (re.compile(r"(?i)\b500\+\s*(?:\w+\s+)?(?:organizations|clients|businesses|california|companies)"),
     "unverified '500+' claim"),
    # 2026-11-11: the home page counter animated to "98% Ticket Resolution Rate" (verified F004 is 90% first-contact).
    (re.compile(r"(?i)\b98%\s*(?:ticket\s+)?resolution"),
     "unverified 98% resolution claim; verified F004 is '90% first-contact resolution'"),
    (re.compile(r"(?i)99\.9\d*%\s*(?:uptime|network uptime|ehr)|uptime (?:sla|guarantee)"),
     "unverified uptime claim"),
    (re.compile(r"(?i)(?<!long-term )(?<!long term )(?<!long-term, )\bno contracts\b"),
     "'no contracts' (there is an MSA); say 'no long-term contracts'"),
    (re.compile(r'"aggregateRating"'),
     "self-serving aggregateRating markup (Google ignores it on LocalBusiness/Organization)"),
    # 2026-11-11: city pages said "No annual contracts required" and "technicians are dispatched the same
    # business day"; verified wording is "no long-term contracts" and F017 "same-day on-site support when needed".
    (re.compile(r"(?i)\bno annual contracts?\b"),
     "'no annual contracts' (unverified term); say 'no long-term contracts'"),
    (re.compile(r"(?i)(?:dispatch(?:ed)?|technicians?|on-site)[^.<\"]{0,100}\bsame business day"),
     "unconditional same-business-day on-site claim; use F017 'same-day on-site support when needed'"),
    # 2026-11-11: llms.txt still said "SEC/FINRA and GLBA-aligned IT" after the 11/9-11/10 cleanups.
    (re.compile(r"(?i)\b(?:hipaa|soc ?2|pci(?: dss)?|cmmc|nist|finra|glba|sec/finra|ferpa)\b[^.<\"]{0,25}\baligned\b"),
     "compliance-alignment claim (owner: no compliance advertising)"),
]
# Animated counters (<span data-target="500" data-suffix="+">0</span><div class="stat-label">CA Businesses
# Served</div>) hide the number in attributes, so the 2026-11-09 sweep missed "500+ CA Businesses Served" and
# "98% Ticket Resolution Rate" on the home and about pages until 2026-11-11. Render them as visitors see them.
COUNTER = re.compile(r'<span(?=[^>]*\bdata-target="(\d+)")(?=(?:[^>]*\bdata-suffix="([^"]*)")?)[^>]*>[^<]*</span>'
                     r'\s*(?:<[^>]+>\s*)*([^<]{0,80})')


def rendered_counters(text):
    return "\n".join(f"{m.group(1)}{m.group(2) or ''} {m.group(3).strip()}" for m in COUNTER.finditer(text))


for name, pg in pages.items():
    src = pg["src"] + "\n" + rendered_counters(pg["src"])
    for rx, why in CLAIM_PATTERNS:
        m = rx.search(src)
        if m:
            V(20, name, f"{why}: '{m.group(0)[:60]}'")

# 2026-11-25 (Phase G): call-flow wording. Owner-verified: calls are answered by our team during business hours
# (Mon-Fri 9 AM-5 PM Pacific); after hours, callers follow a phone prompt to reach on-call support; 24/7 response
# availability is for managed-services clients. Never imply every call reaches an engineer immediately. Site pages
# only: the Insights articles and their publishing workflow are outside this rule.
CALL_FLOW_PATTERNS = [
    (re.compile(r"(?i)\bevery (?:support )?(?:call|interaction)\b[^.<\"]{0,80}\b(?:engineers?|technicians?)\b"),
     "implies every call reaches an engineer; say calls are answered by our team in business hours"),
    (re.compile(r"(?i)\breal (?:engineers?|technicians?)\b[^.<\"?]{0,40}\b(?:phone|line|answer\w*)\b"),
     "'a real engineer answers' wording; calls are answered by our team in business hours"),
    (re.compile(r"(?i)\b(?:24/7|around[- ]the[- ]clock)\s+live\b|\blive\s+(?:24/7|around[- ]the[- ]clock)\b"),
     "'live' combined with 24/7 (live answer is business hours only)"),
    (re.compile(r"(?i)\bstaffed (?:exclusively )?by (?:trained )?(?:pro link(?: systems)? )?engineers\b"),
     "help desk 'staffed by engineers' (business hours: our team; after hours: on-call support)"),
]
for name, pg in pages.items():
    if name.startswith("blog/"):
        continue
    # client testimonials (<blockquote>) are the client's own words and are reviewed with the owner separately
    body = re.sub(r"(?is)<blockquote\b.*?</blockquote>", " ", pg["src"])
    for rx, why in CALL_FLOW_PATTERNS:
        m = rx.search(body)
        if m:
            V(20, name, f"{why}: '{m.group(0)[:60]}'")
# llms.txt is what AI assistants read about Pro Link: hold it to the same claim rules (2026-11-11;
# until then only HTML pages were scanned).
if os.path.exists(llms_path):
    llms_text = read(llms_path)
    for rx, why in CLAIM_PATTERNS:
        m = rx.search(llms_text)
        if m:
            V(20, "llms.txt", f"{why}: '{m.group(0)[:60]}'")

# --------------------------------------------------------------------------- #
# 21: inline JavaScript must parse (2026-11-12). A "/* ... */" note added inside
#     an existing block comment closed it early; the home page's whole script
#     block (video carousel, counters, scroll reveal) died with a SyntaxError for
#     a day and every other check stayed green. Each classic inline <script> is
#     compiled (never run) by one Node process; without Node the check is skipped
#     with a notice, never silently passed.
# --------------------------------------------------------------------------- #
import shutil
import subprocess
import tempfile

JS_TYPES = {"", "text/javascript", "application/javascript"}
inline_js = []
for name, pg in pages.items():
    for k, sc in enumerate(pg["soup"].find_all("script")):
        if sc.get("src") or (sc.get("type") or "").strip().lower() not in JS_TYPES:
            continue
        code = sc.string if sc.string is not None else sc.get_text()
        if code and code.strip():
            inline_js.append({"page": name, "n": k + 1, "code": code})
node = shutil.which("node")
if not node:
    print("NOTE [21] node not found - inline JavaScript syntax not checked")
elif inline_js:
    checker = ("const fs=require('fs'),vm=require('vm');"
               "const items=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const bad=[];"
               "for(const it of items){try{new vm.Script(it.code,{filename:it.page});}"
               "catch(e){bad.push({page:it.page,n:it.n,msg:String(e.message).slice(0,140)});}}"
               "process.stdout.write(JSON.stringify(bad));")
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
        json.dump(inline_js, tf)
        tmp_path = tf.name
    try:
        out = subprocess.run([node, "-e", checker, tmp_path], capture_output=True, text=True, timeout=180)
        for b in json.loads(out.stdout or "[]"):
            V(21, b["page"], f"inline <script> #{b['n']} does not parse: {b['msg']}")
        if out.returncode != 0 and not out.stdout:
            V(21, "site_guard", f"node syntax checker failed: {out.stderr[:200]}")
    finally:
        os.unlink(tmp_path)

# --------------------------------------------------------------------------- #
# 22: consent defaults before advertising/analytics tags (2026-11-25, Phase 3).
#     /assets/js/consent.js sets Google Consent Mode and Microsoft UET consent
#     defaults (opt-outs, Global Privacy Control, EEA/UK/CH opt-in). It must load
#     synchronously BEFORE the Google tag and UET on every page that has them;
#     chrome/apply_chrome.py inserts it between <!-- PL:CONSENT --> markers.
# --------------------------------------------------------------------------- #
CONSENT_MARK = "<!-- PL:CONSENT -->"
TAG_RX = re.compile(r"googletagmanager\.com/gtag/js|bat\.bing\.(?:net|com)/bat\.js")
for name, pg in pages.items():
    m = TAG_RX.search(pg["src"])
    if not m:
        continue
    i = pg["src"].find(CONSENT_MARK)
    if i < 0 or i > m.start() or "/assets/js/consent.js" not in pg["src"][i:i + 200]:
        V(22, name, "Google tag / Microsoft UET without consent.js before it (run python chrome/apply_chrome.py)")

# --------------------------------------------------------------------------- #
# 23: Google rating / review count = data/google-reviews.json (2026-12-08). The
#     numbers live only in that file: google_reviews.py stamps them into every
#     known phrasing, and the daily google-reviews-sync.yml job keeps the file
#     equal to Google's own numbers. A copy that differs, an unrecognised phrasing
#     of our Google rating/count, or a number hardcoded in generator code fails
#     here. Fix with `python google_reviews.py stamp` (or rephrase the copy);
#     never hand-edit the number in a page.
# --------------------------------------------------------------------------- #
sys.path.insert(0, ROOT)
import google_reviews  # noqa: E402  (stdlib only)
for path, detail in google_reviews.problems(ROOT):
    V(23, path, detail)

# --------------------------------------------------------------------------- #
# 24: SiteFootprint session replay (2026-12-17, Brian). It loads ONLY through
#     /assets/js/consent.js (analytics consent, Global Privacy Control, late
#     load), never from a tag pasted into a page, and never on the checkout
#     flow: a page with a checkout form, an order thank-you panel or the
#     Microsoft 365 access-approval step must carry
#     <meta name="pls-recording" content="off"> (the order number and the
#     client's tenant ID ride in those pages' addresses).
# --------------------------------------------------------------------------- #
SF_OFF = '<meta name="pls-recording" content="off">'
SF_FLOW = re.compile(r"data-checkout-product|data-checkout-thankyou|admin_consent")
SF_SKIP = {".git", ".github", "chrome", "editorial", "functions", "node_modules", "tools", "apps", "videos"}
for dirpath, dirnames, filenames in os.walk(ROOT):
    dirnames[:] = [d for d in dirnames if d not in SF_SKIP]
    for fname in filenames:
        if not fname.endswith(".html"):
            continue
        p = os.path.join(dirpath, fname)
        src = read(p)
        if "sitefootprint" in src.lower():
            V(24, rel(p), "SiteFootprint referenced in the page: it loads only through /assets/js/consent.js")
        if SF_FLOW.search(src) and SF_OFF not in src:
            V(24, rel(p), "checkout-flow page without " + SF_OFF)

# --------------------------------------------------------------------------- #
# 25: assessment coverage in words, never in numbers (2026-12-28, owner; permanent.
#     CONVENTIONS.md "Assessment coverage in words"). A rule definition, a control
#     evaluated in one client's environment and a finding are three separate
#     measurements, so no page and no input of the content generators counts
#     controls, checks, settings, rules or policies. The generators put a stray
#     number into words before publishing (assessment_claims.scrub), so a post is
#     never held back; this check keeps the pages and the generators' own sources
#     clean. COVERAGE_LATER: the pages that still carried a number on 2026-12-28.
#     The list goes away with the scheduled content release that corrects the last
#     of them; never add a page to it.
# --------------------------------------------------------------------------- #
import assessment_claims  # noqa: E402  (stdlib only)

COVERAGE_LATER = {
    "blog/2026-06-t3-cybersecurity-threats-targeting-southern-california-bus.html",
    "blog/2026-06-t4-microsoft-365-vs-google-workspace-which-is-better-for-l.html",
    "blog/2026-07-15-t4-cybersecurity-threats-targeting-southern-california-bus.html",
    "blog/2026-08-11-t89-preparing-your-microsoft-365-tenant-before-deploying-co.html",
    "blog/2026-08-15-t91-voice-cloning-and-deepfake-fraud-new-verification-rules.html",
    "blog/2026-08-17-t92-ai-generated-phishing-why-well-written-email-is-the-new.html",
    "blog/2026-08-19-t93-passkeys-and-passwordless-sign-in-for-los-angeles-busin.html",
    "blog/2026-08-21-t94-identity-is-the-new-perimeter-what-that-means-for-your-.html",
    "blog/2026-08-23-t95-mfa-fatigue-attacks-and-number-matching-closing-the-app.html",
    "blog/2026-08-25-t96-session-token-theft-the-attack-that-bypasses-your-mfa.html",
    "blog/2026-09-03-t101-saas-sprawl-the-subscription-audit-that-is-also-a-secur.html",
    "blog/2026-09-05-t102-modern-ransomware-is-data-theft-why-backups-alone-no-lo.html",
    "blog/2026-09-11-t105-the-edge-device-problem-why-firewalls-and-vpns-are-now-.html",
    "blog/2026-09-13-t106-oauth-app-grants-the-third-party-access-that-survives-p.html",
    "blog/2026-10-13-t29-zero-trust-security-for-remote-and-hybrid-teams-in-los-.html",
    "blog/2026-10-20-t32-business-email-compromise-how-to-protect-your-los-angel.html",
    "blog/2026-11-10-t49-deploying-microsoft-copilot-safely-at-your-los-angeles-.html",
    "blog/2026-11-17-t53-security-awareness-training-turning-employees-into-your.html",
    "blog/2026-11-20-what-a-microsoft-365-security-assessment-checks.html",
    "blog/index.html",
    "cybersecurity-services.html",
    "email-security-services.html",
    "google-workspace-security-assessment-us.html",
    "google-workspace-security-assessment.html",
    "identity-access-management.html",
    "index.html",
    "leadership/brian-shad.html",
    "m365-security-assessment.html",
    "microsoft-365-security-assessment-us.html",
    "services.html",
}
for problem in assessment_claims.selftest():
    V(25, "assessment_claims.py", problem[:200])
corrected = []
for name, pg in pages.items():
    about_assessment = "security-assessment" in name and not name.startswith("blog/")
    hits = assessment_claims.find(assessment_claims.page_text(pg["src"]), strict=about_assessment)
    if name in COVERAGE_LATER:
        corrected += [name] if not hits else []
        continue
    for hit in hits[:3]:
        V(25, name, f"assessment coverage as a number: '{hit[:60]}'; describe it in words")
if corrected:
    print(f"NOTE [25] corrected, still on the COVERAGE_LATER list: {', '.join(corrected)}")
COVERAGE_INPUTS = ["llms.txt", "social_backlog.json", "content_studio.py", "generate_blog.py", "editorial/standards.md",
                   "editorial/verified_facts.json"]
COVERAGE_INPUTS += [rel(p) for p in glob.glob(os.path.join(ROOT, "editorial", "pending_linkedin", "*.json"))]
for name in COVERAGE_INPUTS:
    path = os.path.join(ROOT, name)
    if os.path.exists(path):
        text = read(path)
        for hit in (assessment_claims.find_all(json.loads(text)) if name.endswith(".json") else assessment_claims.find(text))[:3]:
            V(25, name, f"assessment coverage as a number: '{hit[:60]}'; describe it in words")

# --------------------------------------------------------------------------- #
# Report
# --------------------------------------------------------------------------- #
advisory = "--fix-report" in sys.argv[1:]
violations.sort(key=lambda v: (v[0], v[1]))
for num, path, detail in violations:
    print(f"VIOLATION [{num}] {path}: {detail}")

n = len(violations)
if n:
    by = {}
    for num, _, _ in violations:
        by[num] = by.get(num, 0) + 1
    print(f"\n{n} violation(s) across {len({v[1] for v in violations})} file(s); "
          f"by check: " + ", ".join(f"[{k}]={by[k]}" for k in sorted(by)))
else:
    print(f"OK: {len(all_html)} HTML pages + cross-file checks passed, no violations.")

sys.exit(0 if advisory or n == 0 else 1)
