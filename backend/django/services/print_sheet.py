"""
What a layout prints: its print sheet and its two mask slots.

Catalog Ops reported (2026-10-26) that a physical photo frame could not be set
up right with one mask and a "Mask on Export" switch: printed, the picture of
the wooden frame was baked into the sheet; not printed, the sheet was the whole
canvas with white around the window. The print they need is the **bleed area**
only: the visible window grown by its bleed, the strip hidden under the frame
or trimmed after printing. The customer preview and the storefront mock still
show the frame.

Two things replace the switch:

* `printSheet` — `{mode: 'canvas' | 'bleed'}`. `canvas` (and absent) prints
  the whole canvas as before, byte for byte. `bleed` prints the bleed area taken
  **from the photo windows**: the box around every frame (each frame's
  rectangle already includes its own bleed), worked out at render time, nothing
  stored, so the print follows the windows wherever ops move them. Nothing is
  ever typed: what prints is exactly what the customer's windows show (Kannan,
  2026-10-26, when a typed rectangle was tried and dropped the same day).
  `bleed` is never a default: a layout such as the retro polaroid keeps its
  white border and caption in the print.
* Two mask slots in place of one. `frameMaskUrl` is placed **outside** the
  bleed area (the frame picture): drawn in every preview and in the mock,
  never printed, even where its pixels overlap the bleed ring.
  `artworkMaskUrl` is placed **inside** (artwork with photo holes): drawn in
  previews and the mock, printed, cropped to the bleed area with everything
  else. Above photos and overlays the order is artwork, then frame on top.
  Nothing is ticked as printable; placement decides.

The legacy pair is read compatibly: `maskUrl` with `maskOnExport: true` is the
artwork slot, `maskUrl` with it false or absent is the frame slot. Every
layout-serving response carries all four keys for one release
(`with_legacy_mask_fields`) so nothing downstream breaks. Calendars and books
keep their single mask and ignore `printSheet`.

Pure Python, no Django. The TypeScript twin of the slot rule is
`frontend/nextjs/src/lib/mask-slots.ts`.
"""
from __future__ import annotations

import math
from typing import Any, Optional

PRINT_SHEET_MODES = ("canvas", "bleed")
# `printSheet.background`: what the print file holds where the customer placed
# nothing. Absent (and 'white') is the opaque white sheet every layout has
# always printed. 'transparent' is for a product printed straight onto its
# material (a bag, a shirt, most gifts): no ink goes down there, so the PNG is
# see-through there and every preview shows the product picture through it.
PRINT_SHEET_BACKGROUNDS = ("white", "transparent")
# What fills a print area's bleed: the photo running on into it (as always),
# or a blurred mirror of the photo's edge with the photo itself held to the
# print area, for a canvas stretched over a bar.
PRINT_SHEET_BLEED_FILLS = ("photo", "blur")
FRAME_MASK = "frameMaskUrl"
ARTWORK_MASK = "artworkMaskUrl"


def _url(value: Any) -> Optional[str]:
    return value if isinstance(value, str) and value.strip() else None


def resolve_mask_slots(block: dict) -> tuple[Optional[str], Optional[str]]:
    """`(frame_mask_url, artwork_mask_url)` for a layout, surface or book role.

    The new keys win as soon as either holds a URL; otherwise the legacy pair
    decides which slot the one mask was in. Two empty new keys beside a
    legacy mask (a read adds them to every response) never hide it.
    """
    if not isinstance(block, dict):
        return None, None
    frame, artwork = _url(block.get(FRAME_MASK)), _url(block.get(ARTWORK_MASK))
    if frame or artwork:
        return frame, artwork
    legacy = _url(block.get("maskUrl"))
    if legacy is None:
        return None, None
    if block.get("maskOnExport") is True:
        return None, legacy
    return legacy, None


def mask_blocks(definition: dict) -> list:
    """Every dict in a layout that may carry mask slots: the root, each
    `surfaces[]` entry and each authored `book.<role>`."""
    if not isinstance(definition, dict):
        return []
    blocks = [definition]
    surfaces = definition.get("surfaces")
    if isinstance(surfaces, list):
        blocks.extend(s for s in surfaces if isinstance(s, dict))
    book = definition.get("book")
    if isinstance(book, dict):
        blocks.extend(book[r] for r in ("cover", "innerPage", "backCover") if isinstance(book.get(r), dict))
    return blocks


