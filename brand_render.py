"""Branded graphics for social posts and share images, drawn in the 2026 website's design system.

One renderer for every image published outside the site: social cards and carousel slides, blog share cards
(og:image), Google Business Profile post images and the service-page share cards in og/. Templates are HTML/CSS
built from the site's own tokens (_shared.css :root), fonts (assets/fonts/*.woff2, embedded) and logo treatments,
screenshotted by headless Chrome, so an image and the page it promotes read as one brand:

  - ink #0b1a2b panels with a fine 60 px grid and corner ticks; white or mist #f3f5f8 light panels
  - Manrope 650 headlines with tight tracking (site hero h1); Inter for everything else
  - eyebrows: small uppercase Inter after a 28 x 2 amber rule (site .pl-eyebrow)
  - amber #d98a2b only as a thin rule or marker, never as a fill or as text
  - square-cornered buttons (site .btn-light / .btn-primary); hairline rules; no gradients, glows, shadows or pills
  - the logo in colour on light panels (site header) and solid white on ink (site footer)
  - the article's own line-art scene (assets/insights/<slug>.svg) or a category pattern (chrome/insight_art.py)

Chrome is found via $CHROME_BIN, PATH (google-chrome, chromium...) or the default install paths. GitHub's
ubuntu runners ship Google Chrome. When it is missing, `available()` is False and callers keep their older Pillow
renderers, so a missing browser never stops a post.

CLI:
  python brand_render.py check                          # Chrome found? fonts and logo readable?
  python brand_render.py blog-share <slug>|--all [--force]   # assets/insights/share/<slug>.jpg + <slug>-gbp.jpg
  python brand_render.py og-pages                       # og/*.png service-page share cards (same filenames)
"""
import base64
import functools
import hashlib
import html as _html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.abspath(__file__))

# Site tokens (_shared.css :root, 2026 redesign). Keep in step with the site, not with the older social palette.
INK = "#0b1a2b"
INK_2 = "#12263c"
NAVY = "#0b3d6b"
NAVY_DARK = "#08233f"
NAVY_LIGHT = "#1f5f97"
STEEL = "#4b6580"
ACCENT = "#d98a2b"
MIST = "#f3f5f8"
LINE = "#dde3ea"
TEXT = "#15202e"
MUTED = "#546273"

SITE = "prolinksystems.com"
PHONE = "1-800-890-6133"
SHARE_DIR = os.path.join("assets", "insights", "share")   # per-article share images, served from the site

# --------------------------------------------------------------------------------------------------------------------
# Chrome
# --------------------------------------------------------------------------------------------------------------------
_CHROME_CANDIDATES = (
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)


@functools.lru_cache(maxsize=1)
def chrome_path():
    env = os.environ.get("CHROME_BIN") or os.environ.get("CHROME_PATH")
    if env and os.path.exists(env):
        return env
    for c in _CHROME_CANDIDATES:
        p = (c if os.path.exists(c) else None) if os.path.isabs(c) else shutil.which(c)
        if p:
            return p
    return None


def available():
    """True when the branded renderer can run here. SOCIAL_RENDERER=legacy forces the old Pillow look."""
    if os.environ.get("SOCIAL_RENDERER", "").strip().lower() == "legacy":
        return False
    return chrome_path() is not None


def render(doc, width, height, out_path, quality=90):
    """Screenshot `doc` (a full HTML string) at width x height into out_path (.png or .jpg). Returns out_path."""
    chrome = chrome_path()
    if not chrome:
        raise RuntimeError("headless Chrome not found (set CHROME_BIN)")
    from PIL import Image
    out_path = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "card.html")
        with open(src, "w", encoding="utf-8") as f:
            f.write(doc)
        shot = os.path.join(tmp, "shot.png")
        cmd = [chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
               "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio",
               "--allow-file-access-from-files", f"--user-data-dir={os.path.join(tmp, 'profile')}",
               f"--window-size={width},{height}", "--virtual-time-budget=6000",
               "--run-all-compositor-stages-before-draw", f"--screenshot={shot}",
               "file:///" + src.replace("\\", "/").lstrip("/")]
        if sys.platform.startswith("linux"):
            cmd.insert(1, "--no-sandbox")
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        if r.returncode != 0 or not os.path.exists(shot):
            raise RuntimeError(f"Chrome screenshot failed (rc {r.returncode}): {(r.stderr or '')[-400:]}")
        im = Image.open(shot).convert("RGB")
        if im.size != (width, height):
            raise RuntimeError(f"Chrome returned {im.size}, expected {(width, height)}")
        if out_path.lower().endswith((".jpg", ".jpeg")):
            im.save(out_path, "JPEG", quality=quality, optimize=True, progressive=True)
        else:
            im.save(out_path, "PNG", optimize=True)
    return out_path


# --------------------------------------------------------------------------------------------------------------------
# Text
# --------------------------------------------------------------------------------------------------------------------
# The embedded woff2 files are the site's latin subsets: no arrows, check marks, stars or emoji. Those become
# inline SVG (ARROW) or are dropped, so no glyph ever falls back to a system font.
_DROP = re.compile("[\u2190-\u21ff\u2600-\u27bf\u2b00-\u2bff\U0001f000-\U0001faff\ufe0f\u200d]")


def clean(s):
    s = _DROP.sub("", str(s or ""))
    s = s.replace("ProLink", "Pro Link")
    return re.sub(r"\s+", " ", s).strip()


_WORD_HYPHEN = re.compile(r"(?<=\w)-(?=\w)")


def esc(s):
    """Escaped element text. A word joiner (U+2060, invisible, needs no glyph) after each in-word hyphen keeps
    'founder-led' on one line; Chrome would otherwise break after the hyphen when it balances a headline."""
    return _WORD_HYPHEN.sub("-⁠", _html.escape(clean(s), quote=True))


ARROW = ('<svg class="arr" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h16M13.5 6.5 19 12l-5.5 5.5" '
         'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/></svg>')


