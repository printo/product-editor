"""
The vector print file of a layout with `vectorOutput`: a one-page PDF at the
canvas's real size, for CorelDRAW / Illustrator. `render_vector_pdf` is the one
way in, for every product that wants a vector file.

What goes in:
  * text     -> glyph outlines, shaped by HarfBuzz (no fonts needed to open it)
  * shapes   -> paths
  * icons    -> paths when the icon is a single-colour, fill-only SVG
  * art in one dark ink on a see-through ground (a logo or scanned stamp, as
    services/line_art.py leaves it) -> paths in that ink
  * where the layout limits its colours, every picture and icon: art in a few
    exact colours (services/line_art.py `limited_art`) -> paths in each of them
  * anything else (other icons, stickers, coloured images) -> the picture as
    it is, unconverted

Everything prints in the colour the customer sees in the editor, white
included. The background and paper colours are preview only and are never written.

Unlike the raster print, nothing is skipped: an overlay that cannot be drawn
raises, so a stamp is never made with part of the design missing.
"""
from __future__ import annotations

import io
import logging
import math
import re
import zlib
from itertools import groupby
from xml.etree import ElementTree

import uharfbuzz as hb
import vtracer
from fontTools.misc.transform import Transform
from fontTools.pens.basePen import BasePen
from fontTools.pens.transformPen import TransformPen
from fontTools.svgLib.path import SVGPath, parse_path
from fontTools.ttLib import TTFont
from PIL import Image, ImageChops, ImageFilter

from services import arc_text, icon_store
from services.google_fonts import FontUnavailable, print_font_data
from services.image_loader import open_source_rgba
from services.overlay_renderer import (
    DEFAULT_TEXT_BOX_WIDTH_PCT, _MAX_FONT_FACTOR, _MAX_SIDE_FACTOR, _MAX_STROKE_FACTOR,
    _cap, _fit_box, _parse_color, _resolve_image_path, layout_text, shape_geometry, wrap_text,
)
from services.text_coverage import printable_text

logger = logging.getLogger(__name__)
_ICON_SRC = re.compile(
    r"^https://api\.(?:iconify\.design|simplesvg\.com|unisvg\.com)/([a-z0-9-]+)/([a-z0-9-]+)\.svg(?:\?.*)?$", re.I,
)
_KAPPA = 0.5522847498  # control-point distance of a quarter circle as a Bezier
WHITE_FROM = 250
_TRACE_PX = (1500, 2500)  # long side a picture is traced at: enough for smooth edges, not endless paths
_OFF_PAPER = 90  # how far (any channel) a pixel must be from the paper to be ink
_SHARP = 35  # a step this big between neighbours is a drawn edge, not a shadow
_PAPER_NOISE = 40  # closer than this to the paper is scan noise, not a mark
_OFF_INK = 50  # how far a mark may stray from the ink-to-paper blend
_SOLID_ALPHA = 215  # a pixel at least this opaque prints as solid ink
_SEEN_ALPHA = 20  # a pixel fainter than this is not noticed
_FAINT_SHARE = 0.01  # a smaller share of faint pixels than this is stray
_PALE_FROM = 150  # an ink lighter than this is pale: kept as a picture
_COLOUR_TRACE = {"corner_threshold": 45, "length_threshold": 8.0, "splice_threshold": 30}  # smoothest on real logos
FLAT_ART_PX = 2400  # long side of the art made for a colour limit
MAX_FLAT_COLOURS = 8  # more inks than this is a picture, not solid-colour art
VECTOR_INKS = ("black", "colour")  # a layout's `vectorInk`
MAX_LIMITED_PICTURES = 20  # different ones in a design with a colour limit: each is opened at the submit
_TRAP_PX = 3  # how far a colour runs under the next one, so no gap shows between their curves
_JOINERS = "‌‍।॥"  # belong to whichever script surrounds them


def is_vector_layout(definition) -> bool:
    """A generic layout ops set to print a vector file. Never a calendar or book."""
    if not isinstance(definition, dict) or definition.get("productType") in ("calendar", "book"):
        return False
    return definition.get("vectorOutput") is True


def colour_limit(definition, requested=None) -> int | None:
    """How many colours this order may print: 1 is black only, None is any (a
    layout ops have not set). The layout only says black or colour; the number
    is the order's (`requested`), and an order without one prints in black."""
    ink = definition.get("vectorInk") if is_vector_layout(definition) else None
    if ink not in VECTOR_INKS:
        return None
    return requested if ink == "colour" and is_colour_limit(requested) else 1


def is_colour_limit(value) -> bool:
    return type(value) is int and 1 <= value <= MAX_FLAT_COLOURS


def parse_colours(raw) -> int | None:
    """A caller's number of colours; None when it sent none. ValueError when it
    is not a whole number from 1 to MAX_FLAT_COLOURS."""
    if raw is None or str(raw).strip() == "":
        return None
    text = str(raw).strip()
    if isinstance(raw, bool) or text not in map(str, range(1, MAX_FLAT_COLOURS + 1)):
        raise ValueError(f"colours must be a whole number from 1 to {MAX_FLAT_COLOURS}.")
    return int(text)


