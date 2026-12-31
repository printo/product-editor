"""
Production marks on a canvas print (`printSheet.marks`): a white strip outside
what prints, carrying fold marks in line with the print area's edges, a TOP
arrow and the order's label. On the print file only, never on the mock or in
the editor. Pixel sizes are for the engine's 300 DPI output, and are the ones
Production approved on a sample (2026-12-31).
"""
from __future__ import annotations

from PIL import Image, ImageDraw

from services.fonts import get_font
from services.print_sheet import frame_bleed_px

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

    page = Image.new("RGB", (print_img.width + 2 * BORDER, print_img.height + 2 * BORDER), "white")
    page.paste(print_img, (BORDER, BORDER))
    print_img.close()
    draw = ImageDraw.Draw(page)
    w, h = page.size
    for x in (BORDER + left, BORDER + right):
        draw.line([(x, TICK_FROM), (x, TICK_TO)], fill="black", width=LINE)
        draw.line([(x, h - TICK_TO), (x, h - TICK_FROM)], fill="black", width=LINE)
    for y in (BORDER + top, BORDER + bottom):
        draw.line([(TICK_FROM, y), (TICK_TO, y)], fill="black", width=LINE)
        draw.line([(w - TICK_TO, y), (w - TICK_FROM, y)], fill="black", width=LINE)

    font = get_font(FONT_PX)
    cx, cy = w // 2, BORDER // 2
    draw.polygon([(cx - 110, cy - 38), (cx - 150, cy + 32), (cx - 70, cy + 32)], fill="black")
    draw.text((cx - 40, cy), "TOP", font=font, fill="black", anchor="lm")
    room = right - left - 2 * LINE      # between the two bottom fold marks
    length = draw.textlength(label, font=font)
    if length > room:       # a long order number on a small canvas
        font = get_font(max(1, int(FONT_PX * room / length)))
    draw.text((BORDER + (left + right) // 2, h - BORDER // 2), label, font=font, fill="black", anchor="mm")
    return page