@functools.lru_cache(maxsize=None)
def _b64(rel):
    with open(os.path.join(ROOT, rel), "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


def _data_uri(path):
    ext = os.path.splitext(path)[1].lower().lstrip(".")
    mime = {"jpg": "jpeg", "jpeg": "jpeg", "png": "png", "webp": "webp"}.get(ext, "jpeg")
    with open(path, "rb") as f:
        return f"data:image/{mime};base64," + base64.b64encode(f.read()).decode("ascii")


def logo_img(height=40):
    return (f'<img class="logo" style="height:{height}px" src="data:image/png;base64,{_b64("logo.png")}" '
            f'alt="Pro Link Systems">')


# --------------------------------------------------------------------------------------------------------------------
# Page scaffolding
# --------------------------------------------------------------------------------------------------------------------
def base_css(width, height):
    return f"""
@font-face{{font-family:'Inter';font-style:normal;font-weight:400 700;
  src:url(data:font/woff2;base64,{_b64('assets/fonts/Inter-normal-latin.woff2')}) format('woff2')}}
@font-face{{font-family:'Manrope';font-style:normal;font-weight:200 800;
  src:url(data:font/woff2;base64,{_b64('assets/fonts/Manrope-normal-latin.woff2')}) format('woff2')}}
*{{box-sizing:border-box;margin:0;padding:0}}
html,body{{width:{width}px;height:{height}px;overflow:hidden;background:{INK};
  -webkit-font-smoothing:antialiased;text-rendering:geometricPrecision}}
body{{position:relative;font-family:Inter,system-ui,sans-serif;color:{TEXT}}}
.card{{position:absolute;inset:0;overflow:hidden}}
.g-ink{{background:{INK}}} .g-navy{{background:{NAVY}}} .g-navydark{{background:{NAVY_DARK}}}
.g-white{{background:#fff}} .g-mist{{background:{MIST}}}
.grid{{background-image:linear-gradient(rgba(255,255,255,.045) 1px,transparent 1px),
  linear-gradient(90deg,rgba(255,255,255,.045) 1px,transparent 1px);background-size:60px 60px;
  background-position:-1px -1px}}
.abs{{position:absolute}}
.eyebrow{{display:flex;align-items:center;gap:18px;font:600 var(--eb,22px)/1.2 Inter;letter-spacing:.16em;
  text-transform:uppercase;color:{STEEL};white-space:nowrap}}
.eyebrow::before{{content:"";width:var(--ebr,40px);height:3px;background:{ACCENT};flex:0 0 auto}}
.eyebrow.c{{justify-content:center}}
.dark .eyebrow{{color:rgba(255,255,255,.74)}}
.h{{font-family:Manrope,Inter,sans-serif;font-weight:650;letter-spacing:-.03em;line-height:1.06;color:{INK};
  text-wrap:balance}}
.dark .h{{color:#fff}}
.h.q{{font-weight:500;letter-spacing:-.018em;line-height:1.24}}
.lede{{font:400 var(--ld,30px)/1.45 Inter;color:{MUTED};text-wrap:pretty}}
.dark .lede{{color:rgba(255,255,255,.78)}}
.fig{{font-family:Manrope,Inter,sans-serif;font-weight:600;letter-spacing:-.045em;line-height:.92;color:{INK};
  white-space:nowrap}}
.dark .fig{{color:#fff}}
.btn{{display:inline-flex;align-items:center;gap:16px;font:600 var(--bt,27px)/1 Inter;letter-spacing:.01em;
  padding:24px 32px;border-radius:2px;border:1.5px solid transparent;white-space:nowrap}}
.btn .arr{{width:1.05em;height:1.05em;flex:0 0 auto}}
.btn-light{{background:#fff;color:{INK};border-color:#fff}}
.btn-navy{{background:{NAVY};color:#fff;border-color:{NAVY}}}
.btn-outline{{background:transparent;color:#fff;border-color:rgba(255,255,255,.5)}}
.logo{{display:block;width:auto}}
.dark .logo{{filter:brightness(0) invert(1);opacity:.94}}
.meta{{font:500 var(--mt,22px)/1.3 Inter;color:{MUTED};letter-spacing:.01em;white-space:nowrap}}
.dark .meta{{color:rgba(255,255,255,.62)}}
.rule{{height:1px;background:{LINE}}}
.dark .rule{{background:rgba(255,255,255,.14)}}
.foot{{display:flex;align-items:center;justify-content:space-between;gap:24px}}
.tick{{position:absolute;width:22px;height:22px}}
.tick::before,.tick::after{{content:"";position:absolute;background:rgba(255,255,255,.32)}}
.tick::before{{left:10px;top:0;width:1.5px;height:22px}} .tick::after{{left:0;top:10px;width:22px;height:1.5px}}
.art-panel{{position:absolute;overflow:hidden}}
.art-panel svg{{display:block;width:100%;height:100%}}
.art .content *{{vector-effect:non-scaling-stroke}}
.photo{{position:absolute;overflow:hidden;background:{INK_2}}}
.photo img{{width:100%;height:100%;object-fit:cover;display:block}}
.marks{{list-style:none}}
.marks li{{position:relative;padding:26px 0 26px 64px;border-top:1px solid {LINE};
  font:500 var(--li,36px)/1.3 Inter;color:{TEXT}}}
.marks li:last-child{{border-bottom:1px solid {LINE}}}
.marks li::before{{content:"";position:absolute;left:0;top:calc(26px + .62em);width:34px;height:3px;background:{ACCENT}}}
.count{{font:600 22px/1 Inter;letter-spacing:.14em;color:{STEEL}}}
.dark .count{{color:rgba(255,255,255,.6)}}
.prog{{position:absolute;height:3px;background:rgba(11,26,43,.1)}}
.dark .prog{{background:rgba(255,255,255,.14)}}
.prog i{{position:absolute;left:0;top:0;bottom:0;background:{ACCENT}}}
"""


# Fit order: art first (sets each scene's viewBox to frame the drawing), then text (shrinks [data-fit] blocks until
# they fit their box), then mark the page ready.
FIT_JS = """
<script>
function fitArt(){
  document.querySelectorAll('svg[data-fit-art]').forEach(function(svg){
    var g = svg.querySelector('g.content'); if(!g) return;
    var b; try { b = g.getBBox(); } catch(e) { return; }
    if(!b || !b.width || !b.height) return;
    var r = svg.getBoundingClientRect(); if(!r.width || !r.height) return;
    var A = r.width / r.height;
    var p = Math.max(b.width, b.height) * parseFloat(svg.getAttribute('data-pad') || '0.08');
    var w = b.width + 2*p, h = b.height + 2*p, minW = parseFloat(svg.getAttribute('data-min-w') || '0');
    if (w < minW) w = minW;
    if (w / h > A) h = w / A; else w = h * A;
    var cx = b.x + b.width/2, cy = b.y + b.height/2;
    var ay = svg.getAttribute('data-anchor');
    var y0 = cy - h/2;
    if (ay === 'bottom') y0 = b.y + b.height + p - h;
    if (ay === 'top') y0 = b.y - p;
    svg.setAttribute('viewBox', [cx - w/2, y0, w, h].map(function(v){return v.toFixed(1);}).join(' '));
  });
}
function fitText(){
  // one-line labels (eyebrows) shrink until they fit the width of their box
  document.querySelectorAll('.eyebrow').forEach(function(el){
    var box = el.parentElement.getBoundingClientRect().width || el.getBoundingClientRect().width;
    var fs = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > box + 1 && fs > 11) { fs -= 0.5; el.style.fontSize = fs + 'px'; }
  });
  document.querySelectorAll('[data-fit]').forEach(function(el){
    var maxH = parseFloat(el.getAttribute('data-fit-h')), min = parseFloat(el.getAttribute('data-fit-min') || '20');
    // without an explicit width, the element's own box is the limit (a long unbreakable word must not spill out)
    var maxW = parseFloat(el.getAttribute('data-fit-w') || '0') || el.clientWidth;
    var fs = parseFloat(getComputedStyle(el).fontSize);
    while ((el.scrollHeight > maxH + 1 || (maxW && el.scrollWidth > maxW + 1)) && fs > min) {
      fs -= 1; el.style.fontSize = fs + 'px';
    }
  });
}
function go(){ fitArt(); fitText(); document.body.setAttribute('data-ready', '1'); }
if (document.fonts && document.fonts.ready) { document.fonts.ready.then(go); } else { window.onload = go; }
</script>"""


def page(width, height, body, extra_css=""):
    return (f'<!doctype html><html><head><meta charset="utf-8"><style>{base_css(width, height)}{extra_css}'
            f'</style></head><body>{body}{FIT_JS}</body></html>')


def ticks(w, h, inset=30):
    pos = [(inset, inset), (w - inset - 22, inset), (inset, h - inset - 22), (w - inset - 22, h - inset - 22)]
    return "".join(f'<i class="tick" style="left:{x}px;top:{y}px"></i>' for x, y in pos)


# --------------------------------------------------------------------------------------------------------------------
# Line art: the article scenes (assets/insights/<slug>.svg, drawn by chrome/art_kit + art_scenes) and the category
# patterns (chrome/insight_art.py). Every scene shares one frame: a 1200 x 675 ink rect, a 60-unit grid and four
# corner ticks. prep_art() drops that frame, wraps the drawing in <g class="content"> and lets fitArt() frame the
# drawing itself in whatever panel shape a template needs, so a drawing is never cut off or stretched.
# --------------------------------------------------------------------------------------------------------------------
_FRAME_RECT = re.compile(r'<rect width="1200" height="675" fill="#0b1a2b"\s*/>')
_FRAME_GRID = re.compile(r'<path [^>]*stroke="rgba\(255,255,255,\.055\)"[^>]*/>')
_FRAME_TICK = re.compile(r'<path d="M\d+ \d+h16M\d+ \d+v16" stroke="rgba\(255,255,255,\.3\)" stroke-width="1"\s*/>')

# Social backlog theme -> the Insights category whose pattern family illustrates it.
THEME_CATEGORY = {
    "ai_governance": "Artificial Intelligence & Automation", "ai_threats": "Artificial Intelligence & Automation",
    "ai_opportunity": "Artificial Intelligence & Automation", "solutions": "Cybersecurity & Risk",
    "assessments": "Cybersecurity & Risk",
    "identity": "Cybersecurity & Risk", "m365_security": "Cybersecurity & Risk", "ransomware": "Cybersecurity & Risk",
    "soc_detection": "Cybersecurity & Risk", "network_edge": "Cybersecurity & Risk",
    "human_risk": "Cybersecurity & Risk", "third_party_risk": "Cybersecurity & Risk",
    "api_machine": "Cybersecurity & Risk",
    "exec_strategy": "Technology Leadership", "msp_change": "Technology Leadership",
    "productivity": "Technology Leadership", "creative_surprise": "Technology Leadership",
    "continuity": "Business Continuity",
    "compliance": "Governance & Compliance", "data_governance": "Governance & Compliance",
    "cloud_cost": "Cloud & Infrastructure", "hybrid_work": "Cloud & Infrastructure",
    "industry": "Industry Perspectives",
}


def category_for_theme(theme):
    return THEME_CATEGORY.get((theme or "").strip().lower(), "Technology Leadership")


def scene_svg(slug):
    """The article's published illustration, or None."""
    if not slug:
        return None
    p = os.path.join(ROOT, "assets", "insights", f"{slug}.svg")
    if not os.path.exists(p):
        return None
    with open(p, encoding="utf-8") as f:
        return f.read()


def pattern_svg(seed, category):
    """A category pattern from the Insights art system, seeded so the same post always gets the same drawing."""
    chrome_dir = os.path.join(ROOT, "chrome")
    if chrome_dir not in sys.path:
        sys.path.insert(0, chrome_dir)
    import insight_art
    return insight_art.art_svg(f"social-{seed}", category or "Technology Leadership")


def _grid_path(x0=-1200, x1=2400, y0=-1200, y1=1875, step=60):
    xs = "".join(f"M{x} {y0}V{y1}" for x in range(x0, x1 + 1, step))
    ys = "".join(f"M{x0} {y}H{x1}" for y in range(y0, y1 + 1, step))
    return xs + ys


def prep_art(svg, light=False, ground="#ffffff", stroke=1.0, min_w=600, pad=0.08, grid=True, anchor=None):
    m = re.match(r"\s*<svg\b[^>]*>(.*)</svg>\s*$", svg or "", re.S)
    inner = m.group(1) if m else (svg or "")
    inner = _FRAME_RECT.sub("", inner, count=1)
    inner = _FRAME_GRID.sub("", inner, count=1)
    inner = _FRAME_TICK.sub("", inner)
    if light:   # ink-on-light version of the same drawing
        inner = inner.replace("rgba(255,255,255,", "rgba(11,26,43,")
        inner = inner.replace('stroke="#fff"', f'stroke="{INK}"').replace('fill="#fff"', f'fill="{INK}"')
        inner = inner.replace('fill="#0b1a2b"', f'fill="{ground}"')
        inner = inner.replace("#e39a3d", ACCENT).replace("rgba(227,154,61,", "rgba(217,138,43,")
    if stroke != 1.0:
        inner = re.sub(r'stroke-width="([\d.]+)"', lambda mm: f'stroke-width="{float(mm.group(1)) * stroke:.2f}"',
                       inner)
    back = ""
    if not light:
        back = f'<rect x="-1200" y="-1200" width="3600" height="3075" fill="{INK}"/>'
        if grid:
            back += (f'<path d="{_grid_path()}" stroke="rgba(255,255,255,.05)" stroke-width="1" fill="none" '
                     f'vector-effect="non-scaling-stroke"/>')
    anchor_attr = f' data-anchor="{anchor}"' if anchor else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" class="art" viewBox="0 0 1200 675" '
            f'preserveAspectRatio="xMidYMid meet" data-fit-art data-min-w="{min_w}" data-pad="{pad}"{anchor_attr} '
            f'aria-hidden="true">{back}<g class="content">{inner}</g></svg>')


