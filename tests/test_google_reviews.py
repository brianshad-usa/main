"""Unit tests for google_reviews.py (stdlib only).

Run from the repo root:  python -B -m unittest discover -s tests -p "test_*.py"
"""
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import google_reviews as g  # noqa: E402

PAGE = """<!DOCTYPE html><html><head>
<meta name="description" content="Managed IT for Encino. Flat-rate. Rated 4.9/5 on Google.">
<meta property="og:description" content="In-house help desk. Rated 4.9/5 on Google.">
<script type="application/ld+json">{"@type": "LocalBusiness", "name": "Pro Link Systems"}</script>
<script>var tracker = "Google rating 3.7 out of 5 in a script is code, not copy";</script>
<style>.pl-review p { line-height: 1.7; }</style>
</head><body>
<dl class="pl-hero2-facts"><div><dt>4.9</dt><dd><a href="https://share.google/x" target="_blank" rel="noopener">Average Google rating</a></dd></div></dl>
<p class="pl-persp-rating"><strong>4.9</strong><span>average Google rating &middot; <a href="https://share.google/x">Read all reviews</a></span></p>
<dl><dt>Google rating</dt><dd><a href="https://maps.app.goo.gl/x" target="_blank" rel="noopener">4.9 out of 5</a></dd></dl>
<div class="stat-item"><span class="stat-number">4.9</span><div class="stat-label">Rated on<br>Google</div></div>
<div class="sb-stat"><div class="sb-num">4.9 ★</div><div class="sb-label">Rated on Google</div></div>
<div style="font-size:2.2rem;font-weight:800;color:var(--navy);line-height:1;">4.9</div>
<div style="font-size:.8rem;color:var(--text-muted);margin-top:6px;">Rated on Google</div>
<div class="trust"><svg viewBox="0 0 24 24"><path d="M12 2l3.09 6.26"/></svg> Rated 4.9 on Google </div>
<p>Read our 43 Google reviews.</p>
<p>Founded in 1999. Microsoft Secure Score rose 4.2 points.</p>
</body></html>
"""
GEN = 'GOOGLE_RATING = rating_text()\nMETA = f"Flat-rate. Rated {GOOGLE_RATING}/5 on Google."\n'


class Repo:
    """A throwaway repo with the data file, one page, llms.txt and a generator."""

    def __init__(self, rating=4.9, count=43, page=PAGE, gen=GEN):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        os.makedirs(os.path.join(self.root, "data"))
        g.save({"ratingValue": rating, "reviewCount": count, "placeId": "PLACE", "source": "test",
                "updated": "2026-01-01"}, self.root)
        self.write("index.html", page)
        self.write("llms.txt", "Pro Link Systems. Rated 4.9 on Google.\n")
        self.write("gen_pages.py", gen)

    def write(self, rel, text):
        with open(os.path.join(self.root, rel), "w", encoding="utf-8", newline="") as f:
            f.write(text)

    def read(self, rel):
        with open(os.path.join(self.root, rel), encoding="utf-8", newline="") as f:
            return f.read()

    def close(self):
        self.tmp.cleanup()


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake_urlopen(answers):
    """answers: {url_prefix: dict} -> urlopen replacement that records requests."""
    calls = []

    def urlopen(req, timeout=None):
        url = req.full_url if hasattr(req, "full_url") else req
        calls.append(req)
        for prefix, body in answers.items():
            if url.startswith(prefix):
                return FakeResponse(json.dumps(body).encode())
        raise AssertionError("unexpected URL " + url)
    return urlopen, calls