def uses_single_mask(definition: dict) -> bool:
    """Calendars and books keep one mask and the on/off export switch."""
    return isinstance(definition, dict) and definition.get("productType") in ("calendar", "book")


def normalize_mask_slots(block: dict) -> None:
    """In place: store the frame picture and drop everything else.

    Used on save for generic layouts so a definition written from now on has
    one shape. A generic layout has no artwork of its own (artwork belongs to
    a template, since 2026-11-06), so one still sent, by an open page during a
    deploy or an old script, is taken as the frame picture and never prints.
    Calendars and books are left as they are (see uses_single_mask).
    """
    frame, artwork = resolve_mask_slots(block)
    block[FRAME_MASK] = frame or artwork
    block.pop(ARTWORK_MASK, None)
    block.pop("maskUrl", None)
    block.pop("maskOnExport", None)


def move_artwork_to_frame(definition: dict) -> list:
    """In place: on a generic layout, what is in the artwork slot becomes the
    frame picture. Returns one `{artwork, frame, kept_frame}` per block changed.
    `manage.py move_artwork_to_frame` runs it over the catalogue once.
    """
    if not isinstance(definition, dict) or uses_single_mask(definition):
        return []
    moved = []
    for block in mask_blocks(definition):
        frame, artwork = resolve_mask_slots(block)
        if not artwork:
            continue
        normalize_mask_slots(block)
        moved.append({"artwork": artwork, "frame": frame, "kept_frame": bool(frame)})
    return moved


def _with_all_mask_keys(block: dict) -> dict:
    out = dict(block)
    frame, artwork = resolve_mask_slots(block)
    out[FRAME_MASK] = frame
    out[ARTWORK_MASK] = artwork
    # The legacy pair can carry one URL. The frame picture is the one every
    # preview shows on top, so a legacy reader keeps drawing the same thing;
    # `maskOnExport` then says whether that one URL is the printed slot.
    out["maskUrl"] = frame or artwork
    out["maskOnExport"] = bool(artwork) and frame is None
    return out


def with_legacy_mask_fields(data):
    """A copy of a layout response (or a list of them) with the two slots and
    the derived legacy `maskUrl` / `maskOnExport` on the root, every surface
    and every book role. Never mutates the cached input."""
    if isinstance(data, list):
        return [with_legacy_mask_fields(d) for d in data]
    if not isinstance(data, dict):
        return data
    out = _with_all_mask_keys(data)
    surfaces = data.get("surfaces")
    if isinstance(surfaces, list):
        out["surfaces"] = [_with_all_mask_keys(s) if isinstance(s, dict) else s for s in surfaces]
    book = data.get("book")
    if isinstance(book, dict):
        out["book"] = {
            k: (_with_all_mask_keys(v) if k in ("cover", "innerPage", "backCover") and isinstance(v, dict) else v)
            for k, v in book.items()
        }
    return out


def is_svg_url(url: Any) -> bool:
    return isinstance(url, str) and url.split("?", 1)[0].lower().endswith(".svg")


def has_svg_mask(block: dict) -> bool:
    return any(is_svg_url(u) for u in resolve_mask_slots(block) if u)


# ── Print sheet ──────────────────────────────────────────────────────────────

def print_sheet_mode(block: dict) -> str:
    sheet = block.get("printSheet") if isinstance(block, dict) else None
    if isinstance(sheet, dict) and sheet.get("mode") == "bleed":
        return "bleed"
    return "canvas"


def transparent_background(block: dict) -> bool:
    """True when the block prints on a see-through background
    (`printSheet.background == 'transparent'`). Twin of
    `transparentBackground` in frontend/nextjs/src/lib/print-sheet.ts."""
    sheet = block.get("printSheet") if isinstance(block, dict) else None
    return isinstance(sheet, dict) and sheet.get("background") == "transparent"