def art_for(slug=None, seed=None, category=None):
    """Raw SVG for a post: the linked article's own scene when there is one, else a category pattern."""
    return scene_svg(slug) or pattern_svg(seed or slug or "post", category)


# --------------------------------------------------------------------------------------------------------------------
# Blog share cards (og:image 1200 x 630) and Google Business Profile post images (1200 x 900)
# --------------------------------------------------------------------------------------------------------------------
def blog_share_html(title, eyebrow, slug=None, size=(1200, 630), label="insights", art=None):
    w, h = size
    raw = art or art_for(slug=slug, seed=slug, category=None)
    if h / w > 0.6:   # 4:3 (Google Business Profile): the scene on top, the headline below
        art_h = 456
        svg = prep_art(raw, stroke=1.25, min_w=760, pad=0.07)
        body = f"""<div class="card g-ink dark">
<div class="art-panel" style="left:0;top:0;width:{w}px;height:{art_h}px">{svg}</div>
<div class="abs" style="left:0;right:0;top:{art_h}px;height:1px;background:rgba(255,255,255,.12)"></div>
<div class="abs" style="left:76px;right:76px;top:{art_h + 58}px;--eb:19px"><div class="eyebrow">{esc(eyebrow)}</div>
<div class="h" style="margin-top:24px;font-size:58px" data-fit data-fit-h="232" data-fit-min="34">{esc(title)}</div></div>
<div class="abs foot" style="left:76px;right:76px;bottom:50px;--mt:20px">{logo_img(36)}<span class="meta">{SITE}/{esc(label)}</span></div>
</div>"""
    else:            # 1.91:1 (og:image): text left, the scene right, like the article header on the site
        art_w = 560
        svg = prep_art(raw, stroke=1.2, min_w=640, pad=0.08)
        text_w = w - art_w - 76 - 60
        body = f"""<div class="card g-ink dark">
<div class="art-panel" style="right:0;top:0;width:{art_w}px;height:{h}px;border-left:1px solid rgba(255,255,255,.12)">{svg}</div>
<div class="abs" style="left:76px;top:82px;width:{text_w}px;--eb:17px"><div class="eyebrow">{esc(eyebrow)}</div>
<div class="h" style="margin-top:26px;font-size:56px" data-fit data-fit-h="330" data-fit-min="32">{esc(title)}</div></div>
<div class="abs foot" style="left:76px;bottom:58px;width:{text_w}px;--mt:18px">{logo_img(34)}<span class="meta">{SITE}/{esc(label)}</span></div>
</div>"""
    return page(w, h, body)


