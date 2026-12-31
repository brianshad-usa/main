"""
editorial_engine.py
-------------------
Topic intelligence for the social pipeline: selects WHAT to publish next.

Replaces the fixed 8-theme day-of-year rotation with ranked selection from
social_backlog.json (374 qualified ideas), moderated by the published ledger:

  * composite score       - weighted editorial scoring from the backlog
  * recency decay         - an idea published in the last 26 weeks is blocked;
                            its theme is dampened for 3 cycles, its format for 2
  * seasonal windows      - seasonal ideas surge inside their months and are
                            excluded outside them
  * timeliness mix        - keeps a deliberate balance of evergreen / timely
                            instead of letting one fashionable subject (esp. AI)
                            consume the calendar
  * anti-repetition       - hard block on same idea, same theme twice running,
                            or a third AI post inside any rolling five beyond
                            the AI share below (AI-threat topics are capped by
                            the threat-topic spread instead)
  * AI share (owner,      - AI is a steady part of the mix: whenever neither of the
    2026-12-10)             last two posts was an AI-work post (ai_opportunity or
                            ai_governance), today's post is one. These posts close
                            with an invitation to talk through the AI work the reader
                            is exploring (content_studio.AI_INVITATIONS).
  * solutions (owner,     - one post in every four features a solution Pro Link Systems
    2026-12-10)             deploys (cloud desktops, Proofpoint, Datto, Cisco Duo, Cisco
                            Umbrella, SentinelOne, SOC monitoring), rotating through them,
                            and closes with an invitation to talk with our team.
  * assessments (owner,   - one post in every six (about once a week) markets one of our own
    2026-12-10)             security assessments, alternating the Microsoft 365 and Google
                            Workspace Security Assessments, and points to its page.

The ledger (editorial/ledger.json) is append-only and committed by the
workflow, so selection state survives between CI runs the same way
used_topics.json does for the blog bot.

Deterministic given (backlog, ledger, date) - no randomness, so a re-run of a
failed workflow picks the same topic instead of silently switching subjects.

Usage:
    python editorial_engine.py            # print today's selection (no writes)
    python editorial_engine.py --explain  # show the full ranked shortlist
"""

import os
import json
import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
BACKLOG_PATH = os.path.join(HERE, "social_backlog.json")
LEDGER_PATH = os.path.join(HERE, "editorial", "ledger.json")

# AI-adjacent themes share a fatigue pool so "balance the mix" has teeth.
# AI-work themes are the ones a reader could act on with us (putting AI to work, governing it); they carry the
# AI consultation invitation. AI threats (deepfakes, AI phishing) count toward the AI cap but not the AI share.
AI_WORK_THEMES = {"ai_opportunity", "ai_governance"}
AI_THEMES = AI_WORK_THEMES | {"ai_threats"}
# Owner, 2026-12-10: "ensure a portion of AI discussion" - at least one AI-work post in every AI_EVERY posts
# (3 = about one in three, two or three a week at the daily cadence). Change this one number to change the share.
AI_EVERY = 3

# Owner, 2026-12-10: "also be sure to include solutions such as cloud desktops, Proofpoint, Datto, Cisco Duo,
# Cisco Umbrella, SentinelOne, SOC". Solution posts (theme "solutions"; each idea names its "solution") run on a
# fixed rhythm: one post in every SOLUTIONS_EVERY, never in between. When an AI post and a solution post fall due on
# the same day the AI post goes first and the solution post follows the next day. A solution is not featured
# again until SOLUTION_ROTATION other solutions have had a turn.
SOLUTION_THEME = "solutions"
SOLUTIONS_EVERY = 4
SOLUTION_ROTATION = 3

# Owner, 2026-12-10: "rotate posts about our own M365 and Google Workspace assessments and push through some
# marketing about the benefits of using these assessments". Assessment posts (theme "assessments"; each idea names
# its "assessment": "m365" or "google_workspace") run on their own rhythm: one post in every ASSESSMENTS_EVERY
# (6 = about once a week at the daily cadence), alternating between the two. A due AI post or solution post goes
# first; the assessment post follows on the next free day.
ASSESSMENT_THEME = "assessments"
ASSESSMENTS_EVERY = 6

# Threat/dread themes share a soft fatigue pool so the calendar spreads across
# service areas (continuity, productivity, cloud, strategy, ...) instead of being
# wall-to-wall security scares. Tone is separately handled by the content
# register in social_variety; this just balances the TOPIC mix.
THREAT_THEMES = {"ai_threats", "ransomware", "soc_detection", "third_party_risk",
                 "human_risk", "network_edge"}
THREAT_WINDOW = 4
THREAT_SOFT_PENALTY = 1.0   # per threat-themed post in the recent window

