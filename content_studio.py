"""
content_studio.py
-----------------
Step 1 of the social pipeline, upgraded (2026 Editorial Excellence directive).
Drop-in replacement for social_render.py in .github/workflows/social-3x-week.yml
- it writes the same pending.json manifest social_publish.py consumes, extended
with per-channel content and carousel slides.

Pipeline per run:
  1. editorial_engine selects the topic from social_backlog.json vs the ledger
  2. DRAFT     - Claude writes per-channel content under editorial/standards.md
  3. REVIEW    - a second pass critiques the draft from the 11 review-board
                 perspectives, revises it, and scores the 15-dimension
                 Content Excellence rubric honestly
  4. GATE      - overall < TARGET (95) triggers one more revision round;
                 still < FLOOR (90) fails the run RED. Quality over schedule:
                 no post is published rather than a weak one.
  5. RENDER    - Instagram carousel slides via carousel_graphic.py, plus the
                 1080x1080 fallback card via social_graphic.py for channels
                 that take a single image
  6. MANIFEST  - pending.json (extended), ledger updated

Env:
    ANTHROPIC_API_KEY
    CONTENT_STUDIO_ENV=production   # ONLY the GitHub Action sets this. It marks
                                    # the single authoritative producer: the run
                                    # that writes real slots and advances the
                                    # ledger. Absent (any local/dev run), output
                                    # is isolated to the gitignored scratch/ dir.
Usage:
    python content_studio.py                # LOCAL: renders to scratch/ (test-*),
                                            # no real slot, ledger untouched
    python content_studio.py --test        # same isolation, explicit
    python content_studio.py --offline     # scratch render with canned content
                                            # (no API), structure/render testing
    python content_studio.py --idea S031   # force a specific backlog idea
    CONTENT_STUDIO_ENV=production python content_studio.py   # authoritative run
                                            # (this is what the daily Action does)
"""

import os
import re
import sys
import json
import datetime

import assessment_claims
import brand_render
import editorial_engine
import carousel_graphic
import social_graphic
import social_variety

HERE = os.path.dirname(os.path.abspath(__file__))
SOCIAL_DIR = os.path.join(HERE, "social")
MANIFEST = os.path.join(HERE, "pending.json")
STANDARDS = os.path.join(HERE, "editorial", "standards.md")
FACTS = os.path.join(HERE, "editorial", "verified_facts.json")
SITEMAP = os.path.join(HERE, "sitemap.xml")

# Known-live destinations to fall back to when a post's topic has no good specific
# page. Tried in order; both are verified real pages (and re-checked against the
# live set at runtime).
SAFE_FALLBACKS = ["/services", "/"]
SITE = "https://prolinksystems.com"
# Pages kept for paid traffic only (2026-12-14, Brian): the Google Ads landing page is noindexed and
# organic posts never link it. A CTA aimed at it goes to its organic counterpart, and the counterpart
# wins ties in the topic ranking so managed-IT posts land there rather than on a short city page.
CTA_ALIASES = {"/managed-it-services": "/managed-it-services-los-angeles"}

MODEL = os.environ.get("EDITORIAL_MODEL", "claude-opus-5-5")
TARGET = 95
FLOOR = 90

RUBRIC = ["topic_relevance", "timeliness", "originality", "hook_strength",
          "educational_value", "technical_accuracy", "executive_value",
          "writing_quality", "visual_sophistication", "platform_fit",
          "shareability", "saveability", "brand_authority", "trust",
          "strategic_value"]

BOARD = ["Chief Marketing Officer", "Creative Director", "Art Director",
         "Senior Technology Editor", "CIO", "Cybersecurity Expert",
         "AI Strategist", "Executive Audience Representative",
         "Social Growth Strategist", "Brand Director", "Copy Editor"]

BANNED_OPENINGS = ["did you know", "in today's digital world",
                   "cybersecurity is more important than ever",
                   "technology is constantly evolving", "businesses today face"]

# Public label for each backlog theme, used as the card's eyebrow when the register
# has no label of its own. Internal theme ids ("creative_surprise") never reach a card.
# "compliance" reads as "Governance": the owner never advertises compliance work.
THEME_LABELS = {
    "ai_governance": "AI governance", "ai_threats": "AI and security", "identity": "Identity security",
    "exec_strategy": "Leadership", "creative_surprise": "Perspective", "m365_security": "Microsoft 365",
    "ransomware": "Ransomware", "continuity": "Business continuity", "industry": "Industry insight",
    "compliance": "Governance", "cloud_cost": "Cloud costs", "soc_detection": "Threat detection",
    "msp_change": "Changing IT providers", "productivity": "Productivity", "third_party_risk": "Vendor risk",
    "network_edge": "Network security", "hybrid_work": "Hybrid work", "human_risk": "Security awareness",
    "data_governance": "Data governance", "api_machine": "Machine identities",
    "ai_opportunity": "AI & Automation", "solutions": "Solutions", "assessments": "Security assessments",
}

# ── AI posts (owner, 2026-12-10) ─────────────────────────────────────────────
# "Ensure a portion of AI discussion on our social media posts, inviting customers to consult with us regarding AI
# work they would like to explore or have been thinking about." editorial_engine makes at least every third post an
# AI-work post (ai_opportunity / ai_governance); those posts close with one invitation to the AI readiness
# conversation, in the website's own words (/ai-automation-services, "Start with an AI readiness conversation"),
# and link to that page. Fact F020 is the only AI capability claim they may make.
AI_PAGE = "https://prolinksystems.com/ai-automation-services"
AI_CTA_LABEL = "Talk to us about AI"
AI_DIRECTIVE = """
AI CONVERSATION POST (owner direction, 2026-12-10)
  This is one of the regular AI posts. Write for an executive who is curious about AI or already
  weighing a project: practical and specific, no hype, no promised results, no time or cost savings,
  and no figures beyond the verified facts or a primary source in the brief.
  Close linkedin, facebook, gbp and the instagram caption with ONE short, natural invitation to talk
  through the AI work the reader is exploring or has been thinking about. The offer is the website's
  own (F020): an AI readiness conversation, part of the free, no-obligation Technology Consultation,
  in which we ask about their current workflows, identify two or three automation opportunities and
  tell them plainly whether AI is the right move now and what it would take. Never call it an
  assessment or an audit. Word it differently on each channel.
  For a carousel, the final slide has role "cta" and carries that invitation.
  cta_label: "Talk to us about AI". cta_url: the AI & Automation page.
"""
# Used only when a channel's text has no invitation after the review round. One per channel, each worded
# differently, because lint rejects a long sentence repeated across channels.
AI_INVITATIONS = {
    "linkedin": ("If you are weighing an AI project, or wondering where AI would actually help, start with an AI "
                 "readiness conversation. We will look at how your team works today and tell you plainly whether AI "
                 "is the right move now."),
    "facebook": ("Thinking about AI for your business? Let's talk it through. We will look at your current workflows "
                 "and point out two or three places where AI could genuinely help."),
    "gbp": ("Exploring AI? Schedule a free Technology Consultation. We will tell you plainly where AI fits in your "
            "business and what it would take."),
    "instagram": "Considering an AI project? Start with a conversation with our team.",
}
AI_CTA_SLIDE = {"role": "cta", "kicker": "AI & Automation", "headline": "Thinking about AI? Let's talk it through.",
                "body": ("Start with an AI readiness conversation. We look at how your team works today and tell you "
                         "plainly whether AI is the right move now."), "footer": ""}