class PhrasesAndCheck(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()

    def tearDown(self):
        self.repo.close()

    def test_current_site_passes_and_counts_every_copy(self):
        self.assertEqual(g.problems(self.repo.root), [])
        n = g.occurrences(self.repo.root)
        self.assertEqual(n, {"rating": 10, "count": 1})  # 9 in index.html + 1 in llms.txt; 1 count

    def test_copies_is_the_audit_list(self):
        rows = g.copies(self.repo.root)
        self.assertEqual(len(rows), 11)
        self.assertIn(("index.html", 2, "rating", "4.9", "meta", "Rated <rating>[/5] on Google"), rows)
        self.assertIn(("index.html", 13, "rating", "4.9", "visible", "<rating> [star] ... Rated on Google"), rows)
        self.assertIn(("index.html", 16, "count", "43", "visible", "<count> Google reviews"), rows)
        self.assertIn(("llms.txt", 1, "rating", "4.9", "llms.txt", "Rated <rating>[/5] on Google"), rows)
        self.repo.write("x.html", '<script type="application/ld+json">{"description": "Rated 4.9 on Google"}</script>')
        self.assertIn(("x.html", 1, "rating", "4.9", "json-ld", "Rated <rating>[/5] on Google"), g.copies(self.repo.root))

    def test_stamp_rewrites_only_the_numbers(self):
        g.save(dict(g.load(self.repo.root), ratingValue=4.8, reviewCount=44), self.repo.root)
        self.assertEqual(len(g.problems(self.repo.root)), 11)  # every copy now differs
        changed = g.stamp(self.repo.root)
        self.assertEqual(sorted(changed), ["index.html", "llms.txt"])
        self.assertEqual(g.problems(self.repo.root), [])
        html = self.repo.read("index.html")
        self.assertEqual(html.count("4.8"), 9)
        self.assertNotIn("4.9", html)
        self.assertIn("Read our 44 Google reviews.", html)
        self.assertIn("3.7 out of 5 in a script", html)            # code untouched
        self.assertIn("Microsoft Secure Score rose 4.2 points", html)
        self.assertEqual(html.replace("4.8", "4.9").replace("44 Google", "43 Google"), PAGE)
        self.assertEqual(self.repo.read("llms.txt"), "Pro Link Systems. Rated 4.8 on Google.\n")

    def test_stamp_is_idempotent_and_keeps_crlf(self):
        self.repo.write("index.html", PAGE.replace("\n", "\r\n"))
        self.assertEqual(g.stamp(self.repo.root), [])
        g.save(dict(g.load(self.repo.root), ratingValue=5.0), self.repo.root)
        g.stamp(self.repo.root)
        html = self.repo.read("index.html")
        self.assertIn("Rated 5.0/5 on Google.", html)
        self.assertEqual(html.count("\r\n"), PAGE.count("\n"))

    def test_unknown_phrasing_is_reported_not_edited(self):
        self.repo.write("about.html", "<p>Clients give us 4.9 stars on Google.</p><p>Over 43 reviews on Google</p>")
        found = g.problems(self.repo.root)
        self.assertEqual(len(found), 2)
        self.assertTrue(all(rel == "about.html" for rel, _ in found))
        self.assertIn("unrecognised Google rating phrasing", found[0][1] + found[1][1])
        self.assertIn("unrecognised Google review-count phrasing", found[0][1] + found[1][1])
        g.stamp(self.repo.root)
        self.assertIn("4.9 stars on Google", self.repo.read("about.html"))

    def test_hardcoded_generator_literal_is_reported(self):
        self.repo.write("gen_pages.py", 'META = "Flat-rate. Rated 4.9/5 on Google."\n')
        found = g.problems(self.repo.root)
        self.assertEqual(len(found), 1)
        self.assertIn("hardcoded Google rating in generator code", found[0][1])

    def test_json_ld_is_checked_like_copy(self):
        # (aggregateRating itself is banned by site_guard check 20; this proves JSON-LD is not masked)
        self.repo.write("x.html", '<script type="application/ld+json">{"description": "Rated 4.7 on Google"}</script>')
        found = g.problems(self.repo.root)
        self.assertEqual([rel for rel, _ in found], ["x.html"])
        self.assertIn("shows Google rating 4.7", found[0][1])
        g.stamp(self.repo.root)
        self.assertIn("Rated 4.9 on Google", self.repo.read("x.html"))

    def test_missing_or_invalid_data_file(self):
        g.save({"ratingValue": 7, "reviewCount": 43}, self.repo.root)
        self.assertIn("missing or invalid", g.problems(self.repo.root)[0][1])
        os.remove(g.data_path(self.repo.root))
        self.assertIn("missing or invalid", g.problems(self.repo.root)[0][1])

    def test_rating_and_count_text_for_generators(self):
        self.assertEqual(g.rating_text(self.repo.root), "4.9")
        self.assertEqual(g.count_text(self.repo.root), "43")


class Policy(unittest.TestCase):
    def test_decide(self):
        self.assertEqual(g.decide(4.9, 43, 4.9, 44), "update")
        self.assertEqual(g.decide(4.9, 43, 4.8, 44), "update")
        self.assertEqual(g.decide(4.9, 43, 4.9, 43), "same")
        self.assertEqual(g.decide(4.9, 43, 4.9000001, 43), "same")
        self.assertEqual(g.decide(4.9, 43, 4.8, 43), "update")
        self.assertEqual(g.decide(4.9, 43, 4.9, 42), "decrease")
        self.assertEqual(g.decide(4.9, 43, 4.9, 42, accept_decrease=True), "update")


PLACES = "https://places.googleapis.com/v1/places/"
TOKEN = "https://oauth2.googleapis.com/token"
GBP = "https://mybusiness.googleapis.com/v4/accounts/"
GBP_ENV = {"GBP_CLIENT_ID": "id", "GBP_CLIENT_SECRET": "s", "GBP_REFRESH_TOKEN": "r",
           "GBP_ACCOUNT_ID": "1", "GBP_LOCATION_ID": "2"}


class Sources(unittest.TestCase):
    def test_places_api_new(self):
        urlopen, calls = fake_urlopen({PLACES: {"rating": 4.9, "userRatingCount": 44}})
        with mock.patch.object(g.urllib.request, "urlopen", urlopen):
            src, rating, count = g.fetch_live({"placeId": "PLACE"}, {"GOOGLE_PLACES_API_KEY": "k"})
        self.assertEqual((src, rating, count), ("Google Places API (New)", 4.9, 44))
        req = calls[0]
        self.assertEqual(req.full_url, PLACES + "PLACE")
        self.assertEqual(req.get_header("X-goog-fieldmask"), "rating,userRatingCount")
        self.assertEqual(req.get_header("X-goog-api-key"), "k")

    def test_place_id_env_overrides_data_file(self):
        urlopen, calls = fake_urlopen({PLACES: {"rating": 4.9, "userRatingCount": 44}})
        with mock.patch.object(g.urllib.request, "urlopen", urlopen):
            g.fetch_live({"placeId": "PLACE"}, {"GOOGLE_PLACES_API_KEY": "k", "GOOGLE_PLACE_ID": "OTHER"})
        self.assertEqual(calls[0].full_url, PLACES + "OTHER")

    def test_business_profile_fallback(self):
        urlopen, calls = fake_urlopen({TOKEN: {"access_token": "t"},
                                       GBP: {"averageRating": 4.900000095367432, "totalReviewCount": 43}})
        with mock.patch.object(g.urllib.request, "urlopen", urlopen):
            src, rating, count = g.fetch_live({}, GBP_ENV)
        self.assertEqual((src, rating, count), ("Google Business Profile API", 4.9, 43))
        self.assertEqual(calls[1].full_url, GBP + "1/locations/2/reviews?pageSize=1")
        self.assertEqual(calls[1].get_header("Authorization"), "Bearer t")

    def test_not_configured(self):
        with self.assertRaisesRegex(g.SourceError, "^not configured"):
            g.fetch_live({}, {"GBP_CLIENT_ID": "id"})

    def test_implausible_answers_are_rejected(self):
        for body in ({"rating": 4.9}, {"rating": 0, "userRatingCount": 44}, {"userRatingCount": 44},
                     {"rating": 4.9, "userRatingCount": 0}):
            urlopen, _ = fake_urlopen({PLACES: body})
            with mock.patch.object(g.urllib.request, "urlopen", urlopen), self.assertRaises(g.SourceError):
                g.fetch_live({"placeId": "P"}, {"GOOGLE_PLACES_API_KEY": "k"})

    def test_http_error_becomes_source_error(self):
        import urllib.error

        def urlopen(req, timeout=None):
            raise urllib.error.HTTPError(req.full_url, 403, "Forbidden", {},
                                         io.BytesIO(b'{"error": {"message": "API key not valid."}}'))
        with mock.patch.object(g.urllib.request, "urlopen", urlopen):
            with self.assertRaisesRegex(g.SourceError, "HTTP 403: API key not valid"):
                g.fetch_live({"placeId": "P"}, {"GOOGLE_PLACES_API_KEY": "k"})


class Sync(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()
        self.env = {"GOOGLE_PLACES_API_KEY": "k"}

    def tearDown(self):
        self.repo.close()

    def run_sync(self, body, **kw):
        urlopen, _ = fake_urlopen({PLACES: body})
        with mock.patch.object(g.urllib.request, "urlopen", urlopen):
            return g.sync(self.repo.root, env=self.env, **kw)

    def test_new_review_updates_data_and_pages(self):
        code, msg, changed = self.run_sync({"rating": 4.8, "userRatingCount": 44})
        self.assertEqual(code, 0)
        self.assertIn("4.9 from 43 reviews -> 4.8 from 44 reviews", msg)
        self.assertEqual(changed, ["data/google-reviews.json", "index.html", "llms.txt"])
        d = g.load(self.repo.root)
        self.assertEqual((d["ratingValue"], d["reviewCount"], d["source"]), (4.8, 44, "Google Places API (New)"))
        self.assertEqual(d["placeId"], "PLACE")
        self.assertEqual(g.problems(self.repo.root), [])

    def test_unchanged(self):
        before = self.repo.read("index.html")
        code, msg, changed = self.run_sync({"rating": 4.9, "userRatingCount": 43})
        self.assertEqual((code, changed), (0, []))
        self.assertIn("unchanged", msg)
        self.assertEqual(self.repo.read("index.html"), before)

    def test_dry_run_writes_nothing(self):
        before = (self.repo.read("index.html"), self.repo.read("data/google-reviews.json"))
        code, msg, changed = self.run_sync({"rating": 4.9, "userRatingCount": 50}, dry_run=True)
        self.assertEqual((code, changed), (0, []))
        self.assertIn("would update", msg)
        self.assertEqual((self.repo.read("index.html"), self.repo.read("data/google-reviews.json")), before)

    def test_decrease_needs_a_person(self):
        code, msg, changed = self.run_sync({"rating": 4.9, "userRatingCount": 41})
        self.assertEqual((code, changed), (3, []))
        self.assertIn("reviews were removed", msg)
        code, msg, changed = self.run_sync({"rating": 4.9, "userRatingCount": 41}, accept_decrease=True)
        self.assertEqual(code, 0)
        self.assertEqual(g.load(self.repo.root)["reviewCount"], 41)

    def test_source_failure_keeps_the_data_file(self):
        before = self.repo.read("data/google-reviews.json")
        code, msg, changed = self.run_sync({"error": "nope"})
        self.assertEqual((code, changed), (4, []))
        self.assertIn("the site keeps 4.9 from 43 reviews", msg)
        self.assertEqual(self.repo.read("data/google-reviews.json"), before)

    def test_not_configured_exit_code(self):
        self.env = {}
        code, msg, changed = g.sync(self.repo.root, env=self.env)
        self.assertEqual((code, changed), (2, []))


if __name__ == "__main__":
    unittest.main()