def render_blog_share(slug, title, eyebrow, out_path, size=(1200, 630)):
    return render(blog_share_html(title, eyebrow, slug=slug, size=size), size[0], size[1], out_path, quality=88)


def share_paths(slug):
    """(og, gbp) repo-relative paths of an article's share images."""
    return (os.path.join(SHARE_DIR, f"{slug}.jpg").replace("\\", "/"),
            os.path.join(SHARE_DIR, f"{slug}-gbp.jpg").replace("\\", "/"))


def ensure_blog_share(slug, title, eyebrow, force=False):
    """Render an article's og + GBP share images if missing. Returns the og path (repo-relative) or None."""
    og, gbp = share_paths(slug)
    try:
        if force or not os.path.exists(os.path.join(ROOT, og)):
            render_blog_share(slug, title, eyebrow, os.path.join(ROOT, og), (1200, 630))
        if force or not os.path.exists(os.path.join(ROOT, gbp)):
            render_blog_share(slug, title, eyebrow, os.path.join(ROOT, gbp), (1200, 900))
    except Exception as e:  # never block publishing on artwork
        print(f"[brand_render] share image for {slug} not rendered: {e}", file=sys.stderr)
    return og if os.path.exists(os.path.join(ROOT, og)) else None


# --------------------------------------------------------------------------------------------------------------------
# Service-page share cards (og/*.png). Same filenames as before, so no page markup changes.
# --------------------------------------------------------------------------------------------------------------------
OG_PAGES = {
    # file: (eyebrow, headline, line, art seed, category)
    "homepage.png": ("Managed IT · Cybersecurity · Technology Strategy",
                     "Technology leadership for an increasingly complex world.",
                     "Independent and founder-led. Founded in Woodland Hills in 1999.", "home",
                     "Technology Leadership"),
    "services.png": ("Services", "Managed IT, cybersecurity and technology strategy under one accountable team.",
                     "For organizations with about 10 to 200 employees", "services", "Cloud & Infrastructure"),
    "managed-it-la.png": ("Managed IT · Los Angeles", "Managed IT Services in Los Angeles",
                          "Serving Los Angeles businesses from Woodland Hills since 1999", "managed-it-la",
                          "Technology Leadership"),
    "about.png": ("About Pro Link Systems", "Independent and founder-led since 1999.",
                  "Managed IT, cybersecurity and technology strategy from Woodland Hills", "about",
                  "Technology Leadership"),
    "ai-automation.png": ("AI & Automation", "Put AI to work with the guardrails in place.",
                          "AI and automation services for Los Angeles businesses", "ai",
                          "Artificial Intelligence & Automation"),
    "healthcare-it.png": ("Healthcare IT", "IT support for Los Angeles medical practices.",
                          "Managed IT and cybersecurity for healthcare organizations", "healthcare",
                          "Industry Perspectives"),
    "law-firm-it.png": ("Law Firm IT", "IT support for Los Angeles law firms.",
                        "Managed IT and cybersecurity for legal practices", "law", "Industry Perspectives"),
}