# ── Solution posts (owner, 2026-12-10) ───────────────────────────────────────
# "Also be sure to include solutions such as cloud desktops, Proofpoint, Datto, Cisco Duo, Cisco Umbrella,
# SentinelOne, SOC." editorial_engine makes one post in every four a solution post (theme "solutions"; each idea
# names its "solution"), rotating through them. Each links the service page that describes the solution, uses the
# button "Talk to our team" and closes with an invitation to talk with us about it. Fact F021 is the only claim the
# posts make about these solutions, and each "what" below is the website's own description.
SOLUTION_CTA_LABEL = "Talk to our team"
SOLUTIONS = {
    "cloud_desktops": {"name": "cloud desktops", "label": "Cloud desktops", "page": "/cloud-services",
                       "category": "Cloud & Infrastructure",
                       "what": "Azure Virtual Desktop and Windows 365, a secure, consistent Windows desktop hosted in "
                               "Microsoft's cloud and reachable from any device"},
    "proofpoint": {"name": "Proofpoint", "label": "Email security", "page": "/email-security-services",
                   "category": "Cybersecurity & Risk",
                   "what": "Proofpoint email security: enterprise filtering plus DMARC, DKIM and SPF authentication "
                           "against phishing, business email compromise, impersonation and spoofing"},
    "datto": {"name": "Datto", "label": "Backup & continuity", "page": "/backup-disaster-recovery",
              "category": "Business Continuity", "what": "Datto backup and business continuity"},
    "cisco_duo": {"name": "Cisco Duo", "label": "Identity security", "page": "/identity-access-management",
                  "category": "Cybersecurity & Risk",
                  "what": "Cisco Duo multi-factor authentication with Microsoft Intune Conditional Access, so only "
                          "authorized people on trusted devices reach your systems"},
    "cisco_umbrella": {"name": "Cisco Umbrella", "label": "Network security", "page": "/network-security-services",
                       "category": "Cybersecurity & Risk",
                       "what": "Cisco Umbrella DNS filtering, which blocks connections to malicious destinations "
                               "before they complete"},
    "sentinelone": {"name": "SentinelOne", "label": "Endpoint security", "page": "/endpoint-security-services",
                    "category": "Cybersecurity & Risk",
                    "what": "SentinelOne endpoint detection and response for Windows, macOS and Linux: behavioral "
                            "detection, automatic isolation of an affected device, and rollback"},
    "soc": {"name": "24/7 SOC monitoring", "label": "Security operations", "page": "/cybersecurity-services",
            "category": "Cybersecurity & Risk",
            "what": "24/7 SOC (security operations center) and SIEM monitoring, part of managed security"},
}
SOLUTION_DIRECTIVE = """
SOLUTION POST (owner direction, 2026-12-10)
  This post features {name}: {what}. Pro Link Systems deploys and manages it for clients (F021).
  Lead with the business problem it solves and explain how it works in plain terms for an executive
  of a 10 to 200 person organization, with advice the reader can use even without us. Name the
  product exactly as written here. Never claim a partner status, certification or tier with any
  vendor, never imply the vendor endorses Pro Link Systems, never describe a client's deployment,
  and never quote vendor statistics or performance figures.{extra}
  Close linkedin, facebook, gbp and the instagram caption with ONE short, natural invitation to talk
  with our team about {name} or the problem it solves, as part of the free, no-obligation Technology
  Consultation. Never call it an assessment or an audit. Word it differently on each channel.
  For a carousel, the final slide has role "cta" and carries that invitation.
  cta_label: "Talk to our team". cta_url: {page}
"""
SOC_RULE = ("\n  '24/7' describes only the SOC monitoring that is part of managed security: never phone support, "
            "on-site\n  visits or engineers answering, and never an in-house SOC team, analyst numbers or response times.")
SOLUTION_INVITATIONS = {
    "linkedin": ("If you are weighing {name} for your business, talk to our team. We will look at what you run today "
                 "and tell you plainly what would help."),
    "facebook": ("Wondering whether {name} would help your business? Let's talk it through. We will look at your "
                 "setup and point out what would actually make a difference."),
    "gbp": ("Considering {name}? Schedule a free Technology Consultation and we will walk through what it would take "
            "for your business."),
    "instagram": "Thinking about {name}? Start with a conversation with our team.",
}
SOLUTION_SLIDE_BODY = ("Schedule a free Technology Consultation. We look at what you run today and tell you plainly "
                       "what would help.")

# ── Assessment posts (owner, 2026-12-10) ─────────────────────────────────────
# "Rotate posts about our own M365 and Google Workspace assessments and push through some marketing about the
# benefits of using these assessments ... include all of the channels including Google Business Profile."
# editorial_engine makes one post in every six an assessment post (theme "assessments"; each idea names its
# "assessment"), alternating the two. Each links its product page with the button "See how it works" (the
# self-service page's own link text) and every channel, GBP included, closes by pointing to it. F022 holds all the
# posts may say about the assessments, in the product pages' own words; the price stays on the page.
ASSESSMENT_CTA_LABEL = "See how it works"
ASSESSMENTS = {
    "m365": {
        "name": "Microsoft 365 Security Assessment", "platform": "Microsoft 365", "vendor": "Microsoft",
        "label": "Microsoft 365 assessment", "page": "/m365-security-assessment", "category": "Cybersecurity & Risk",
        "headline": "Know where your Microsoft 365 security stands.",
        "facts": ("one-time and read-only; key security controls across identity and multi-factor authentication "
                  "(MFA), Conditional Access, privileged and admin access, user account hygiene, external and guest "
                  "access, app consents, email security (Exchange Online, anti-phishing, SPF, DKIM and DMARC), "
                  "SharePoint and OneDrive sharing, Microsoft Teams, Microsoft Defender, device management (Intune), "
                  "data protection (Microsoft Purview) and audit logging; you order and pay online; your Global "
                  "Administrator approves read-only access in about five minutes (our assessment app, given "
                  "Microsoft's built-in, view-only Global Reader role) and you never give us an account or a "
                  "password; it changes nothing and cannot read the content of email or files; after the review "
                  "call you can remove our access in two clicks")},
    "google_workspace": {
        "name": "Google Workspace Security Assessment", "platform": "Google Workspace", "vendor": "Google",
        "label": "Google Workspace assessment", "page": "/google-workspace-security-assessment",
        "category": "Cybersecurity & Risk", "headline": "Know where your Google Workspace security stands.",
        "facts": ("one-time and read-only; key security controls across 2-Step Verification, admin accounts, passwords "
                  "and sessions, third-party app access, Gmail protection (forwarding, spoofing, attachments and links), "
                  "SPF, DKIM and DMARC, Drive sharing, external sharing in Chat, Calendar and Groups, mobile devices and "
                  "suspicious sign-ins; most of the controls correspond to a policy in the CISA SCuBA security baselines "
                  "for Google Workspace (the assessment does not cover every SCuBA policy and is not a certification); "
                  "services you don't use are listed as not assessed, never guessed; you order and pay online; your "
                  "super admin authorizes our read-only service account in about three minutes, with no password, no "
                  "new account and no software to install; it changes nothing and has no access to the content of "
                  "email or files; removing our access afterwards takes one click")},
}
ASSESSMENT_COMMON_FACTS = (
    "Pro Link Systems approves every engagement before the assessment runs (a full refund if we decline) and our "
    "team checks every finding before the report is released. The client receives findings sorted by severity "
    "(critical, high, medium and low), what we found and why it matters for every finding, an overall rating and "
    "security score, and a complimentary review call that walks through every finding, with no charge and no "
    "obligation. A sample report filled with fictitious data is on the page. Remediation is not included: the "
    "report lists findings only, and help fixing them is scoped and priced separately, only at the client's "
    "request. A 30-minute Teams call about scope before ordering is available but never required.")
