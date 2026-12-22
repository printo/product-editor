"""Curved text: a line of letters along a circle (the `arcText` overlay).

One placement rule, written once, used by the raster print
(`overlay_renderer._draw_arc_text`) and the vector PDF (`vector_print._arc_text`);
the browser's twin is built in a later step and pinned by the same fixture
(`storage/parity-fixtures/arc-text.json`). The rule is section 5 of
docs/CURVED_TEXT_PRD.md:

  * advances are HarfBuzz's kerned ones, each pair's kern on the FIRST letter,
    with ligatures and contextual alternates off;
  * the unit placed is a cluster (a letter with its accents);
  * the baseline sits on an exact circle; `cw` is a top arc (letter tops
    outward), `ccw` a bottom arc (tops towards the centre, still read left to
    right, nothing mirrored); the text is centred on `centerAngle` by its
    total length.

A ring is never printed wrongly in silence: anything that stops one being drawn
raises `ArcTextError`, which the overlay loop and the engine let through (they
swallow every other overlay error) and the render task fails without retrying.
"""
from __future__ import annotations

import math
from typing import Any, Mapping

import uharfbuzz as hb

from services.google_fonts import FontUnavailable
from services.text_coverage import printable_text, text_needs_shaping

KIND = "arcText"
CW, CCW = "cw", "ccw"

# Kerning on; the joined and swapped forms off, so a browser that draws one
# letter at a time and a PDF shaped here agree (PRD 5.2).
FEATURES = {"kern": True, "liga": False, "clig": False, "calt": False, "dlig": False}

# Limits (PRD R10, R12), measured on the worker image under a 2 GB cap
# (2026-12-22): 400 letters on a 472 px stamp sheet 0.1 s and 98 MB; 100 letters at
# size 900 on an 8000 px square (64 MP) 11 s and 0.84 GB. Each letter is drawn on its
# own strip, so the one number that can hurt is the letter size: capped against the sheet.
MAX_RING_CHARS = 100
MAX_RING_LETTERS_PER_SIDE = 400
MIN_LETTER_SPACING = -0.1       # of the font size
MAX_LETTER_SPACING = 2.0
MIN_RADIUS_PCT, MAX_RADIUS_PCT = 1.0, 300.0   # of the canvas width
MAX_ANGLE = 720.0
MAX_RING_FONT_OF_LONG_SIDE = 0.5   # a letter's strip is about size x 1.3 size, so size 16000 would be 1 GB
FIT_TOLERANCE = 1.005           # a ring the editor saved must not be refused over rounding (R11)

CALENDAR_COVERS = ("cover_front", "cover_back")


class ArcTextError(Exception):
    """A ring that cannot be drawn. Never skipped: the order fails instead."""


def ring_text(o: Mapping[str, Any]) -> str:
    """What is drawn of a ring's text: what the font can print, trimmed (a
    leading or trailing space would shift the centring)."""
    return printable_text(o.get("fontFamily"), str(o.get("text") or ""), 400).strip()


def clusters(font, text: str, size_px: float) -> list[tuple[str, float]]:
    """[(cluster, kerned advance in px)] for `text`. `font` has `.hb` (a
    HarfBuzz font) and `.upem`, as `vector_print._Font` does."""
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font.hb, buf, FEATURES)
    scale = size_px / font.upem
    starts: list[int] = []
    advances: list[float] = []
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        if starts and info.cluster == starts[-1]:
            advances[-1] += pos.x_advance * scale
        else:
            starts.append(info.cluster)
            advances.append(pos.x_advance * scale)
    ends = starts[1:] + [len(text)]
    return [(text[s:e], a) for s, e, a in zip(starts, ends, advances)]


def ring_length(advances: list[float], spacing_px: float) -> float:
    return sum(advances) + spacing_px * max(0, len(advances) - 1)


def place(advances: list[float], radius_px: float, centre_angle: float, reading: str,
          spacing_px: float) -> list[tuple[float, float]]:
    """[(angle round the circle, turn of the letter)] in degrees, one per
    cluster. Angle 0 is the top, clockwise positive; the letter is turned
    clockwise by its turn. Rule 5.1."""
    total = ring_length(advances, spacing_px)
    out, run = [], 0.0
    for a in advances:
        d = run + a / 2.0
        run += a + spacing_px
        half = math.degrees(total / (2.0 * radius_px))
        along = math.degrees(d / radius_px)
        if reading == CCW:
            theta = centre_angle + half - along
            out.append((theta, theta + 180.0))
        else:
            theta = centre_angle - half + along
            out.append((theta, theta))
    return out


def point_on(centre: tuple[float, float], radius_px: float, theta_deg: float) -> tuple[float, float]:
    t = math.radians(theta_deg)
    return centre[0] + radius_px * math.sin(t), centre[1] - radius_px * math.cos(t)


# -- Checks at the submit -------------------------------------------------------


