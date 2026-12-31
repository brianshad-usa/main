"""
assessment_claims.py
--------------------
Assessment coverage is described in words, not in numbers (owner, 2026-12-28; CONVENTIONS.md "Assessment coverage in
words"). Three different things must never be mixed up:

  * a rule definition  - a check that exists in the assessment software;
  * an evaluated control - a check that could be carried out in ONE client's environment. That depends on the client's
    licensing, the permissions granted and the configuration data available, so it differs from client to client;
  * a finding          - something the client sees in the report.

So nothing we publish says how many controls, checks, settings, rules or policies an assessment covers or completes, or how
many of them follow a published baseline. The one documented figure is the number of AREAS the Microsoft 365 Security
Assessment covers (13); it applies to that product only.

  find(text)       the numeric coverage claims in a text or HTML string ([] = fine)
  find_all(obj)    the same for every string inside a dict or list
  scrub(text)      the string with each claim put into words: "about NN security controls" -> "key security controls"
  scrub_all(obj)   the same for every string inside a dict or list whose strings belong together (one post, one article)
  page_text(html)  what a visitor, a search engine or a link preview reads on a page
  selftest()       problems in this module's own examples ([] = fine); site_guard.py check 25 runs it

The generators (content_studio.py, generate_blog.py, announce_blog.py, gbp_backfill.py) call scrub() or scrub_all() before
anything is rendered or published, so a stray number is reworded and never holds a post back. site_guard.py check 25 calls
find() on the pages and on the generators' own inputs. The generators are the stricter side on purpose: scrub_all() judges a
headline together with its article, find() judges it on its own, so the guard can never stop a post the generators cleaned.
strict=True is for text that is only about an assessment (assessment posts and the assessment pages): there every count of
controls is a coverage claim, whatever the rest of the sentence says.

Stdlib only.
"""
import html as _html
import re

# Between two words of a claim: spaces, a non-breaking space or inline tags ("about <strong>NN</strong> controls").
_GAP = r"(?:\s|&nbsp;|&#160;|</?(?:strong|b|em|i|span|mark|a)\b[^<>]*>)+"
_UNIT = r"(?:one|two|three|four|five|six|seven|eight|nine)"
_TEEN = r"(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)"
_TENS = r"(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-]" + _UNIT + r")?"
_WORDNUM = (r"\b(?:(?:(?:an?|one|two|three|several)\s+)?hundreds?(?:\s+and)?(?:[\s-]+(?:" + _TENS + "|" + _TEEN + "|" + _UNIT + r"))?"
            r"|(?:(?:a|a\s+few|several|many|two|three|four|five|six|seven)\s+)?dozens?"
            r"|" + _TENS + "|" + _TEEN + r")\b")
# 10 to 999,999. Never 365 (the product name), a year, a price, a percentage, a decimal, a version or part of a slug.
_DIGITS = (r"(?<![\w.,$/#-])(?<!windows )(?<!android )(?<!ios )(?<!version )(?<!section )(?<!article )(?<!tls )"
           r"(?!365\b)\d{2,3}(?:,\d{3})?(?![\w%]|[.,:/]\d)")
_ONE = r"(?:" + _DIGITS + "|" + _WORDNUM + ")"
_NUM = _ONE + r"(?:\s*(?:-|–|—|&ndash;|&mdash;|\bto\b|\band\b|\bor\b)\s*" + _ONE + r")?(?:\s*\+|[\s-]plus\b)?"
_QUAL = (r"(?:(?:\b(?:about|around|approximately|approx\.?|roughly|nearly|almost|over|well\s+over|under|more\s+than|less\s+than"
         r"|at\s+least|up\s+to|as\s+many\s+as|some|close\s+to|exactly|between|a\s+total\s+of|a\s+full|the\s+full"
         r"|all(?:\s+of)?(?:\s+the)?|~|≈))" + _GAP + r"|[~≈]\s*){0,4}")