ASSESSMENT_DIRECTIVE = """
ASSESSMENT POST (owner direction, 2026-12-10)
  This post markets the {name}, which Pro Link Systems sells online. What its page says (F022),
  and all you may say about it: {facts}. {common}
  Lead with something genuinely useful for the executive or office manager of a 10 to 200 person
  organization that runs {platform}: a setting that drifts, a risk they may not see, a question worth
  asking their IT. Then show how the assessment answers it and why that helps: a clear picture of where
  their security stands, sorted by severity, checked by people, explained on a no-obligation call, with
  nothing changed and no password shared. Name it exactly "{name}" at least once.
  Never state or guess the price (the owner shows it only on the product page), and
  never call the assessment free: only the review call is complimentary. Never say the report
  includes fix instructions, a remediation plan or a roadmap.
  Describe the coverage in words, never in numbers (owner, 2026-12-28): no count of controls, checks,
  settings, rules or policies, and never how many were completed or follow a CISA baseline. What can be
  evaluated depends on the client's licensing, the permissions granted and the configuration data
  available, so never promise that every control is evaluated in every environment.
  Never quote results, finding counts or statistics (the sample report's numbers are fictitious), never
  describe a client's results or what "most tenants we review" have, never call it an audit, never
  mention compliance frameworks (HIPAA, SOC 2, PCI, CMMC) or cyber insurance, and never imply {vendor}
  or CISA provides or endorses it.
  Close linkedin, facebook, gbp and the instagram caption with ONE short line pointing to the assessment:
  see how it works, order it online, or talk it through with us first. Word it differently on each
  channel and leave out the web address: LinkedIn and Facebook get the link added after your text, the
  Google post gets a "Learn more" button, and Instagram may say prolinksystems.com. For a carousel, the
  final slide has role "cta" and carries that line.
  cta_label: "See how it works". cta_url: {page}. cta_type: LEARN_MORE.
"""
ASSESSMENT_INVITATIONS = {
    "linkedin": ("The {name} is one-time and read-only: findings sorted by severity, every finding checked by our "
                 "team, and a complimentary review call. You can order it online, or talk it through with us first."),
    "facebook": ("Want a clear picture of where your {platform} security stands? The {name} is read-only, and you can "
                 "order it online."),
    "gbp": ("See how our {name} works: read-only, findings sorted by severity and a complimentary review call. "
            "Order online."),
    "instagram": "See how the {name} works at prolinksystems.com.",
}
ASSESSMENT_SLIDE_BODY = ("One-time and read-only, with findings sorted by severity and a complimentary review call. "
                         "See how it works at prolinksystems.com.")
# An assessment post's closing line points to the assessment: the word "assessment" plus a call to look, order or
# talk, in the closing two paragraphs (the same window as _has_invitation).
_OFFER_CTA = re.compile(r"(?i)\b(?:see (?:how|what)|order(?:ing)? (?:it |the |your |one )?(?:online|today|now)\b"
                        r"|order (?:the|your|an?) |learn (?:more|how)|find out|take a look|sample report"
                        r"|request (?:the|your|an?) )")
# Each rule is narrow enough that a true sentence from the page passes ("the report does not include fix
# instructions", "settings recommended by Microsoft", "a spoofed invoice cost one firm $48,000"): a hit cancels the
# day's post. _NOT_NEG stops a match from running across a negation ("does not include", "without", "separately").
_NEGATION = (r"(?:not|no|never|without|excludes?|excluded|separate|separately|isn['’]t|doesn['’]t|don['’]t|won['’]t"
             r"|aren['’]t)")
_NOT_NEG = r"(?:(?!\b" + _NEGATION + r"\b)[^.\n])"
_OFFER_RULES = [
    (re.compile(r"(?i)\$\s?2[,.]?5(?:00|k)\b|\b2,500\s*(?:dollars|usd)\b"
                r"|\bassessments?\b[^.\n]{0,80}\$\s?\d|\$\s?\d[^.\n]{0,80}\bassessments?\b"),
     "price figure (the price stays on the assessment page)"),
    (re.compile(r"(?i)\b(?:free|complimentary|no[- ](?:cost|charge))\s+(?:(?:microsoft 365|m365|office 365|google "
                r"workspace|workspace)\s+)?(?:security\s+)?assessments?\b"
                r"|\bassessments?\s+(?:is|are)\s+(?!(?:not|never)\b)(?:\w+\s+)?(?:free|complimentary|no[- ]cost)\b"),
     "the assessment is paid; only the review call is complimentary"),
    (re.compile(r"(?i)\b(?:report|assessment|findings?|review call)\b" + _NOT_NEG + r"{0,80}?"
                r"\b(?:fix(?:ing)? instructions|step[- ]by[- ]step|remediation (?:plan|roadmap|guide|steps)|roadmap"
                r"|how to fix)\b"),
     "the report lists findings only (no fix instructions or remediation plan)"),
    (re.compile(r"(?i)\b(?:found|finds|uncover(?:ed|s)?|reveal(?:ed|s)?|identif(?:ied|ies)|turn(?:ed|s) up"
                r"|surfac(?:ed|es)|flag(?:ged|s))\s+(?:(?:an average of|on average|about|around|over|more than|up to"
                r"|nearly|roughly)\s+)?\d[\d,]*\s+(?:[\w-]+\s+)?(?:issues|findings|problems|gaps|risks"
                r"|vulnerabilit(?:y|ies)|misconfigurations?|critical|high)\b"
                r"|\b(?:tenants|environments|domains|organi[sz]ations|clients|businesses|companies|accounts)\s+we\s+"
                r"(?:assess|review|check|scan|audit|look at|examine)"),
     "results or finding counts (the sample report's numbers are fictitious; never quote results)"),
    (re.compile(r"(?i)\b(?:assessments?|reports?|service)\s+(?:is\s+|are\s+)?(?:(?:officially|fully)\s+)?"
                r"(?:endorsed|approved|certified|sanctioned|provided|backed|authori[sz]ed|recommended|offered)\s+by\s+"
                r"(?:microsoft|google|cisa)\b"
                r"|\b(?:microsoft|google|cisa)[- ](?:endorsed|approved|certified|sanctioned|authori[sz]ed|backed)\b"
                r"|\bofficial\s+(?:microsoft|google|cisa)\s+(?:[\w-]+\s+)?(?:assessment|review|audit|partner)\b"),
     "implies Microsoft, Google or CISA provides or endorses the assessment"),
    (re.compile(r"(?i)\b(?:microsoft 365|m365|google workspace|workspace|security|our|an?|the)\s+audit\b"
                r"(?!\s+(?:log|trail|record|histor|event|setting|polic|retention|data))"),
     "the product is an assessment, not an audit"),
    (re.compile(r"(?i)\b(?:hipaa|soc ?2|pci(?:[- ]dss)?|cmmc|cyber[- ]?insurance|insurance|insurers?|underwrit\w*)\b"),
     "names a compliance framework or insurance (owner: no compliance advertising; the page makes no insurance claim)"),
    (re.compile(r"(?i)\b(?:assessment|report)\b" + _NOT_NEG + r"{0,80}?\b(?:compliance (?:requirements?|evidence"
                r"|proof|report|certificat\w*|audit|checklist)|(?:meets?|satisf\w+|prov\w+|pass\w*|demonstrat\w+)\s+"
                r"(?:your\s+)?compliance|compliant)\b"),
     "presents the assessment as compliance evidence (owner: no compliance advertising)"),
]
# An invitation is recognised only in the closing two paragraphs, where the brief puts it: either an unmistakable
# phrase, or an invitation word together with "we/us/our team". So advisory lines such as "talk to your finance
# team" or "have the conversation with your leadership" do not count as an invitation to talk with us.
_INVITE_STRONG = re.compile(
    r"(?i)\b(?:readiness conversation|technology consultation|free(?:, no-obligation)? consultation"
    r"|conversation with (?:us|our team)|let'?s talk|talk(?:ing)? (?:it )?(?:through |over )?(?:with|to) (?:us|our team)"
    r"|reach out|get in touch|contact us|call us)\b")
_INVITE_WORD = re.compile(r"(?i)\b(?:conversation|consult\w*|talk\w*|chat|schedule|book|happy to|glad to)\b")
_INVITE_US = re.compile(r"(?i)\b(?:we|we'd|we'll|we're|us|our team|pro link(?: systems)?)\b")
_TRAILING_TAGS = re.compile(r"(\s+(?:#\w+\s*){1,3})$")


