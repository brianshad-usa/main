"""Unit tests for the pace of the Google Business Profile posts (stdlib only, no network).

Run from the repo root:  python -B -m unittest discover -s tests -p "test_*.py"
"""
import collections
import contextlib
import datetime as dt
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import gbp_backfill  # noqa: E402
import gbp_post  # noqa: E402
import social_publish  # noqa: E402

UTC = dt.timezone.utc


def at(text):
    return dt.datetime.fromisoformat(text).replace(tzinfo=UTC)


def posts(*times):
    return [{"name": t, "createTime": t + ":27.398956590Z", "cta_url": ""} for t in times]


class Pace(unittest.TestCase):
    def ask(self, now, *times):
        return gbp_post.may_post_now(posts(*times), at(now))

    def test_empty_profile(self):
        self.assertEqual(self.ask("2027-01-04T17:00:00"), (True, ""))

    def test_three_days_apart(self):
        monday = "2027-01-04T21:00"
        self.assertFalse(self.ask("2027-01-05T21:00:00", monday)[0])
        self.assertFalse(self.ask("2027-01-06T21:00:00", monday)[0])
        self.assertTrue(self.ask("2027-01-07T17:00:00", monday)[0])

    def test_two_a_week(self):
        ok, why = self.ask("2027-01-10T21:00:00", "2027-01-04T21:00", "2027-01-07T21:00")
        self.assertFalse(ok)
        self.assertIn("already has 2", why)
        self.assertTrue(self.ask("2027-01-11T17:00:00", "2027-01-04T21:00", "2027-01-07T21:00")[0])

    def test_days_are_pacific(self):
        # 07:59 UTC on Tuesday is still Monday evening in Los Angeles, so Thursday is the third day after it.
        self.assertFalse(self.ask("2027-01-07T07:59:00", "2027-01-05T07:59")[0])      # Wednesday evening
        self.assertTrue(self.ask("2027-01-07T08:01:00", "2027-01-05T07:59")[0])       # Thursday, one minute old
        # Sunday 23:30 Pacific belongs to the old week.
        self.assertFalse(self.ask("2027-01-11T07:30:00", "2027-01-04T21:00", "2027-01-07T21:00")[0])

    def test_unreadable_profile_raises(self):
        with mock.patch.object(gbp_post, "list_posts", side_effect=RuntimeError("GBP list API 500")):
            with self.assertRaises(RuntimeError):
                gbp_post.may_post_now()

    def test_sixty_days_with_both_jobs(self):
        """Both jobs run every day, often hours late, and an article appears once a week: never more than two a week."""
        start, runs, live = at("2026-12-31T15:00:00"), [], []
        for i in range(60):
            day = start + dt.timedelta(days=i)
            runs.append(day + dt.timedelta(hours=2 + (i * 5) % 14))       # the social job, up to 15 hours after 15:00
            if i % 7 == 5:
                runs.append(day + dt.timedelta(hours=(i * 7) % 10))       # the article job on a day with a new article
        for now in sorted(runs):
            if gbp_post.may_post_now(live, now)[0]:
                live.append({"createTime": now.strftime("%Y-%m-%dT%H:%M:%S.000000000Z")})
        days = [at(p["createTime"][:19]).astimezone(gbp_post.PACIFIC).date() for p in live]
        self.assertTrue(all((b - a).days >= 3 for a, b in zip(days, days[1:])))
        weeks = collections.Counter(d - dt.timedelta(days=d.weekday()) for d in days)
        self.assertLessEqual(max(weeks.values()), 2)
        self.assertGreaterEqual(len(live), 16)                           # 60 days are eight and a half weeks


