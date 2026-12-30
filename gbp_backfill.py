"""
gbp_backfill.py
---------------
Paced backfill of already-published blog posts to the Pro Link Systems Google
Business Profile as "What's new" (STANDARD) local posts, each with a
"Learn more" button linking to the blog article.

WHY THIS IS PACED (do NOT bulk-post):
  Google flags a sudden burst of local posts as spam, and GBP posts age out
  after ~6 months anyway. So this script posts only a SMALL number per run
  (default 2) and is meant to be driven by a daily scheduled job, dripping the
  archive out over a few weeks. State is persisted so it always resumes cleanly
  and NEVER double-posts the same article.

SOURCE OF TRUTH:
  The published set is taken from sitemap.xml (the <loc> entries under /blog/).
  That is exactly what is publicly indexed, so superseded/unindexed duplicate
  files in blog/ are not posted. Each URL is mapped back to its blog/<slug>.html
  to pull the title, summary and representative image.

STATE / LEDGER:
  gbp_backfill_log.json records every URL already posted, with the returned
  localPost resource name and a UTC timestamp. Resuming is just "skip anything
  already in the log".
  2026-11-16: the LIVE profile is now the source of truth. Before posting, every
  run lists the posts already on GBP and records any published blog URL it finds
  there (reconcile_with_gbp), so a ledger that failed to save can never cause a
  re-post again -- from 2026-10-15 to 11-15 the ledger commit to main was blocked
  by branch protection and the same 5 articles went out daily (~140 duplicates).
  If the profile can't be listed, the run refuses to post. The workflow keeps the
  ledger on the unprotected 'social-state' branch.

POST PHOTO (2026-11-30):
  Every post carries ONE fixed, Google-compliant photo (post_image_url()), not the
  article's og:image. All blog og:images are the site logo.png, which shrank to
  700x179 on 2026-11-10 -- below Google's 250x250 minimum -- and from 11/15 Google
  answered most backfill posts with a bare "400 INVALID_ARGUMENT" (the queue
  stalled on the first article from 11/18). Before posting, each run fetches the
  photo once (read-only) and refuses to post if Google would reject it.
  2026-12 (content refresh): an article that has its own 1200x900 card in the
  website's design (assets/insights/share/<slug>-gbp.jpg, from brand_render.py)
  posts with that card instead, after the same photo check; the fixed card stays
  the fallback.

PACE (2026-12-31):
  The profile gets two posts a week, shared with the daily social job (gbp_post.may_post_now). So a run posts at
  most ONE article, and none when the week is full or the last post is less than three days old. The per-run
  numbers below still apply on top of that.

USAGE:
  python gbp_backfill.py --check          # show progress, post nothing
  python gbp_backfill.py --dry-run        # build the next batch, post nothing
  python gbp_backfill.py                  # post the next batch (default 2)
  python gbp_backfill.py --max 1          # post the next 1
  GBP_BACKFILL_PER_RUN=3 python gbp_backfill.py   # pace via env var

Daily pacing is handled by .github/workflows/gbp-backfill.yml (cron), which runs
this with --max set to the agreed per-day count and commits the updated ledger.

Credentials are the SAME GBP GitHub secrets already used by social_publish.py
(GBP_CLIENT_ID / GBP_CLIENT_SECRET / GBP_REFRESH_TOKEN / GBP_ACCOUNT_ID /
GBP_LOCATION_ID). Nothing new to configure.
"""

import os
import re
import sys
import json
import html
import struct
import datetime
import urllib.request

import assessment_claims
import gbp_post

HERE = os.path.dirname(os.path.abspath(__file__))
SITEMAP = os.path.join(HERE, "sitemap.xml")
BLOG_DIR = os.path.join(HERE, "blog")
LOG_PATH = os.path.join(HERE, "gbp_backfill_log.json")

SITE = "https://prolinksystems.com"
DEFAULT_PER_RUN = 5          # Brian's chosen backfill pace (5/day until done)
HARD_CAP_PER_RUN = 10        # safety rail: never post more than this in one run

# The photo on every backfill post: a 1200x900 card (logo centred on white) in
# this repo, served from raw.githubusercontent.com -- the same host the daily
# social job's GBP photos use. Override with the repo Actions VARIABLE
# GBP_BACKFILL_IMAGE_URL. Never the blog og:image (logo.png, 700x179: too small).
DEFAULT_POST_IMAGE = ("https://raw.githubusercontent.com/brianshad-usa/main/"
                      "main/social/gbp/blog-post-card.png")

