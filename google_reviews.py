#!/usr/bin/env python3
"""
google_reviews.py -- the ONE source of truth for the Google rating and review count on prolinksystems.com.

The numbers live only in data/google-reviews.json. The site is static HTML, so pages carry them as text;
this tool keeps every copy equal to the data file, and site_guard.py check 23 fails the build when a copy
drifts or a new, unrecognised phrasing appears (so nothing can go stale silently).

  python google_reviews.py list                       # every copy on the site: file, line, value, where
  python google_reviews.py check                      # every copy matches the data file? exit 1 if not
  python google_reviews.py stamp                      # rewrite every known phrasing from the data file
  python google_reviews.py set --rating R --count N   # manual update of the data file, then stamp
  python google_reviews.py sync [--dry-run] [--accept-decrease]
                                                      # fetch Google's live numbers; update + stamp if changed

Sources for `sync` (the first one configured wins):
  1. Google Places API (New), Place Details, fields rating + userRatingCount:
       GOOGLE_PLACES_API_KEY, plus GOOGLE_PLACE_ID (optional: defaults to placeId in the data file).
  2. Google Business Profile API v4 reviews (averageRating + totalReviewCount), with the credentials the
     GBP jobs already use: GBP_CLIENT_ID, GBP_CLIENT_SECRET, GBP_REFRESH_TOKEN, GBP_ACCOUNT_ID,
     GBP_LOCATION_ID.

Update policy for `sync`:
  * more reviews than the data file             -> update count and rating
  * same count, different rating (one decimal)  -> update the rating
  * FEWER reviews (Google removed some)         -> change nothing and exit 3, unless --accept-decrease
  * no source configured                        -> change nothing, exit 2
  * a bad or missing answer from Google         -> change nothing, exit 4 (pages keep the data file's values)

Only the phrasings in PHRASES are ever rewritten, and only their number. Anything else that looks like our
Google rating or review count is reported by `check` so a person can rephrase it; it is never edited blindly
(that look-alike check skips generated blog/ articles; known phrasings are checked there too). Generators must
not hardcode the numbers either: they call rating_text() / count_text().

No aggregateRating markup: Google ignores self-serving review stars on LocalBusiness/Organization
(CONVENTIONS.md; site_guard.py check 20). Standard library only.
"""
import argparse
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_REL = "data/google-reviews.json"
UA = "ProLinkReviewsSync/1.0 (+https://prolinksystems.com)"

# --------------------------------------------------------------------------- #
# Data file
# --------------------------------------------------------------------------- #


def data_path(root=ROOT):
    return os.path.join(root, *DATA_REL.split("/"))


def valid(rating, count):
    return (isinstance(rating, (int, float)) and not isinstance(rating, bool) and 1.0 <= rating <= 5.0
            and isinstance(count, int) and not isinstance(count, bool) and count >= 1)


def load(root=ROOT):
    with open(data_path(root), encoding="utf-8") as f:
        d = json.load(f)
    if not valid(d.get("ratingValue"), d.get("reviewCount")):
        raise ValueError(f"{DATA_REL}: invalid ratingValue/reviewCount "
                         f"({d.get('ratingValue')!r}, {d.get('reviewCount')!r})")
    return d


def save(d, root=ROOT):
    with open(data_path(root), "w", encoding="utf-8", newline="\n") as f:
        json.dump(d, f, indent=2, ensure_ascii=False)
        f.write("\n")


def fmt_rating(r):
    return f"{float(r):.1f}"


def rating_text(root=ROOT):
    """The rating exactly as pages show it, e.g. '4.9'. Generators use this instead of a literal."""
    return fmt_rating(load(root)["ratingValue"])


def count_text(root=ROOT):
    """The review count as pages would show it, e.g. '43'."""
    return str(load(root)["reviewCount"])


