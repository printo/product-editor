"""How large a canvas a layout may ask the print engine to draw.

The engine draws each canvas whole, in the worker's memory, so the memory a
print needs grows with the canvas's pixel count. Measured 2026-12-04 on
Pillow 13, one photo in Fit with a blurred fill: a 28 megapixel canvas peaks
at 0.7 GB, 46 at 1.1 GB, 68 at 1.6 GB and 95 at 2.2 GB (a photo that fills its
print area needs about a quarter less). The worker's cap is 2 GB, shared by
its two slots. A worker that runs out is killed by the kernel: the job
stays in `processing`, nothing is retried and no failure webhook is sent. So a
canvas the server cannot print is refused when ops save the layout, with the
size named, instead of failing later on a customer's order.

One rule, used by the layout save. Every canvas the engine would draw is
checked: the layout's own, each side of a product, a book's cover and pages
and a calendar's cover sheets. Pure functions: no Django, no I/O.
"""
from __future__ import annotations

import math
from typing import Any, Iterator, Mapping


def _number(value: Any) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return 0.0
    return n if n == n and n not in (float('inf'), float('-inf')) else 0.0


def _labelled_canvases(definition: Mapping[str, Any]) -> Iterator[tuple[str, Mapping[str, Any]]]:
    """(name of the side, its canvas) for every canvas a render would draw."""
    if isinstance(definition.get('canvas'), Mapping):
        yield 'default', definition['canvas']
    surfaces = definition.get('surfaces')
    if isinstance(surfaces, list):
        for index, surface in enumerate(surfaces):
            if isinstance(surface, Mapping) and isinstance(surface.get('canvas'), Mapping):
                yield str(surface.get('key', index)), surface['canvas']
    book = definition.get('book')
    if isinstance(book, Mapping):
        for role in ('cover', 'innerPage', 'backCover'):
            block = book.get(role)
            if isinstance(block, Mapping) and isinstance(block.get('canvas'), Mapping):
                yield role, block['canvas']
    for cover in ('frontCover', 'backCover'):
        block = definition.get(cover)
        if isinstance(block, Mapping) and isinstance(block.get('canvas'), Mapping):
            yield cover, block['canvas']


def megapixels(canvas: Mapping[str, Any]) -> float:
    """A canvas's size in millions of pixels; 0 when it has no readable size."""
    return max(0.0, _number(canvas.get('width'))) * max(0.0, _number(canvas.get('height'))) / 1_000_000


def limit_from_text(raw: Any, default: float) -> float:
    """The limit as an environment variable gives it. An empty, unreadable,
    negative or non-finite value is a typo, not a decision: the default
    applies, so the site still starts and the check stays on. 0 is the
    documented way to switch the check off."""
    if raw is None or not str(raw).strip():
        return default
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return default
    if value != value or value in (float('inf'), float('-inf')) or value < 0:
        return default
    return value


def _inches(canvas: Mapping[str, Any]) -> tuple[float, float]:
    """A canvas's size in inches: from its millimetres, else from its pixels
    at its own dpi (300 when it names none)."""
    width_px, height_px = _number(canvas.get('width')), _number(canvas.get('height'))
    width_mm, height_mm = _number(canvas.get('widthMm')), _number(canvas.get('heightMm'))
    dpi = _number(canvas.get('dpi')) or 300.0
    if width_mm > 0 and width_px > 0:
        dpi = width_px / (width_mm / 25.4)
    width_in = width_mm / 25.4 if width_mm > 0 else width_px / dpi
    height_in = height_mm / 25.4 if height_mm > 0 else height_px / dpi
    return round(width_in, 1), round(height_in, 1)


def oversized_canvases(definition: Any, limit_megapixels: float) -> list[dict]:
    """The canvases over the limit, as `{side, width, height, megapixels,
    widthIn, heightIn}`. Empty when every canvas fits, the limit is switched
    off (0 or less) or the layout cannot be read."""
    if not isinstance(definition, Mapping) or not limit_megapixels or limit_megapixels <= 0:
        return []
    found = []
    for side, canvas in _labelled_canvases(definition):
        size = megapixels(canvas)
        if size > limit_megapixels:
            found.append({
                'side': side,
                'width': int(_number(canvas.get('width'))),
                'height': int(_number(canvas.get('height'))),
                'megapixels': round(size, 1),
                'widthIn': _inches(canvas)[0],
                'heightIn': _inches(canvas)[1],
            })
    return found


def too_large_message(oversized: list[dict], limit_megapixels: float) -> str:
    """The reason as Catalog Ops read it: which canvas, how large it is in
    their own units, and the largest size of the same shape that would fit.
    The server's limit setting is not named: raising it is a decision about the
    print server's memory, not a way round this message. A layout's own DPI is
    named, when lowering it would help."""
    limit = f"{limit_megapixels:g}"
    parts = []
    over_150 = any((item.get('widthIn') or 0) > 0 and item['width'] / item['widthIn'] > 151 for item in oversized)
    hint = " For a very large print, set DPI to 150." if over_150 else ""
    for item in oversized:
        where = "This canvas" if item['side'] == 'default' else f"Side '{item['side']}'"
        size = f"{item['width']} x {item['height']} px, {item['megapixels']:g} million pixels"
        width_in, height_in = item.get('widthIn') or 0, item.get('heightIn') or 0
        if width_in > 0 and height_in > 0 and item['megapixels'] > 0:
            shrink = math.sqrt(limit_megapixels / item['megapixels'])
            fits = f"{math.floor(width_in * shrink * 10) / 10:g} x {math.floor(height_in * shrink * 10) / 10:g} in"
            parts.append(f"{where} is {width_in:g} x {height_in:g} in ({size}); at this shape the largest that fits is about {fits}")
        else:
            parts.append(f"{where} is {size}")
    return (
        f"{'; '.join(parts)}. The print server can make a canvas of up to {limit} million pixels. "
        f"Make the canvas smaller, or talk to the tech team before offering this size.{hint}"
    )