def is_ai_work_post(idea):
    return idea.get("theme") in editorial_engine.AI_WORK_THEMES


def solution_for(idea):
    """The SOLUTIONS entry a solution post features, else None."""
    if idea.get("theme") != editorial_engine.SOLUTION_THEME:
        return None
    return SOLUTIONS.get(idea.get("solution") or "")


def assessment_for(idea):
    """The ASSESSMENTS entry an assessment post markets, else None."""
    if idea.get("theme") != editorial_engine.ASSESSMENT_THEME:
        return None
    return ASSESSMENTS.get(idea.get("assessment") or "")


def consult_profile(idea):
    """How a post that closes with an invitation is finished: AI-work, solution and assessment posts. None for
    other posts. "closes"/"slide_closes" recognise the writer's own closing line, so nothing is added twice."""
    if is_ai_work_post(idea):
        return {"kind": "AI post", "url": AI_PAGE, "label": AI_CTA_LABEL, "invitations": AI_INVITATIONS,
                "slide": AI_CTA_SLIDE, "directive": AI_DIRECTIVE,
                "closes": _has_invitation, "slide_closes": _invites}
    offer = assessment_for(idea)
    if offer:
        name, fmt = offer["name"], {"name": offer["name"], "platform": offer["platform"]}
        return {"kind": f"{name} post", "url": SITE + offer["page"], "label": ASSESSMENT_CTA_LABEL,
                "invitations": {k: v.format(**fmt) for k, v in ASSESSMENT_INVITATIONS.items()},
                "slide": {"role": "cta", "kicker": offer["label"], "headline": offer["headline"],
                          "body": ASSESSMENT_SLIDE_BODY, "footer": ""},
                "directive": ASSESSMENT_DIRECTIVE.format(name=name, facts=offer["facts"], common=ASSESSMENT_COMMON_FACTS,
                                                         platform=offer["platform"], vendor=offer["vendor"],
                                                         page=SITE + offer["page"]),
                "closes": _has_offer_cta, "slide_closes": _offer_cta}
    sol = solution_for(idea)
    if not sol:
        return None
    name = sol["name"]
    return {"kind": f"{name} post", "url": SITE + sol["page"], "label": SOLUTION_CTA_LABEL,
            "invitations": {k: v.format(name=name) for k, v in SOLUTION_INVITATIONS.items()},
            "slide": {"role": "cta", "kicker": sol["label"], "headline": f"Thinking about {name}? Let's talk it through.",
                      "body": SOLUTION_SLIDE_BODY, "footer": ""},
            "directive": SOLUTION_DIRECTIVE.format(name=name, what=sol["what"], page=SITE + sol["page"],
                                                   extra=SOC_RULE if idea.get("solution") in ("soc", "sentinelone")
                                                   else ""),
            "closes": _has_invitation, "slide_closes": _invites}


def _invites(text):
    return bool(_INVITE_STRONG.search(text or "") or (_INVITE_WORD.search(text or "") and _INVITE_US.search(text or "")))


def _closing(text):
    """The closing two paragraphs (trailing hashtags dropped), where the brief puts the closing line."""
    paras = [p for p in re.split(r"\n\s*\n", _TRAILING_TAGS.sub("", text or "").strip()) if p.strip()]
    return " ".join(paras[-2:])[-700:]


def _has_invitation(text):
    return _invites(_closing(text))


def _offer_cta(text):
    """A line that points to the assessment: the word itself plus a call to look, order or talk with us."""
    text = text or ""
    return "assessment" in text.lower() and bool(_OFFER_CTA.search(text) or _invites(text))


def _has_offer_cta(text):
    return _offer_cta(_closing(text))


def apply_invitation_rules(package, idea):
    """For AI-work, solution and assessment posts: link the matching page, use the matching button label (GBP gets
    LEARN_MORE to that page), and make sure every channel closes with its invitation (added from the fixed wording
    only where the writer left it out; a carousel ends on the invitation slide). Other posts are returned unchanged."""
    prof = consult_profile(idea)
    if not prof:
        return package
    package["cta_url"] = prof["url"]
    package["cta_label"] = prof["label"]
    package["cta_type"] = "LEARN_MORE"
    closes, slide_closes = prof["closes"], prof["slide_closes"]
    for channel in ("linkedin", "facebook", "gbp"):
        text = (package.get(channel) or "").rstrip()
        if text and not closes(text):
            package[channel] = text + "\n\n" + prof["invitations"][channel]
            _log(f"{prof['kind']}: added the invitation to {channel}")
    ig = package.get("instagram") or {}
    cap = (ig.get("caption") or "").rstrip()
    if cap and not closes(cap):
        tags = _TRAILING_TAGS.search(cap)                      # hashtags stay at the very end
        body, tail = (cap[:tags.start()], tags.group(1).strip()) if tags else (cap, "")
        ig["caption"] = body.rstrip() + "\n\n" + prof["invitations"]["instagram"] + ("\n\n" + tail if tail else "")
        _log(f"{prof['kind']}: added the invitation to the Instagram caption")
    slides = ig.get("slides")
    if slides:   # a carousel ends on the invitation
        cta_at = [i for i, s in enumerate(slides) if (s.get("role") or "").lower() == "cta"]
        if cta_at:
            s = slides[cta_at[-1]]
            if not slide_closes(" ".join(str(s.get(k) or "") for k in ("kicker", "headline", "body"))):
                slides[cta_at[-1]] = dict(prof["slide"])
                _log(f"{prof['kind']}: the carousel's closing slide now carries the invitation")
        elif len(slides) < 10:
            slides.append(dict(prof["slide"]))
            _log(f"{prof['kind']}: added a closing carousel slide with the invitation")
    return package


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _log(msg):
    print(f"[studio] {msg}", flush=True)


def system_prompt():
    return (
        "You are the editorial engine of Pro Link Systems' marketing organization: "
        "a premium technology publication that happens to be produced by a Los Angeles "
        "managed IT and cybersecurity firm. The standards document below is your "
        "operating contract. Follow it exactly.\n\n"
        "=== EDITORIAL STANDARDS ===\n" + _read(STANDARDS) +
        "\n\n=== VERIFIED FACTS (the ONLY Pro Link Systems claims you may make) ===\n" +
        _read(FACTS) +
        "\n\nYou always respond with ONLY a JSON object - no markdown fences, no prose "
        "around it. Strings must be plain text (no markdown) unless the field "
        "description says otherwise."
    )