_ADJ = (r"(?:security|cybersecurity|configuration|key|critical|important|automated|technical|individual|separate|different|distinct"
        r"|specific|single|unique|essential|core|relevant|applicable|recommended|published|documented|built-in|default|read-only"
        r"|best[- ]practice|microsoft(?:\s|&nbsp;)365|m365|office(?:\s|&nbsp;)365|google(?:\s|&nbsp;)workspace|workspace|tenant"
        r"|cisa|scuba(?:-aligned)?|baseline|policy|identity|cloud|email|e-mail|sharing|access|sign-in|authentication|mfa|device"
        r"|endpoint|user|account|app|application|admin|administrative|data|privacy|audit|exchange|entra|intune|defender|purview"
        r"|teams|sharepoint|onedrive|gmail|drive|completed|finished|performed|and|&amp;|&)")
_NOUN = r"(?:controls?|checks?|check-?points?|settings?|rules?|tests?|policies|configurations?|parameters?|safeguards?|benchmarks?|criteria)\b"
_NOUN_STRICT = _NOUN[:-3] + r"|items?|points?|things|signals?|attributes?)\b"
_AREA = r"(?:areas?|categories|domains)\b"
_OF = r"(?:of" + _GAP + r"(?:(?:the|our|its|these|those|your)" + _GAP + r")?(?:most" + _GAP + r")?)?"


def _count(noun):
    return re.compile(r"(?i)(?P<lead>" + _QUAL + r")(?P<num>" + _NUM + r")(?P<gap>" + _GAP + r")(?P<of>" + _OF + r")"
                      r"(?P<rest>(?:" + _ADJ + _GAP + r"){0,4}" + noun + r")(?P<tail>,?\s+(?:in\s+(?:all|total)|altogether)\b)?")


_COUNT, _COUNT_STRICT, _COUNT_AREA = _count(_NOUN), _count(_NOUN_STRICT), _count(_AREA)
# "an NN-control review", "our NN-point security check"
_HYPHEN = re.compile(r"(?i)(?P<art>\ban?\s+)?(?P<num>" + _ONE + r")-(?:control|check|setting|rule|policy|point|step)\s+"
                     r"(?=(?:[\w-]+\s+){0,3}(?:assessment|review|check|checklist|inspection|baseline|audit|scan|evaluation|report)\b)")
_HYPHEN_WORD = re.compile(r"[a-z\d]-(?:control|check|setting|rule|policy|point|step)\s")
# "NN of them follow the CISA SCuBA baselines"
_SCUBA = re.compile(r"(?i)(?P<lead>" + _QUAL + r")(?P<num>" + _NUM + r")(?=(?:" + _GAP + r"of" + _GAP + r"(?:them|these|those|which|(?:the|our|its)"
                    + _GAP + r"\w+))?(?:" + _GAP + r"(?:checks|controls|rules|settings|policies|are|were|also|directly|closely|that))*" + _GAP +
                    r"(?:align\w*|map\w*|correspond\w*|referenc\w*|cit\w+|based|come|match\w*|tied|follow\w*)\b[^.!?<\n]{0,50}\bscuba\b)")
# "Controls evaluated: NN"
_LABEL = re.compile(r"(?i)\b(?P<noun>(?:controls|checks|settings|rules|policies)(?:\s+(?:evaluated|checked|reviewed|assessed|covered"
                    r"|completed|tested|included))?)\s*(?::|=|–|—)\s*(?P<num>" + _QUAL + _NUM + r")")
_ONLY_NUMBER = re.compile(r"(?i)\W*" + _QUAL + _NUM + r"\W*")

# The figures older material used. Next to "controls", "checks" or "settings" they always meant one of the assessments.
_EARLIER = re.compile(r"(?i)\b(?:51|60|62|80|82|179|190|fifty[\s-]one|sixty|sixty[\s-]two|eighty)\b")
_NEAR = re.compile(r"(?i)\bassess|\bscuba\b|\b(?:microsoft|office)(?:\s|&nbsp;)365\b|\bm365\b|\bworkspace\b|\btenant\b")
_ABOUT_US = re.compile(r"(?i)\bassess(?:ment|ments|es|ed|ing)?\b|\bscuba\b|\b(?:we|our (?:team|engineers|review|checks?)|pro link(?: systems)?)\b"
                       r"[^.!?]{0,60}\b(?:check|review|evaluat|examin|inspect|test|look at)\w*")
