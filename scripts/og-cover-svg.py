#!/usr/bin/env python3
"""
Draw the site's own preview card as an SVG: `scripts/og-cover.svg`.

    python3 scripts/og-cover-svg.py            # writes scripts/og-cover.svg
    node scripts/make-og-cover.mjs             # rasterises it to public/og-cover.jpg

Why a script instead of a hand-drawn file or a stock image:

* **The type is outlined.** `sharp` rasterises SVG with librsvg, which picks
  whatever font the build host happens to have — this sandbox falls back to
  DejaVu, a Cloudflare build image may have nothing at all. So every glyph is
  converted to path data from the SAME Inter variable font the site ships
  (`@fontsource-variable/inter`, weight 800, tracking -0.035em, exactly the
  `BrandLogo` treatment). The output is identical on every machine.
* **No URL is printed on it.** This build is reachable at the domain, at
  `*.pages.dev` and under a GitHub Pages sub-path; a hostname baked into a
  committed JPEG is one more thing that can go stale, and chat apps already
  show the host next to the card. Everything about the card that is not the
  brand would rot.
* **Nothing in it is a claim about size.** No clip counts, no "new daily":
  numbers that a build cannot verify do not belong in an asset that is indexed.
  The tagline is the site's own `og:description`, so the image and the text
  under it agree.
* **It stays SFW on purpose.** This one image is what a phone shows in a
  preview for the whole site, in any context, including a work Slack.

Requires (dev only, not a runtime dependency): `pip install fonttools brotli`.
`brotli` is needed to read the .woff2, `fonttools` to instance the weight and
read the outlines. If they are missing this script says so and exits non-zero;
the committed SVG stays valid, so nothing else breaks.
"""
import os
import sys

W = 1200
H = 630

# ---- palette: the dark-theme tokens from src/index.css, and the brand
# ---- gradient from public/favicon.svg / BrandLogo.tsx.
BG = "#0b0b0d"
INK = "#f4f4f5"
MUTED = "#9c9ca6"
SOFT = "#6f6f79"
BRAND_500 = "#f43f5e"
BRAND_700 = "#be123c"
LINE = "#2a2a2f"

try:
    from fontTools import ttLib
    from fontTools.pens.svgPathPen import SVGPathPen
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
except ImportError:  # pragma: no cover - developer environment problem
    sys.stderr.write(
        "need fonttools + brotli to outline the type:\n"
        "    python3 -m pip install fonttools brotli\n"
    )
    sys.exit(2)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

FONTS = [
    os.path.join(ROOT, "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"),
]


def load_font(weight=800):
    for path in FONTS:
        if not os.path.exists(path):
            continue
        font = TTFont(path)
        if "fvar" in font:
            font = instancer.instantiateVariableFont(font, {"wght": weight}, inplace=False)
        return font
    sys.stderr.write("no Inter .woff2 found (looked in: %s)\n" % ", ".join(FONTS))
    sys.stderr.write("run `npm install` first — @fontsource-variable/inter is a site dependency.\n")
    sys.exit(2)


class Shaper:
    """Text -> one path per glyph, positioned by the font's own advances."""

    def __init__(self, font):
        self.font = font
        self.cmap = font.getBestCmap()
        self.upem = font["head"].unitsPerEm
        self.hmtx = font["hmtx"].metrics
        self.glyphs = font.getGlyphSet()
        try:
            self.name = font["name"].getDebugName(1) or "?"
        except Exception:
            self.name = "Inter"

    def run(self, text, size, x, baseline, tracking_em=0.0):
        """Return a list of (translate_x, translate_y, scale, path_data)."""
        out = []
        cursor = x
        scale = size / self.upem
        tracking = tracking_em * size
        for ch in text:
            if ch == " ":
                cursor += self.hmtx.get("space", (self.upem * 0.28,))[0] * scale + tracking
                continue
            glyph_name = self.cmap.get(ord(ch))
            if glyph_name is None:
                sys.stderr.write("glyph missing for %r in %s\n" % (ch, self.name))
                continue
            pen = SVGPathPen(self.glyphs)
            self.glyphs[glyph_name].draw(pen)
            d = pen.getCommands()
            if d and d.strip():
                out.append((cursor, baseline, scale, d))
            cursor += self.hmtx.get(glyph_name, (self.upem * 0.5,))[0] * scale + tracking
        return out

    def width(self, text, size, tracking_em=0.0):
        total = 0.0
        scale = size / self.upem
        for ch in text:
            name = "space" if ch == " " else self.cmap.get(ord(ch))
            total += self.hmtx.get(name, (self.upem * 0.5,))[0] * scale + tracking_em * size
        return total


def paths(sh, text, size, x, baseline, tracking=0.0, fill=INK, key=None):
    body = []
    for (px, py, s, d) in sh.run(text, size, x, baseline, tracking):
        # Font y is up; SVG y is down.
        body.append(
            '<path transform="translate(%s %s) scale(%s %s)" d="%s"/>'
            % (fmt(px), fmt(py), fmt(s), fmt(-s), d)
        )
    tag = ' id="%s"' % key if key else ""
    return '<g%s fill="%s">%s</g>' % (tag, fill, "".join(body))


def fmt(n):
    return ("%.4f" % n).rstrip("0").rstrip(".")


