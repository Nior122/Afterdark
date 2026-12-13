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
* **The brand is the owner's artwork, not a rendering of it.** `public/logo.png` is inlined as a
  data URI, so the card and the header cannot drift apart: one file, two places. It carries the
  domain in its lettering, which an earlier revision of this script argued against (a hostname baked
  into a JPEG goes stale when the host moves). That argument still holds for anything *this script*
  draws, and it lost for the logo, because the logo is the brand as it is sold and the card is where
  a first-time visitor meets it. If the domain ever changes, this asset changes with it — and
  `scripts/verify.mjs` fails the build if the card and the header stop agreeing.
* **Nothing in it is a claim about size.** No clip counts, no "new daily":
  numbers that a build cannot verify do not belong in an asset that is indexed.
  The tagline is the site's own `og:description`, so the image and the text under it agree.
* **It is not family-safe, and no longer pretends to be.** Earlier cards drew an abstract wordmark
  because this image is what a phone shows in a preview in any context, including a work chat. The
  owner chose the artwork anyway: a site of this kind that hides its own picture gets shared less.
  What the card still does not show is a clip — no frame, no face, nothing scraped from a video.

Requires (dev only, not a runtime dependency): `pip install fonttools brotli`.
`brotli` is needed to read the .woff2, `fonttools` to instance the weight and
read the outlines. If they are missing this script says so and exits non-zero;
the committed SVG stays valid, so nothing else breaks.
"""
import base64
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

# The wordmark used to be outlined here from Inter, because librsvg would otherwise pick whatever
# font the build host has. It is not drawn here any more: the artwork is inlined from
# public/logo.png, which is cut from the owner's master by scripts/make-logo-assets.mjs. Same pixels
# the header uses, so the card can never show a brand the site does not use.
LOGO_FILE = os.path.join(ROOT, "public", "logo.png")
if not os.path.exists(LOGO_FILE):
    sys.stderr.write(
        "public/logo.png is missing. Cut the brand assets first:\n"
        "    node scripts/make-logo-assets.mjs\n"
    )
    sys.exit(2)
with open(LOGO_FILE, "rb") as fh:
    LOGO_B64 = base64.b64encode(fh.read()).decode("ascii")

# public/logo.png is 900x280. 576 wide keeps the aspect (179.2 tall, rounded) and leaves the clip
# wall, which starts at x=700, clear of it.
LOGO_W = 576
LOGO_H = 179
LOGO_X = M
LOGO_Y = 96

TAG = [
    "Every clip has its own page, with its",
    "own thumbnail and its caption.",
]
# 408/452 sat under the drawn wordmark; the artwork sits higher and is shorter, so the block moves
# up with it and the 18+ pill keeps its place above the bottom edge.
tag_paths = "".join(
    paths(sh, line, 31, M, 372 + i * 44, 0.0, MUTED) for i, line in enumerate(TAG)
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

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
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

  <!-- the brand artwork, inlined from public/logo.png (scripts/make-logo-assets.mjs) -->
  <image x="{LOGO_X}" y="{LOGO_Y}" width="{LOGO_W}" height="{LOGO_H}"
         xlink:href="data:image/png;base64,{LOGO_B64}" href="data:image/png;base64,{LOGO_B64}"/>

  {tag_paths}

  <rect x="{M}" y="496" width="{fmt(badge_w + 56)}" height="40" rx="13" fill="url(#brand)"/>
  {badge_paths}

</svg>
'''

out = os.path.join(HERE, "og-cover.svg")
with open(out, "w", encoding="utf-8") as fh:
    fh.write(svg)
print("wrote %s (%d bytes) using %s outlined at 800" % (out, len(svg), sh.name))