# A published framework's own size ("NIST SP 800-171 has NNN requirements") is a public fact, not our coverage.
_OTHER = re.compile(r"(?i)\b(?:nist|cis|cmmc|iso|pci|hipaa|soc ?2|800-\d+|essential eight|secure score)\b")
# Where one passage ends and the next begins: a line, a block element or a string in structured data.
_EDGE = (r"\n|\\n|</?(?:p|li|ul|ol|div|section|h[1-6]|td|th|tr|br|dt|dd|summary|details|article|title|figcaption|blockquote|header|footer|nav|main"
         r"|script|button|label|form|meta|img|time)\b[^>]*>|\"\s*[,:}\]>]|[{\[,:=]\s*\"")
_BLOCK, _BREAK = re.compile(_EDGE), re.compile(r"[.!?](?=\s|<|\"|$)|" + _EDGE)


def _around(text, a, b, edge):
    left = max(0, a - 600)
    for m in edge.finditer(text, left, a):
        left = m.end()
    right = edge.search(text, b, b + 600)
    return text[left:right.start() if right else b + 600]


def _sentence(text, a, b):
    return _around(text, a, b, _BREAK)


def _is_claim(text, m, strict, about=False):
    if strict:
        return True
    if _EARLIER.search(m.group("num")) and (about or _NEAR.search(_around(text, m.start(), m.end(), _BLOCK))):
        return True
    s = _sentence(text, m.start(), m.end())
    if _OTHER.search(s):
        return False
    # "NN controls across your Google Workspace environment" is about coverage even without the word "assessment"; "Ten
    # Microsoft 365 checks, in the order an attacker meets them" is an ordinary heading.
    platform = _NEAR.search(s) and re.search(r"(?i)\bcontrols\b", m.group(0))
    return bool(_ABOUT_US.search(s) or platform)


def _is_area_claim(text, m, strict):
    """Areas: 13 is documented for the Microsoft 365 assessment. Any other count, or 13 said of Google Workspace, is not."""
    s = _sentence(text, m.start(), m.end())
    if not (strict or re.search(r"(?i)\bassess", s)):
        return False
    documented = re.fullmatch(r"(?i)13|thirteen", re.sub(r"<[^>]+>", "", m.group("num")).strip())
    return not documented or bool(re.search(r"(?i)\bgoogle(?:\s|&nbsp;)workspace\b", s) and not re.search(r"(?i)365", s))


def _matches(text, strict, about=False):
    text = text or ""
    low = text.lower()
    for m in (_COUNT_STRICT if strict else _COUNT).finditer(text):
        if _is_claim(text, m, strict, about):
            yield "count", m
    if strict or "assess" in low:
        for m in _COUNT_AREA.finditer(text):
            if _is_area_claim(text, m, strict):
                yield "count", m
    if _HYPHEN_WORD.search(low):
        for m in _HYPHEN.finditer(text):
            if _is_claim(text, m, strict, about):
                yield "hyphen", m
    if "scuba" in low:
        for m in _SCUBA.finditer(text):
            yield "scuba", m
    for m in _LABEL.finditer(text):
        if _is_claim(text, m, strict, about):
            yield "label", m


def find(text, strict=False):
    """Every numeric coverage claim, in the order the rules find them."""
    return [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", m.group(0))).strip() for _, m in _matches(text, strict)]


def find_all(obj, strict=False):
    """find() for every string in a dict or list, each judged on its own."""
    return [hit for s in _strings(obj) for hit in find(s, strict)]


def _strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, (list, tuple)):
        for v in obj:
            yield from _strings(v)
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings(v)


def _capital(text, m, word):
    """Keep the sentence's capital letter: 'About NN controls' and a claim that opens a line start with 'Key'."""
    first = re.search(r"[A-Za-z0-9]", re.sub(r"<[^>]+>", lambda t: " " * len(t.group(0)), m.group(0)))
    if first and first.group(0).isalpha():
        return word.capitalize() if first.group(0).isupper() else word
    before = re.sub(r"<[^>]+>", "", text[max(0, m.start() - 200):m.start()]).rstrip(" \t\"'“‘(")
    return word.capitalize() if not before or before[-1] in ".!?\n>:" and before[-1] != ":" else word