def og_page_html(eyebrow, headline, line, seed, category):
    w, h = 1200, 630
    svg = prep_art(pattern_svg(f"og-{seed}", category), stroke=1.2, min_w=640, pad=0.08)
    art_w = 520
    text_w = w - art_w - 76 - 60
    body = f"""<div class="card g-ink dark">
<div class="art-panel" style="right:0;top:0;width:{art_w}px;height:{h}px;border-left:1px solid rgba(255,255,255,.12)">{svg}</div>
<div class="abs" style="left:76px;top:82px;width:{text_w}px;--eb:16px"><div class="eyebrow">{esc(eyebrow)}</div>
<div class="h" style="margin-top:26px;font-size:60px" data-fit data-fit-h="300" data-fit-min="34">{esc(headline)}</div>
<div class="lede" style="--ld:22px;margin-top:24px">{esc(line)}</div></div>
<div class="abs foot" style="left:76px;bottom:58px;width:{text_w}px;--mt:18px">{logo_img(34)}<span class="meta">{SITE}</span></div>
</div>"""
    return page(w, h, body)


# --------------------------------------------------------------------------------------------------------------------
# Figures for the stat styles: verified facts only (editorial/verified_facts.json), worded as the site words them.
# The figure follows the post: first a fact the post itself cites (claims_audit FACT(Fxxx)), then an unambiguous
# keyword in the headline. With neither, the stat styles fall back to a figure-free layout instead of pairing the
# post with an unrelated number.
# --------------------------------------------------------------------------------------------------------------------
HERO_STATS = [
    # (fact id, figure, label, unambiguous headline keywords)
    ("F003", "15 min", "Average ticket first-response time", ("first-response", "first response")),
    ("F004", "90%", "First-contact resolution", ("first-contact", "first contact")),
    ("F001", "24/7", "Help desk for managed-services clients", ("24/7", "after hours", "after-hours")),
    ("F007", "Live", "Calls answered by our in-house team during business hours", ("answered live", "live answer")),
    ("F012", "1999", "Serving Los Angeles businesses from Woodland Hills", ("since 1999", "1999")),
]


def pick_stat(headline="", fact_ids=()):
    """(figure, label) for a post, or None. Only the post's LEAD fact (the first one it cites) can supply the
    figure: a post that leads with a figure-free fact (e.g. F013 tested backups) gets no number at all."""
    by_id = {s[0]: s for s in HERO_STATS}
    ids = [str(f).upper() for f in (fact_ids or ())]
    if ids:
        s = by_id.get(ids[0])
        return (s[1], s[2]) if s else None
    low = clean(headline).lower()
    for _, fig, label, kws in HERO_STATS:
        if any(k in low for k in kws):
            return fig, label
    return None


def cited_facts(claims_audit):
    """Fact ids a post cites, in order: 'FACT(F003): ...' -> ['F003']."""
    out = []
    for c in claims_audit or ():
        for fid in re.findall(r"\bF\d{3}\b", str(c)):
            if fid not in out:
                out.append(fid)
    return out


# --------------------------------------------------------------------------------------------------------------------
# Social cards (1080 x 1080). Same style names as social_graphic.STYLES; social_variety rotates them.
# --------------------------------------------------------------------------------------------------------------------
S = 1080
PAD = 88
CONTACT = f"{SITE} · {PHONE}"


def _foot(dark=True, left=PAD, right=PAD, bottom=72, contact=CONTACT, logo_h=46, rule=True):
    r = (f'<div class="abs rule" style="left:{left}px;right:{right}px;bottom:{bottom + logo_h + 34}px"></div>'
         if rule else "")
    return (f'{r}<div class="abs foot" style="left:{left}px;right:{right}px;bottom:{bottom}px">'
            f'{logo_img(logo_h)}<span class="meta">{esc(contact)}</span></div>')


def _cta(label, cls, left=PAD, bottom=212, center=False):
    if not clean(label):
        return ""
    pos = f"left:0;right:0;display:flex;justify-content:center" if center else f"left:{left}px"
    return f'<div class="abs" style="{pos};bottom:{bottom}px"><span class="btn {cls}">{esc(label)}{ARROW}</span></div>'