def draft_prompt(idea, directive=None):
    variety_block = ""
    if directive:
        variety_block = (
            f"\nTODAY'S TREATMENT\n"
            f"  Visual: {directive['style']} ({directive.get('ground')} ground, "
            f"{directive.get('layout')} layout) / format {directive['format']}\n"
            f"  Content register: {directive.get('register')}\n"
            f"  {directive['copy_directive']}\n"
            f"  CARD HEADLINE RULE: {directive.get('register_headline_directive','')}\n"
            "Match the copy AND the card_headline to this register - the register is as\n"
            "binding as the concept. Critically: do NOT default to a cryptic, ominous\n"
            "one-liner. Only the 'insight' register is analytical/warning; every other\n"
            "register must be plain, helpful, warm or positive as described. The brand look\n"
            "(the website's ink, white and mist panels, amber rules, Manrope headlines, line art,\n"
            "logo, contact line) is fixed by the renderer - do not describe it; write for the shape.\n"
        )
    prof = consult_profile(idea)
    ai_block = prof["directive"] if prof else ""   # AI and solution posts: their brief and invitation
    return f"""Create today's cross-channel content package from this approved backlog concept:

CONCEPT {idea['id']} - {idea['title']}
Theme: {idea['theme']}  |  Format: {idea['format']}  |  Timeliness: {idea.get('timeliness')}
Editorial angle: {idea['angle']}
{variety_block}{ai_block}
One core idea; the best native expression of it for each channel - never the same
text twice. The concept's angle is the assignment: express it through TODAY'S
content register above - the same security topic becomes a practical tip, a
myth-vs-fact, a warm client-value note, a question, etc. depending on the register.

Return JSON with exactly these keys:
{{
  "core_idea": "one sentence stating the single idea every channel expresses",
  "linkedin": "executive analysis post, 900-1600 chars, line breaks between short
               paragraphs, no hashtags, hook in the first line, perspective not summary",
  "facebook": "approachable business version, 400-900 chars, scenario-led,
               not a copy of linkedin",
  "gbp": "practical advisory for an LA business owner, 300-700 chars, plain text,
          no hashtags, ends with a natural next step (not a hard sell)",
  "x": ["1-6 posts, <=270 chars each; a single post unless progression genuinely adds value"],
  "instagram": {{
    "caption": "carousel caption, 300-800 chars, up to 3 hashtags at the very end",
    "slides": [
      {{"role": "hook|content|takeaway|cta", "kicker": "2-4 word label",
        "headline": "the slide's one idea, <=90 chars",
        "body": "supporting text <=280 chars; empty string on the hook slide",
        "footer": "optional attribution/source line or empty string"}}
    ]
  }},
  "card_headline": "the single-image card headline, 4-10 words, sentence case, written
                   in TODAY'S content register (see CARD HEADLINE RULE above) - a plain tip,
                   question, benefit, myth, etc., NOT a cryptic one-liner unless the register
                   is 'insight'",
  "checklist_items": ["ONLY when the register is 'checklist': 3-4 short checkable actions,
                      <=6 words each; empty list otherwise"],
  "cta_label": "2-4 word button label in the website's own wording: 'Schedule a consultation',
                'Talk to our team', 'Read the article', 'Get the playbook' or 'Learn more';
                AI conversation posts: 'Talk to us about AI'; assessment posts: 'See how it works'
                (never 'free assessment' or 'free audit')",
  "cta_type": "LEARN_MORE|BOOK|CALL",
  "cta_url": "the most relevant prolinksystems.com page",
  "claims_audit": ["every factual claim in any channel, each tagged FACT(id)/ANALYSIS/OPINION,
                   e.g. 'FACT(F003): average ticket first-response time 15 minutes'"]
}}

Slide count follows the story (typically 5-8). The hook slide earns the swipe with
minimal text. Number-free unless a number appears in the verified facts or is common
knowledge stated qualitatively."""


def review_prompt(idea, package):
    prof = consult_profile(idea)
    ai_block = ("\nThe revision must keep this post's brief:" + prof["directive"]) if prof else ""
    return f"""Review this draft package before publication. Concept: {idea['id']} - {idea['title']}.
{ai_block}
DRAFT:
{json.dumps(package, ensure_ascii=False, indent=1)}

Act as the full internal review board - {', '.join(BOARD)}. Each perspective must
identify at least one concrete weakness (or state a specific reason it has none).
Then REVISE the package to address every finding that matters.

Then score the REVISED package honestly on the 15-dimension rubric, 0-100 each:
{', '.join(RUBRIC)}.
Scoring integrity: do not inflate. If a dimension is genuinely below 95, say so
and explain what would raise it. The overall score is your holistic judgment, not
an average - a single serious weakness caps it.

Also verify against the ultimate test: could any MSP have published this exact
post? If yes, the revision is not finished.

Return JSON:
{{
  "board_findings": [{{"role": "...", "finding": "..."}}],
  "revised": {{ ...same schema as the draft package... }},
  "scores": {{"topic_relevance": 0, ...all 15 keys...}},
  "overall": 0,
  "verdict": "publish|revise|reject",
  "weakest_dimension": "name + one sentence on what would raise it"
}}"""


def _extract_json(raw):
    start, end = raw.find("{"), raw.rfind("}")
    if start == -1 or end == -1:
        raise ValueError(f"No JSON in model output:\n{raw[:800]}")
    return json.loads(raw[start:end + 1])


def _create(client, **kwargs):
    """Streaming create - required by the SDK for large max_tokens budgets."""
    with client.messages.stream(**kwargs) as s:
        return s.get_final_message()


def call_model(client, system, user, max_tokens=30000):
    msg = _create(
        client,
        model=MODEL,
        max_tokens=max_tokens,
        system=system,
        messages=[{"role": "user", "content": user}],
    )
    if msg.stop_reason == "max_tokens":
        raise RuntimeError(f"Model output truncated at {max_tokens} tokens - raise the budget.")
    # Models may emit thinking blocks before the text block - take text only.
    raw = "".join(b.text for b in msg.content if getattr(b, "type", "") == "text").strip()
    try:
        return _extract_json(raw)
    except (json.JSONDecodeError, ValueError) as e:
        # One repair round: hand the malformed output back for correction.
        _log(f"JSON parse failed ({e}); asking the model to repair its output")
        fix = _create(
            client,
            model=MODEL,
            max_tokens=max_tokens,
            system="You repair malformed JSON. Return ONLY the corrected JSON object - "
                   "no commentary, no fences. Preserve the content exactly; fix only syntax.",
            messages=[{"role": "user", "content": raw}],
        )
        fixed = "".join(b.text for b in fix.content if getattr(b, "type", "") == "text").strip()
        return _extract_json(fixed)


def lint(package):
    """Deterministic guardrails independent of the model's self-review."""
    problems = []
    texts = {
        "linkedin": package.get("linkedin", ""),
        "facebook": package.get("facebook", ""),
        "gbp": package.get("gbp", ""),
    }
    for name, t in texts.items():
        low = t.lower().strip()
        for b in BANNED_OPENINGS:
            if low.startswith(b):
                problems.append(f"{name}: banned opening '{b}'")
    if "#" in texts["linkedin"]:
        problems.append("linkedin: hashtags are not permitted")
    ig = package.get("instagram", {})
    caption = ig.get("caption", "")
    if caption.count("#") > 3:
        problems.append("instagram: more than 3 hashtags")
    slides = ig.get("slides", [])
    if not (3 <= len(slides) <= 10):
        problems.append(f"instagram: {len(slides)} slides outside 3-10")
    for t in list(texts.values()) + [caption]:
        for ch in t:
            if ord(ch) >= 0x1F300:   # emoji / pictographs
                problems.append("emoji found in copy")
                break
    # duplicate-text check: channels must not share sentences
    def sentences(t):
        return {s.strip().lower() for s in re.split(r"[.!?]\s+", t) if len(s.strip()) > 60}
    seen = {}
    for name, t in texts.items():
        for s in sentences(t):
            if s in seen:
                problems.append(f"duplicate sentence across {seen[s]} and {name}")
            seen[s] = name
    # owner-approved claim wording (the website's site_guard checks 20 and 22, plus the offer naming rule):
    # every word that ships, cards and slides included
    for name, t in _shipped_texts(package).items():
        for rx, why in CLAIM_RULES:
            m = rx.search(t or "")
            if m:
                problems.append(f"{name}: {why}: '{m.group(0)[:60]}'")
    return problems


def _shipped_texts(package):
    """Every piece of text that ships, by channel: posts, caption, card, button, slides, checklist and X."""
    ig = package.get("instagram") or {}
    x = package.get("x")
    return {
        "linkedin": package.get("linkedin", ""), "facebook": package.get("facebook", ""), "gbp": package.get("gbp", ""),
        "instagram": ig.get("caption", ""), "card": package.get("card_headline", ""), "cta": package.get("cta_label", ""),
        "slides": " ".join(f"{s.get('kicker', '')}. {s.get('headline', '')}. {s.get('body', '')}. {s.get('footer', '')}"
                           for s in ig.get("slides", [])),
        "checklist": ". ".join(package.get("checklist_items") or []),
        "x": " ".join(x or []) if isinstance(x, list) else str(x or ""),
    }


