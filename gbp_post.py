"""
gbp_post.py
-----------
Publishes a "What's New" update to the Pro Link Systems Google Business Profile
using the Google My Business API v4.

Design goals (same as linkedin_post.py):
  * NEVER break the generation pipeline. If anything goes wrong the caller
    gets None back, not an exception.
  * Refresh the short-lived Google access token on every run from the
    long-lived refresh token (Google refresh tokens don't expire unless
    the user revokes them or the app is idle for 6 months).

Required GitHub secrets:
  GBP_CLIENT_ID      - OAuth 2.0 "Desktop app" client ID from Google Cloud
  GBP_CLIENT_SECRET  - matching client secret
  GBP_REFRESH_TOKEN  - obtained once via gbp_auth.py
  GBP_ACCOUNT_ID     - numeric Google Business Profile account id (see GBP_SETUP.md)
  GBP_LOCATION_ID    - numeric location id (see GBP_SETUP.md)

Optional:
  GBP_ACCESS_TOKEN   - fallback if refresh fails (short-lived, ~1 hour)
"""

import datetime
import os
import json
import urllib.parse
import urllib.request
import urllib.error

GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GBP_API_BASE     = "https://mybusiness.googleapis.com/v4"

# Google's v4 CallToAction.ActionType values (developers.google.com/my-business/reference/rest/v4/
# accounts.locations.localPosts). "BOOK_APPOINTMENT" is not one of them: the daily social job's GBP post was
# rejected with 400 INVALID_ARGUMENT whenever the writer chose it (10/26, 11/02, 11/07, 11/08, 11/11 and
# 12/04 never reached the profile), so it is sent as Google's "BOOK".
VALID_CTA_TYPES = {
    "BOOK", "CALL", "LEARN_MORE",
    "ORDER", "SHOP", "SIGN_UP",
}
CTA_ALIASES = {"BOOK_APPOINTMENT": "BOOK"}


def normalize_cta_type(cta_type, cta_url=None):
    """Map a requested button type onto one Google accepts. An unknown type with a link falls back to
    LEARN_MORE, so the post keeps its button instead of being rejected or losing the link."""
    t = str(cta_type or "").strip().upper()
    t = CTA_ALIASES.get(t, t)
    if t not in VALID_CTA_TYPES and cta_url:
        if t:
            _log(f"Button type {cta_type!r} is not one Google accepts; using LEARN_MORE.")
        t = "LEARN_MORE"
    return t


# Pace (2026-12-31): two posts a week on the profile, as a 60-day experiment to 2027-02-28. Every automatic job that
# posts here (the daily social job, the article job) asks may_post_now() first, so they share the two. The other
# channels keep their own schedules.
POSTS_PER_WEEK = 2
DAYS_APART = 3
PACIFIC = datetime.timezone(datetime.timedelta(hours=-8))   # standard time; an hour off in summer doesn't matter here

# The tag on our own links in posts: it shows visits from profile posts in the site statistics.
LINK_TAG = [("utm_source", "google"), ("utm_medium", "organic"), ("utm_campaign", "gbp_post")]