def _card_bold_type(d):
    return f"""<div class="card g-ink grid dark">{ticks(S, S)}
<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(d['kicker'])}</div></div>
<div class="abs h" style="left:{PAD}px;top:188px;width:880px;font-size:100px" data-fit data-fit-h="520" data-fit-min="52">{esc(d['headline'])}</div>
{_cta(d['cta'], 'btn-light')}{_foot(True)}</div>"""


def _card_navy(d):   # the former gold "bright_accent": the site's brighter navy ground
    art = prep_art(art_for(d.get("art_slug"), d.get("seed"), d.get("category")), stroke=1.3, min_w=700,
                   pad=0.06, grid=False, anchor="bottom")
    return f"""<div class="card g-navy dark">
<div class="art-panel" style="left:470px;right:40px;bottom:170px;height:300px;opacity:.6">{art.replace(f'fill="{INK}"', f'fill="{NAVY}"', 1)}</div>
<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(d['kicker'])}</div></div>
<div class="abs h" style="left:{PAD}px;top:188px;width:880px;font-size:92px" data-fit data-fit-h="400" data-fit-min="50">{esc(d['headline'])}</div>
{_cta(d['cta'], 'btn-light')}{_foot(True)}</div>"""


def _card_stat(d, light=False):
    value, label = d["stat"]
    g = "g-mist" if light else "g-ink grid"
    return f"""<div class="card {g} {'' if light else 'dark'}">{'' if light else ticks(S, S)}
<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(d['kicker'] or 'By the numbers')}</div></div>
<div class="abs fig" style="left:{PAD - 8}px;top:190px;font-size:290px" data-fit data-fit-h="300" data-fit-w="{S - 2 * PAD + 16}" data-fit-min="120">{esc(value)}</div>
<div class="abs" style="left:{PAD}px;top:512px;width:64px;height:3px;background:{ACCENT}"></div>
<div class="abs lede" style="left:{PAD}px;top:544px;width:860px;--ld:34px">{esc(label)}</div>
<div class="abs h" style="left:{PAD}px;top:650px;width:880px;font-size:52px" data-fit data-fit-h="170" data-fit-min="34">{esc(d['headline'])}</div>
{_foot(not light)}</div>"""


def _card_quote(d):
    # the amber rule is the quote block's own left border, so it is always exactly as tall as the quote;
    # the block sits centred in the space between the eyebrow and the button
    return f"""<div class="card g-ink grid dark">{ticks(S, S)}
<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(d['kicker'])}</div></div>
<div class="abs" style="left:{PAD}px;right:{PAD}px;top:170px;bottom:330px;display:flex;align-items:center">
<div class="h q" style="border-left:4px solid {ACCENT};padding:6px 0 10px 48px;font-size:80px;max-width:880px" data-fit data-fit-h="560" data-fit-min="44">{esc(d['headline'])}</div></div>
{_cta(d['cta'], 'btn-outline', left=PAD + 52)}{_foot(True)}</div>"""


def _card_tip_banner(d):
    return f"""<div class="card g-white">
<div class="abs g-ink grid dark" style="left:0;top:0;right:0;height:250px">
  <div class="abs" style="left:{PAD}px;top:72px">{logo_img(46)}</div>
  <div class="abs" style="left:{PAD}px;top:168px"><div class="eyebrow">{esc(d['kicker'] or 'Quick tip')}</div></div>
</div>
<div class="abs h" style="left:{PAD}px;top:318px;width:880px;font-size:90px" data-fit data-fit-h="420" data-fit-min="48">{esc(d['headline'])}</div>
{_cta(d['cta'], 'btn-navy', bottom=172)}
<div class="abs rule" style="left:{PAD}px;right:{PAD}px;bottom:118px"></div>
<div class="abs meta" style="left:{PAD}px;bottom:66px">{esc(CONTACT)}</div></div>"""


def _card_illustrative(d):
    art = prep_art(art_for(d.get("art_slug"), d.get("seed"), d.get("category")), light=True, ground=MIST,
                   stroke=1.4, min_w=700, pad=0.06)
    return f"""<div class="card g-mist">
<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(d['kicker'])}</div></div>
<div class="abs h" style="left:{PAD}px;top:186px;width:880px;font-size:82px" data-fit data-fit-h="290" data-fit-min="46">{esc(d['headline'])}</div>
<div class="art-panel" style="left:{PAD}px;right:{PAD}px;top:500px;height:360px;border-top:1px solid {LINE};border-bottom:1px solid {LINE}">{art}</div>
<div class="abs foot" style="left:{PAD}px;right:{PAD}px;bottom:68px">{logo_img(46)}<span class="meta">{esc(CONTACT)}</span></div></div>"""


def _card_checklist(d):
    items = [clean(i) for i in (d.get("items") or []) if clean(i)][:4]
    if not items:
        return _card_editorial_light(d)
    lis = "".join(f"<li>{esc(i)}</li>" for i in items)
    return f"""<div class="card g-white">
<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(d['kicker'] or 'Checklist')}</div></div>
<div class="abs h" style="left:{PAD}px;top:180px;width:880px;font-size:70px" data-fit data-fit-h="160" data-fit-min="40">{esc(d['headline'])}</div>
<div class="abs" style="left:{PAD}px;right:{PAD}px;top:372px;height:470px" ><ul class="marks" data-fit data-fit-h="470" data-fit-min="24" style="--li:36px;font-size:36px">{lis}</ul></div>
{_foot(False, rule=False)}</div>"""


def _card_editorial_light(d):
    return f"""<div class="card g-white">
<div class="abs" style="left:0;right:0;top:150px"><div class="eyebrow c">{esc(d['kicker'])}</div></div>
<div class="abs h" style="left:110px;right:110px;top:236px;text-align:center;font-size:92px" data-fit data-fit-h="460" data-fit-min="48">{esc(d['headline'])}</div>
{_cta(d['cta'], 'btn-navy', center=True, bottom=218)}
<div class="abs rule" style="left:{PAD}px;right:{PAD}px;bottom:150px"></div>
<div class="abs" style="left:0;right:0;bottom:70px;display:flex;justify-content:center;align-items:center;gap:28px">{logo_img(44)}<span class="meta">{esc(CONTACT)}</span></div></div>"""