# How many recent posts to consider for theme/format fatigue.
FATIGUE_WINDOW = 5
IDEA_COOLDOWN_DAYS = 182          # same idea: hard block ~26 weeks
THEME_REPEAT_PENALTY = 2.5        # last post's theme
THEME_RECENT_PENALTY = 1.2        # theme appeared in the fatigue window
FORMAT_RECENT_PENALTY = 0.8       # format appeared in the last 2 posts
SEASONAL_BOOST = 1.5
TIMELY_SHARE_TARGET = 0.4         # aim: ~40% timely, 60% evergreen


def _load(path, default):
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return default


def load_backlog():
    return _load(BACKLOG_PATH, {"ideas": [], "scoring": {"weights": {}}})


def load_ledger():
    return _load(LEDGER_PATH, {"posts": []})


def save_ledger(ledger):
    os.makedirs(os.path.dirname(LEDGER_PATH), exist_ok=True)
    with open(LEDGER_PATH, "w", encoding="utf-8") as f:
        json.dump(ledger, f, indent=2, ensure_ascii=False)
        f.write("\n")


def composite(idea, weights):
    s = idea.get("s", {})
    total, wsum = 0.0, 0.0
    for k, w in weights.items():
        total += w * float(s.get(k, 5))
        wsum += w
    return round(total / wsum, 3) if wsum else 0.0


def record_publication(idea, excellence=None, channels=None, today=None, variety=None):
    """Append a published (or generated-for-publish) item to the ledger.

    variety (optional): the visual-style/format directive from social_variety,
    persisted so the next run can avoid repeating the same look per channel.
    """
    ledger = load_ledger()
    entry = {
        "date": (today or datetime.date.today()).isoformat(),
        "idea_id": idea["id"],
        "theme": idea["theme"],
        "format": idea["format"],
        "title": idea["title"],
        "excellence": excellence,
        "channels": channels or [],
    }
    if variety:
        entry["variety"] = variety
    ledger["posts"].append(entry)
    save_ledger(ledger)


def ai_post_due(posts):
    """True when none of the last AI_EVERY - 1 posts was an AI-work post, so today's post must be one."""
    window = posts[-(AI_EVERY - 1):] if AI_EVERY > 1 else []
    return len(window) == AI_EVERY - 1 and not any(p.get("theme") in AI_WORK_THEMES for p in window)


def solution_post_due(posts):
    """True when none of the last SOLUTIONS_EVERY - 1 posts was a solution post (an AI post that is due goes first)."""
    window = posts[-(SOLUTIONS_EVERY - 1):] if SOLUTIONS_EVERY > 1 else []
    return (len(window) == SOLUTIONS_EVERY - 1 and not any(p.get("theme") == SOLUTION_THEME for p in window)
            and not ai_post_due(posts))


def assessment_post_due(posts):
    """True when none of the last ASSESSMENTS_EVERY - 1 posts was an assessment post and no AI or solution post is due
    today (those go first; the assessment post follows on the next free day)."""
    window = posts[-(ASSESSMENTS_EVERY - 1):] if ASSESSMENTS_EVERY > 1 else []
    return (len(window) == ASSESSMENTS_EVERY - 1 and not any(p.get("theme") == ASSESSMENT_THEME for p in window)
            and not ai_post_due(posts) and not solution_post_due(posts))