def offer_problems(package, idea):
    """Assessment posts only: what F022 rules out (price, 'free', fix instructions, finding counts, vendor
    endorsement, 'audit', compliance or insurance framing), in every piece of text that ships. A hit cancels the
    day's post like any lint failure."""
    if not assessment_for(idea):
        return []
    problems = []
    for name, t in _shipped_texts(package).items():
        for rx, why in _OFFER_RULES:
            m = rx.search(t or "")
            if m:
                problems.append(f"{name}: {why}: '{m.group(0)[:60]}'")
    return problems


# Claim wording the owner has ruled on (CONVENTIONS.md "Call handling", F001/F003/F007/F017, no compliance
# advertising, offer naming; site_guard.py checks 20 and 22 hold the website to the same rules). A failure
# cancels the day's post, so every rule is scoped to claims about Pro Link Systems itself: explaining a
# regulation, a threat or another organisation's offer ("CISA offers a free assessment") passes.
_US = r"(?:we|we're|we are|our (?:team|help desk|engineers?|technicians?|plans?|services?|agreements?)|pro link(?: systems)?)"
_VENDORS = r"(?:proofpoint|datto|cisco|duo|umbrella|sentinel ?one|microsoft|google|huntress|veeam)\b"
# "We are / We're / Pro Link Systems is [proud to be] a ..." Words may sit between the article and the rank or vendor
# ("a long-time certified ..."); without an article the rank or vendor must come next, so "We're often asked whether
# certified partners ..." is not read as a claim.
_CLAIMANT = (r"\b(?:we are|we['’]re|pro link(?: systems)? is)\s+(?:proud\s+to\s+be\s+|now\s+|also\s+)?"
             r"(?:(?:a|an|one of(?: the)?)\s+(?:[\w-]+\s+){0,3}?)?")
_PARTNER_RANK = r"(?:certified|authori[sz]ed|premier|platinum|gold|silver|elite|official|accredited)"
CLAIM_RULES = [
    (re.compile(r"(?i)\b(?:we are|we're|pro link(?: systems)? is)\s+(?:fully\s+)?(?:hipaa|soc ?2|pci(?:[- ]dss)?|cmmc)\b"
                r"[^.\n]{0,40}\b(?:compliant|certified)\b"),
     "compliance-status claim (owner: no compliance advertising)"),
    (re.compile(r"(?i)\b(?:we|pro link(?: systems)?)\s+(?:provides?|offers?|delivers?|speciali[sz]es? in)\s+(?:fully\s+)?"
                r"(?:hipaa|soc ?2|pci|cmmc)[- ](?:compliant|ready|compliance)\b"
                r"|\bour\s+(?:hipaa|soc ?2|pci|cmmc)[- ](?:compliant|ready|compliance|certified)\b"),
     "compliance-service claim (owner: no compliance advertising)"),
    (re.compile(r"(?i)\b15[- ]minute response\b|\b" + _US + r"\b[^.\n]{0,60}\b(?:in under|under|within)\s+15\s+min"),
     "response-time wording; F003 is the 'average ticket first-response time: 15 minutes'"),
    (re.compile(r"(?i)\bno contracts? (?:required|needed|necessary)\b"
                r"|\b(?:we|our plans?|our services?|our agreements?|pro link(?: systems)?)\b[^.\n]{0,40}\bno contracts\b"),
     "'no contracts'; the approved wording is 'no long-term contracts'"),
    (re.compile(r"(?i)\bevery (?:support )?(?:call|interaction)\b[^.\n]{0,80}\b(?:engineers?|technicians?)\b"),
     "implies every call reaches an engineer; calls are answered by our team in business hours"),
    (re.compile(r"(?i)\b(?:answered|answers?|picks? up|picked up)\b[^.\n]{0,30}\blive\b[^.\n]{0,20}\b(?:24/7|around[- ]the[- ]clock)\b"
                r"|\b(?:24/7|around[- ]the[- ]clock)\s+live\s+(?:answer\w*|support|help|engineers?|technicians?|people|humans?|person|agents?)\b"
                r"|\b" + _US + r"\b[^.\n]{0,40}\blive\s+(?:24/7|around[- ]the[- ]clock)\b|\bno phone tree\b"),
     "live answer is business hours only (24/7 is for managed-services clients, through the on-call help desk)"),
    (re.compile(r"(?i)\b(?:our|your|book (?:a|your)|schedule (?:a|your)|request (?:a|your)|get (?:a|your)|claim (?:a|your))\s+"
                r"free\s+(?:(?:microsoft 365|m365|office 365|google workspace|workspace)\s+)?"
                r"(?:it |security |network |technology |cybersecurity )?(?:assessment|audit)\b"),
     "the free offer is the Free IT Consultation; 'assessment' means the paid assessment products"),
    (re.compile(r"(?i)" + _CLAIMANT + r"(?:" + _PARTNER_RANK + r"|" + _VENDORS + r")\s+(?:[\w-]+\s+){0,2}?"
                r"(?:partner|reseller)s?\b"
                r"|\bas an?\s+(?:" + _PARTNER_RANK + r"\s+)?" + _VENDORS + r"\s+(?:[\w-]+\s+)?(?:partner|reseller)\b"
                r"|\bour\s+(?:[\w-]+\s+)?(?:partnership|certification|accreditation)\s+with\s+" + _VENDORS +
                r"|\bour\s+" + _VENDORS + r"\s+(?:[\w-]+\s+)?(?:partnership|certification|accreditation|partner status)\b"
                r"|\b(?:we|we['’]ve|we have|pro link(?: systems)?)\s+(?:partnered|partners?|teamed up)\s+with\s+"
                + _VENDORS),
     "vendor partner or certification claim (F021 names the products we deploy, never a partner status or tier)"),
]

_BRAND_RX = re.compile(r"(?<![#/\w.@-])Pro-?Link(?: Systems)?(?:(['’])s\b|\b)")


def normalize_brand(obj):
    """'ProLink' / 'Pro-Link' -> 'Pro Link Systems' (possessive "Pro Link Systems'", as on the website) in every
    string the package ships; URLs, hashtags and handles are left alone."""
    if isinstance(obj, str):
        return obj if obj.startswith("http") else _BRAND_RX.sub(lambda m: "Pro Link Systems" + (m.group(1) or ""), obj)
    if isinstance(obj, list):
        return [normalize_brand(v) for v in obj]
    if isinstance(obj, dict):
        return {k: normalize_brand(v) for k, v in obj.items()}
    return obj


def offline_package(idea):
    """Canned structure for --offline render/manifest testing. Never published:
    the manifest is stamped offline_test so social_publish refuses it."""
    return {
        "core_idea": f"[OFFLINE TEST] {idea['title']}",
        "linkedin": "[OFFLINE TEST] Structure check only.",
        "facebook": "[OFFLINE TEST] Structure check only.",
        "gbp": "[OFFLINE TEST] Structure check only.",
        "x": ["[OFFLINE TEST]"],
        "instagram": {
            "caption": "[OFFLINE TEST]",
            "slides": [
                {"role": "hook", "kicker": "Offline", "headline": idea["title"], "body": "", "footer": ""},
                {"role": "content", "kicker": "Test", "headline": "Render check",
                 "body": "This slide exists to validate the renderer and manifest wiring.", "footer": ""},
                {"role": "cta", "kicker": "Pro Link Systems", "headline": "Not for publication.",
                 "body": "", "footer": "offline test"},
            ],
        },
        "card_headline": "Offline structure test",
        "cta_label": "Learn more",
        "cta_type": "LEARN_MORE",
        "cta_url": "https://prolinksystems.com",
        "claims_audit": [],
    }


def _norm_path(url):
    """Reduce a URL (or bare path) to a normalized site path for comparison:
    lowercase, domain stripped, no query/fragment, no .html suffix, no trailing
    slash (except root '/')."""
    u = (url or "").strip()
    u = re.sub(r"^https?://[^/]+", "", u, flags=re.IGNORECASE)   # strip scheme+host
    u = u.split("#", 1)[0].split("?", 1)[0]
    if not u.startswith("/"):
        u = "/" + u
    if u.lower().endswith(".html"):
        u = u[:-5]
    if len(u) > 1:
        u = u.rstrip("/")
    return u.lower() or "/"