def blurred_bleed(block: dict) -> bool:
    """True when the block's print areas wrap (`printSheet.bleedFill ==
    'blur'`): each photo is fitted to its print area and the bleed round it is
    a blurred mirror of the print area's edge, so the picture a customer
    framed is what faces the room and the blur is what goes round the bar.
    Never on a see-through sheet, which takes no fill at all. Twin of
    `blurredBleed` in frontend/nextjs/src/lib/print-sheet.ts."""
    sheet = block.get("printSheet") if isinstance(block, dict) else None
    return (
        isinstance(sheet, dict)
        and sheet.get("bleedFill") == "blur"
        and sheet.get("background") != "transparent"
    )


def production_marks(block: dict) -> bool:
    """True when the print file carries Production's marks in a white strip
    round it (`printSheet.marks`, services/print_marks.py). Never on a
    see-through sheet."""
    sheet = block.get("printSheet") if isinstance(block, dict) else None
    return (
        isinstance(sheet, dict)
        and sheet.get("marks") is True
        and sheet.get("background") != "transparent"
    )


def any_transparent_background(definition: dict) -> bool:
    """True when any side of a generic layout prints on a see-through
    background. Calendars and books never do."""
    if not isinstance(definition, dict) or uses_single_mask(definition):
        return False
    return any(transparent_background(block) for _, block in surface_blocks(definition))


def validate_print_sheet(block: dict) -> Optional[dict]:
    """A cleaned `printSheet` for storage, or None when the block has none.

    Raises ValueError with an ops-readable message for anything but
    `{mode: 'canvas' | 'bleed', background?: 'white' | 'transparent',
    bleedFill?: 'photo' | 'blur', marks?: bool, split?: bool}`: the bleed area always comes
    from the photo windows, so a rectangle of any kind is refused rather than
    stored. `background` is stored only when it is 'transparent', `bleedFill`
    only when it is 'blur', `marks` and `split` only when true, so a layout
    without them keeps the shape it always had.
    """
    sheet = block.get("printSheet")
    if sheet is None:
        return None
    if not isinstance(sheet, dict):
        raise ValueError("printSheet must be an object with a `mode`.")
    mode = sheet.get("mode", "canvas")
    if mode not in PRINT_SHEET_MODES:
        raise ValueError("printSheet.mode must be 'canvas' (the whole canvas) or 'bleed' (the bleed area).")
    extra = sorted(k for k in sheet if k not in ("mode", "background", "bleedFill", "marks", "split"))
    if extra:
        raise ValueError(
            "printSheet takes only `mode`, `background`, `bleedFill`, `marks` and `split`; the bleed area always comes "
            f"from the photo windows (unexpected: {', '.join(extra)})."
        )
    marks = sheet.get("marks", False)
    if not isinstance(marks, bool):
        raise ValueError("printSheet.marks must be true or false.")
    split = sheet.get("split", False)
    if not isinstance(split, bool):
        raise ValueError("printSheet.split must be true or false.")
    background = sheet.get("background", "white")
    if background not in PRINT_SHEET_BACKGROUNDS:
        raise ValueError("printSheet.background must be 'white' or 'transparent'.")
    bleed_fill = sheet.get("bleedFill", "photo")
    if bleed_fill not in PRINT_SHEET_BLEED_FILLS:
        raise ValueError("printSheet.bleedFill must be 'photo' (the photo runs into the bleed) or 'blur' (a blurred edge).")
    if bleed_fill == "blur" and background == "transparent":
        raise ValueError(
            "A blurred bleed cannot be used with a transparent background: "
            "a see-through print has nothing behind the photo. Untick one of the two."
        )
    if marks and background == "transparent":
        raise ValueError(
            "Production marks cannot be used with a transparent background. Untick one of the two."
        )
    if split and background == "transparent":
        raise ValueError("Split canvas cannot be used with a transparent background. Untick one of the two.")
    cleaned = {"mode": mode}
    if background == "transparent":
        cleaned["background"] = "transparent"
    if bleed_fill == "blur":
        cleaned["bleedFill"] = "blur"
    if marks:
        cleaned["marks"] = True
    if split:
        cleaned["split"] = True
    return cleaned


def frame_bleed_px(frame: dict, px_per_mm: float) -> int:
    """A saved frame's bleed in canvas pixels, 0 when it would leave no print
    area inside. The one rounding for the wrap and for its fold marks."""
    bleed = int(round(max(0.0, float(frame.get("bleedMm") or 0)) * px_per_mm))
    if frame["width"] - 2 * bleed < 1 or frame["height"] - 2 * bleed < 1:
        return 0
    return bleed