# --------------------------------------------------------------------------- #
# Known phrasings. Only the named group "v" is ever rewritten.
# --------------------------------------------------------------------------- #
_R = r"(?P<v>[1-5]\.\d)"
_C = r"(?P<v>\d{1,5})"
_TAGS = r"(?:\s|<[^>]{0,160}>)*"
PHRASES = [
    # meta descriptions ("Rated 4.9/5 on Google.") and the healthcare trust panel ("Rated 4.9 on Google")
    ("Rated <rating>[/5] on Google", "rating", re.compile(r"\bRated " + _R + r"(?:/5)? on Google\b")),
    # home page: <strong>4.9</strong><span>average Google rating
    # hero facts (home, /managed-it-services): <dt>4.9</dt><dd><a ...>Average Google rating</a>
    ("<rating> [Aa]verage Google rating", "rating", re.compile(_R + _TAGS + r"[Aa]verage Google rating")),
    # about page: <dt>Google rating</dt><dd><a ...>4.9 out of 5</a>
    ("Google rating ... <rating> out of 5", "rating", re.compile(r"Google rating" + _TAGS + _R + r" out of 5")),
    # stat blocks: <span class="stat-number">4.9</span><div class="stat-label">Rated on<br>Google
    #              <div class="sb-num">4.9 &#9733;</div><div class="sb-label">Rated on Google
    ("<rating> [star] ... Rated on Google", "rating",
     re.compile(_R + r"(?:\s*(?:★|&#9733;|&starf;))?" + _TAGS + r"Rated on(?:\s|<br\s*/?>)+Google")),
    # review count, if a page ever shows it: "43 Google reviews"
    ("<count> Google reviews", "count",
     re.compile(r"(?<![\d.,])" + _C + r"(?:\s|&nbsp;|&#160;)+Google reviews\b")),
]

# Anything that LOOKS like our Google rating or count (checked against the PHRASES spans).
_RATING_RX = re.compile(r"(?<![\d.])([1-5]\.\d)(?![\d.%])")
_COUNT_RX = re.compile(r"(?i)(?<![\d.,])(\d{1,5})\+?(?:\s|&nbsp;|&#160;|<[^>]{0,120}>)*"
                       r"(?:(?:five|5)[- ]star(?:\s|&nbsp;)+)?(?:google(?:\s|&nbsp;)+)?reviews\b")
_GOOGLE_RX = re.compile(r"(?i)google")
_RATING_WORD_RX = re.compile(r"(?i)rated|rating|review|out of 5|/5\b|★|&#9733;|&starf;|\bstars?\b")
_SCRIPT_STYLE_RX = re.compile(r"(?is)<(script|style)\b([^>]*)>(.*?)</\1>")

SKIP_DIRS = {".git", ".github", ".claude", "node_modules", "__pycache__", "tests"}
SELF = os.path.basename(__file__)


_TAG_RX = re.compile(r"<[a-zA-Z][^>]*>")
_ATTR_RX = re.compile(r"""([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')""")
READABLE_ATTRS = {"content", "alt", "title", "aria-label", "placeholder", "value"}


def _blank(s):
    return re.sub(r"[^\n]", " ", s)


def _mask_code(text):
    """Blank out code (keeping offsets and line breaks) so it is never read as page copy: <script>/<style>
    bodies and every attribute value except human-readable ones (content, alt, title, aria-label...), so
    "font-size:2.2rem" or SVG path data can't look like a rating. JSON-LD stays visible: a rating there
    must follow the same rules."""
    def script(m):
        if "ld+json" in m.group(2).lower():
            return m.group(0)
        return m.group(0)[:m.start(3) - m.start(0)] + _blank(m.group(3)) + m.group(0)[m.end(3) - m.start(0):]

    def attr(m):
        if m.group(1).lower() in READABLE_ATTRS:
            return m.group(0)
        v = m.group(3)
        return m.group(1) + m.group(2) + v[0] + _blank(v[1:-1]) + v[-1]

    text = _SCRIPT_STYLE_RX.sub(script, text)
    return _TAG_RX.sub(lambda m: _ATTR_RX.sub(attr, m.group(0)), text)


def _files(root):
    """(relpath, kind) for every file a rating can appear in: served pages, llms.txt, generator code."""
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for fn in sorted(filenames):
            rel = os.path.relpath(os.path.join(dirpath, fn), root).replace("\\", "/")
            if fn.endswith(".html"):
                out.append((rel, "page"))
            elif rel == "llms.txt":
                out.append((rel, "page"))
            elif fn.endswith(".py") and fn != SELF:
                out.append((rel, "code"))
    return out


def _read(root, rel):
    with open(os.path.join(root, rel), encoding="utf-8", errors="replace", newline="") as f:
        return f.read()


def _value_ok(kind, value, d):
    return value == (fmt_rating(d["ratingValue"]) if kind == "rating" else str(d["reviewCount"]))