def refuse_colours(sides: list, limit: int, picture_inks) -> str | None:
    """Why a design prints more colours than `limit`, in words for the customer,
    or None. `sides` is [(items, white shows there)], counted together.
    `picture_inks(file_id)` gives an uploaded picture's exact colours, None when
    it was not made for a colour limit."""
    pictures = {o.get("fileId") for overlays, _ in sides for o in overlays if o["type"] == "image"}
    if len(pictures) > MAX_LIMITED_PICTURES:
        return f"A design for this product may hold at most {MAX_LIMITED_PICTURES} different pictures and icons."
    printed = set()
    for overlays, white_shows in sides:
        inks, why = _side_inks(overlays, picture_inks)
        if why:
            return why
        printed |= {tuple(c[:3]) for c in inks if (len(c) < 4 or c[3] > 0) and (white_shows or not _is_white(c))}
    if limit == 1:
        # One ink. Black on white paper; any one colour where every side is a
        # product that is not white paper.
        any_colour = all(white_shows for _, white_shows in sides)
        if printed <= {(0, 0, 0)} or (any_colour and (len(printed) == 1 or all(_is_white(c) for c in printed))):
            return None
        if any_colour:
            return "This product prints in one colour. Please give everything in your design the same colour."
        return "This product prints in black only. Please make everything in your design black."
    if len(printed) > limit:
        return (f"This product prints in up to {limit} colours, and your design has {len(printed)}. "
                "Please give some items the same colour.")
    return None


def _side_inks(overlays: list, picture_inks) -> tuple[set, str | None]:
    """(every colour one side draws, None), or (set(), why it cannot print)."""
    inks = set()
    for o in overlays:
        kind = o["type"]
        if kind == "image":
            opacity = float(o.get("opacity") if o.get("opacity") is not None else 1)
            if opacity <= 0:
                continue
            if opacity < 1:
                return set(), "A picture or icon in your design is faded, which this product cannot print. Set its opacity to 100%."
            # An icon still named by its address was added before the limit was set.
            found = picture_inks(str(o["fileId"])) if o.get("source") == "local" else None
            if found is None:
                return set(), ("A picture or icon in your design is not ready for this product. "
                               "Please delete it, then add it again from Uploads or Icons.")
            inks.update(found)
        elif kind == "shape":
            if float(o.get("strokeWidth") or 0) > 0:
                inks.add(_parse_color(o.get("stroke") or "#000000", o.get("opacity")))
            inks.add(_parse_color(o.get("fill") or "transparent", o.get("opacity")))
        elif str(o.get("text") or "").strip():
            inks.add(_parse_color(o.get("color") or "#000000"))
    return inks, None


def _is_white(rgba: tuple) -> bool:
    return min(rgba[:3]) >= WHITE_FROM


class _Page:
    """The content stream, in canvas pixels (y down), and its pictures."""

    def __init__(self, exact_inks: bool = False):
        self.exact_inks = exact_inks  # the layout limits its colours, so its pictures are art of exact inks
        self.traced: dict[str, list] = {}  # by file: a repeated picture is traced once
        self.ops: list[str] = []
        self.images: list[tuple[int, int, str, bytes, bytes]] = []

    def ink(self, rgba: tuple, stroke: bool = False) -> None:
        """Set the fill (or stroke) colour."""
        rgb = tuple(min(255, max(0, v)) for v in rgba[:3])
        grey = rgb[0] == rgb[1] == rgb[2]
        values = rgb[:1] if grey else rgb
        operator = "g" if grey else "rg"
        self.ops.append(" ".join(f"{v / 255:.3g}" for v in values) + " " + (operator.upper() if stroke else operator))

    def image(self, image, matrix: Transform) -> None:
        colour = image.convert("RGB")
        alpha = image.getchannel("A")
        self.images.append((
            image.width, image.height, "DeviceRGB",
            zlib.compress(colour.tobytes()), zlib.compress(alpha.tobytes()),
        ))
        # A PDF picture fills the unit square with its first row at y = 1.
        place = " ".join(f"{v:.4f}" for v in matrix)
        self.ops.append(f"q {place} cm /Im{len(self.images) - 1} Do Q")


class _PdfPen(BasePen):
    """fontTools pen -> PDF path operators (quadratics arrive as cubics)."""

    def __init__(self, ops: list[str], glyph_set=None):
        super().__init__(glyph_set)
        self.ops = ops

    def _moveTo(self, p):
        self.ops.append("%.3f %.3f m" % p)

    def _lineTo(self, p):
        self.ops.append("%.3f %.3f l" % p)

    def _curveToOne(self, a, b, c):
        self.ops.append("%.3f %.3f %.3f %.3f %.3f %.3f c" % (*a, *b, *c))

    def _closePath(self):
        self.ops.append("h")


def _turned(x: float, y: float, degrees: float) -> Transform:
    """Clockwise (on a y-down canvas) turn about (x, y), as Fabric does."""
    if not degrees:
        return Transform()
    return Transform().translate(x, y).rotate(math.radians(degrees)).translate(-x, -y)


# -- Checks on what the browser sent -------------------------------------------