def _card_split(d):
    art = prep_art(art_for(d.get("art_slug"), d.get("seed"), d.get("category")), stroke=1.3, min_w=520, pad=0.08)
    lw = 584
    return f"""<div class="card g-white">
<div class="art-panel" style="left:{lw}px;right:0;top:0;bottom:0">{art}</div>
<div class="abs" style="left:{PAD - 18}px;top:104px;--eb:20px"><div class="eyebrow">{esc(d['kicker'])}</div></div>
<div class="abs h" style="left:{PAD - 18}px;top:180px;width:{lw - PAD - 30}px;font-size:74px" data-fit data-fit-h="560" data-fit-min="40">{esc(d['headline'])}</div>
{_cta(d['cta'], 'btn-navy', left=PAD - 18, bottom=196)}
<div class="abs" style="left:{PAD - 18}px;bottom:72px;width:{lw - PAD - 30}px">{logo_img(40)}<div class="meta" style="margin-top:14px;--mt:20px">{SITE}</div></div></div>"""


def _card_photo(d, light=False):
    photo = d.get("photo_path")
    if not photo or not os.path.exists(photo):
        return _card_bold_type(d)
    fx, fy = d.get("photo_focal") or (0.5, 0.45)
    ph = 610
    g, dk = ("g-white", "") if light else ("g-ink", "dark")
    return f"""<div class="card {g} {dk}">
<div class="photo" style="left:0;top:0;right:0;height:{ph}px"><img src="{_data_uri(photo)}" alt="" style="object-position:{fx * 100:.0f}% {fy * 100:.0f}%"></div>
<div class="abs" style="left:{PAD}px;top:{ph + 50}px"><div class="eyebrow">{esc(d['kicker'])}</div></div>
<div class="abs h" style="left:{PAD}px;top:{ph + 112}px;width:900px;font-size:62px" data-fit data-fit-h="150" data-fit-min="36">{esc(d['headline'])}</div>
<div class="abs foot" style="left:{PAD}px;right:{PAD}px;bottom:58px">{logo_img(42)}<span class="meta">{esc(CONTACT)}</span></div></div>"""


SOCIAL_STYLES = {
    "bold_type": _card_bold_type,
    "stat": lambda d: _card_stat(d, light=False),
    "quote": _card_quote,
    "bright_accent": _card_navy,
    "tip_banner": _card_tip_banner,
    "illustrative": _card_illustrative,
    "checklist": _card_checklist,
    "editorial_light": _card_editorial_light,
    "stat_hero_light": lambda d: _card_stat(d, light=True),
    "split": _card_split,
    "photo": lambda d: _card_photo(d, light=False),
    "photo_light": lambda d: _card_photo(d, light=True),
}


def social_card_html(style, headline, kicker, cta, stat=None, items=None, photo_path=None, photo_focal=None,
                     art_slug=None, seed=None, category=None, alt_kicker=None):
    d = {"headline": headline, "kicker": kicker or "", "cta": cta or "", "stat": stat,
         "items": items, "photo_path": photo_path, "photo_focal": photo_focal, "art_slug": art_slug,
         "seed": seed or hashlib.sha1(clean(headline).encode("utf-8")).hexdigest()[:10], "category": category}
    if style in ("stat", "stat_hero_light") and not stat:
        style = "bold_type" if style == "stat" else "editorial_light"   # no verified figure fits this post
        if clean(d["kicker"]).lower() == "by the numbers":
            d["kicker"] = alt_kicker or "Insight"
    body = SOCIAL_STYLES.get(style, _card_bold_type)(d)
    return page(S, S, body)


def render_social_card(style, headline, kicker, cta, out_path, **kw):
    return render(social_card_html(style, headline, kicker, cta, **kw), S, S, out_path)


# --------------------------------------------------------------------------------------------------------------------
# Carousel slides (1080 x 1350)
# --------------------------------------------------------------------------------------------------------------------
CW, CH = 1080, 1350


def _slide_chrome(idx, total, dark):
    pct = 100.0 * idx / max(total, 1)
    return (f'<div class="abs count" style="right:{PAD}px;top:104px">{idx:02d} / {total:02d}</div>'
            f'<div class="prog" style="left:0;right:0;bottom:0"><i style="width:{pct:.1f}%"></i></div>')


def _stack(headline, body, h_size, b_size, h_max, b_max, dark, top=196):
    """Headline, a short amber rule and the body, stacked in reading order so the body always sits right under
    the headline whatever its length."""
    rule_and_body = ""
    if clean(body):
        color = "" if dark else f";color:{TEXT}"
        rule_and_body = (f'<div style="width:64px;height:3px;background:{ACCENT};margin:48px 0 34px"></div>'
                         f'<div class="lede" style="--ld:{b_size}px;font-size:{b_size}px{color}" data-fit '
                         f'data-fit-h="{b_max}" data-fit-min="24">{esc(body)}</div>')
    return (f'<div class="abs" style="left:{PAD}px;top:{top}px;width:880px">'
            f'<div class="h" style="font-size:{h_size}px" data-fit data-fit-h="{h_max}" data-fit-min="40">'
            f'{esc(headline)}</div>{rule_and_body}</div>')