def problems(root=ROOT):
    """[(relpath, detail)] -- empty when every rating/count copy matches the data file."""
    try:
        d = load(root)
    except (OSError, ValueError) as e:
        return [(DATA_REL, f"missing or invalid: {e}")]
    found = []
    for rel, kind in _files(root):
        text = _read(root, rel)
        if kind == "code":
            for name, what, rx in PHRASES:
                for m in rx.finditer(text):
                    found.append((rel, f"hardcoded Google {what} in generator code: '{m.group(0)[:60]}' "
                                       f"(use google_reviews.{what}_text())"))
            continue
        masked = _mask_code(text) if rel.endswith(".html") else text
        spans = []
        for name, what, rx in PHRASES:
            for m in rx.finditer(masked):
                spans.append((m.start(), m.end()))
                if not _value_ok(what, m.group("v"), d):
                    want = fmt_rating(d["ratingValue"]) if what == "rating" else d["reviewCount"]
                    found.append((rel, f"shows Google {what} {m.group('v')} but {DATA_REL} says {want} "
                                       f"(run: python google_reviews.py stamp)"))

        def covered(a, b):
            return any(s <= a and b <= e for s, e in spans)

        if rel.startswith("blog/"):
            # Generated articles: their known phrasings are checked above, but the look-alike detector is
            # skipped so an article about someone else's ratings can never block the weekly blog job.
            continue
        for m in _RATING_RX.finditer(masked):
            if covered(m.start(1), m.end(1)):
                continue
            near = _near(masked, m.start(1), m.end(1))
            if _GOOGLE_RX.search(near) and _RATING_WORD_RX.search(near):
                found.append((rel, f"unrecognised Google rating phrasing near '{_snip(masked, m)}' "
                                   f"(use a phrasing from google_reviews.PHRASES so it stays in sync)"))
        for m in _COUNT_RX.finditer(masked):
            if 1990 <= int(m.group(1)) <= 2100 or covered(m.start(1), m.end(1)):
                continue
            if _GOOGLE_RX.search(_near(masked, m.start(1), m.end(0))):
                found.append((rel, f"unrecognised Google review-count phrasing near '{_snip(masked, m)}' "
                                   f"(use '<count> Google reviews' so it stays in sync)"))
    return found


def _near(text, a, b, n=40):
    """The visible words just around text[a:b]: tags stripped, n characters each side."""
    left = re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", text[max(0, a - 400):a]))[-n:]
    right = re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", text[b:b + 400]))[:n]
    return f"{left} {text[a:b]} {right}"


def _snip(text, m):
    s = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text[max(0, m.start() - 40):m.end() + 40]))
    return s.strip()[:90]


_META_RX = re.compile(r"(?i)<meta\b[^>]*>")
_LDJSON_RX = re.compile(r"(?is)<script\b[^>]*ld\+json[^>]*>.*?</script>")


def copies(root=ROOT):
    """[(relpath, line, 'rating'|'count', value, where, phrasing)] for every known phrasing in the pages;
    where = visible | meta | json-ld | llms.txt. This is the audit list (`python google_reviews.py list`)."""
    out = []
    for rel, kind in _files(root):
        if kind != "page":
            continue
        text = _read(root, rel)
        masked = _mask_code(text) if rel.endswith(".html") else text
        metas = [m.span() for m in _META_RX.finditer(text)]
        ldjson = [m.span() for m in _LDJSON_RX.finditer(text)]
        for name, what, rx in PHRASES:
            for m in rx.finditer(masked):
                at = m.start("v")
                where = ("llms.txt" if rel == "llms.txt" else
                         "meta" if any(a <= at < b for a, b in metas) else
                         "json-ld" if any(a <= at < b for a, b in ldjson) else "visible")
                out.append((rel, masked.count("\n", 0, at) + 1, what, m.group("v"), where, name))
    return sorted(out)


def occurrences(root=ROOT):
    """{'rating': n, 'count': n} -- how many known phrasings the pages contain."""
    n = {"rating": 0, "count": 0}
    for row in copies(root):
        n[row[2]] += 1
    return n


