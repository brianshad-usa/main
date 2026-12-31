"""
Offline regression test: no OAuth token or client secret may reach stdout/stderr.

Background: linkedin_post.py used to print the refresh token LinkedIn returns on
a token refresh. GitHub masks only values stored as secrets and this repo's
Actions logs are public, so no token may ever be printed. These tests push fake
credentials through the token-refresh and publish paths with the network
stubbed out, capture everything printed, and fail if any fake value shows up.

Run from the repo root (no network, no real secrets needed):
    python -m unittest discover -s tests -p "test_*.py" -v
"""

import ast
import contextlib
import io
import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import gbp_post              # noqa: E402
import ig_refresh_and_store  # noqa: E402
import linkedin_post         # noqa: E402
import youtube_post          # noqa: E402

# Obviously fake values, kept short so site_guard's secret scan never flags them.
FAKE = {
    "client_id": "fake-cid-0001",
    "client_secret": "fake-csecret-0002",
    "old_refresh": "fake-old-refresh-0003",
    "new_refresh": "fake-new-refresh-0004",
    "access": "fake-access-0005",
    "stored_access": "fake-stored-access-0006",
    "id_token": "fake-id-token-0007",
}

# A token-endpoint reply with no access_token but with token-bearing fields: the
# shape the old "dump the whole response" error paths would have printed.
NO_ACCESS_REPLY = {"refresh_token": FAKE["new_refresh"], "id_token": FAKE["id_token"]}


class _Resp(io.BytesIO):
    """Stand-in for a urllib response: context manager, .read(), .headers, .status."""

    def __init__(self, payload=None, headers=None):
        super().__init__(json.dumps(payload or {}).encode("utf-8"))
        self.headers = headers or {}
        self.status = 200


def _captured(fn, *args):
    """Run fn and return (result, exception, everything printed to stdout + stderr)."""
    out = io.StringIO()
    result = exc = None
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        try:
            result = fn(*args)
        except Exception as e:  # noqa: BLE001 -- inspected by the caller
            exc = e
    return result, exc, out.getvalue()


def _linkedin_urlopen(token_reply):
    """Fake urllib.request.urlopen for the whole LinkedIn publish path."""
    def fake(req, timeout=None):
        url = getattr(req, "full_url", req)
        if url == linkedin_post.TOKEN_URL:
            return _Resp(token_reply)
        if url == linkedin_post.USERINFO_URL:
            return _Resp({"sub": "fake-sub-0008"})
        return _Resp({}, headers={"x-restli-id": "urn:li:share:9"})
    return fake