def select(today=None, explain=False):
    """Rank the backlog against the ledger; return (idea, shortlist)."""
    today = today or datetime.date.today()
    backlog = load_backlog()
    weights = backlog.get("scoring", {}).get("weights", {})
    ledger = load_ledger()
    posts = ledger.get("posts", [])
    recent = posts[-FATIGUE_WINDOW:]
    recent_themes = [p["theme"] for p in recent]
    recent_formats = [p["format"] for p in recent[-2:]]
    last_theme = recent_themes[-1] if recent_themes else None
    recent_ai = sum(1 for t in recent_themes if t in AI_THEMES)
    ai_due = ai_post_due(posts)
    solution_due = solution_post_due(posts)
    by_id = {i["id"]: i for i in backlog.get("ideas", [])}
    recent_solutions = [by_id.get(p.get("idea_id"), {}).get("solution")
                        for p in posts if p.get("theme") == SOLUTION_THEME][-SOLUTION_ROTATION:]
    assessment_due = assessment_post_due(posts)
    last_assessment = next((by_id.get(p.get("idea_id"), {}).get("assessment")
                            for p in reversed(posts) if p.get("theme") == ASSESSMENT_THEME), None)
    threat_recent = sum(1 for t in recent_themes[-THREAT_WINDOW:] if t in THREAT_THEMES)
    timely_recent = sum(1 for p in recent if p.get("timeliness") == "timely")

    published_dates = {}
    for p in posts:
        published_dates[p["idea_id"]] = p["date"]

    shortlist = []
    for idea in backlog.get("ideas", []):
        why = []

        # Hard blocks -----------------------------------------------------
        last = published_dates.get(idea["id"])
        if last:
            age = (today - datetime.date.fromisoformat(last)).days
            if age < IDEA_COOLDOWN_DAYS:
                continue
        months = idea.get("seasonal_months")
        if months and today.month not in months:
            continue
        if idea["theme"] == last_theme and last_theme is not None:
            continue  # never the same theme twice running
        if idea["theme"] in AI_WORK_THEMES and recent_ai >= 2 and not ai_due:
            continue  # beyond the AI share, a third AI post in five would let AI eat the calendar. AI-threat topics
            #           (deepfakes, AI phishing) are not capped here: they compete as security topics, spread by
            #           the threat-topic penalty, so the AI share does not crowd them out.
        if idea["theme"] == SOLUTION_THEME and not solution_due:
            continue  # solution posts keep their own rhythm (SOLUTIONS_EVERY), never in between
        if idea["theme"] == ASSESSMENT_THEME and not assessment_due:
            continue  # assessment posts keep their own rhythm (ASSESSMENTS_EVERY), never in between

        # Soft scoring ----------------------------------------------------
        score = composite(idea, weights)
        why.append(f"composite {score}")

        if idea["theme"] in recent_themes:
            score -= THEME_RECENT_PENALTY
            why.append(f"theme fatigue -{THEME_RECENT_PENALTY}")
        if idea["format"] in recent_formats:
            score -= FORMAT_RECENT_PENALTY
            why.append(f"format fatigue -{FORMAT_RECENT_PENALTY}")
        if idea["theme"] in THREAT_THEMES and threat_recent:
            dampen = THREAT_SOFT_PENALTY * threat_recent
            score -= dampen
            why.append(f"threat-topic spread -{dampen:.1f}")
        if months and today.month in months:
            score += SEASONAL_BOOST
            why.append(f"in season +{SEASONAL_BOOST}")

        timely = idea.get("timeliness") == "timely"
        timely_share = timely_recent / max(len(recent), 1)
        if timely and timely_share < TIMELY_SHARE_TARGET:
            score += 0.6
            why.append("timely mix boost +0.6")
        elif timely and timely_share > TIMELY_SHARE_TARGET:
            score -= 0.4
            why.append("timely mix damp -0.4")

        shortlist.append((round(score, 3), idea, why))

    shortlist.sort(key=lambda t: (-t[0], t[1]["id"]))
    if not shortlist:
        raise SystemExit("editorial_engine: nothing selectable - backlog exhausted or over-filtered.")

    if ai_due:
        ai_only = [t for t in shortlist if t[1]["theme"] in AI_WORK_THEMES]
        if ai_only:
            shortlist = ai_only
            if explain:
                print(f"AI post due (none of the last {AI_EVERY - 1} posts was an AI-work post): "
                      f"choosing from {len(ai_only)} AI ideas")
        else:   # never block the day's post: fall back to the normal ranking and say so
            print("[editorial_engine] WARNING: an AI post is due but no AI idea is selectable "
                  "(all used in the last 26 weeks?); using the normal ranking. Add ai_opportunity ideas.")
    elif solution_due:
        sol = [t for t in shortlist if t[1]["theme"] == SOLUTION_THEME]
        fresh = [t for t in sol if t[1].get("solution") not in recent_solutions]   # rotate through the solutions
        if sol:
            shortlist = fresh or sol
            if explain:
                print(f"Solution post due (none of the last {SOLUTIONS_EVERY - 1} posts featured one); "
                      f"recently featured: {', '.join(s for s in recent_solutions if s) or 'none'}")
        else:
            print("[editorial_engine] WARNING: a solution post is due but no solution idea is selectable "
                  "(all used in the last 26 weeks?); using the normal ranking. Add solution ideas.")
    elif assessment_due:
        offers = [t for t in shortlist if t[1]["theme"] == ASSESSMENT_THEME]
        other = [t for t in offers if t[1].get("assessment") != last_assessment]   # alternate M365 / Google Workspace
        if offers:
            shortlist = other or offers
            if explain:
                print(f"Assessment post due (none of the last {ASSESSMENTS_EVERY - 1} posts featured one); "
                      f"last featured: {last_assessment or 'none'}")
        else:
            print("[editorial_engine] WARNING: an assessment post is due but no assessment idea is selectable "
                  "(all used in the last 26 weeks?); using the normal ranking. Add assessment ideas.")

    if explain:
        for score, idea, why in shortlist[:12]:
            print(f"{score:6.2f}  {idea['id']}  [{idea['theme']}/{idea['format']}]  "
                  f"{idea['title']}   ({'; '.join(why)})")

    return shortlist[0][1], shortlist


if __name__ == "__main__":
    import sys
    idea, ranked = select(explain="--explain" in sys.argv)
    print(json.dumps(idea, indent=2, ensure_ascii=False))