# ---------------------------------------------------------------- composition
#
#  A four-band layout, left-aligned on an 84 px margin, with an asymmetric
#  "clip wall" on the right:
#
#    118   brand tile (84x84)
#    320   wordmark baseline, Inter 800 / 104 px / -0.035em  == BrandLogo
#    408   tagline, two lines at 31 px (the site's own og:description)
#    496   "18+ only" pill
#          + 2x2 video grid on the right, hairline + corner mark
#
sh = Shaper(load_font(800))
M = 84                      # left margin
WORDS = "AmateurBae"
# 104 px fitted "AfterDark" (9 glyphs) to the same left column; the new word is 10 glyphs, so at
# 104 the final "e" lands on the tile wall at x=700. 96 px keeps the wordmark clear of it.
WORDMARK = 96
TRACK = -0.035

word_w = sh.width(WORDS, WORDMARK, TRACK)
word_paths = paths(sh, WORDS, WORDMARK, M, 320, TRACK, INK)

TAG = [
    "Every clip has its own page, with its",
    "own thumbnail and its caption.",
]
tag_paths = "".join(
    paths(sh, line, 31, M, 408 + i * 44, 0.0, MUTED) for i, line in enumerate(TAG)
)

BADGE = "18+ only"
badge_w = sh.width(BADGE, 21, 0.06)
badge_paths = paths(sh, BADGE, 21, M + 28, 522, 0.06, "#ffffff")

# No corner mark and no hostname: the wordmark already signs the card, and a
# domain baked into a JPEG is one more thing that can go stale between hosts.

# The clip wall: one tall tile and two stacked, 20 px gutters, 60 px from the
# right edge. Abstract on purpose — the card is shown in family-safe places.
TILES = [(700, 120, 210, 460), (930, 120, 210, 220), (930, 360, 210, 220)]
wall = []
for (tx, ty, tw, th) in TILES:
    wall.append(
        '<rect x="%d" y="%d" width="%d" height="%d" rx="28" fill="url(#tile)"/>'
        % (tx, ty, tw, th)
    )
    wall.append(
        '<rect x="%d" y="%d" width="%d" height="%d" rx="28" fill="none" '
        'stroke="%s" stroke-opacity="0.24" stroke-width="2"/>' % (tx, ty, tw, th, BRAND_500)
    )
    cx, cy = tx + tw / 2, ty + th / 2
    wall.append(
        '<path d="M%s %s L%s %s L%s %s Z" fill="#ffffff" fill-opacity="0.5"/>'
        % (fmt(cx - 15), fmt(cy - 23), fmt(cx + 23), fmt(cy), fmt(cx - 15), fmt(cy + 23))
    )
    # scrubber: a track plus a brand-filled stub, the thing that makes a rounded
    # rectangle read as "a video" without drawing a fake frame.
    wall.append(
        '<rect x="%d" y="%d" width="%d" height="4" rx="2" fill="#ffffff" fill-opacity="0.14"/>'
        % (tx + 20, ty + th - 26, tw - 40)
    )
    wall.append(
        '<rect x="%d" y="%d" width="%d" height="4" rx="2" fill="%s" fill-opacity="0.85"/>'
        % (tx + 20, ty + th - 26, int((tw - 40) * 0.34), BRAND_500)
    )

TILE = 84
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
  <!--
    GENERATED by scripts/og-cover-svg.py — edit that script, not this file.
    scripts/make-og-cover.mjs rasterises this into public/og-cover.jpg.
    All type is outlined from Inter 800, so the render does not depend on any
    font being installed on the machine that builds it.
  -->
  <defs>
    <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{BRAND_500}"/>
      <stop offset="1" stop-color="{BRAND_700}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.8" cy="0.14" r="0.9">
      <stop offset="0" stop-color="{BRAND_700}" stop-opacity="0.5"/>
      <stop offset="0.5" stop-color="{BRAND_700}" stop-opacity="0.12"/>
      <stop offset="1" stop-color="{BRAND_700}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="tile" x1="0.1" y1="0" x2="0.7" y2="1">
      <stop offset="0" stop-color="#1e1e22"/>
      <stop offset="1" stop-color="#101013"/>
    </linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="{BRAND_700}" stop-opacity="0"/>
      <stop offset="1" stop-color="{BRAND_700}" stop-opacity="0.09"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="{BRAND_500}" stop-opacity="0.95"/>
      <stop offset="0.6" stop-color="{BRAND_700}" stop-opacity="0.5"/>
      <stop offset="1" stop-color="{BRAND_700}" stop-opacity="0"/>
    </linearGradient>
  </defs>

  <rect width="{W}" height="{H}" fill="{BG}"/>
  <rect width="{W}" height="{H}" fill="url(#glow)"/>
  <rect x="0" y="0" width="{W}" height="6" fill="url(#sheen)"/>
  <rect x="0" y="{H - 150}" width="{W}" height="150" fill="url(#floor)"/>

  {"".join(wall)}

  <!-- brand tile: the favicon mark at card scale -->
  <rect x="{M}" y="118" width="{TILE}" height="{TILE}" rx="{fmt(TILE * 0.29)}" fill="url(#brand)"/>
  <path d="M{M + 32} {118 + 24} L{M + 62} {118 + 42} L{M + 32} {118 + 60} Z"
        fill="#ffffff" stroke="#ffffff" stroke-width="7" stroke-linejoin="round"/>

  {word_paths}
  {tag_paths}

  <line x1="{M}" y1="358" x2="{fmt(M + 132)}" y2="358" stroke="{BRAND_500}" stroke-width="4" stroke-linecap="round"/>

  <rect x="{M}" y="496" width="{fmt(badge_w + 56)}" height="40" rx="13" fill="url(#brand)"/>
  {badge_paths}

</svg>
'''

out = os.path.join(HERE, "og-cover.svg")
with open(out, "w", encoding="utf-8") as fh:
    fh.write(svg)
print("wrote %s (%d bytes) using %s outlined at 800" % (out, len(svg), sh.name))