def load_live_paths():
    """The set of REAL, published page paths - the ONLY URLs a post may link to.

    Why this exists: the model proposes cta_url from the topic, and it will
    cheerfully invent a plausible-but-nonexistent slug (observed in production:
    a "co-managed IT" post linked to /co-managed-it, which 404s - no such page
    exists). So every generated link is validated against the pages the site
    actually serves.

    Source of truth is sitemap.xml (the canonical extensionless URLs the site
    publishes). The repo's own *.html files (root pages + blog/) are unioned in
    as a backstop in case the sitemap lags a freshly added page."""
    paths = set()
    try:
        xml = _read(SITEMAP)
        for loc in re.findall(r"<loc>\s*(.*?)\s*</loc>", xml):
            paths.add(_norm_path(loc))
    except OSError:
        pass
    for f in os.listdir(HERE):                      # root .html -> /stem
        if f.endswith(".html"):
            stem = f[:-5]
            paths.add("/" if stem == "index" else _norm_path("/" + stem))
    blog = os.path.join(HERE, "blog")               # blog/ posts -> /blog/stem
    if os.path.isdir(blog):
        for f in os.listdir(blog):
            if f.endswith(".html") and f != "index.html":
                paths.add(_norm_path("/blog/" + f[:-5]))
    paths.add("/")                                   # homepage is always live
    return paths


def _topic_tokens(*parts):
    stop = {"the", "and", "for", "a", "of", "to", "in", "on", "with", "your",
            "los", "angeles", "prolinksystems", "com", "https", "http", "www"}
    out = set()
    for p in parts:
        for w in re.split(r"[^a-z0-9]+", (p or "").lower()):
            if len(w) >= 2 and w not in stop:
                out.add(w)
    return out


def resolve_cta_url(candidate, idea, live=None, log=True):
    """Guarantee a post's CTA points at a page that REALLY EXISTS.

    Keep the model's candidate only if it maps to a live published path;
    otherwise remap to the best-matching real page by topic-keyword overlap
    (preferring top-level service/industry pages over deep location/blog pages),
    and if nothing matches, fall back to a known-live page (/services, then '/').
    Returns the final absolute URL. Never returns a fabricated slug."""
    if live is None:
        live = load_live_paths()
    cand = _norm_path(candidate)
    cand = CTA_ALIASES.get(cand, cand)
    if cand in live:
        return SITE + ("" if cand == "/" else cand)

    want = _topic_tokens(cand, idea.get("title"), idea.get("theme"), idea.get("angle"))
    # Rank real pages: most shared topic tokens wins; ties go to the shallowest
    # (fewest '/') then shortest path. A paid-only page (CTA_ALIASES key) never
    # wins; its organic target ranks with the paid page's path length, so
    # /managed-it-services-los-angeles takes the slot /managed-it-services held and
    # still beats /managed-it-services-encino and /blog/...-co-managed-it-....
    rank_len = {dst: len(src) for src, dst in CTA_ALIASES.items()}
    ranked = sorted(
        ((len(want & _topic_tokens(p)), -p.count("/"), -rank_len.get(p, len(p)), p)
         for p in live if not p.startswith("/blog/") and p not in CTA_ALIASES),   # CTAs: service/top-level pages
        reverse=True,
    )
    best_score, _, _, best = ranked[0]
    chosen = best if best_score >= 1 else next((f for f in SAFE_FALLBACKS if f in live), "/")
    url = SITE + ("" if chosen == "/" else chosen)
    if log:
        _log(f"CTA link guard: '{candidate}' is not a live page - remapped to {url} "
             f"(match score {best_score})")
    return url