def stamp(root=ROOT):
    """Rewrite every known phrasing from the data file. Returns the list of files changed."""
    d = load(root)
    want = {"rating": fmt_rating(d["ratingValue"]), "count": str(d["reviewCount"])}
    changed = []
    for rel, kind in _files(root):
        if kind != "page":
            continue
        text = _read(root, rel)
        # Match on the masked text (same view as check(): never inside code), edit the real text by offset.
        masked = _mask_code(text) if rel.endswith(".html") else text
        edits = {}
        for _, what, rx in PHRASES:
            for m in rx.finditer(masked):
                if m.group("v") != want[what]:
                    edits[(m.start("v"), m.end("v"))] = want[what]
        new = text
        for (a, b), v in sorted(edits.items(), reverse=True):
            new = new[:a] + v + new[b:]
        if new != text:
            with open(os.path.join(root, rel), "w", encoding="utf-8", newline="") as f:
                f.write(new)
            changed.append(rel)
    return changed


# --------------------------------------------------------------------------- #
# Fetching Google's live numbers
# --------------------------------------------------------------------------- #
class SourceError(Exception):
    pass


def _get_json(req, what):
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "ignore")
        finally:
            e.close()
        try:
            body = json.loads(body).get("error", {}).get("message", body)
        except (ValueError, AttributeError):
            pass
        raise SourceError(f"{what}: HTTP {e.code}: {str(body)[:300]}")
    except (urllib.error.URLError, TimeoutError, ValueError) as e:
        raise SourceError(f"{what}: {e}")


def fetch_places(api_key, place_id):
    """Places API (New) Place Details -> (rating, count)."""
    url = "https://places.googleapis.com/v1/places/" + urllib.parse.quote(place_id, safe="")
    req = urllib.request.Request(url, headers={"X-Goog-Api-Key": api_key, "User-Agent": UA,
                                               "X-Goog-FieldMask": "rating,userRatingCount"})
    d = _get_json(req, "Places API (New)")
    return d.get("rating"), d.get("userRatingCount")


def fetch_gbp(env):
    """Business Profile API v4 reviews endpoint -> (rating, count)."""
    form = urllib.parse.urlencode({"client_id": env["GBP_CLIENT_ID"], "client_secret": env["GBP_CLIENT_SECRET"],
                                   "refresh_token": env["GBP_REFRESH_TOKEN"],
                                   "grant_type": "refresh_token"}).encode()
    tok = _get_json(urllib.request.Request("https://oauth2.googleapis.com/token", data=form,
                                           headers={"User-Agent": UA}), "Google OAuth").get("access_token")
    if not tok:
        raise SourceError("Google OAuth: no access token returned")
    url = (f"https://mybusiness.googleapis.com/v4/accounts/{env['GBP_ACCOUNT_ID']}"
           f"/locations/{env['GBP_LOCATION_ID']}/reviews?pageSize=1")
    d = _get_json(urllib.request.Request(url, headers={"Authorization": "Bearer " + tok, "User-Agent": UA}),
                  "Business Profile API")
    return d.get("averageRating"), d.get("totalReviewCount")


GBP_KEYS = ("GBP_CLIENT_ID", "GBP_CLIENT_SECRET", "GBP_REFRESH_TOKEN", "GBP_ACCOUNT_ID", "GBP_LOCATION_ID")


def fetch_live(data, env=None):
    """(source_name, rating, count) from the first configured source. Raises SourceError."""
    env = os.environ if env is None else env
    key = (env.get("GOOGLE_PLACES_API_KEY") or "").strip()
    if key:
        place_id = (env.get("GOOGLE_PLACE_ID") or "").strip() or data.get("placeId", "")
        if not place_id:
            raise SourceError("GOOGLE_PLACE_ID is not set and the data file has no placeId")
        rating, count = fetch_places(key, place_id)
        source = "Google Places API (New)"
    elif all((env.get(k) or "").strip() for k in GBP_KEYS):
        rating, count = fetch_gbp({k: env[k].strip() for k in GBP_KEYS})
        source = "Google Business Profile API"
    else:
        raise SourceError("not configured: set GOOGLE_PLACES_API_KEY (Places API), or the GBP_* credentials")
    if isinstance(count, str) and count.isdigit():
        count = int(count)
    try:
        rating = float(fmt_rating(rating))
    except (TypeError, ValueError):
        raise SourceError(f"{source}: no usable rating in the answer ({rating!r})")
    if not valid(rating, count):
        raise SourceError(f"{source}: implausible answer (rating {rating!r}, count {count!r})")
    return source, rating, count