def _number(o: Mapping[str, Any], key: str, low: float, high: float, label: str) -> float:
    value = o.get(key)
    try:
        v = float(value)
        ok = low <= v <= high   # also refuses NaN
    except (TypeError, ValueError, OverflowError):
        ok = False
    if not ok:
        raise ValueError(f"Curved text: {label} is not valid.")
    return v


def check_ring(o: Mapping[str, Any], cw: int, ch: int, font=None) -> int:
    """Raise ValueError (written for the customer) for a ring the print could
    not draw, and return how many letters it holds. `font` is loaded when not
    given. Whether two rings run into each other is NOT checked here (R22)."""
    if o.get("reading") not in (CW, CCW):
        raise ValueError("Curved text: its direction is not valid.")
    if o.get("fontWeight") not in (None, 400):
        raise ValueError("Curved text can only be set in regular weight.")
    for key in ("x", "y"):
        _number(o, key, -1000, 1000, "its position")
    radius_pct = _number(o, "radius", MIN_RADIUS_PCT, MAX_RADIUS_PCT, "its radius")
    _number(o, "centerAngle", -MAX_ANGLE, MAX_ANGLE, "its position on the ring")
    spacing = _number(o, "letterSpacing", MIN_LETTER_SPACING, MAX_LETTER_SPACING, "its letter spacing")
    size = _number(o, "fontSize", 1, MAX_RING_FONT_OF_LONG_SIDE * max(cw, ch), "its letter size")

    raw = str(o.get("text") or "")
    if len(raw) > MAX_RING_CHARS:
        raise ValueError(f"Curved text may hold at most {MAX_RING_CHARS} letters.")
    text = ring_text(o)
    if text_needs_shaping(text):
        raise ValueError("Curved text is only available in English letters for now.")
    if not text:
        return 0
    radius_px = radius_pct * cw / 100.0
    if radius_px < size:
        raise ValueError("Curved text: the ring is too small for these letters. Make the letters smaller or the ring bigger.")
    font = font or load_font(o.get("fontFamily"))
    advances = [a for _, a in clusters(font, text, size)]
    if ring_length(advances, spacing * size) > 2.0 * math.pi * radius_px * FIT_TOLERANCE:
        raise ValueError("Curved text: this text is too long for the ring. Shorten it or make the letters smaller.")
    return len(advances)


def load_font(family):
    """The print's font for a ring, pinned the way the vector print pins it."""
    from services.vector_print import _Font  # late: vector_print imports the renderer that imports us
    return _Font(family, 400)


def canvas_of(layout_def: Mapping[str, Any], surface_key: str | None) -> Mapping[str, Any] | None:
    """The canvas a submitted side is drawn on, from the stored layout."""
    if not isinstance(layout_def, Mapping):
        return None
    if surface_key == "cover_front":
        return (layout_def.get("frontCover") or {}).get("canvas")
    if surface_key == "cover_back":
        return (layout_def.get("backCover") or {}).get("canvas")
    for surface in layout_def.get("surfaces") or []:
        if isinstance(surface, Mapping) and surface.get("key") == surface_key:
            return surface.get("canvas")
    return layout_def.get("canvas")


def refuse_rings(canvases: list, layout_def: Mapping[str, Any]) -> str | None:
    """Why a submitted design's rings cannot be taken, or None. Looks at
    `arcText` overlays only: straight text, shapes and pictures are left to
    the checks they already have (PRD 6.4 item 5). Written for the customer."""
    try:
        calendar = isinstance(layout_def, Mapping) and layout_def.get("productType") == "calendar"
        for canvas in canvases:
            overlays = canvas.get("overlays") if isinstance(canvas, dict) else None
            rings = [o for o in overlays if isinstance(o, dict) and o.get("type") == KIND] if isinstance(overlays, list) else []
            if not rings:
                continue
            if calendar and canvas.get("surface_key") not in CALENDAR_COVERS:
                return "Curved text can only be added to a calendar's front or back cover."
            size = canvas_of(layout_def, canvas.get("surface_key"))
            cw, ch = int(size["width"]), int(size["height"])
            letters = sum(check_ring(o, cw, ch) for o in rings)
            if letters > MAX_RING_LETTERS_PER_SIDE:
                return f"One side may hold at most {MAX_RING_LETTERS_PER_SIDE} curved letters."
    except ValueError as exc:
        return str(exc)
    except FontUnavailable:
        return "The font of a curved text is not available right now. Please try again in a moment."
    except (AttributeError, KeyError, TypeError, ArithmeticError, OSError):
        return "This design could not be read."
    return None


def holds_ring(value: Any) -> bool:
    """True when any part of a stored definition is an `arcText` item (a
    layout holds none in release 1: PRD C1)."""
    if isinstance(value, Mapping):
        return value.get("type") == KIND or any(holds_ring(v) for v in value.values())
    if isinstance(value, (list, tuple)):
        return any(holds_ring(v) for v in value)
    return False