class Links(unittest.TestCase):
    def test_own_links_get_the_tag(self):
        self.assertEqual(gbp_post.tagged("https://prolinksystems.com/contact"),
                         "https://prolinksystems.com/contact?utm_source=google&utm_medium=organic&utm_campaign=gbp_post")
        self.assertEqual(gbp_post.tagged("https://prolinksystems.com/a?x=1#top"),
                         "https://prolinksystems.com/a?x=1&utm_source=google&utm_medium=organic&utm_campaign=gbp_post#top")

    def test_other_links_stay(self):
        for url in ("https://example.com/", "https://prolinksystems.com/?utm_source=x", "", None):
            self.assertEqual(gbp_post.tagged(url), url)

    def test_the_post_carries_the_tagged_link(self):
        sent = {}

        class Answer(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False

        def fake(req, timeout=0):
            sent.update(json.loads(req.data))
            return Answer(b'{"name": "x"}')
        with mock.patch.dict(os.environ, {"GBP_ACCOUNT_ID": "1", "GBP_LOCATION_ID": "2"}), \
                mock.patch.object(gbp_post, "_resolve_access_token", return_value="t"), \
                mock.patch.object(gbp_post.urllib.request, "urlopen", fake), contextlib.redirect_stdout(io.StringIO()):
            gbp_post.post_update("text", "LEARN_MORE", "https://prolinksystems.com/cloud-services")
        self.assertIn("utm_campaign=gbp_post", sent["callToAction"]["url"])

    def test_the_duplicate_check_ignores_the_tag(self):
        url = "https://prolinksystems.com/blog/2026-12-22-t21-x"
        self.assertEqual(gbp_backfill._norm(gbp_post.tagged(url)), gbp_backfill._norm(url))


class SocialJob(unittest.TestCase):
    """The daily social job: LinkedIn, Instagram and Facebook go out every day, whatever the profile does."""

    def run_job(self, room):
        env = {k: "x" for k in ("LINKEDIN_ACCESS_TOKEN", "GBP_REFRESH_TOKEN", "GBP_ACCOUNT_ID", "GBP_LOCATION_ID", "IG_USER_ID",
                                "IG_ACCESS_TOKEN", "FB_PAGE_ID", "FB_PAGE_ACCESS_TOKEN")}
        out, code, calls = io.StringIO(), 0, []
        with tempfile.TemporaryDirectory() as d:
            manifest = os.path.join(d, "pending.json")
            with open(manifest, "w", encoding="utf-8") as f:
                json.dump({"post": "p", "image_file": "a.png", "cta_url": "https://prolinksystems.com/", "cta_type": "LEARN_MORE"}, f)

            def did(name):
                return lambda *a, **k: calls.append(name) or name
            with mock.patch.dict(os.environ, env), mock.patch.object(social_publish, "MANIFEST", manifest), \
                    mock.patch.object(social_publish, "_url_live", return_value=True), \
                    mock.patch.object(social_publish.linkedin_post, "maybe_post_image", did("LinkedIn")), \
                    mock.patch.object(social_publish.instagram_post, "maybe_post", did("Instagram")), \
                    mock.patch.object(social_publish.facebook_post, "maybe_post", did("Facebook")), \
                    mock.patch.object(gbp_post, "maybe_post", did("GBP")), \
                    mock.patch.object(gbp_post, "may_post_now", room), contextlib.redirect_stdout(out):
                try:
                    social_publish.main()
                except SystemExit as e:
                    code = e.code
        return calls, code, out.getvalue()

    def test_a_day_with_room(self):
        calls, code, out = self.run_job(lambda: (True, ""))
        self.assertEqual((calls, code), (["LinkedIn", "GBP", "Instagram", "Facebook"], 0))
        self.assertIn("[posted]  GBP", out)

    def test_a_day_without_a_profile_post_is_no_failure(self):
        calls, code, out = self.run_job(lambda: (False, "this week already has 2 posts"))
        self.assertEqual((calls, code), (["LinkedIn", "Instagram", "Facebook"], 0))
        self.assertIn("[not today] GBP (this week already has 2 posts)", out)

    def test_an_unreadable_profile_is_a_failure_and_the_others_still_go_out(self):
        def broken():
            raise RuntimeError("GBP list API 401")
        calls, code, out = self.run_job(broken)
        self.assertEqual((calls, code), (["LinkedIn", "Instagram", "Facebook"], 1))
        self.assertIn("[FAILED]  GBP", out)


class ArticleJob(unittest.TestCase):
    def run_job(self, room):
        sent, out = [], io.StringIO()
        with tempfile.TemporaryDirectory() as d, \
                mock.patch.object(gbp_backfill, "LOG_PATH", os.path.join(d, "log.json")), \
                mock.patch.object(gbp_backfill, "blog_urls_from_sitemap", return_value=["https://prolinksystems.com/blog/a", "https://prolinksystems.com/blog/b"]), \
                mock.patch.object(gbp_backfill, "check_post_image", return_value=None), \
                mock.patch.object(gbp_post, "list_posts", return_value=[]), \
                mock.patch.object(gbp_post, "may_post_now", room), \
                mock.patch.object(gbp_post, "post_update", lambda *a, **k: sent.append(k["cta_url"]) or "name"), \
                contextlib.redirect_stdout(out):
            code = gbp_backfill.run()
        return sent, code, out.getvalue()

    def test_one_article_per_run(self):
        self.assertEqual(self.run_job(lambda: (True, ""))[:2], (["https://prolinksystems.com/blog/a"], 0))

    def test_none_when_the_week_is_full(self):
        sent, code, out = self.run_job(lambda: (False, "this week already has 2 posts"))
        self.assertEqual((sent, code), ([], 0))
        self.assertIn("Not today", out)


if __name__ == "__main__":
    unittest.main()