def may_post_now(posts=None, now=None):
    """(True, "") when this week (Monday to Sunday, Pacific) has room for another post and the last one is at least
    DAYS_APART days old, else (False, reason). Reads the live profile; raises when that can't be read."""
    today = (now or datetime.datetime.now(datetime.timezone.utc)).astimezone(PACIFIC).date()
    days = []
    for p in list_posts() if posts is None else posts:
        t = datetime.datetime.strptime(p["createTime"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=datetime.timezone.utc)
        days.append(t.astimezone(PACIFIC).date())
    if days and (today - max(days)).days < DAYS_APART:
        return False, f"the last post is from {max(days)}; posts are at least {DAYS_APART} days apart"
    monday = today - datetime.timedelta(days=today.weekday())
    week = sum(1 for d in days if d >= monday)
    if week >= POSTS_PER_WEEK:
        return False, f"this week already has {week} posts; the limit is {POSTS_PER_WEEK}"
    return True, ""


def tagged(url):
    """One of our own links with LINK_TAG added; any other link, or one that already carries a tag, as it is."""
    p = urllib.parse.urlsplit(url or "")
    if p.hostname not in ("prolinksystems.com", "www.prolinksystems.com") or "utm_" in p.query:
        return url
    query = urllib.parse.parse_qsl(p.query, keep_blank_values=True) + LINK_TAG
    return urllib.parse.urlunsplit(p._replace(query=urllib.parse.urlencode(query)))


def _log(msg):
    print(f"[gbp] {msg}", flush=True)


def _refresh_access_token(client_id, client_secret, refresh_token):
    data = urllib.parse.urlencode({
        "grant_type":    "refresh_token",
        "refresh_token": refresh_token,
        "client_id":     client_id,
        "client_secret": client_secret,
    }).encode("utf-8")
    req = urllib.request.Request(
        GOOGLE_TOKEN_URL, data=data, method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    access = payload.get("access_token")
    if not access:
        # Key names only: never echo a token response into the public CI log.
        raise RuntimeError(
            "No access_token in Google response "
            f"(keys: {', '.join(sorted(payload)) or 'none'})"
        )
    return access


def _resolve_access_token():
    client_id     = os.environ.get("GBP_CLIENT_ID",     "").strip()
    client_secret = os.environ.get("GBP_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("GBP_REFRESH_TOKEN", "").strip()
    access_token  = os.environ.get("GBP_ACCESS_TOKEN",  "").strip()

    if client_id and client_secret and refresh_token:
        try:
            _log("Refreshing Google access token...")
            return _refresh_access_token(client_id, client_secret, refresh_token)
        except Exception as e:
            _log(f"Refresh failed ({e}). Trying GBP_ACCESS_TOKEN fallback.")

    if access_token:
        _log("Using GBP_ACCESS_TOKEN directly (short-lived).")
        return access_token

    raise RuntimeError(
        "No GBP credentials configured. "
        "Set GBP_CLIENT_ID, GBP_CLIENT_SECRET, GBP_REFRESH_TOKEN."
    )


def post_update(summary, cta_type="LEARN_MORE", cta_url=None, image_url=None):
    """
    Publish a STANDARD (What's New) post to the GBP location.
    Returns the post resource name on success. Raises on failure.

    summary   : post text, max 1500 chars (we trim automatically)
    cta_type  : one of BOOK, CALL, LEARN_MORE, ORDER, SHOP, SIGN_UP
                (BOOK_APPOINTMENT is accepted and sent as BOOK; see normalize_cta_type)
    cta_url   : required when cta_type is not CALL
    image_url : optional PUBLIC url of a photo to attach to the post
    """
    account_id  = os.environ.get("GBP_ACCOUNT_ID",  "").strip()
    location_id = os.environ.get("GBP_LOCATION_ID", "").strip()
    if not account_id or not location_id:
        raise RuntimeError(
            "GBP_ACCOUNT_ID and GBP_LOCATION_ID must be set as GitHub secrets."
        )

    token = _resolve_access_token()
    cta_type = normalize_cta_type(cta_type, cta_url)

    body = {
        "summary":      summary[:1500],
        "topicType":    "STANDARD",
        "languageCode": "en-US",
    }
    if cta_type in VALID_CTA_TYPES and (cta_url or cta_type == "CALL"):
        body["callToAction"] = {"actionType": cta_type}
        # CALL dials the profile's phone number; Google rejects a url on it
        # (400 call_to_action.url "URL is not needed for CALL actions" -- the
        # daily social job's GBP post failed that way 11/21, 11/22 and 11/25).
        if cta_url and cta_type != "CALL":
            body["callToAction"]["url"] = tagged(cta_url)

    if image_url:
        body["media"] = [{"mediaFormat": "PHOTO", "sourceUrl": image_url}]

    endpoint = (
        f"{GBP_API_BASE}/accounts/{account_id}"
        f"/locations/{location_id}/localPosts"
    )
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type":  "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            result    = json.loads(resp.read().decode("utf-8"))
            post_name = result.get("name", "unknown")
            _log(f"Published GBP post: {post_name}")
            return post_name
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"GBP API {e.code}: {detail}") from None


def list_posts(max_pages=50):
    """
    Read-only: every local post on the location, as dicts
    {"name", "createTime", "cta_url"}. Used by gbp_backfill.py to check what is
    ALREADY live before posting, so a lost ledger can never cause re-posts
    (2026-10-15..11-15 it did: ~140 duplicates). Raises RuntimeError on any API
    failure -- callers must then refuse to post rather than post blind.
    """
    account_id  = os.environ.get("GBP_ACCOUNT_ID",  "").strip()
    location_id = os.environ.get("GBP_LOCATION_ID", "").strip()
    if not account_id or not location_id:
        raise RuntimeError("GBP_ACCOUNT_ID and GBP_LOCATION_ID must be set.")
    token = _resolve_access_token()
    posts, page = [], ""
    for _ in range(max_pages):
        endpoint = (
            f"{GBP_API_BASE}/accounts/{account_id}"
            f"/locations/{location_id}/localPosts?pageSize=100"
        )
        if page:
            endpoint += "&pageToken=" + urllib.parse.quote(page)
        req = urllib.request.Request(endpoint, headers={"Authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")
            raise RuntimeError(f"GBP list API {e.code}: {detail[:300]}") from None
        for p in data.get("localPosts", []):
            posts.append({
                "name":       p.get("name", ""),
                "createTime": p.get("createTime", ""),
                "cta_url":    (p.get("callToAction") or {}).get("url", "") or "",
            })
        page = data.get("nextPageToken", "")
        if not page:
            return posts
    raise RuntimeError(f"GBP list API: more than {max_pages} pages; refusing to guess.")


def maybe_post(summary, cta_type="LEARN_MORE", cta_url=None, image_url=None):
    """
    Safe wrapper for the automation pipeline. Never raises.
    Returns the post name on success or None on any failure.
    """
    if not os.environ.get("GBP_REFRESH_TOKEN", "").strip():
        if not os.environ.get("GBP_ACCESS_TOKEN", "").strip():
            _log("Skipping GBP post (no GBP_REFRESH_TOKEN/ACCESS_TOKEN configured).")
            return None
    try:
        return post_update(summary, cta_type, cta_url, image_url)
    except Exception as e:
        _log(f"WARNING: GBP post failed, pipeline unaffected. Reason: {e}")
        return None


def preflight():
    """
    Read-only readiness check -- verifies the GBP channel WILL work without
    creating a live post. Safe to run anytime (no writes to the profile).

    It resolves the access token, then does a GET on the location's localPosts
    collection. That single call exercises every failure mode that would
    otherwise only surface on the first real post:

      * 200  -> token valid, project allowlisted, account/location correct.
               Posting is ready.
      * 401  -> refresh token revoked/expired, or client id/secret mismatch
               (a refresh token only works with the SAME OAuth client that
               minted it -- see GBP_SETUP.md, war-room token reuse).
      * 403  -> the Google Cloud project is NOT allowlisted for the Business
               Profile / My Business API (quota == 0). Submit the access
               request form; approval is manual and can take days-weeks.
      * 404  -> GBP_ACCOUNT_ID / GBP_LOCATION_ID wrong (run gbp_discover.py).

    Returns True only when the collection is reachable (HTTP 200). Never raises.
    """
    if not (os.environ.get("GBP_REFRESH_TOKEN", "").strip()
            or os.environ.get("GBP_ACCESS_TOKEN", "").strip()):
        _log("[check] not configured: no GBP_REFRESH_TOKEN / GBP_ACCESS_TOKEN.")
        return False

    account_id  = os.environ.get("GBP_ACCOUNT_ID",  "").strip()
    location_id = os.environ.get("GBP_LOCATION_ID", "").strip()
    if not account_id or not location_id:
        _log("[check] not configured: set GBP_ACCOUNT_ID and GBP_LOCATION_ID "
             "(run gbp_discover.py to find them).")
        return False

    try:
        token = _resolve_access_token()
    except Exception as e:
        _log(f"[check] FAIL: could not get an access token. Reason: {e}")
        return False

    endpoint = (
        f"{GBP_API_BASE}/accounts/{account_id}"
        f"/locations/{location_id}/localPosts?pageSize=1"
    )
    req = urllib.request.Request(
        endpoint, headers={"Authorization": f"Bearer {token}"}
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            resp.read()
            _log(f"[check] OK: token valid, project allowlisted, "
                 f"accounts/{account_id}/locations/{location_id} reachable. "
                 f"GBP posting is ready.")
            return True
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        hint = {
            401: "refresh token revoked/expired, or client id/secret does not "
                 "match the OAuth client that minted the refresh token.",
            403: "Cloud project NOT allowlisted for the Business Profile API "
                 "(quota 0). Submit the access request form -- manual approval.",
            404: "GBP_ACCOUNT_ID / GBP_LOCATION_ID wrong -- run gbp_discover.py.",
        }.get(e.code, "see the response detail below.")
        _log(f"[check] FAIL: GBP API {e.code}: {hint}")
        _log(f"[check] response: {detail[:500]}")
        return False
    except Exception as e:
        _log(f"[check] FAIL: {e}")
        return False


if __name__ == "__main__":
    # Readiness check (NO live post -- read-only GET):
    #   python gbp_post.py --check
    # Manual smoke test (creates a REAL live post):
    #   python gbp_post.py "Test post text" LEARN_MORE https://prolinksystems.com
    import sys
    args = sys.argv[1:]
    if args and args[0] in ("--check", "-c", "check"):
        sys.exit(0 if preflight() else 1)
    if len(args) < 1:
        print("usage: python gbp_post.py --check   (verify readiness, no post)")
        print("       python gbp_post.py SUMMARY [CTA_TYPE] [CTA_URL]  (live post)")
        sys.exit(1)
    summary  = args[0]
    cta_type = args[1] if len(args) > 1 else "LEARN_MORE"
    cta_url  = args[2] if len(args) > 2 else None
    result   = maybe_post(summary, cta_type, cta_url)
    print("Result:", result)