def _tags(s):
    return "".join(re.findall(r"</?[a-z][^<>]*>", s, re.I))


def _reword(text, kind, m):
    if kind == "count":
        rest = re.sub(r"(?i)\b(?:completed|finished|performed)" + _GAP, "", m.group("rest"))
        has_key = re.match(r"(?i)(?:<[^>]+>|\s)*key\b", rest)
        word = "" if has_key else _capital(text, m, "key")
        of = m.group("of") if re.search(r"(?i)\bmost\b", m.group("of")) else ""
        if of:                                   # "NN of the most important settings" -> "the most important settings"
            return _tags(m.group("lead") + m.group("num")) + re.sub(r"(?i)^of" + _GAP, "", of) + rest
        if has_key and _capital(text, m, "key") == "Key":
            rest = re.sub(r"(?i)\bkey\b", "Key", rest, count=1)
        gap = m.group("gap") if word else _tags(m.group("gap"))
        return _tags(m.group("lead")) + word + _tags(m.group("num")) + gap + _tags(m.group("of")) + rest
    if kind == "hyphen":
        if not m.group("art"):
            return ""
        nxt = text[m.end():m.end() + 1].lower()
        art = "an " if nxt in "aeio" else "a "
        return art.capitalize() if m.group("art")[0].isupper() else art
    if kind == "scuba":
        return _tags(m.group("lead")) + _capital(text, m, "many")
    return m.group("noun")                       # label: "Controls evaluated: NN" -> "Controls evaluated"


def scrub(text, strict=False, about=False):
    """The same text with every numeric coverage claim put into words. Text without a claim comes back unchanged. about=True:
    the text belongs to a post or article that speaks of an assessment, even if this piece of it does not say so."""
    if not isinstance(text, str) or not text:
        return text
    if strict and _ONLY_NUMBER.fullmatch(text):  # a slide label that is just the figure
        return "Key controls"
    for _ in range(200):                         # one claim at a time: rewording can only remove numbers, so this ends
        hit = next(iter(_matches(text, strict, about)), None)
        if hit is None:
            break
        kind, m = hit
        text = text[:m.start()] + _reword(text, kind, m) + text[m.end():]
    return text


def scrub_all(obj, strict=False, about=None):
    """scrub() for every string in a dict or list whose strings belong together. Web addresses are left alone."""
    if about is None:
        about = any(_NEAR.search(s) for s in _strings(obj))
    if isinstance(obj, str):
        return obj if re.match(r"https?://\S+$", obj) else scrub(obj, strict, about)
    if isinstance(obj, (list, tuple)):
        return [scrub_all(v, strict, about) for v in obj]
    if isinstance(obj, dict):
        return {k: scrub_all(v, strict, about) for k, v in obj.items()}
    return obj


def page_text(src):
    """The words of a page: visible text, structured data and the text attributes (descriptions, alt text, labels)."""
    src = re.sub(r"(?s)<!--.*?-->", " ", src)
    src = re.sub(r"(?is)<style\b.*?</style>", " ", src)
    src = re.sub(r"(?is)<script\b(?![^>]*ld\+json)[^>]*>.*?</script>", " ", src)
    attrs = "\n".join(re.findall(r'(?is)\b(?:content|alt|title|aria-label|placeholder)="([^"]*)"', src))
    src = re.sub(r"(?i)</?(?:p|li|ul|ol|div|section|h[1-6]|td|th|tr|br|dt|dd|summary|details|article|title|figcaption|blockquote|header|"
                 r"footer|nav|main|script|button|label|form)\b[^>]*>", "\n", src)
    return _html.unescape(re.sub(r"<[^>]+>", "", src) + "\n" + attrs)