# Google Business Profile photo rules (support.google.com/business/answer/6103862):
# JPG or PNG, 10 KB - 5 MB, at least 250 x 250 px.
MIN_IMAGE_PX = 250
MIN_IMAGE_BYTES = 10 * 1024
MAX_IMAGE_BYTES = 5 * 1024 * 1024
# Cloudflare 403s the default Python-urllib User-Agent on prolinksystems.com.
FETCH_UA = "Mozilla/5.0 (compatible; ProLinkGBPBackfill/1.0)"


def _log(msg):
    print(f"[gbp-backfill] {msg}", flush=True)


def _annotate(level, msg):
    """GitHub Actions annotation (level = warning | error) on one line."""
    msg = " ".join(str(msg).split())
    msg = msg.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"::{level}::{msg}", flush=True)


# --------------------------------------------------------------------------
# Inventory
# --------------------------------------------------------------------------
def blog_urls_from_sitemap():
    """Return published blog URLs (chronological, oldest first) from sitemap.xml."""
    with open(SITEMAP, "r", encoding="utf-8") as fh:
        xml = fh.read()
    urls = re.findall(r"<loc>\s*([^<]+?/blog/[^<]+?)\s*</loc>", xml)
    # Normalise + de-dupe, keep order by slug (slugs start with YYYY-MM-DD).
    seen, cleaned = set(), []
    for u in urls:
        u = html.unescape(u.strip()).rstrip("/")
        if u.endswith("/blog") or u.endswith("/blog/index"):
            continue
        if u not in seen:
            seen.add(u)
            cleaned.append(u)
    cleaned.sort(key=lambda u: u.rsplit("/blog/", 1)[-1])
    return cleaned


def _slug_of(url):
    return url.rsplit("/blog/", 1)[-1]


def _meta(content, prop_patterns):
    for pat in prop_patterns:
        m = re.search(pat, content, re.IGNORECASE)
        if m:
            return html.unescape(m.group(1)).strip()
    return ""


def post_meta(url):
    """Pull title and summary for a blog URL from its HTML file. (The photo is the
    article's own GBP card or the fixed post_image_url() card -- see the docstring.)"""
    path = os.path.join(BLOG_DIR, _slug_of(url) + ".html")
    title = summary = ""
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            c = fh.read()
        title = _meta(c, [r'<meta property="og:title" content="([^"]+)"',
                          r"<title>([^<]+)</title>"])
        summary = _meta(c, [r'<meta name="description" content="([^"]+)"',
                            r'<meta property="og:description" content="([^"]+)"'])
    # Strip the site suffix from the title for a cleaner hook.
    title = re.sub(r"\s*\|\s*Pro Link Systems\s*$", "", title).strip()
    return {
        "title": title,
        "summary": summary,
    }


# --------------------------------------------------------------------------
# Post photo
# --------------------------------------------------------------------------
def post_image_url():
    return (os.environ.get("GBP_BACKFILL_IMAGE_URL") or "").strip() or DEFAULT_POST_IMAGE


# Each article's own 1200x900 card in the website's design (brand_render.py: its line art, category and title),
# committed beside the article's illustration and served from the same raw.githubusercontent.com host as the
# default card. Articles without one, or whose card fails the photo check, use post_image_url().
ARTICLE_CARD = "assets/insights/share/%s-gbp.jpg"
RAW_BASE = "https://raw.githubusercontent.com/brianshad-usa/main/main/"


def article_image_url(url):
    """URL of the article's own GBP card when this checkout has one, else None."""
    rel = ARTICLE_CARD % _slug_of(url)
    return RAW_BASE + rel if os.path.exists(os.path.join(HERE, rel)) else None