def canvas_px_per_mm(canvas: dict) -> float:
    width_mm = canvas.get("widthMm")
    return canvas["width"] / width_mm if width_mm else (canvas.get("dpi") or 300) / 25.4


def print_area_rects_px(frames: list, px_per_mm: float) -> list:
    """Each print area, `(left, top, right, bottom)` in canvas pixels: its
    saved frame less its bleed. `frames` are in pixels."""
    rects = []
    for frame in frames:
        bleed = frame_bleed_px(frame, px_per_mm)
        rects.append((
            frame["x"] + bleed, frame["y"] + bleed,
            frame["x"] + frame["width"] - bleed, frame["y"] + frame["height"] - bleed,
        ))
    return rects


def print_dpi(canvas) -> float:
    """The DPI a canvas's print file is labelled with: the layout's own (300,
    or 150 for very large prints), 300 when it names none or nonsense."""
    try:
        dpi = float((canvas or {}).get("dpi") or 300)
    except (TypeError, ValueError):
        return 300
    return dpi if 0 < dpi < 10000 else 300


def windows_bleed_box_px(frames: list, canvas: dict) -> Optional[tuple[int, int, int, int]]:
    """The box around every frame's pixel rectangle (each already includes
    its own bleed), clamped to the canvas; None without frames."""
    if not frames:
        return None
    canvas_w, canvas_h = int(canvas["width"]), int(canvas["height"])
    left = min(int(f["x"]) for f in frames)
    top = min(int(f["y"]) for f in frames)
    right = max(int(f["x"]) + int(f["width"]) for f in frames)
    bottom = max(int(f["y"]) + int(f["height"]) for f in frames)
    return max(0, left), max(0, top), min(canvas_w, right), min(canvas_h, bottom)


def resolve_print_box(surface_def: dict) -> Optional[tuple[int, int, int, int]]:
    """The pixel box `(left, top, right, bottom)` the print is cropped to, or
    None to print the whole canvas.

    `surface_def` is an engine surface: `canvas` in pixels and `frames`
    already normalised to pixels. Raises ValueError when a bleed sheet would
    be empty, so a bad layout fails the job visibly instead of printing the
    wrong sheet.
    """
    if print_sheet_mode(surface_def) != "bleed":
        return None
    canvas = surface_def["canvas"]
    box = windows_bleed_box_px(surface_def.get("frames") or [], canvas)
    if box is None:
        return None
    left, top, right, bottom = box
    if right - left <= 0 or bottom - top <= 0:
        raise ValueError(
            f"The bleed area of surface '{surface_def.get('key', 'default')}' is empty "
            f"({left}, {top}) to ({right}, {bottom}) px; check the layout's photo windows."
        )
    if (left, top, right, bottom) == (0, 0, int(canvas["width"]), int(canvas["height"])):
        return None
    return box


# ── Window box: the size a layout template is keyed on ───────────────────────
#
# A template is bound to the box around a layout's photo windows as the
# layout stores them (each already grown by its bleed): the bleed area when
# there is a bleed, the print area when there is none (Kannan, 2026-10-28).
# Two layouts share templates when that box is the same size to the
# millimetre, whatever the canvas around it (a 1-inch and a half-inch frame
# picture around the same window). The TypeScript twin is
# `frontend/nextjs/src/lib/print-sheet.ts`, pinned by
# storage/parity-fixtures/template-window-box.json.

def _mm(value: Any) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return 0.0
    return n if n == n else 0.0  # NaN → 0


def _round_half_up(value: float) -> int:
    """JavaScript's Math.round for the non-negative numbers a box has."""
    return int(math.floor(value + 0.5))


def _round2(value: float) -> float:
    """Two decimals, half up, like the twin's `Math.round(v * 100) / 100`
    (Python's `round` is half-even and would differ at an exact .xx5)."""
    return math.floor(value * 100 + 0.5) / 100