def slide_html(spec, idx, total, variant="bold", art_slug=None, seed=None, category=None, stat=None):
    role = (spec.get("role") or "content").lower()
    kicker, headline = spec.get("kicker") or "", spec.get("headline") or ""
    body, footer = spec.get("body") or "", spec.get("footer") or ""
    eb = f'<div class="abs" style="left:{PAD}px;top:104px"><div class="eyebrow">{esc(kicker)}</div></div>' if clean(kicker) else ""
    foot_dark = (f'<div class="abs rule" style="left:{PAD}px;right:{PAD}px;bottom:150px"></div>'
                 f'<div class="abs foot" style="left:{PAD}px;right:{PAD}px;bottom:72px">{logo_img(44)}'
                 f'<span class="meta">{SITE}</span></div>')
    src = f'<div class="abs meta" style="left:{PAD}px;right:{PAD}px;bottom:182px;white-space:normal;--mt:22px">{esc(footer)}</div>' if clean(footer) else ""

    if role == "hook":
        v = (variant or "bold").lower()
        if v == "stat" and stat:
            inner = (f'<div class="abs fig" style="left:{PAD - 8}px;top:240px;font-size:300px" data-fit data-fit-h="310" '
                     f'data-fit-w="{CW - 2 * PAD + 16}" data-fit-min="120">{esc(stat[0])}</div>'
                     f'<div class="abs" style="left:{PAD}px;top:580px;width:64px;height:3px;background:{ACCENT}"></div>'
                     f'<div class="abs h" style="left:{PAD}px;top:630px;width:880px;font-size:80px" data-fit data-fit-h="420" data-fit-min="44">{esc(headline)}</div>')
        elif v == "quote":
            inner = (f'<div class="abs" style="left:{PAD}px;top:262px;width:4px;height:560px;background:{ACCENT}"></div>'
                     f'<div class="abs h q" style="left:{PAD + 52}px;top:250px;width:830px;font-size:88px" data-fit data-fit-h="600" data-fit-min="48">{esc(headline)}</div>')
        elif v in ("arc", "photo", "illustrative"):
            art = prep_art(art_for(art_slug, seed, category), stroke=1.35, min_w=640, pad=0.06, grid=False,
                           anchor="bottom")
            inner = (f'<div class="art-panel" style="left:0;right:0;top:720px;height:430px">{art}</div>'
                     f'<div class="abs h" style="left:{PAD}px;top:200px;width:880px;font-size:100px" data-fit data-fit-h="480" data-fit-min="52">{esc(headline)}</div>')
        else:
            inner = (f'<div class="abs h" style="left:{PAD}px;top:240px;width:880px;font-size:112px" data-fit data-fit-h="700" data-fit-min="56">{esc(headline)}</div>')
        ground = "g-navydark" if v == "gold" else "g-ink grid"
        return page(CW, CH, f'<div class="card {ground} dark">{ticks(CW, CH)}{eb}{inner}{_slide_chrome(idx, total, True)}{foot_dark}</div>')

    if role in ("takeaway", "cta"):
        ground = "g-ink grid" if role == "takeaway" else "g-navydark"
        hfs = 84 if role == "takeaway" else 90
        inner = _stack(headline, body, hfs, 40, h_max=430 if clean(body) else 700, b_max=300 if role == "cta" else 380,
                       dark=True)
        if role == "cta":
            inner += (f'<div class="abs" style="left:{PAD}px;bottom:200px;display:flex;gap:18px">'
                      f'<span class="btn btn-light">{SITE}{ARROW}</span><span class="btn btn-outline">{PHONE}</span></div>')
        return page(CW, CH, f'<div class="card {ground} dark">{ticks(CW, CH)}{eb}{inner}{src}{_slide_chrome(idx, total, True)}{foot_dark}</div>')

    # content slides alternate white and mist for rhythm
    ground = "g-white" if idx % 2 == 0 else "g-mist"
    # sizes chosen for a phone: 1080 px renders about 390 pt wide, so 42 px body text reads at about 15 pt
    inner = _stack(headline, body, 80, 42, h_max=400 if clean(body) else 760,
                   b_max=440 - (60 if clean(footer) else 0), dark=False)
    foot_light = (f'<div class="abs rule" style="left:{PAD}px;right:{PAD}px;bottom:150px"></div>'
                  f'<div class="abs foot" style="left:{PAD}px;right:{PAD}px;bottom:72px">{logo_img(44)}'
                  f'<span class="meta">{SITE}</span></div>')
    return page(CW, CH, f'<div class="card {ground}">{eb}{inner}{src}{_slide_chrome(idx, total, False)}{foot_light}</div>')


def render_slide(spec, idx, total, out_path, **kw):
    return render(slide_html(spec, idx, total, **kw), CW, CH, out_path)


# --------------------------------------------------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------------------------------------------------
def _registry():
    with open(os.path.join(ROOT, "editorial", "blog_registry.json"), encoding="utf-8") as f:
        reg = json.load(f)
    posts = reg.get("posts") if isinstance(reg, dict) else reg
    if isinstance(posts, dict):
        return [dict(v, slug=k) for k, v in posts.items()]
    return list(posts or [])


def _post_slug(p):
    return p.get("slug") or os.path.splitext(os.path.basename(str(p.get("file") or p.get("url") or "")))[0]


def main(argv):
    if not argv or argv[0] == "check":
        print("chrome:", chrome_path() or "NOT FOUND")
        for rel in ("assets/fonts/Inter-normal-latin.woff2", "assets/fonts/Manrope-normal-latin.woff2", "logo.png"):
            print(rel, "ok" if os.path.exists(os.path.join(ROOT, rel)) else "MISSING")
        return 0 if available() else 1
    if argv[0] == "blog-share":
        force = "--force" in argv
        want = [a for a in argv[1:] if not a.startswith("--")]
        posts = _registry()
        if "--all" not in argv:
            posts = [p for p in posts if _post_slug(p) in want]
        n = 0
        for p in posts:
            slug = _post_slug(p)
            if not scene_svg(slug):
                print("no scene for", slug, "- skipped")
                continue
            title = p.get("title") or slug
            eyebrow = p.get("category") or "Insights"
            if ensure_blog_share(slug, title, eyebrow, force=force):
                n += 1
                print("ok", slug)
        print(n, "articles have share images")
        return 0
    if argv[0] == "og-pages":
        for name, (eb, head, line, seed, cat) in OG_PAGES.items():
            out = os.path.join(ROOT, "og", name)
            print(render(og_page_html(eb, head, line, seed, cat), 1200, 630, out))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
