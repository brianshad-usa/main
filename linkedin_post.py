"""
linkedin_post.py
----------------
Publishes a blog post to the Pro Link Systems company LinkedIn Page using the
LinkedIn Posts API (Community Management API).

Design goals:
  * NEVER break the blog pipeline. If anything goes wrong (missing secrets,
    expired token, LinkedIn outage), we log a clear warning and return None
    instead of raising. The blog post is already written + committed by then.
  * Refresh the access token on every run from a long-lived refresh token
    (refresh tokens last ~365 days), so a monthly cron keeps working for a
    year before you have to re-authorize.

Required environment variables (set as GitHub Actions secrets):
  LINKEDIN_CLIENT_ID        - from your LinkedIn developer app
  LINKEDIN_CLIENT_SECRET    - from your LinkedIn developer app
  LINKEDIN_ORG_ID           - numeric Company Page id, e.g. 12345678
  One of:
    LINKEDIN_REFRESH_TOKEN  - preferred; we exchange it for a fresh access token
    LINKEDIN_ACCESS_TOKEN   - fallback; used directly (expires in ~60 days)

Optional:
  LINKEDIN_API_VERSION      - LinkedIn-Version header, format YYYYMM
                              (defaults to 202506; bump if LinkedIn deprecates it)
"""

import os
import json
import urllib.parse
import urllib.request
import urllib.error

TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken"
POSTS_URL = "https://api.linkedin.com/rest/posts"
DEFAULT_API_VERSION = "202601"
MIN_API_VERSION = 202504  # older versions are sunset -> ignore stale overrides

# Characters the LinkedIn Posts API treats as reserved in the "commentary"
# (post text) field. They must be backslash-escaped to render literally.
# We deliberately leave '#' UNescaped so hashtags still work.
_RESERVED = set("\\<>~_*[]()|{}@")


def _log(msg):
    print(f"[linkedin] {msg}", flush=True)


def _api_version():
    """Return a supported LinkedIn-Version (YYYYMM). Ignores a stale
    LINKEDIN_API_VERSION override that's older than MIN_API_VERSION, so a
    forgotten secret pinned to a sunset version can't 426 the whole pipeline."""
    v = os.environ.get("LINKEDIN_API_VERSION", "").strip()
    if v[:6].isdigit() and int(v[:6]) >= MIN_API_VERSION:
        return v
    if v:
        _log(f"Ignoring stale LINKEDIN_API_VERSION '{v}'; using {DEFAULT_API_VERSION}.")
    return DEFAULT_API_VERSION


def _send(req, timeout, what):
    """urlopen that surfaces the response body in the error message. LinkedIn puts
    the real failure reason in the body, not the status line."""
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"{what} {e.code} {e.reason}: {body[:500]}") from None


def _escape_commentary(text):
    """Escape LinkedIn-reserved characters so prose renders literally.
    Hashtags ('#word') are preserved on purpose."""
    out = []
    for ch in text:
        if ch in _RESERVED:
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


def _http_post_form(url, fields):
    data = urllib.parse.urlencode(fields).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _refresh_access_token(client_id, client_secret, refresh_token):
    """Exchange a refresh token for a fresh 60-day access token.

    SECURITY: never log a token value, or the raw token response. This repo is
    public and GitHub masks only values stored as secrets, so anything else
    printed here (such as a rotated refresh token) is readable by anyone in the
    Actions log."""
    payload = _http_post_form(
        TOKEN_URL,
        {
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": client_id,
            "client_secret": client_secret,
        },
    )
    access = payload.get("access_token")
    if not access:
        # Key names only: the response may still carry token values.
        raise RuntimeError(
            "No access_token in refresh response "
            f"(keys: {', '.join(sorted(payload)) or 'none'})"
        )

    # LinkedIn may return a different refresh token string. Say so, but never
    # print it. The stored secret keeps working until it expires: LinkedIn
    # refresh tokens have a fixed lifetime from the original authorization, so
    # swapping in the new string would not extend it.
    new_refresh = payload.get("refresh_token")
    if new_refresh and new_refresh != refresh_token:
        _log(
            "NOTE: LinkedIn rotated the refresh token. The new value is NOT "
            "printed (this repo's Actions logs are public). The stored "
            "LINKEDIN_REFRESH_TOKEN still works until it expires; to replace "
            "it, re-authorize with linkedin_auth.py and update the secret."
        )

    rt_days = payload.get("refresh_token_expires_in")
    if rt_days:
        _log(f"Refresh token valid for ~{int(rt_days) // 86400} more days.")
    return access