def surface_blocks(definition: dict) -> list:
    """`[(surface key, block)]` for a layout: each `surfaces[]` entry of a
    product layout, else the root as `default`."""
    if not isinstance(definition, dict):
        return []
    surfaces = definition.get("surfaces")
    if definition.get("type") == "product" and isinstance(surfaces, list):
        return [(str(s.get("key") or "unknown"), s) for s in surfaces if isinstance(s, dict)]
    return [("default", definition)]


def _frame_rects_mm(block: dict, *, inset_bleed: bool) -> list:
    canvas = block.get("canvas") if isinstance(block, dict) else None
    if not isinstance(canvas, dict):
        return []
    w_mm, h_mm = _mm(canvas.get("widthMm")), _mm(canvas.get("heightMm"))
    if w_mm <= 0 or h_mm <= 0:
        return []
    rects = []
    for f in block.get("frames") or []:
        if not isinstance(f, dict):
            continue
        left, top = _mm(f.get("x")) * w_mm, _mm(f.get("y")) * h_mm
        width, height = _mm(f.get("width")) * w_mm, _mm(f.get("height")) * h_mm
        if inset_bleed:
            b = max(0.0, _mm(f.get("bleedMm")))
            if b > 0 and width - 2 * b > 0 and height - 2 * b > 0:
                left, top, width, height = left + b, top + b, width - 2 * b, height - 2 * b
        # Clamped to the canvas, as the print is.
        right, bottom = min(w_mm, left + width), min(h_mm, top + height)
        left, top = max(0.0, left), max(0.0, top)
        if right - left <= 0 or bottom - top <= 0:
            continue
        rects.append((left, top, right, bottom))
    return rects


def _box(rects: list) -> Optional[dict]:
    if not rects:
        return None
    left = min(r[0] for r in rects)
    top = min(r[1] for r in rects)
    right = max(r[2] for r in rects)
    bottom = max(r[3] for r in rects)
    return {
        "xMm": _round2(left), "yMm": _round2(top),
        "widthMm": _round2(right - left), "heightMm": _round2(bottom - top),
    }


def window_box_mm(block: dict) -> Optional[dict]:
    """The box around the windows as stored (bleed included), in mm, or None
    without windows or millimetres."""
    return _box(_frame_rects_mm(block, inset_bleed=False))


def print_area_box_mm(block: dict) -> Optional[dict]:
    """The box around the visible windows (each stored rectangle inset by its
    `bleedMm`), in mm. Equals the window box on a layout without bleed."""
    return _box(_frame_rects_mm(block, inset_bleed=True))


def box_key(box: Optional[dict]) -> Optional[str]:
    """`'117x168'`: the box's size rounded to the millimetre, the string two
    layouts must share to share templates."""
    if not box:
        return None
    return f"{_round_half_up(_mm(box.get('widthMm')))}x{_round_half_up(_mm(box.get('heightMm')))}"


def box_orientation(box: Optional[dict]) -> Optional[str]:
    """`portrait` / `landscape` / `square` of a box, or None without one. A
    template is offered only where the customer's print areas face the way
    the template's did when it was designed; a square box faces both ways."""
    if not box:
        return None
    w, h = _mm(box.get("widthMm")), _mm(box.get("heightMm"))
    if w <= 0 or h <= 0:
        return None
    if h > w:
        return "portrait"
    if w > h:
        return "landscape"
    return "square"


def template_size(definition: dict) -> dict:
    """What a template is keyed on, read from a layout's first surface:
    `{windowBox, windowKey, printAreaBox, printAreaKey, bleedMm, surfaceKeys}`
    (boxes and keys None when the layout has no windows). `surfaceKeys` names
    the layout's sides: two layouts share a template only when their sides
    match as well as their box, since the decoration is stored per side."""
    blocks = surface_blocks(definition)
    block = blocks[0][1] if blocks else {}
    window, visible = window_box_mm(block), print_area_box_mm(block)
    bleed = 0.0
    for f in block.get("frames") or []:
        if isinstance(f, dict):
            bleed = max(bleed, _mm(f.get("bleedMm")))
    return {
        "windowBox": window, "windowKey": box_key(window),
        "printAreaBox": visible, "printAreaKey": box_key(visible),
        "bleedMm": bleed,
        "surfaceKeys": [key for key, _ in blocks],
    }