def main():
    offline = "--offline" in sys.argv

    # ── Run mode: single-sourced slot generation ─────────────────────
    # The post "slot" is stem = "<date>-<idea_id>", and editorial_engine.select()
    # is deterministic given (backlog, ledger, date). So ANY two runs on the same
    # date with the same ledger mint the SAME slot - which is exactly how a local
    # test render once collided with the production daily Action (both produced
    # <date>-s116-*). To make production the single authoritative producer:
    #   * PRODUCTION (the GitHub Action, which sets CONTENT_STUDIO_ENV=production)
    #     writes the real social/ + editorial/manifests/ files and is the ONLY
    #     path that advances the ledger.
    #   * Every other run (local/dev/test, --offline, --test/--dry-run/--no-commit)
    #     defaults to a throwaway, gitignored scratch/ namespace with a "test-"
    #     stem, and never writes a real slot or touches the ledger.
    # The default is deliberately TEST: a naive `python content_studio.py` on a
    # laptop can never mint or commit a real slot.
    explicit_test = offline or any(f in sys.argv for f in
                                   ("--test", "--dry-run", "--no-commit"))
    production = (os.environ.get("CONTENT_STUDIO_ENV") == "production"
                 and not explicit_test)

    forced = None
    if "--idea" in sys.argv:
        forced = sys.argv[sys.argv.index("--idea") + 1]

    if forced:
        backlog = editorial_engine.load_backlog()
        idea = next((i for i in backlog["ideas"] if i["id"] == forced), None)
        if not idea:
            raise SystemExit(f"Unknown idea id {forced}")
    else:
        idea, _ = editorial_engine.select()
    _log(f"selected {idea['id']} [{idea['theme']}/{idea['format']}] - {idea['title']}")

    # Resolve the output namespace from the run mode. Production writes real
    # slots; everything else is isolated under gitignored scratch/.
    if production:
        out_dir = SOCIAL_DIR
        manifests_dir = os.path.join(HERE, "editorial", "manifests")
        manifest_path = MANIFEST
        stem_prefix = ""
        _log("run mode: PRODUCTION (authoritative slot; ledger will advance)")
    else:
        out_dir = os.path.join(HERE, "scratch", "social")
        manifests_dir = out_dir
        manifest_path = os.path.join(HERE, "scratch", "pending.json")
        stem_prefix = "test-"
        _log(f"run mode: TEST/scratch -> {out_dir} (no real slot, ledger untouched)")

    # Visual-style + format rotation: no two consecutive posts (per channel)
    # share the same look+shape, brand DNA held constant. Deterministic from the
    # ledger, so a re-run picks the same treatment.
    directive = social_variety.plan(editorial_engine.load_ledger(), idea=idea)
    _log(f"variety: style={directive['style']} ground={directive['ground']} "
         f"layout={directive['layout']} register={directive['register']} "
         f"format={directive['format']} "
         f"(prev ground={directive['previous_run']['ground']} "
         f"register={directive['previous_run']['register']}"
         f"{', asset-gated' if directive['asset_gated'] else ''})")

    review = None
    if offline:
        package = apply_invitation_rules(offline_package(idea), idea)
        scores = {k: 0 for k in RUBRIC}
        overall = 0
    else:
        import anthropic
        client = anthropic.Anthropic(api_key=os.environ["ANTHROPIC_API_KEY"])
        system = system_prompt()

        package = call_model(client, system, draft_prompt(idea, directive))
        _log("draft complete; convening review board")

        review = call_model(client, system, review_prompt(idea, package))
        package = review["revised"]
        overall = int(review["overall"])
        scores = review["scores"]
        _log(f"review round 1: overall {overall} - weakest: {review.get('weakest_dimension')}")

        if overall < TARGET:
            _log(f"below target {TARGET}; running a second revision round")
            round2 = call_model(client, system, review_prompt(idea, package) +
                                "\n\nThis is the second review round. Focus the revision on the "
                                "previously named weakest dimensions. Keep board_findings to the "
                                "three findings that still matter - do not restate resolved ones.")
            package = round2["revised"]
            overall = int(round2["overall"])
            scores = round2["scores"]
            review["board_findings"] = (review.get("board_findings", []) +
                                        round2.get("board_findings", []))
            _log(f"review round 2: overall {overall}")

        package = apply_invitation_rules(package, idea)   # AI, solution, assessment posts: page link + closing line
        worded = assessment_claims.scrub_all(package, strict=bool(assessment_for(idea)))
        if worded != package:                             # assessment coverage in words (a rewording never holds a post back)
            _log("assessment coverage: a number was put into words")
            package = worded
        problems = lint(package) + offer_problems(package, idea)
        if problems:
            _log("lint failures: " + "; ".join(problems))
        if overall < FLOOR or problems:
            print(f"::error::Content quality gate failed (overall {overall}, "
                  f"lint: {problems or 'clean'}). Publishing nothing beats publishing filler.")
            sys.exit(1)

    # ── CTA link guard ───────────────────────────────────────────
    # The model proposes cta_url from the topic and will fabricate a slug for a
    # page that does not exist (production bug: a co-managed-IT post linked to
    # /co-managed-it -> 404). Validate it against the pages the site actually
    # publishes and remap anything fabricated to a real page BEFORE it reaches the
    # manifest, so no channel (and no later manual/GBP post reading the dated
    # manifest) can ship a dead link.
    package["cta_url"] = resolve_cta_url(package.get("cta_url"), idea)
    package = normalize_brand(package)   # the company is always "Pro Link Systems"

    # ── Render ───────────────────────────────────────────────────
    today = datetime.date.today().isoformat()
    stem = f"{stem_prefix}{today}-{idea['id'].lower()}"
    os.makedirs(out_dir, exist_ok=True)

    render = directive["render"]
    slides = package["instagram"]["slides"]

    # Artwork inputs for the website-style renderer (brand_render.py): the linked
    # article's own line-art scene when the CTA is an Insights article, else a
    # pattern from the Insights category that matches the theme; and the verified
    # facts the post cites, in order (a stat card shows only the lead fact's figure).
    cta_path = (package.get("cta_url") or "").split("prolinksystems.com", 1)[-1]
    art_slug = (cta_path.rstrip("/").rsplit("/", 1)[-1].removesuffix(".html")
                if cta_path.startswith("/blog/") else None)
    art_category = ((solution_for(idea) or assessment_for(idea) or {}).get("category")
                    or brand_render.category_for_theme(idea["theme"]))
    fact_ids = brand_render.cited_facts(package.get("claims_audit"))

    # Format axis: alternate single-card vs carousel instead of always rendering
    # both. The carousel is produced only when this run's format (or Instagram's
    # per-channel format) is a multi-slide swipe; otherwise Instagram publishes
    # the single card (social_publish falls back to it when <2 slides exist).
    ig_fmt = (directive.get("channels", {}).get("instagram", {}) or {}).get(
        "format", directive["format"])
    want_carousel = directive["format"] == "carousel" or ig_fmt == "carousel"
    if want_carousel:
        rendered = carousel_graphic.render_carousel(
            slides, out_dir, stem, variant=render.get("carousel_cover", "bold"),
            art_slug=art_slug, art_category=art_category, fact_ids=fact_ids)
        slide_pngs = [os.path.basename(p) for p, _ in rendered]
        slide_jpgs = [os.path.basename(j) for _, j in rendered]
        _log(f"rendered {len(rendered)} carousel slides [cover: {render.get('carousel_cover')}]")
    else:
        rendered, slide_pngs, slide_jpgs = [], [], []
        _log("format is single-card this run; skipping carousel (Instagram uses the single card)")

    # Single-image fallback card (GBP photo, LinkedIn/Facebook image), rendered in
    # this run's rotating visual style. photo_path is only set when a verified
    # real photograph is registered (assets/variety_assets.json) - the engine
    # never fabricates imagery of people.
    photo_path = photo_focal = photo_text = None
    if render.get("card_style") in ("photo", "photo_light"):
        # behind_scenes register draws from its own (warmer) bucket; otherwise the
        # general photographic set. The photo rotates by slot so successive photo
        # posts don't reuse the same frame.
        bucket = "behind_the_scenes" if directive.get("register") == "behind_scenes" else "photographic"
        entry = social_variety.pick_photo(bucket, seed=stem)
        if entry:
            photo_path = os.path.join(HERE, entry["path"])
            focal = entry.get("focal") or [0.5, 0.5]
            photo_focal = (float(focal[0]), float(focal[1]))
            photo_text = entry.get("text")
            _log(f"photographic asset: {entry['path']} ({entry.get('shows', '')[:60]})")

    # The card kicker reflects the content register (Quick tip, Checklist, By the
    # numbers, ...) so the label matches the register; falls back to the theme's
    # public label (never an internal theme id such as "Creative Surprise").
    theme_label = ((solution_for(idea) or assessment_for(idea) or {}).get("label")
                   or THEME_LABELS.get(idea["theme"], idea["theme"].replace("_", " ").capitalize()))
    card_kicker = directive.get("register_kicker") or theme_label
    checklist_items = package.get("checklist_items") or None

    card_png = f"{stem}-card.png"
    social_graphic.make_card(package["card_headline"],
                             card_kicker,
                             package["cta_label"],
                             os.path.join(out_dir, card_png),
                             style=render.get("card_style", "bold_type"),
                             palette_variant=render.get("palette_variant"),
                             photo_path=photo_path,
                             photo_focal=photo_focal,
                             photo_text=photo_text,
                             items=checklist_items,
                             art_slug=art_slug,
                             art_category=art_category,
                             seed=stem,
                             fact_ids=fact_ids,
                             alt_kicker=theme_label)
    from PIL import Image
    card_jpg = card_png[:-4] + ".jpg"
    Image.open(os.path.join(out_dir, card_png)).convert("RGB").save(
        os.path.join(out_dir, card_jpg), "JPEG", quality=92)

    # ── Manifest (superset of the legacy pending.json contract) ──
    manifest = {
        "post": package["facebook"],            # legacy fallback field
        "headline": package["card_headline"],
        "cta_label": package["cta_label"],
        "cta_type": package["cta_type"],
        "cta_url": package["cta_url"],
        "image_file": card_png,
        "image_file_jpg": card_jpg,
        "theme": idea["theme"],
        "idea_id": idea["id"],
        "core_idea": package["core_idea"],
        "channels": {
            "linkedin": package["linkedin"],
            "facebook": package["facebook"],
            "gbp": package["gbp"],
            "x": package["x"],
            "instagram_caption": package["instagram"]["caption"],
        },
        "carousel": {"png": slide_pngs, "jpg": slide_jpgs},
        "variety": {"style": directive["style"], "format": directive["format"],
                    "ground": directive["ground"], "layout": directive["layout"],
                    "register": directive["register"], "channels": directive["channels"]},
        "excellence": {"overall": overall, "scores": scores},
        "claims_audit": package.get("claims_audit", []),
        "board_findings": (review or {}).get("board_findings", []),
        "offline_test": offline,
        "test_mode": not production,
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)

    # Also persist a dated manifest copy that IS committed (pending.json is
    # gitignored and dies with the CI runner). The GBP browser runner and any
    # manual X posting read their channel copy from here after the fact. In test
    # mode this lands in scratch/ (gitignored), never editorial/manifests/.
    os.makedirs(manifests_dir, exist_ok=True)
    with open(os.path.join(manifests_dir, f"{stem}.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)

    # The ledger is the authoritative slot counter: ONLY the production run may
    # advance it, so concurrent/local producers can never desync the sequence.
    if production:
        editorial_engine.record_publication(
            idea, excellence=overall,
            channels=["LinkedIn", "Facebook", "Instagram", "GBP"],
            variety={"style": directive["style"], "format": directive["format"],
                     "ground": directive["ground"], "layout": directive["layout"],
                     "register": directive["register"], "channels": directive["channels"]})

    _log(f"core idea: {package['core_idea']}")
    _log(f"excellence: {overall}/100")
    _log(f"manifest written: {manifest_path}")


if __name__ == "__main__":
    main()