# --------------------------------------------------------------------------------------------------------------------
# Examples. NN is filled in at run time, so the examples themselves never put a figure into this file.
# --------------------------------------------------------------------------------------------------------------------
_REWORDED = [   # (text, strict, expected)
    ("A Microsoft 365 security assessment reviews about NN settings across identity, email, sharing and devices.", False,
     "A Microsoft 365 security assessment reviews key settings across identity, email, sharing and devices."),
    ("About NN security controls across your Google Workspace environment.", False,
     "Key security controls across your Google Workspace environment."),
    ("One read-only assessment, NN controls, one report.", False, "One read-only assessment, key controls, one report."),
    ("<li>About <strong>NN</strong> security controls</li>", True, "<li><strong>Key</strong> security controls</li>"),
    ("Our assessment checks all NN controls and sorts what it finds.", False, "Our assessment checks key controls and sorts what it finds."),
    ("Order an NN-control assessment online.", True, "Order an assessment online."),
    ("We run an NN-point security review of your tenant.", True, "We run a security review of your tenant."),
    ("NN checks, one report.", True, "Key checks, one report."),
    ("More than NN configuration settings, read-only.", True, "Key configuration settings, read-only."),
    ("The assessment includes NN completed CISA SCuBA checks.", False, "The assessment includes key CISA SCuBA checks."),
    ("Many checks run, and NN of them align with the CISA SCuBA baselines.", False,
     "Many checks run, and many of them align with the CISA SCuBA baselines."),
    ("Of these, NN are aligned with CISA SCuBA.", False, "Of these, many are aligned with CISA SCuBA."),
    ("Our assessment covers the whole tenant, about NN controls in all.", True, "Our assessment covers the whole tenant, key controls."),
    ("Controls evaluated: NN", True, "Controls evaluated"),
    ("NN+", True, "Key controls"),
    ("The review looks at NN of the most important settings.", True, "The review looks at the most important settings."),
    ("The Google Workspace assessment covers NN areas.", False, "The Google Workspace assessment covers key areas."),
]
_UNCHANGED = [  # (text, strict)
    ("Key security controls across 13 areas of your Microsoft 365 environment, in one assessment.", True),
    ("We assess Microsoft 365 security settings and Windows 11 settings.", False),
    ("Built for organizations with 10 to 200 employees. A 30-minute call, no obligation.", True),
    ("Average ticket first-response time: 15 minutes. Serving Los Angeles since 1999.", True),
    ("NIST SP 800-171 lists 110 security requirements, and an assessment against it checks 110 controls.", False),
    ("Three settings worth checking this week in your assessment.", True),
    ("Ten Microsoft 365 checks, in the order an attacker meets them", False),
    ("12 Microsoft 365 settings most Los Angeles offices overlook.", False),
    ("2-Step Verification settings and a first-60-minutes checklist.", True),
    ("Trusted by 44 local offices. US-based team. Aligned with applicable CISA SCuBA baselines", True),
    ("Most of the controls we check correspond to a policy in the CISA SCuBA baselines.", True),
]


def selftest():
    bad = []
    for nn in ("80", "62", "51", "155", "eighty", "sixty-two"):
        for text, strict, want in _REWORDED:
            if text == "NN+" and not nn.isdigit():
                continue
            src = text.replace("NN", nn)
            got = scrub(src, strict)
            if src[:1].islower() and want[:1].isupper():       # "eighty checks, ..." opens a line without a capital letter
                want = want[0].lower() + want[1:]
            if got != want:
                bad.append(f"{src!r} became {got!r}, expected {want!r}")
            elif find(got, strict):
                bad.append(f"{got!r} still counts as a claim")
    article = {"title": "80 Settings That Quietly Drift", "summary": "What a Microsoft 365 assessment looks at."}
    if find_all(article) or scrub_all(article)["title"] != "Key Settings That Quietly Drift":
        bad.append("a headline must be judged with its article by scrub_all(), and on its own by find_all()")
    if scrub_all({"title": "The Firewall With 60 Rules Nobody Can Explain"})["title"] != "The Firewall With 60 Rules Nobody Can Explain":
        bad.append("a headline that has nothing to do with an assessment was changed")
    for text, strict in _UNCHANGED:
        if find(text, strict) or scrub(text, strict) != text:
            bad.append(f"{text!r} was changed to {scrub(text, strict)!r}")
    return bad


if __name__ == "__main__":
    problems = selftest()
    print("\n".join(problems) or "assessment_claims: all examples pass")
    raise SystemExit(1 if problems else 0)