_NUMBERS = ("x", "y", "width", "height", "fontSize", "fontWeight", "rotation", "opacity", "strokeWidth",
            "radius", "centerAngle", "letterSpacing", "chosenFontSize")
_MAX_NUMBER = 1e6  # percentages and print pixels: far past anything real


_STRINGS = ("text", "fontFamily", "shapeType", "svgPath", "color", "fill", "stroke", "src", "fileId", "textAlign", "reading")
_KINDS = ("text", "shape", "image", arc_text.KIND)
MAX_TEXT_CHARS = 2000  # as for a template's text
MAX_ITEMS_PER_SIDE = 100
MAX_TEXT_PER_SIDE = 5000  # all the texts of one side together: 100 full texts took 23 s and 0.9 GB


def check_overlays(overlays: list) -> None:
    """Raise ValueError for an item the file cannot draw, so the order is
    refused at the submit rather than failing in the worker: an unknown kind, a
    picture with no file, a value of the wrong type, a number that would write
    a damaged file, or a size that would exhaust the worker's memory."""
    if len(overlays) > MAX_ITEMS_PER_SIDE:
        raise ValueError(f"A side may hold at most {MAX_ITEMS_PER_SIDE} items.")
    if sum(len(o.get("text") or "") for o in overlays if isinstance(o, dict) and isinstance(o.get("text"), str)) > MAX_TEXT_PER_SIDE:
        raise ValueError(f"A side may hold at most {MAX_TEXT_PER_SIDE} characters of text.")
    for o in overlays:
        if not isinstance(o, dict) or o.get("type") not in _KINDS:
            raise ValueError("Unknown item in this design.")
        for key in _STRINGS:
            if o.get(key) is not None and not isinstance(o[key], str):
                raise ValueError(f"Invalid {key} in this design.")
        if len(o.get("text") or "") > MAX_TEXT_CHARS:
            raise ValueError(f"A text may hold at most {MAX_TEXT_CHARS} characters.")
        if o["type"] == "image" and not o.get("fileId"):
            raise ValueError("A picture in this design has no file.")
        for key in _NUMBERS:
            value = o.get(key)
            try:
                valid = value is None or abs(float(value)) <= _MAX_NUMBER  # also refuses NaN
            except (TypeError, ValueError, OverflowError):
                valid = False
            if not valid:
                raise ValueError(f"Invalid {key} in this design.")


def inks_something(overlays: list, white_shows: bool = False) -> bool:
    """True when one side's items print anything that can be seen. White counts
    only where it `white_shows`: on a product that is not white paper."""
    def seen(colour: tuple) -> bool:
        return colour[3] > 0 and (white_shows or not _is_white(colour))

    for o in overlays:
        kind = o.get("type")
        if kind == "image" and float(o.get("opacity") if o.get("opacity") is not None else 1) > 0:
            return True
        if kind == "shape":
            stroked = float(o.get("strokeWidth") or 0) > 0 and seen(_parse_color(o.get("stroke") or "#000000"))
            if stroked or seen(_parse_color(o.get("fill") or "transparent")):
                return True
        if kind in ("text", arc_text.KIND) and seen(_parse_color(o.get("color") or "#000000")):
            try:
                text = printable_text(o.get("fontFamily"), str(o.get("text") or ""), int(o.get("fontWeight") or 400))
            except FontUnavailable:
                return True  # the render reports it, with its own retry
            if text.strip():
                return True
    return False


# -- Text ---------------------------------------------------------------------

