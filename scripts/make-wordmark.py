#!/usr/bin/env python3
"""Draws the README wordmark: the app icon and "spool" in Geist Bold, as outlined SVG paths
(GitHub shows SVGs as images, which can't load web fonts).
Needs fontTools and brotli (pip install fonttools brotli)."""
from pathlib import Path

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parent.parent
font = instantiateVariableFont(TTFont(ROOT / "apps/web/public/fonts/Geist-Variable.woff2"), {"wght": 700})
glyphs = font.getGlyphSet()
cmap = font.getBestCmap()
upm = font["head"].unitsPerEm
size = 96.0
scale = size / upm
tracking = -0.05 * upm  # the UI's letter-spacing: -0.05em

pen = SVGPathPen(glyphs)
x = 0.0
for ch in "spool":
    g = cmap[ord(ch)]
    glyphs[g].draw(TransformPen(pen, (scale, 0, 0, -scale, x * scale, 0)))
    x += glyphs[g].width + tracking
width = (x - tracking) * scale
top, bottom, pad = 0.80 * size, 0.30 * size, 8
# The app icon sits left of the word, centred on its x-height.
icon = 60.0
left = icon + 22
mark = (ROOT / "apps/web/public/icon.svg").read_text().split(">", 1)[1].rsplit("</svg>", 1)[0]
w, h = left + width + 2 * pad, top + bottom + 2 * pad
for name, color, edge in [("wordmark-dark", "#ffffff", ' stroke="#4d4d4d" stroke-width="8"'), ("wordmark-light", "#000000", "")]:
    (ROOT / f"docs/assets/{name}.svg").write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{-left - pad:.1f} {-top - pad:.1f} {w:.1f} {h:.1f}" '
        f'width="{w * 0.75:.0f}" height="{h * 0.75:.0f}" role="img" aria-label="spool">'
        f'<g transform="translate({-left:.1f} {-0.265 * size - icon / 2:.1f}) scale({icon / 512:.4f})">'
        f'{mark.replace("<rect", f"<rect{edge}", 1)}</g>'
        f'<path fill="{color}" d="{pen.getCommands()}"/></svg>\n'
    )
print("wrote docs/assets/wordmark-{dark,light}.svg")
