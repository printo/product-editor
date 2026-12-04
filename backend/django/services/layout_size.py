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


def oversized_canvases(definition: Any, limit_megapixels: float) -> list[dict]:
    """The canvases over the limit, as `{side, width, height, megapixels}`.
    Empty when every canvas fits, the limit is switched off (0 or less) or the
    layout cannot be read."""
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
            })
    return found


def too_large_message(oversized: list[dict], limit_megapixels: float) -> str:
    """Ops-facing reason: which canvas, how large it is and what the limit is."""
    limit = f"{limit_megapixels:g}"
    parts = []
    for item in oversized:
        where = "This canvas" if item['side'] == 'default' else f"Side '{item['side']}'"
        parts.append(f"{where} is {item['width']} x {item['height']} px ({item['megapixels']:g} megapixels)")
    return (
        f"{'; '.join(parts)}. The largest canvas the server can print is {limit} megapixels. "
        "Make the canvas smaller, or ask the tech team to raise the limit (MAX_LAYOUT_MEGAPIXELS)."
    )