def _script(ch: str) -> str:
    """Which shaping run a character belongs to; '' joins its neighbours."""
    code = ord(ch)
    if ch in _JOINERS:
        return ""
    if 0x0900 <= code <= 0x0D7F:
        return str((code - 0x0900) // 0x80)  # one Indian script per 128-point block
    if 0xA8E0 <= code <= 0xA8FF:
        return "0"  # Devanagari Extended
    return "latin" if ch.isalpha() else ""


def _runs(line: str) -> list[str]:
    """A line cut where the script changes: HarfBuzz shapes one script at a
    time, and takes it from the first letter, so "Dr. " + Hindi shaped as one
    run comes out broken."""
    scripts = [_script(c) for c in line]
    last = next((s for s in scripts if s), "latin")
    for i, script in enumerate(scripts):
        last = scripts[i] = script or last
    return ["".join(c for c, _ in group) for _, group in groupby(zip(line, scripts), key=lambda p: p[1])]


class _Font:
    def __init__(self, family: str | None, weight: int):
        data = print_font_data(family, weight)
        self.tt = TTFont(io.BytesIO(data))
        # The bundled Inter is variable; the previews pin its optical size to 14
        # (the browser's twin of this is PRINT_FONT_DESCRIPTORS in lib/overlay-fonts.ts).
        wanted = {"wght": weight, "opsz": 14}
        axes = [a.axisTag for a in self.tt["fvar"].axes] if "fvar" in self.tt else []
        location = {tag: wanted[tag] for tag in axes if tag in wanted}
        self.hb = hb.Font(hb.Face(data))
        if location:
            self.hb.set_variations(location)
        self.glyphs = self.tt.getGlyphSet(location=location or None)
        self.upem = self.tt["head"].unitsPerEm

    def shape(self, line: str) -> tuple[list[tuple[str, float, float]], float]:
        """[(glyph name, x, y)] in font units, and the line's advance."""
        order = self.tt.getGlyphOrder()
        placed, x = [], 0.0
        for run in _runs(line):
            buf = hb.Buffer()
            buf.add_str(run)
            buf.guess_segment_properties()
            hb.shape(self.hb, buf)
            for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
                placed.append((order[info.codepoint], x + pos.x_offset, float(pos.y_offset)))
                x += pos.x_advance
        return placed, x


def _text(page: _Page, o: dict, cw: int, ch: int) -> None:
    family, weight = o.get("fontFamily"), int(o.get("fontWeight") or 400)
    text = printable_text(family, str(o.get("text") or ""), weight)
    colour = _parse_color(o.get("color") or "#000000")
    if not text.strip() or colour[3] == 0:
        return
    size = max(1, int(round(_cap(float(o.get("fontSize") or 14), cw, ch, _MAX_FONT_FACTOR))))
    font = _Font(family, weight)
    scale = size / font.upem
    measure = lambda s: font.shape(s)[1] * scale  # noqa: E731

    x = float(o.get("x") or 0) * cw / 100.0
    y = float(o.get("y") or 0) * ch / 100.0
    width = o.get("width")
    box = float(width if width is not None else DEFAULT_TEXT_BOX_WIDTH_PCT) * cw / 100.0
    lines, box = wrap_text(text, measure, _cap(box, cw, ch, _MAX_SIDE_FACTOR))
    turn = _turned(x, y, float(o.get("rotation") or 0.0))

    page.ink(colour)
    drawn = len(page.ops)
    for line, dx, dy in layout_text(lines, size, box, str(o.get("textAlign") or "center").lower(), measure):
        for name, gx, gy in font.shape(line)[0]:
            to_canvas = turn.translate(x + dx + gx * scale, y + dy - gy * scale).scale(scale, -scale)
            font.glyphs[name].draw(TransformPen(_PdfPen(page.ops, font.glyphs), to_canvas))
    if len(page.ops) > drawn:
        page.ops.append("f")


def _arc_text(page: _Page, o: dict, cw: int, ch: int) -> None:
    """A ring: each cluster's glyphs outlined, turned about the point on the
    circle where its advance midpoint sits (services/arc_text.py)."""
    family = o.get("fontFamily")
    text = arc_text.ring_text(o)
    colour = _parse_color(o.get("color") or "#000000")
    if not text or colour[3] == 0:
        return
    size = max(1, int(round(_cap(float(o.get("fontSize") or 14), cw, ch, _MAX_FONT_FACTOR))))
    radius = float(o.get("radius") or 0) * cw / 100.0
    if radius <= 0:
        raise arc_text.ArcTextError("Curved text has no radius.")
    font = _Font(family, 400)
    scale = size / font.upem
    placed = arc_text.clusters(font, text, size)
    centre = (float(o.get("x") or 0) * cw / 100.0, float(o.get("y") or 0) * ch / 100.0)
    angles = arc_text.place([a for _, a in placed], radius, float(o.get("centerAngle") or 0.0),
                            str(o.get("reading") or arc_text.CW), float(o.get("letterSpacing") or 0.0) * size)

    page.ink(colour)
    drawn = len(page.ops)
    for (cluster, advance), (theta, turn) in zip(placed, angles):
        px, py = arc_text.point_on(centre, radius, theta)
        at = Transform().translate(px, py).rotate(math.radians(turn))
        for name, gx, gy in font.shape(cluster)[0]:
            to_canvas = at.translate(gx * scale - advance / 2.0, -gy * scale).scale(scale, -scale)
            font.glyphs[name].draw(TransformPen(_PdfPen(page.ops, font.glyphs), to_canvas))
    if len(page.ops) > drawn:
        page.ops.append("f")


# -- Shapes -------------------------------------------------------------------

def _rounded_rect(pen, box: tuple, radius: float) -> None:
    l, t, r, b = box
    radius = min(radius, (r - l) / 2, (b - t) / 2)
    k = radius * (1 - _KAPPA)
    pen.moveTo((l + radius, t))
    pen.lineTo((r - radius, t))
    if radius:
        pen.curveTo((r - k, t), (r, t + k), (r, t + radius))
    pen.lineTo((r, b - radius))
    if radius:
        pen.curveTo((r, b - k), (r - k, b), (r - radius, b))
    pen.lineTo((l + radius, b))
    if radius:
        pen.curveTo((l + k, b), (l, b - k), (l, b - radius))
    pen.lineTo((l, t + radius))
    if radius:
        pen.curveTo((l, t + k), (l + k, t), (l + radius, t))
    pen.closePath()


def _ellipse(pen, box: tuple) -> None:
    l, t, r, b = box
    cx, cy, rx, ry = (l + r) / 2, (t + b) / 2, (r - l) / 2, (b - t) / 2
    ox, oy = rx * _KAPPA, ry * _KAPPA
    pen.moveTo((cx + rx, cy))
    pen.curveTo((cx + rx, cy + oy), (cx + ox, cy + ry), (cx, cy + ry))
    pen.curveTo((cx - ox, cy + ry), (cx - rx, cy + oy), (cx - rx, cy))
    pen.curveTo((cx - rx, cy - oy), (cx - ox, cy - ry), (cx, cy - ry))
    pen.curveTo((cx + ox, cy - ry), (cx + rx, cy - oy), (cx + rx, cy))
    pen.closePath()


def _shape(page: _Page, o: dict, cw: int, ch: int) -> None:
    sx, sy = float(o.get("x") or 0) * cw / 100.0, float(o.get("y") or 0) * ch / 100.0
    sw, sh = float(o.get("width") or 0) * cw / 100.0, float(o.get("height") or 0) * ch / 100.0
    if sw <= 0 or sh <= 0:
        return
    sw, sh = _fit_box(sw, sh, cw, ch)
    opacity = o.get("opacity")
    fill = _parse_color(o.get("fill") or "transparent", opacity)
    width = _cap(float(o.get("strokeWidth") or 0), cw, ch, _MAX_STROKE_FACTOR)
    stroke = _parse_color(o.get("stroke") or "#000000", opacity) if width > 0 else None
    if stroke is not None and stroke[3] == 0:
        stroke = None
    if not fill[3] and stroke is None:
        return
    geom = shape_geometry(str(o.get("shapeType") or "rect"), o.get("svgPath"), sx, sy, sw, sh, width if stroke else 0.0)

    if fill[3]:
        page.ink(fill)
    if stroke is not None:
        page.ink(stroke, stroke=True)
        page.ops.append(f"{geom['stroke_w']:.3f} w")
    # Circles and ellipses turn about their centre, other shapes about their corner.
    pivot = (sx + sw / 2.0, sy + sh / 2.0) if geom["kind"] == "ellipse" else (sx, sy)
    pen = TransformPen(_PdfPen(page.ops), _turned(*pivot, float(o.get("rotation") or 0.0)))
    if geom["kind"] == "rect":
        _rounded_rect(pen, geom["box"], geom["radius"])
    elif geom["kind"] == "ellipse":
        _ellipse(pen, geom["box"])
    else:
        for poly in geom["polys"]:
            pen.moveTo(poly[0])
            for point in poly[1:]:
                pen.lineTo(point)
            pen.closePath()
    page.ops.append("B" if fill[3] and stroke is not None else "f" if fill[3] else "S")


# -- Icons and pictures -------------------------------------------------------

_SHAPE_TAGS = {"path", "rect", "circle", "ellipse", "polygon", "polyline"}
_UNCONVERTIBLE = ("transform", "opacity", "fill-opacity", "style", "mask", "clip-path", "filter", "class")


def icon_paths(svg: bytes) -> tuple[tuple[float, ...], str, list[tuple[bytes, bool]]] | None:
    """(viewBox, colour, [(one-shape SVG, even-odd)]) for an icon the print can
    draw as paths: filled shapes of one colour and nothing else. None
    for any other icon, which is printed as the picture it is."""
    root = ElementTree.fromstring(svg)
    view = [float(v) for v in re.split(r"[\s,]+", (root.get("viewBox") or "").strip()) if v]
    if len(view) != 4 or view[2] <= 0 or view[3] <= 0:
        return None
    shapes, colours = [], set()

    def walk(el, fill: str, rule: str) -> bool:
        tag = el.tag.rsplit("}", 1)[-1]
        if tag not in _SHAPE_TAGS and tag not in ("svg", "g", "title", "desc"):
            return False
        if any(el.get(a) is not None for a in _UNCONVERTIBLE) or el.get("stroke", "none") != "none":
            return False
        fill, rule = el.get("fill", fill).lower(), el.get("fill-rule", rule)
        if tag in _SHAPE_TAGS and fill != "none":
            colours.add("#000000" if fill == "currentcolor" else fill)
            one = ElementTree.Element("svg")
            ElementTree.SubElement(one, tag, {k: v for k, v in el.attrib.items()})
            shapes.append((ElementTree.tostring(one), rule == "evenodd"))
        return all(walk(child, fill, rule) for child in el)

    if not walk(root, "#000000", "nonzero") or not shapes or len(colours) != 1:
        return None
    colour = colours.pop()
    if not (colour.startswith("#") or colour == "black"):
        return None
    return tuple(view), colour, shapes


def _image(page: _Page, o: dict, cw: int, ch: int, uploaded_files: dict) -> None:
    opacity = float(o.get("opacity") if o.get("opacity") is not None else 1.0)
    w, h = _fit_box(float(o.get("width") or 0) * cw / 100.0, float(o.get("height") or 0) * ch / 100.0, cw, ch)
    if opacity <= 0 or w <= 0 or h <= 0:
        return
    x, y = float(o.get("x") or 0) * cw / 100.0, float(o.get("y") or 0) * ch / 100.0
    turn = _turned(x, y, float(o.get("rotation") or 0.0))

    icon = _ICON_SRC.match(str(o.get("src") or "")) if o.get("source") != "local" else None
    # Paths are solid, so a faded icon goes in as the picture it is.
    converted = icon_paths(icon_store.icon_svg(icon[1].lower(), icon[2].lower())) if icon and opacity >= 1 else None
    if converted:
        (vx, vy, vw, vh), colour, shapes = converted
        to_canvas = turn.translate(x, y).scale(w / vw, h / vh).translate(-vx, -vy)
        page.ink(_parse_color(colour))
        for svg, even_odd in shapes:
            SVGPath.fromstring(svg).draw(TransformPen(_PdfPen(page.ops), to_canvas))
            page.ops.append("f*" if even_odd else "f")
        return

    path = _resolve_image_path(o, uploaded_files)
    if not path:
        raise ValueError(f"A picture in this design has no file to print (label {o.get('label')!r}).")
    # Twice the printed size is all the sharpness the page can use; a phone
    # photo embedded whole made a 46 MB file and could kill the worker.
    limit = max(_TRACE_PX[0], int(2 * max(w, h)))
    origin = turn.translate(x, y)
    if page.exact_inks:
        _flat_art(page, path, origin, w, h)
        return
    picture = open_source_rgba(path, fit_to=(limit, limit))
    picture.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    if opacity < 1.0:
        picture.putalpha(picture.getchannel("A").point(lambda v: int(v * opacity)))
        page.image(picture, origin.translate(0, h).scale(w, -h))
        return
    _artwork(page, picture, origin, w, h)


def flat_colours(picture) -> list[tuple[int, int, int]] | None:
    """The inks, largest first, of a picture made for a colour limit: every pixel
    is exactly one of them or see-through. None for any other picture."""
    if max(picture.size) != FLAT_ART_PX or sum(picture.getchannel("A").histogram()[1:255]):
        return None
    colours = picture.getcolors(MAX_FLAT_COLOURS * 2)
    if not colours:
        return None
    inks = [c[:3] for _, c in sorted(colours, reverse=True) if c[3]]
    return inks if 0 < len(inks) <= MAX_FLAT_COLOURS else None


def _flat_art(page: _Page, path: str, origin: Transform, w: float, h: float) -> None:
    """Art of exact inks as paths, `w` x `h` canvas px with its corner at `origin`."""
    if path not in page.traced:
        page.traced[path] = _traced_inks(open_source_rgba(path))
    size, layers = page.traced[path]
    to_canvas = origin.scale(w / size[0], h / size[1])
    for ink, paths in layers:
        page.ink(ink)
        for d, dx, dy in paths:
            parse_path(d, TransformPen(_PdfPen(page.ops), to_canvas.translate(dx, dy)))
            page.ops.append("f")


def _traced_inks(picture) -> tuple[tuple[int, int], list]:
    """(size, [(ink, its shapes)]), the largest ink first. A colour runs a little
    way under the ones drawn after it (a trap), never past the art's own edge."""
    inks = flat_colours(picture)
    if not inks:
        raise ValueError("A picture in this design is not in exact colours.")
    logger.info("vector picture %dx%d px: traced (%d inks)", picture.width, picture.height, len(inks))
    masks = ink_masks(picture, inks)
    layers = []
    for i, ink in enumerate(inks):
        later = Image.new("L", picture.size, 0)
        for mask in masks[i + 1:]:
            later = ImageChops.lighter(later, mask)
        spread = masks[i].filter(ImageFilter.MaxFilter(2 * _TRAP_PX + 1))
        mask = ImageChops.lighter(masks[i], ImageChops.multiply(spread, later))
        layers.append((ink, _mask_paths(mask, **_COLOUR_TRACE)))
    return picture.size, layers


def ink_masks(picture, inks: list) -> list:
    """Per ink, the pixels of the art that are it."""
    alpha = picture.getchannel("A")
    return [ImageChops.multiply(_off_paper(picture, ink).point(lambda v: 0 if v else 255), alpha) for ink in inks]


def _artwork(page: _Page, picture, origin: Transform, w: float, h: float) -> None:
    """An uploaded picture or sticker, `w` x `h` canvas px with its corner at
    `origin`. The one place a picture is converted: one-ink art on light paper (a
    logo with its lettering) is traced into paths of that ink, anything else
    goes in as it is: also one-ink art still on its paper, or with white or
    faded parts, as a trace has none of these and the customer sees them."""
    paper = _paper(picture)
    whole = shows_paper(picture, paper) or _shows_faint_marks(picture)
    ink = None if whole else _single_ink(picture, paper)
    logger.info("vector picture %dx%d px: %s", picture.width, picture.height,
                "traced (one ink)" if ink else "embedded")
    if ink:
        width, height, paths = _trace(picture, paper)
        if paths:
            page.ink(ink)
            to_canvas = origin.scale(w / width, h / height)
            for d, dx, dy in paths:
                parse_path(d, TransformPen(_PdfPen(page.ops), to_canvas.translate(dx, dy)))
                page.ops.append("f")
            return
    page.image(picture, origin.translate(0, h).scale(w, -h))


def _paper(picture) -> tuple[int, int, int]:
    """The background colour of a picture: the typical colour round its edge
    when that is light (a scan on cream paper), else white (also when the edge
    is see-through)."""
    small = picture.copy()
    small.thumbnail((200, 200))
    w, h = small.size
    edge = [small.getpixel((x, y)) for x in range(w) for y in (0, h - 1)]
    edge += [small.getpixel((x, y)) for y in range(h) for x in (0, w - 1)]
    opaque = [p for p in edge if p[3] >= 128]
    if len(opaque) < len(edge) / 2:
        return 255, 255, 255
    colour = tuple(sorted(p[i] for p in opaque)[len(opaque) // 2] for i in range(3))
    return colour if sum(colour) / 3 >= 170 else (255, 255, 255)


def _single_ink(picture, paper: tuple) -> tuple[int, int, int] | None:
    """The colour of a picture in one dark ink on paper (black, a blue stamp
    scan), which tracing loses nothing of, else None. Every marked pixel must be
    that ink or a soft edge between it and the paper, and most must be the full
    ink. Two or more colours, pale inks, greys and photos are not."""
    small = picture.copy()
    small.thumbnail((600, 600))
    marked = []
    for r, g, b, a in small.getdata():
        step = (r - paper[0], g - paper[1], b - paper[2])
        if a >= 128 and max(map(abs, step)) > _PAPER_NOISE:
            marked.append(step)
    if not marked:
        return None
    # The ink: the typical colour of the half that stands out most.
    strong = sorted(marked, key=lambda s: max(map(abs, s)), reverse=True)[: len(marked) // 2 + 1]
    ink = tuple(sorted(s[i] for s in strong)[len(strong) // 2] for i in range(3))
    colour = tuple(p + d for p, d in zip(paper, ink))
    if 0.299 * colour[0] + 0.587 * colour[1] + 0.114 * colour[2] >= _PALE_FROM:
        return None
    length = sum(d * d for d in ink)
    blends = 0
    for step in marked:
        t = sum(p * d for p, d in zip(step, ink)) / length
        blends += max(abs(p - t * d) for p, d in zip(step, ink)) <= _OFF_INK
    if blends < 0.9 * len(marked):
        return None
    # Line art has half-tones only as the soft edge beside solid ink. A shade
    # or gradient has them far from any.
    off = _off_paper(small, paper)
    solid = off.point(lambda v: 255 if v >= 0.7 * max(map(abs, ink)) else 0)
    loose = ImageChops.subtract(
        off.point(lambda v: 255 if v > _PAPER_NOISE else 0), solid.filter(ImageFilter.MaxFilter(5)))
    return colour if loose.histogram()[255] <= 0.15 * len(marked) else None


def _pale_marks(off):
    """Mask of what is drawn but too faint for the ink cut, and would vanish
    (a pale tagline under a black logo). A drawn mark has a sharp edge; the
    soft shadow of a photographed stamp does not."""
    try:
        import cv2  # installed with mediapipe; only this path needs it
        import numpy as np
    except ImportError:
        logger.warning("OpenCV is missing: pale marks in one-ink art are not traced")
        return Image.new("L", off.size, 0)

    level = np.array(off)
    near_ink = cv2.dilate((level > _OFF_PAPER).astype(np.uint8), np.ones((5, 5), np.uint8))
    faint = ((level > _PAPER_NOISE) & (near_ink == 0)).astype(np.uint8)
    step = cv2.morphologyEx(level, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
    edge = (faint - cv2.erode(faint, np.ones((3, 3), np.uint8))) > 0
    count, labels = cv2.connectedComponents(faint)
    edges = np.bincount(labels[edge], minlength=count)
    sharp = np.bincount(labels[edge & (step > _SHARP)], minlength=count)
    areas = np.bincount(labels.ravel(), minlength=count)
    drawn = (areas >= 8) & (sharp > 0.6 * edges)
    drawn[0] = False  # everything that is not faint
    return Image.fromarray((drawn[labels] * 255).astype(np.uint8))


def _off_paper(picture, paper: tuple):
    """Per pixel, how far it is from the paper colour (its furthest channel);
    see-through pixels count as paper."""
    rgb = picture.convert("RGB")
    r, g, b = ImageChops.difference(rgb, Image.new("RGB", rgb.size, paper)).split()
    off = ImageChops.lighter(ImageChops.lighter(r, g), b)
    seen = picture.getchannel("A").point(lambda v: 255 if v >= 128 else 0)
    return ImageChops.multiply(off, seen)


def shows_paper(picture, paper: tuple) -> bool:
    """True when any solid pixel of the picture is its paper colour."""
    marks = _off_paper(picture, paper).point(lambda v: 255 if v > _PAPER_NOISE else 0)
    return ImageChops.subtract(picture.getchannel("A"), marks).histogram()[255] > 0


def faint_marks(alpha):
    """Mask of the half see-through pixels that are not the soft edge of solid ones."""
    solid = alpha.point(lambda v: 255 if v > _SOLID_ALPHA else 0).filter(ImageFilter.MaxFilter(5))
    return ImageChops.subtract(alpha.point(lambda v: 255 if v > _SEEN_ALPHA else 0), solid)


def _shows_faint_marks(picture) -> bool:
    alpha = picture.getchannel("A")
    return faint_marks(alpha).histogram()[255] > _FAINT_SHARE * sum(alpha.histogram()[_SEEN_ALPHA + 1:])


def _trace(picture, paper: tuple) -> tuple[int, int, list[tuple[str, float, float]]]:
    """(width, height, [(path data, x, y)]) of the picture's ink: every
    visible pixel that is clearly not the paper colour."""
    low, high = _TRACE_PX
    long_side = max(picture.size)
    scale = min(high, max(low, long_side)) / long_side
    size = (max(1, round(picture.width * scale)), max(1, round(picture.height * scale)))
    big = picture.resize(size, Image.Resampling.LANCZOS)
    # A slight blur before the cut takes the stair steps off hard-edged art.
    soft = big.filter(ImageFilter.GaussianBlur(max(0.6, scale * 0.45)))
    soft.putalpha(big.getchannel("A"))
    ink = _off_paper(soft, paper).point(lambda v: 255 if v > _OFF_PAPER else 0)
    pale = _pale_marks(_off_paper(picture, paper)).resize(size, Image.Resampling.BILINEAR)
    ink = ImageChops.lighter(ink, pale.point(lambda v: 255 if v > 127 else 0))
    if not ink.getbbox():
        return size[0], size[1], []
    return size[0], size[1], _mask_paths(ink)


def _mask_paths(mask, **settings) -> list[tuple[str, float, float]]:
    """[(path data, x, y)] round the white areas of a mask, holes included."""
    flat = ImageChops.invert(mask).convert("RGBA")
    try:
        svg = vtracer.convert_pixels(flat.tobytes(), *mask.size, vtracer.Config(clustering="bw", **settings))
    except BaseException as exc:
        # A Rust panic (an endlessly jagged outline) is no Exception: the render
        # task would not see it and the job would hang.
        if type(exc).__name__ != "PanicException":
            raise
        raise ValueError("A picture in this design is too detailed to trace.") from exc
    paths = []
    for el in ElementTree.fromstring(svg.encode()).iter():
        if el.tag.rsplit("}", 1)[-1] != "path":
            continue
        moved = re.match(r"translate\(([-\d.]+)[ ,]+([-\d.]+)\)", el.get("transform") or "")
        paths.append((el.get("d") or "", float(moved[1]) if moved else 0.0, float(moved[2]) if moved else 0.0))
    return paths


# -- The file -----------------------------------------------------------------

def _points_per_px(canvas: dict) -> float:
    """PDF points per canvas pixel, from the layout's millimetres when it has them."""
    if canvas.get("widthMm"):
        return float(canvas["widthMm"]) / float(canvas["width"]) * 72.0 / 25.4
    return 72.0 / float(canvas.get("dpi") or 300)


def _pdf(page: _Page, width: float, height: float, to_page: str) -> bytes:
    content = zlib.compress("\n".join([f"q {to_page} cm 4 M", *page.ops, "Q"]).encode("ascii"))
    objects: list[bytes] = []

    def stream(head: str, data: bytes) -> bytes:
        return f"<< {head} /Filter /FlateDecode /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream"

    # 1 catalog, 2 pages, 3 page, 4 content, then each picture and its alpha.
    names = " ".join(f"/Im{i} {5 + 2 * i} 0 R" for i in range(len(page.images)))
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objects.append((
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width:.3f} {height:.3f}] "
        f"/Contents 4 0 R /Resources << /XObject << {names} >> >> >>"
    ).encode())
    objects.append(stream("", content))
    for i, (w, h, space, colour, alpha) in enumerate(page.images):
        head = f"/Type /XObject /Subtype /Image /Width {w} /Height {h} /BitsPerComponent 8"
        objects.append(stream(f"{head} /ColorSpace /{space} /SMask {6 + 2 * i} 0 R", colour))
        objects.append(stream(f"{head} /ColorSpace /DeviceGray", alpha))

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    out.write("".join(f"{o:010d} 00000 n \n" for o in offsets).encode())
    out.write(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


def render_vector_pdf(
    canvas: dict, overlays: list | None, uploaded_files: dict | None = None, print_box: tuple | None = None,
    exact_inks: bool = False,
) -> bytes:
    """One canvas's print file. `print_box` (l, t, r, b in canvas px) is the
    layout's bleed area when it prints only that; None prints the whole canvas.
    `exact_inks`: the layout limits its colours."""
    cw, ch = canvas["width"], canvas["height"]
    check_overlays(overlays or [])
    page = _Page(exact_inks)
    for o in overlays or []:
        kind = o.get("type")
        if kind == "text":
            _text(page, o, cw, ch)
        elif kind == arc_text.KIND:
            _arc_text(page, o, cw, ch)
        elif kind == "shape":
            _shape(page, o, cw, ch)
        elif kind == "image":
            _image(page, o, cw, ch, uploaded_files or {})
        else:
            raise ValueError(f"Unknown item in this design: {kind!r}.")
    scale = _points_per_px(canvas)
    left, top, right, bottom = print_box or (0, 0, cw, ch)
    height = (bottom - top) * scale
    to_page = f"{scale:.6f} 0 0 {-scale:.6f} {-left * scale:.3f} {top * scale + height:.3f}"
    return _pdf(page, (right - left) * scale, height, to_page)
