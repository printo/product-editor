"""
Production marks on a canvas print (`printSheet.marks`): a white strip outside
what prints, carrying fold marks in line with the print area's edges, a TOP
arrow and the order's label. On the print file only, never on the mock or in
the editor. Pixel sizes below are at 300 DPI, the ones Production approved on a
sample (2026-12-31); at another DPI they scale, so the strip and the lettering
keep their size on paper.
"""
from __future__ import annotations

from PIL import Image, ImageDraw

from services.fonts import get_font
from services.print_sheet import frame_bleed_px, print_dpi

BORDER = 150            # the white strip, 0.5 in on each side
TICK_FROM, TICK_TO = 10, 135    # a fold mark, from the outer edge; stops short of the print
LINE = 4
FONT_PX = 64


def _print_area_box_px(frames: list, px_per_mm: float) -> tuple[int, int, int, int]:
    """The box around the print areas (each saved frame less its bleed), in
    canvas pixels."""
    rects = []
    for frame in frames:
        bleed = frame_bleed_px(frame, px_per_mm)
        rects.append((
            frame["x"] + bleed, frame["y"] + bleed,
            frame["x"] + frame["width"] - bleed, frame["y"] + frame["height"] - bleed,
        ))
    lefts, tops, rights, bottoms = zip(*rects)
    return min(lefts), min(tops), max(rights), max(bottoms)


def mark_label(order_id: str, size_mm: tuple[float, float], panel: tuple[int, int]) -> str:
    width, height = (f"{round(mm / 25.4, 1):g}" for mm in size_mm)
    return f"ORDER {order_id or '-'}    |    {width} × {height} in    |    PANEL {panel[0]} of {panel[1]}"


def add_production_marks(print_img: Image.Image, surface_def: dict, print_box, order_id: str) -> Image.Image:
    """`print_img` (the canvas, or its crop to `print_box`) on a larger white
    page with the marks. Closes `print_img`."""
    canvas = surface_def["canvas"]
    width_mm = canvas.get("widthMm")
    px_per_mm = canvas["width"] / width_mm if width_mm else (canvas.get("dpi") or 300) / 25.4
    left, top, right, bottom = _print_area_box_px(surface_def["frames"], px_per_mm)
    size_mm = ((right - left) / px_per_mm, (bottom - top) / px_per_mm)
    label = mark_label(order_id, size_mm, surface_def.get("panel", (1, 1)))
    if print_box:
        left, right = left - print_box[0], right - print_box[0]
        top, bottom = top - print_box[1], bottom - print_box[1]

    scale = print_dpi(canvas) / 300

    def at(px_at_300: int) -> int:
        return max(1, round(px_at_300 * scale))

    border, tick_from, tick_to = at(BORDER), at(TICK_FROM), at(TICK_TO)
    line, font_px = at(LINE), at(FONT_PX)

    page = Image.new("RGB", (print_img.width + 2 * border, print_img.height + 2 * border), "white")
    page.paste(print_img, (border, border))
    print_img.close()
    draw = ImageDraw.Draw(page)
    w, h = page.size
    for x in (border + left, border + right):
        draw.line([(x, tick_from), (x, tick_to)], fill="black", width=line)
        draw.line([(x, h - tick_to), (x, h - tick_from)], fill="black", width=line)
    for y in (border + top, border + bottom):
        draw.line([(tick_from, y), (tick_to, y)], fill="black", width=line)
        draw.line([(w - tick_to, y), (w - tick_from, y)], fill="black", width=line)

    font = get_font(font_px)
    cx, cy = w // 2, border // 2
    draw.polygon(
        [(cx - at(110), cy - at(38)), (cx - at(150), cy + at(32)), (cx - at(70), cy + at(32))], fill="black",
    )
    draw.text((cx - at(40), cy), "TOP", font=font, fill="black", anchor="lm")
    room = right - left - 2 * line      # between the two bottom fold marks
    size = font_px
    while size > 1 and draw.textlength(label, font=font) > room:    # a long order number on a small canvas
        size -= 1
        font = get_font(size)
    draw.text((border + (left + right) // 2, h - border // 2), label, font=font, fill="black", anchor="mm")
    return page