def _resolve_access_token():
    """Get a usable access token: refresh-token flow preferred, else the
    stored access token as a fallback. Returns None if nothing is configured."""
    client_id = os.environ.get("LINKEDIN_CLIENT_ID", "").strip()
    client_secret = os.environ.get("LINKEDIN_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("LINKEDIN_REFRESH_TOKEN", "").strip()
    access_token = os.environ.get("LINKEDIN_ACCESS_TOKEN", "").strip()

    if client_id and client_secret and refresh_token:
        try:
            _log("Refreshing access token via refresh token...")
            return _refresh_access_token(client_id, client_secret, refresh_token)
        except Exception as e:
            _log(f"Refresh failed ({e}). Falling back to LINKEDIN_ACCESS_TOKEN if set.")

    if access_token:
        _log("Using stored LINKEDIN_ACCESS_TOKEN (expires ~60 days after issue).")
        return access_token

    return None


# ---------------------------------------------------------------------------
# Personal (member) reshare -- mirrors every successful company-page post onto
# Brian's personal LinkedIn profile as a RESHARE of the org post (shows up as
# "Brian shared this" pointing back at the company post).
#
# This is a SEPARATE OAuth scope from org posting: it needs w_member_social,
# and the token that publishes to the company page was minted for
# w_organization_social / r_organization_social -- so it almost certainly does
# NOT have w_member_social yet. Every function below degrades cleanly: if the
# scope or the member URN isn't available it logs a one-line "[skipped]" notice
# and returns None. It NEVER raises, so it can never fail an org post or a run.
# ---------------------------------------------------------------------------
USERINFO_URL = "https://api.linkedin.com/v2/userinfo"

# Cache the resolved member URN for the life of the process so we don't hit
# /v2/userinfo more than once per run.
_member_urn_cache = {"resolved": False, "value": None}


def _looks_like_scope_error(msg):
    """Heuristic: does this LinkedIn error body/text indicate the token is
    simply missing the w_member_social scope (vs. a real outage)?"""
    m = (msg or "").lower()
    return any(
        s in m for s in (
            "w_member_social",
            "not enough permissions",
            "insufficient permissions",
            "does not have permission",
            "access to the resource",
            "acl",
            "unpermitted",
            "scope",
        )
    )


def _resolve_member_urn(token):
    """Return Brian's personal member URN (urn:li:person:XXXX) or None.

    Order of preference:
      1. LINKEDIN_MEMBER_URN secret (a bare id or a full urn:li:person:... URN).
      2. Dynamic lookup via the OpenID /v2/userinfo endpoint (needs the
         openid+profile scopes on the token; returns 403 otherwise).
    Result is cached (including a None result) for the process lifetime.
    Never raises."""
    if _member_urn_cache["resolved"]:
        return _member_urn_cache["value"]

    urn = None
    configured = os.environ.get("LINKEDIN_MEMBER_URN", "").strip()
    if configured:
        urn = configured if configured.startswith("urn:") else f"urn:li:person:{configured}"
        _log(f"Using LINKEDIN_MEMBER_URN for personal reshare ({urn}).")
    else:
        try:
            req = urllib.request.Request(
                USERINFO_URL,
                method="GET",
                headers={"Authorization": f"Bearer {token}"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                info = json.loads(resp.read().decode("utf-8"))
            sub = (info or {}).get("sub")
            if sub:
                urn = f"urn:li:person:{sub}"
                _log(f"Resolved personal member URN via /v2/userinfo ({urn}).")
            else:
                _log("[skipped] member reshare (could not read member id from /v2/userinfo).")
        except urllib.error.HTTPError as e:
            body = ""
            try:
                body = e.read().decode("utf-8", "replace")
            except Exception:
                pass
            if e.code in (401, 403) or _looks_like_scope_error(body):
                _log(
                    "[skipped] member reshare (w_member_social/openid not granted): "
                    "/v2/userinfo returned "
                    f"{e.code}. Set LINKEDIN_MEMBER_URN or re-mint the token with "
                    "openid+profile+w_member_social."
                )
            else:
                _log(f"[skipped] member reshare (/v2/userinfo error {e.code}).")
        except Exception as e:
            _log(f"[skipped] member reshare (/v2/userinfo lookup failed: {e}).")

    _member_urn_cache["resolved"] = True
    _member_urn_cache["value"] = urn
    return urn


def _member_reshare(token, member_urn, org_post_urn, api_version):
    """POST a reshare of org_post_urn authored by member_urn. Returns the new
    member post URN. Raises on HTTP failure (caller wraps + swallows)."""
    body = {
        "author": member_urn,
        "commentary": "",
        "visibility": "PUBLIC",
        "distribution": {
            "feedDistribution": "MAIN_FEED",
            "targetEntities": [],
            "thirdPartyDistributionChannels": [],
        },
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": False,
        "reshareContext": {"parent": org_post_urn},
    }
    req = urllib.request.Request(
        POSTS_URL,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.headers.get("x-restli-id") or resp.headers.get("x-linkedin-id")


def maybe_member_reshare(token, org_post_urn, api_version):
    """Best-effort: reshare a just-published company-page post onto Brian's
    personal profile. NEVER raises. Returns the member post URN on success,
    or None if the member scope/URN isn't available or anything goes wrong.

    Degradation is deliberate and quiet: the company-page post has already
    landed by the time we get here, so a personal reshare that can't run is a
    logged '[skipped]' line, not a failure."""
    if not org_post_urn or not token:
        return None
    member_urn = _resolve_member_urn(token)
    if not member_urn:
        # _resolve_member_urn already logged the specific reason.
        return None
    try:
        mid = _member_reshare(token, member_urn, org_post_urn, api_version)
        _log(f"Reshared to personal profile ({member_urn}). Member post id: {mid}")
        return mid
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            pass
        if e.code in (401, 403) or _looks_like_scope_error(body):
            _log(
                "[skipped] member reshare (w_member_social not granted): reshare POST "
                f"returned {e.code}. Add the 'Share on LinkedIn' product to the app "
                "and re-mint the token with w_member_social."
            )
        else:
            _log(f"WARNING: personal reshare failed (org post unaffected). {e.code}: {body[:300]}")
        return None
    except Exception as e:
        _log(f"WARNING: personal reshare failed (org post unaffected). Reason: {e}")
        return None


def _build_post_body(org_urn, commentary, url, title, description):
    return {
        "author": org_urn,
        "commentary": commentary,
        "visibility": "PUBLIC",
        "distribution": {
            "feedDistribution": "MAIN_FEED",
            "targetEntities": [],
            "thirdPartyDistributionChannels": [],
        },
        "content": {
            "article": {
                "source": url,
                "title": title[:200],
                "description": (description or "")[:256],
            }
        },
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": False,
    }


def post_article(title, url, summary, caption):
    """Publish an article share to the company page. Returns the post URN on
    success. Raises on failure (caller decides how to handle)."""
    # Defaults to the Pro Link Systems Company Page id (3574099). Override with
    # the LINKEDIN_ORG_ID secret only if the page ever changes.
    org_id = os.environ.get("LINKEDIN_ORG_ID", "").strip() or "3574099"
    # Accept either a bare numeric id or a full URN.
    org_urn = org_id if org_id.startswith("urn:") else f"urn:li:organization:{org_id}"

    token = _resolve_access_token()
    if not token:
        raise RuntimeError(
            "No LinkedIn credentials found "
            "(need LINKEDIN_REFRESH_TOKEN or LINKEDIN_ACCESS_TOKEN)."
        )

    api_version = _api_version()

    commentary = _escape_commentary((caption or title).strip())[:2900]
    body = _build_post_body(org_urn, commentary, url, title, summary)

    req = urllib.request.Request(
        POSTS_URL,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            post_id = resp.headers.get("x-restli-id") or resp.headers.get("x-linkedin-id")
            _log(f"Published to LinkedIn. Post id: {post_id}")
            maybe_member_reshare(token, post_id, api_version)
            return post_id
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"LinkedIn API {e.code}: {detail}") from None


def maybe_post(title, url, summary, caption):
    """Safe wrapper for the blog pipeline. Never raises -- logs and returns
    None on any problem so the blog publish is never blocked."""
    has_creds = (
        os.environ.get("LINKEDIN_REFRESH_TOKEN", "").strip()
        or os.environ.get("LINKEDIN_ACCESS_TOKEN", "").strip()
    )
    if not has_creds:
        _log("Skipping LinkedIn post (no LINKEDIN_REFRESH_TOKEN/ACCESS_TOKEN configured).")
        return None
    try:
        return post_article(title, url, summary, caption)
    except Exception as e:
        _log(f"WARNING: LinkedIn post failed, blog publish unaffected. Reason: {e}")
        return None


# ---------------------------------------------------------------------------
# Image posts (used by the social syndication pipeline — social_publish.py)
# ---------------------------------------------------------------------------
IMAGES_URL = "https://api.linkedin.com/rest/images"


def _upload_image(token, org_urn, image_path, api_version):
    """Register + upload an image to LinkedIn; return its 'urn:li:image:...' id."""
    init_req = urllib.request.Request(
        IMAGES_URL + "?action=initializeUpload",
        data=json.dumps({"initializeUploadRequest": {"owner": org_urn}}).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    with urllib.request.urlopen(init_req, timeout=30) as resp:
        value = json.loads(resp.read().decode("utf-8"))["value"]
    upload_url = value["uploadUrl"]
    image_urn = value["image"]

    with open(image_path, "rb") as fh:
        img_bytes = fh.read()
    put_req = urllib.request.Request(
        upload_url, data=img_bytes, method="PUT",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "image/png"},
    )
    with urllib.request.urlopen(put_req, timeout=60) as resp:
        resp.read()
    return image_urn


def post_image(commentary, image_path, alt_text="Pro Link Systems"):
    """Publish an image post to the company page. Returns the post URN. Raises on failure."""
    org_id = os.environ.get("LINKEDIN_ORG_ID", "").strip() or "3574099"
    org_urn = org_id if org_id.startswith("urn:") else f"urn:li:organization:{org_id}"

    token = _resolve_access_token()
    if not token:
        raise RuntimeError("No LinkedIn credentials found.")

    api_version = _api_version()
    image_urn = _upload_image(token, org_urn, image_path, api_version)

    body = {
        "author": org_urn,
        "commentary": _escape_commentary((commentary or "").strip())[:2900],
        "visibility": "PUBLIC",
        "distribution": {
            "feedDistribution": "MAIN_FEED",
            "targetEntities": [],
            "thirdPartyDistributionChannels": [],
        },
        "content": {"media": {"id": image_urn, "altText": (alt_text or "")[:300]}},
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": False,
    }
    req = urllib.request.Request(
        POSTS_URL,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            post_id = resp.headers.get("x-restli-id") or resp.headers.get("x-linkedin-id")
            _log(f"Published image post to LinkedIn. Post id: {post_id}")
            maybe_member_reshare(token, post_id, api_version)
            return post_id
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"LinkedIn API {e.code}: {detail}") from None


def maybe_post_image(commentary, image_path, alt_text="Pro Link Systems"):
    """Safe wrapper for the social pipeline. Never raises; returns None on any problem."""
    has_creds = (
        os.environ.get("LINKEDIN_REFRESH_TOKEN", "").strip()
        or os.environ.get("LINKEDIN_ACCESS_TOKEN", "").strip()
    )
    if not has_creds:
        _log("Skipping LinkedIn image post (no LINKEDIN_REFRESH_TOKEN/ACCESS_TOKEN configured).")
        return None
    if not os.path.exists(image_path):
        _log(f"Skipping LinkedIn image post (image not found: {image_path}).")
        return None
    try:
        return post_image(commentary, image_path, alt_text)
    except Exception as e:
        _log(f"WARNING: LinkedIn image post failed. Reason: {e}")
        return None


# ---------------------------------------------------------------------------
# Video posts (used by the video syndication pipeline — video_publish.py)
# ---------------------------------------------------------------------------
VIDEOS_URL = "https://api.linkedin.com/rest/videos"


def _upload_video(token, org_urn, video_path, api_version):
    """Register + upload a video to LinkedIn; return its 'urn:li:video:...' id.
    Handles the multi-part uploadInstructions LinkedIn returns for larger files."""
    size = os.path.getsize(video_path)
    init_body = {
        "initializeUploadRequest": {
            "owner": org_urn,
            "fileSizeBytes": size,
            "uploadCaptions": False,
            "uploadThumbnail": False,
        }
    }
    init_req = urllib.request.Request(
        VIDEOS_URL + "?action=initializeUpload",
        data=json.dumps(init_body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    resp = _send(init_req, 60, "videos initializeUpload")
    value = json.loads(resp.read().decode("utf-8"))["value"]
    resp.close()
    video_urn = value["video"]
    instructions = value.get("uploadInstructions", [])
    upload_token = value.get("uploadToken", "")
    _log(f"video {video_urn}; {len(instructions)} upload part(s)")

    with open(video_path, "rb") as fh:
        data = fh.read()

    etags = []
    for idx, ins in enumerate(instructions):
        first, last = ins["firstByte"], ins["lastByte"]
        chunk = data[first:last + 1]
        put_req = urllib.request.Request(
            ins["uploadUrl"], data=chunk, method="PUT",
            headers={"Authorization": f"Bearer {token}",
                     "Content-Type": "application/octet-stream"},
        )
        resp = _send(put_req, 600, f"videos upload part {idx}")
        etag = resp.headers.get("ETag") or resp.headers.get("etag")
        resp.read()
        resp.close()
        if not etag:
            raise RuntimeError(f"videos upload part {idx}: no ETag in response headers")
        etags.append(etag)

    fin_body = {
        "finalizeUploadRequest": {
            "video": video_urn,
            "uploadToken": upload_token,
            "uploadedPartIds": etags,
        }
    }
    fin_req = urllib.request.Request(
        VIDEOS_URL + "?action=finalizeUpload",
        data=json.dumps(fin_body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    resp = _send(fin_req, 60, "videos finalizeUpload")
    resp.read()
    resp.close()
    return video_urn


def post_video(commentary, video_path, title="Pro Link Systems"):
    """Publish a native video post to the company page. Returns the post URN. Raises on failure."""
    org_id = os.environ.get("LINKEDIN_ORG_ID", "").strip() or "3574099"
    org_urn = org_id if org_id.startswith("urn:") else f"urn:li:organization:{org_id}"

    token = _resolve_access_token()
    if not token:
        raise RuntimeError("No LinkedIn credentials found.")

    api_version = _api_version()
    video_urn = _upload_video(token, org_urn, video_path, api_version)

    body = {
        "author": org_urn,
        "commentary": _escape_commentary((commentary or "").strip())[:2900],
        "visibility": "PUBLIC",
        "distribution": {
            "feedDistribution": "MAIN_FEED",
            "targetEntities": [],
            "thirdPartyDistributionChannels": [],
        },
        "content": {"media": {"id": video_urn, "title": (title or "Pro Link Systems")[:400]}},
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": False,
    }
    req = urllib.request.Request(
        POSTS_URL,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": api_version,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            post_id = resp.headers.get("x-restli-id") or resp.headers.get("x-linkedin-id")
            _log(f"Published video post to LinkedIn. Post id: {post_id}")
            maybe_member_reshare(token, post_id, api_version)
            return post_id
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        raise RuntimeError(f"LinkedIn API {e.code}: {detail}") from None


def maybe_post_video(commentary, video_path, title="Pro Link Systems"):
    """Safe wrapper for the video pipeline. Never raises; returns None on any problem."""
    has_creds = (
        os.environ.get("LINKEDIN_REFRESH_TOKEN", "").strip()
        or os.environ.get("LINKEDIN_ACCESS_TOKEN", "").strip()
    )
    if not has_creds:
        _log("Skipping LinkedIn video post (no LINKEDIN_REFRESH_TOKEN/ACCESS_TOKEN configured).")
        return None
    if not os.path.exists(video_path):
        _log(f"Skipping LinkedIn video post (video not found: {video_path}).")
        return None
    try:
        return post_video(commentary, video_path, title)
    except Exception as e:
        _log(f"WARNING: LinkedIn video post failed. Reason: {e}")
        return None

# ---------------------------------------------------------------------------
# Comments -- used for the "link in the first comment" pattern
# ---------------------------------------------------------------------------
def post_comment(post_urn, text):
    """Comment on a post as the company page. Returns the comment URN. Raises.

    Note: unlike the Posts API "commentary" field, socialActions message text is
    NOT escaped for reserved characters -- backslashes would render literally,
    so the text goes through verbatim."""
    org_id = os.environ.get("LINKEDIN_ORG_ID", "").strip() or "3574099"
    org_urn = org_id if org_id.startswith("urn:") else f"urn:li:organization:{org_id}"

    token = _resolve_access_token()
    if not token:
        raise RuntimeError("No LinkedIn credentials found.")

    body = {"actor": org_urn, "object": post_urn, "message": {"text": (text or "").strip()}}
    url = f"https://api.linkedin.com/rest/socialActions/{urllib.parse.quote(post_urn, safe='')}/comments"
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "LinkedIn-Version": _api_version(),
        },
    )
    resp = _send(req, 60, "socialActions comment")
    payload = resp.read().decode("utf-8", "replace")
    resp.close()
    comment_urn = None
    try:
        comment_urn = (json.loads(payload) or {}).get("$URN") or (json.loads(payload) or {}).get("id")
    except Exception:
        pass
    _log(f"Posted first comment on {post_urn} ({comment_urn or 'no urn returned'})")
    return comment_urn or True


def maybe_comment(post_urn, text):
    """Safe wrapper. Never raises; returns None on any problem. The post it
    comments on has already published by this point, so a failure here is a
    paste-it-by-hand nuisance, not a publish failure."""
    if not post_urn or not (text or "").strip():
        return None
    has_creds = (
        os.environ.get("LINKEDIN_REFRESH_TOKEN", "").strip()
        or os.environ.get("LINKEDIN_ACCESS_TOKEN", "").strip()
    )
    if not has_creds:
        _log("Skipping LinkedIn comment (no credentials configured).")
        return None
    try:
        return post_comment(post_urn, text)
    except Exception as e:
        _log(f"WARNING: LinkedIn comment failed. Reason: {e}")
        return None


if __name__ == "__main__":
    # Manual smoke test:
    #   python linkedin_post.py "Test Title" "https://prolinksystems.com/blog/x.html" "Summary" "Caption #ManagedIT"
    import sys

    args = sys.argv[1:]
    if len(args) < 3:
        print("usage: python linkedin_post.py TITLE URL SUMMARY [CAPTION]")
        sys.exit(1)
    t, u, s = args[0], args[1], args[2]
    c = args[3] if len(args) > 3 else None
    result = maybe_post(t, u, s, c)
    print("Result:", result)