def _image_dims(data):
    """(width, height) of PNG or JPEG bytes, or None if neither."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        return struct.unpack(">II", data[16:24])
    if data[:2] == b"\xff\xd8":                      # JPEG: walk to the SOF segment
        i = 2
        while i + 9 <= len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker == 0xFF:                       # fill byte
                i += 1
                continue
            if marker in (0x01, 0xD8) or 0xD0 <= marker <= 0xD7:
                i += 2                               # markers without a length
                continue
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                          0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return w, h
            i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    return None


def check_post_image(url):
    """Fetch the post photo once (read-only) and check it against Google's photo
    rules. Returns None when Google should accept it, else the reason."""
    req = urllib.request.Request(url, headers={"User-Agent": FETCH_UA})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read(MAX_IMAGE_BYTES + 1)
    except Exception as e:
        return f"could not fetch {url} ({e})"
    dims = _image_dims(data)
    if dims is None:
        return f"{url} is not a PNG or JPEG"
    if not MIN_IMAGE_BYTES <= len(data) <= MAX_IMAGE_BYTES:
        return f"{url} is {len(data)} bytes (Google needs 10 KB to 5 MB)"
    w, h = dims
    if w < MIN_IMAGE_PX or h < MIN_IMAGE_PX:
        return f"{url} is {w}x{h} px (Google needs at least {MIN_IMAGE_PX}x{MIN_IMAGE_PX})"
    return None


def build_summary(meta):
    """Compose a short, engaging GBP post body (kept well under 1500 chars)."""
    title = meta["title"]
    desc = meta["summary"]
    parts = []
    if title:
        parts.append(title)
    if desc and desc.lower() != title.lower():
        parts.append(desc)
    parts.append("Read the full article →")
    body = assessment_claims.scrub("\n\n".join(parts))   # assessment coverage in words (CONVENTIONS.md)
    # Stay comfortably short (engaging, not a wall of text).
    if len(body) > 1400:
        body = body[:1397].rstrip() + "..."
    return body


# --------------------------------------------------------------------------
# Ledger
# --------------------------------------------------------------------------
def load_log():
    if os.path.exists(LOG_PATH):
        try:
            with open(LOG_PATH, "r", encoding="utf-8") as fh:
                data = json.load(fh)
        except Exception:
            data = {}
    else:
        data = {}
    data.setdefault("posted", {})   # url -> {name, posted_at, title}
    return data


def save_log(data):
    with open(LOG_PATH, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write("\n")


# --------------------------------------------------------------------------
# Run
# --------------------------------------------------------------------------
def pick_per_run(cli_max):
    if cli_max is not None:
        n = cli_max
    else:
        try:
            n = int(os.environ.get("GBP_BACKFILL_PER_RUN", DEFAULT_PER_RUN))
        except ValueError:
            n = DEFAULT_PER_RUN
    return max(0, min(n, HARD_CAP_PER_RUN))


def remaining(log):
    done = set(log["posted"].keys())
    return [u for u in blog_urls_from_sitemap() if u not in done]


def _norm(url):
    """Compare links loosely: no query/fragment, no trailing slash, no .html, lower-case."""
    u = (url or "").split("#")[0].split("?")[0].strip().rstrip("/").lower()
    return u[:-5] if u.endswith(".html") else u


def reconcile_with_gbp(log):
    """Record every published blog URL that is ALREADY live on the profile, so it is
    never posted again even if an earlier run's ledger was lost. Read-only on GBP.
    Returns the number of URLs added to the ledger. Raises if the profile can't be
    listed -- run() then refuses to post."""
    live = {}
    for p in gbp_post.list_posts():
        u = _norm(p["cta_url"])
        if "/blog/" in u:
            live.setdefault(u, []).append(p)
    added = 0
    for url in blog_urls_from_sitemap():
        if url in log["posted"]:
            continue
        hits = live.get(_norm(url))
        if hits:
            first = min(hits, key=lambda p: p["createTime"])
            log["posted"][url] = {
                "name": first["name"],
                "title": "",
                "posted_at": first["createTime"],
                "reconciled_from_gbp": True,
            }
            added += 1
    dupes = {u: len(v) for u, v in live.items() if len(v) > 1}
    if dupes:
        _log(f"WARNING: {len(dupes)} blog link(s) have more than one post on GBP: "
             + ", ".join(f"{_slug_of(u)} x{n}" for u, n in sorted(dupes.items())[:5]))
    _log(f"live GBP check: {sum(len(v) for v in live.values())} blog post(s) on the profile, "
         f"{added} missing from the ledger (now recorded)")
    return added


def cmd_check():
    log = load_log()
    all_urls = blog_urls_from_sitemap()
    todo = remaining(log)
    _log(f"published blog posts in sitemap : {len(all_urls)}")
    _log(f"already posted to GBP           : {len(log['posted'])}")
    _log(f"remaining to backfill           : {len(todo)}")
    if todo:
        _log(f"next up: {_slug_of(todo[0])}")
    return 0


def cmd_merge_ledger(path):
    """Union another copy of the ledger (e.g. the one saved on the social-state
    branch) into ours. The ledger is append-only, so nothing is ever dropped."""
    log = load_log()
    try:
        with open(path, "r", encoding="utf-8") as fh:
            other = json.load(fh)
    except Exception as e:
        _log(f"merge: could not read {path} ({e}); keeping ours ({len(log['posted'])} entries).")
        return 0
    before = len(log["posted"])
    for url, entry in (other.get("posted") or {}).items():
        log["posted"].setdefault(url, entry)
    save_log(log)
    _log(f"merge: ours {before} + saved copy {len(other.get('posted') or {})} -> {len(log['posted'])} entries")
    return 0


def run(cli_max=None, dry_run=False):
    log = load_log()
    # Source of truth = the live profile: never post anything that is already up.
    try:
        added = reconcile_with_gbp(log)
    except Exception as e:
        if not dry_run:
            _log(f"ERROR: could not list the live GBP posts to check for duplicates ({e}). "
                 "Refusing to post blind.")
            return 1
        _log(f"WARNING: could not list live GBP posts ({e}); dry run continues on the ledger alone.")
        added = 0
    if added and not dry_run:
        save_log(log)
    todo = remaining(log)
    per_run = pick_per_run(cli_max)
    batch = todo[:per_run]

    _log(f"remaining={len(todo)} per_run={per_run} dry_run={dry_run}")
    if not batch:
        _log("Nothing to do -- backfill complete or per_run=0.")
        return 0

    # Two posts a week on the profile, shared with the daily social job.
    try:
        room, why = gbp_post.may_post_now()
    except Exception as e:
        if not dry_run:
            _log(f"ERROR: could not read the live GBP posts ({e}). Posting nothing.")
            return 1
        room, why = False, f"the live posts can't be read ({e})"
    if not room:
        _log(f"Not today: {why}")
        if not dry_run:
            return 0
    batch = batch[:1]

    # Never send Google a photo it will refuse (that is what stalled the queue
    # 11/15-11/30: a bare 400 INVALID_ARGUMENT on every post). Read-only check.
    image_url = post_image_url()
    problem = check_post_image(image_url)
    if problem:
        if not dry_run:
            _log(f"ERROR: Google would reject the post photo: {problem}. Posting nothing.")
            _annotate("error", f"GBP backfill posted nothing: bad post photo - {problem}")
            return 1
        _log(f"WARNING: post photo problem ({problem}); dry run continues.")
    else:
        _log(f"post photo OK: {image_url}")

    posted_now = 0
    attempted = 0
    last_error = None
    for url in batch:
        meta = post_meta(url)
        summary = build_summary(meta)
        post_img = image_url
        own = article_image_url(url)
        if own:
            own_problem = check_post_image(own)
            if own_problem:
                _log(f"   article card not usable ({own_problem}); using the default card")
            else:
                post_img = own
        _log(f"-> {_slug_of(url)}  (img={post_img})")
        if dry_run:
            print("----- DRY RUN POST BODY -----")
            print(summary)
            print(f"[CTA] LEARN_MORE -> {url}")
            print("-----------------------------")
            continue
        attempted += 1
        try:
            name = gbp_post.post_update(
                summary,
                cta_type="LEARN_MORE",
                cta_url=url,
                image_url=post_img,
            )
        except Exception as e:
            last_error = str(e)
            _log(f"FAILED {url}: {e}")
            # Stop the batch on first failure so we don't hammer a bad token.
            break
        log["posted"][url] = {
            "name": name,
            "title": meta["title"],
            "posted_at": datetime.datetime.now(datetime.timezone.utc)
            .isoformat(timespec="seconds"),
        }
        save_log(log)          # persist after EACH post -> always resumable
        posted_now += 1
        _log(f"   posted: {name}")

    if dry_run:
        return 0

    _log(f"Done. Posted {posted_now} this run. {len(remaining(log))} remaining.")
    # If we tried to post but nothing succeeded, make the run RED with the real
    # reason so a dead token / API error is never hidden behind a green check.
    if attempted and posted_now == 0:
        _log(f"ERROR: attempted {attempted} but posted 0. Last error: {last_error}")
        _annotate("error", f"GBP backfill posted 0 of {len(batch)}: {last_error}")
        return 1
    # A partial batch stays green (the posts that went up are real) but must not
    # be silent: 11/24 posted 3, then failed on the 4th, and the run looked fine.
    if attempted > posted_now:
        _annotate("warning", f"GBP backfill posted {posted_now} of {len(batch)}, "
                             f"then stopped on an error: {last_error}")
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    if args and args[0] in ("--check", "-c", "check"):
        sys.exit(cmd_check())
    if args and args[0] == "--merge-ledger" and len(args) > 1:
        sys.exit(cmd_merge_ledger(args[1]))
    dry = False
    cli_max = None
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("--dry-run", "-n"):
            dry = True
        elif a in ("--max", "-m") and i + 1 < len(args):
            cli_max = int(args[i + 1]); i += 1
        i += 1
    sys.exit(run(cli_max=cli_max, dry_run=dry))