class NoTokenInOutput(unittest.TestCase):
    def setUp(self):
        linkedin_post._member_urn_cache.update(resolved=False, value=None)

    def assertNoSecrets(self, *texts):
        blob = "\n".join(str(t) for t in texts if t is not None)
        for name, value in FAKE.items():
            self.assertNotIn(value, blob, f"fake {name} leaked into the output")

    def _linkedin_env(self, **extra):
        env = {
            "LINKEDIN_CLIENT_ID": FAKE["client_id"],
            "LINKEDIN_CLIENT_SECRET": FAKE["client_secret"],
            "LINKEDIN_REFRESH_TOKEN": FAKE["old_refresh"],
            "LINKEDIN_ACCESS_TOKEN": "",
            "LINKEDIN_MEMBER_URN": "",
            "LINKEDIN_API_VERSION": "",
        }
        env.update(extra)
        return mock.patch.dict(os.environ, env)

    def test_linkedin_publish_never_prints_a_rotated_refresh_token(self):
        # The exact 2026-11 leak: LinkedIn returns a refresh token that differs
        # from the LINKEDIN_REFRESH_TOKEN secret, during a real publish call.
        reply = {
            "access_token": FAKE["access"],
            "expires_in": 5184000,
            "refresh_token": FAKE["new_refresh"],
            "refresh_token_expires_in": 200 * 86400,
        }
        with self._linkedin_env(), \
                mock.patch("urllib.request.urlopen", _linkedin_urlopen(reply)):
            post_id, exc, out = _captured(
                linkedin_post.maybe_post, "Title", "https://example.com/x", "Summary", "Caption")
        self.assertIsNone(exc)
        self.assertEqual(post_id, "urn:li:share:9")
        self.assertIn("rotated the refresh token", out)   # Brian still gets the notice
        self.assertNoSecrets(out)

    def test_linkedin_error_reply_is_not_echoed(self):
        with self._linkedin_env(LINKEDIN_ACCESS_TOKEN=FAKE["stored_access"]), \
                mock.patch("urllib.request.urlopen", _linkedin_urlopen(NO_ACCESS_REPLY)):
            token, exc, out = _captured(linkedin_post._resolve_access_token)
        self.assertIsNone(exc)
        self.assertEqual(token, FAKE["stored_access"])   # falls back, still silent
        self.assertIn("No access_token in refresh response", out)
        self.assertNoSecrets(out)

    def test_other_refresh_paths_do_not_echo_token_replies(self):
        env = {
            "GBP_CLIENT_ID": FAKE["client_id"],
            "GBP_CLIENT_SECRET": FAKE["client_secret"],
            "GBP_REFRESH_TOKEN": FAKE["old_refresh"],
            "GBP_ACCESS_TOKEN": "",
            "YT_CLIENT_ID": FAKE["client_id"],
            "YT_CLIENT_SECRET": FAKE["client_secret"],
            "YT_REFRESH_TOKEN": FAKE["old_refresh"],
            "YT_ACCESS_TOKEN": "",
            "IG_ACCESS_TOKEN": FAKE["old_refresh"],
            "IG_APP_ID": FAKE["client_id"],
            "IG_APP_SECRET": FAKE["client_secret"],
        }
        with mock.patch.dict(os.environ, env), \
                mock.patch("urllib.request.urlopen", lambda req, timeout=None: _Resp(NO_ACCESS_REPLY)):
            for fn in (gbp_post._resolve_access_token,
                       youtube_post._resolve_access_token,
                       ig_refresh_and_store._refresh_facebook_token):
                with self.subTest(fn=f"{fn.__module__}.{fn.__name__}"):
                    _, exc, out = _captured(fn)
                    self.assertNoSecrets(out, exc)

    def test_instagram_refresh_cli_refuses_to_print_inside_actions(self):
        # The .invalid host also guarantees no network call even without the guard.
        env = dict(os.environ, GITHUB_ACTIONS="true", IG_ACCESS_TOKEN=FAKE["old_refresh"],
                   IG_GRAPH_BASE="https://graph.instagram.invalid/v21.0")
        proc = subprocess.run(
            [sys.executable, str(ROOT / "instagram_post.py"), "--refresh"],
            env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("Refusing to print a token", proc.stdout)
        self.assertNoSecrets(proc.stdout, proc.stderr)


# --- Static guard: no script hands a token-named variable to a log call ------
LOG_CALLS = {"print", "_log", "_fail", "log", "note", "warn"}
TOKEN_NAME = re.compile(
    r"(?i)(token|refresh|secret|passw(or)?d|api_?key|(^|_)pat|(^|_)access)$")
# Interactive one-time helpers: they run on Brian's machine and print tokens by design.
LOCAL_ONLY = {"linkedin_auth.py", "gbp_auth.py", "youtube_auth.py", "instagram_auth.py"}
# A page generator written for Python 3.12+. The jobs run 3.11, so they can't run it, and 3.11 can't read it here.
NEWER_PYTHON = {"build_industries_1.py"}


def _is_main_guard(node):
    return (isinstance(node, ast.If) and isinstance(node.test, ast.Compare)
            and isinstance(node.test.left, ast.Name) and node.test.left.id == "__name__")


class NoTokenVariableIsLogged(unittest.TestCase):
    def test_scripts_never_log_token_named_variables(self):
        hits = []
        for path in sorted(ROOT.glob("*.py")):
            if path.name in LOCAL_ONLY:
                continue
            # utf-8-sig: some scripts (generate_blog.py) start with a byte-order mark.
            try:
                tree = ast.parse(path.read_text(encoding="utf-8-sig"), filename=path.name)
            except SyntaxError:
                self.assertIn(path.name, NEWER_PYTHON, f"{path.name} can't be read, so it can't be checked")
                continue
            # Skip `if __name__ == "__main__":` blocks: local CLI use only.
            body = [n for n in tree.body if not _is_main_guard(n)]
            for node in (sub for top in body for sub in ast.walk(top)):
                if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                        and node.func.id in LOG_CALLS):
                    continue
                for arg in list(node.args) + [kw.value for kw in node.keywords]:
                    for sub in ast.walk(arg):
                        name = (sub.id if isinstance(sub, ast.Name)
                                else sub.attr if isinstance(sub, ast.Attribute) else None)
                        if name and TOKEN_NAME.search(name):
                            hits.append(f"{path.name}:{node.lineno} logs '{name}'")
        self.assertEqual(hits, [], "token-like values passed to a log call:\n" + "\n".join(hits))


if __name__ == "__main__":
    unittest.main()