def decide(cur_rating, cur_count, new_rating, new_count, accept_decrease=False):
    """'update' | 'same' | 'decrease' -- see the policy in the module docstring."""
    if new_count < cur_count and not accept_decrease:
        return "decrease"
    if new_count != cur_count or fmt_rating(new_rating) != fmt_rating(cur_rating):
        return "update"
    return "same"


def _today():
    return datetime.datetime.now(datetime.timezone.utc).date().isoformat()


def _gh_output(**kv):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            for k, v in kv.items():
                f.write(f"{k}={v}\n")


def describe(rating, count):
    return f"{fmt_rating(rating)} from {count} reviews"


def sync(root=ROOT, dry_run=False, accept_decrease=False, env=None):
    """Returns (exit_code, message, changed_files)."""
    data = load(root)
    cur = (data["ratingValue"], data["reviewCount"])
    try:
        source, rating, count = fetch_live(data, env)
    except SourceError as e:
        code = 2 if str(e).startswith("not configured") else 4
        return code, f"no update ({e}); the site keeps {describe(*cur)} from {DATA_REL}", []
    verdict = decide(cur[0], cur[1], rating, count, accept_decrease)
    now, was = describe(rating, count), describe(*cur)
    if verdict == "same":
        return 0, f"unchanged: Google shows {now} ({source})", []
    if verdict == "decrease":
        return 3, (f"Google now shows {now} but {DATA_REL} has {was}: reviews were removed. Nothing changed. "
                   f"If that is right, re-run with --accept-decrease (workflow input accept_decrease=true)."), []
    if dry_run:
        return 0, f"would update: {was} -> {now} ({source}) [dry run, nothing written]", []
    data.update({"ratingValue": rating, "reviewCount": count, "source": source, "updated": _today()})
    save(data, root)
    changed = [DATA_REL] + stamp(root)
    return 0, f"updated: {was} -> {now} ({source})", changed


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list", help="every copy of the rating/count on the site: file, line, value, where")
    sub.add_parser("check", help="report any copy that differs from the data file (exit 1)")
    sub.add_parser("stamp", help="rewrite every known phrasing from the data file")
    p_set = sub.add_parser("set", help="manual update of the data file, then stamp")
    p_set.add_argument("--rating", type=float, required=True)
    p_set.add_argument("--count", type=int, required=True)
    p_sync = sub.add_parser("sync", help="fetch Google's live numbers; update + stamp if they changed")
    p_sync.add_argument("--dry-run", action="store_true")
    p_sync.add_argument("--accept-decrease", action="store_true")
    a = ap.parse_args(argv)

    if a.cmd == "list":
        rows = copies()
        for rel, line, what, value, where, name in rows:
            print(f"{rel}:{line}\t{what} {value}\t{where}\t{name}")
        print(f"\n{len(rows)} copies in {len({r[0] for r in rows})} files; data file: "
              f"{describe(load()['ratingValue'], load()['reviewCount'])}.")
        return 0
    if a.cmd == "check":
        found = problems()
        for rel, detail in found:
            print(f"PROBLEM {rel}: {detail}")
        if found:
            print(f"\n{len(found)} problem(s). Fix with: python google_reviews.py stamp (or rephrase).")
            return 1
        d, n = load(), occurrences()
        print(f"OK: {n['rating']} rating and {n['count']} review-count copies match {DATA_REL} "
              f"({describe(d['ratingValue'], d['reviewCount'])}).")
        return 0
    if a.cmd == "stamp":
        changed = stamp()
        print(f"stamped {len(changed)} file(s)" + (": " + ", ".join(changed) if changed else " (already current)"))
        return 0
    if a.cmd == "set":
        rating = float(fmt_rating(a.rating))
        if not valid(rating, a.count):
            print("rating must be 1.0-5.0 and count >= 1")
            return 2
        d = load()
        d.update({"ratingValue": rating, "reviewCount": a.count, "source": "manual", "updated": _today()})
        save(d)
        changed = stamp()
        print(f"set {describe(rating, a.count)}; stamped {len(changed)} file(s)")
        return 0
    code, msg, changed = sync(dry_run=a.dry_run, accept_decrease=a.accept_decrease)
    print(msg)
    for rel in changed:
        print("  changed:", rel)
    d = load()
    _gh_output(changed="true" if changed else "false", summary=msg.replace("\n", " "),
               rating=fmt_rating(d["ratingValue"]), count=d["reviewCount"])
    return code


if __name__ == "__main__":
    sys.exit(main())
