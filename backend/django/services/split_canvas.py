"""
A split canvas (`printSheet.split`): one picture across several print areas
(the panels, drawn touching), one print file for each.

The customer fills ONE print area, the box around the panels, so the editor,
the quantity rule and the saved design need nothing of their own. The panels
matter in two places: the print is cut into them, and the previews show them
pushed apart, as they will hang. Pure functions, no Django.
"""
from __future__ import annotations

from PIL import Image

from services.print_sheet import canvas_px_per_mm, print_area_rects_px

# The gap between panels in a preview, as a share of the canvas's longer side.
PREVIEW_GAP = 0.03


def is_split(block) -> bool:
    sheet = block.get("printSheet") if isinstance(block, dict) else None
    return isinstance(sheet, dict) and sheet.get("split") is True


def _frames_px(definition: dict) -> list:
    """The layout's saved frames, fractions of the canvas, in canvas pixels."""
    width, height = int(definition["canvas"]["width"]), int(definition["canvas"]["height"])
    return [
        {**f, "x": round(f["x"] * width), "y": round(f["y"] * height),
         "width": round(f["width"] * width), "height": round(f["height"] * height)}
        for f in definition["frames"]
    ]


def _gap_between(a: tuple, b: tuple, faces: list, slack: float) -> bool:
    """Whether two panels face each other across a strip that no panel covers
    any of. A strip partly covered is a set of panels at different heights."""
    for along in (0, 1):        # side by side, then one above the other
        across = 1 - along
        low, high = max(a[across], b[across]), min(a[across + 2], b[across + 2])
        start, end = min(a[along + 2], b[along + 2]), max(a[along], b[along])
        if high - low <= slack or end - start <= slack:
            continue
        if not any(
            min(p[along + 2], end) - max(p[along], start) > slack
            and min(p[across + 2], high) - max(p[across], low) > slack
            for p in faces
        ):
            return True
    return False


def _placing_problem(faces: list, slack: float) -> str | None:
    """Panels must meet edge to edge. A gap would be a strip of the photo that
    no file prints, and an overlap a strip printed twice. `slack` px of either
    is taken as touching."""
    move = "Move them so that their edges meet: the customer sees them pushed apart by itself."
    touching = [set() for _ in faces]
    for i, a in enumerate(faces):
        for j in range(i + 1, len(faces)):
            b = faces[j]
            across = min(a[2], b[2]) - max(a[0], b[0])
            down = min(a[3], b[3]) - max(a[1], b[1])
            if across > slack and down > slack:
                return f"Print areas {i + 1} and {j + 1} of the split canvas overlap. {move}"
            if _gap_between(a, b, faces, slack):
                return f"Print areas {i + 1} and {j + 1} of the split canvas have a gap between them. {move}"
            if (abs(across) <= slack < down) or (abs(down) <= slack < across):
                touching[i].add(j)
                touching[j].add(i)
    reached, waiting = {0}, [0]
    while waiting:
        for other in touching[waiting.pop()] - reached:
            reached.add(other)
            waiting.append(other)
    if len(reached) < len(faces):
        return f"The panels of a split canvas must touch each other, with no gaps. {move}"
    return None


def split_refusal(layout) -> str | None:
    """Why this layout cannot be saved as a split canvas, or None."""
    single_only = "Split canvas is for a single canvas. Untick it, or make the layout a Single Canvas."
    if layout.get("type") == "product":
        return single_only if any(is_split(s) for s in layout.get("surfaces") or []) else None
    if not is_split(layout):
        return None
    if layout.get("productType") in ("calendar", "book"):
        return single_only
    if layout.get("vectorOutput"):
        return "Split canvas cannot be used with a vector file. Untick one of the two."
    frames = layout.get("frames") or []
    if len(frames) < 2:
        return "A split canvas needs at least two print areas, one for each panel."
    if len({float(f.get("bleedMm") or 0) for f in frames}) > 1:
        return "Give every panel of a split canvas the same Bleed."
    # A panel is cut out of the canvas, so nothing of it may hang over the edge.
    for f in frames:
        for start, size in (("x", "width"), ("y", "height")):
            low = float(f.get(start) or 0)
            if low < -0.001 or low + float(f.get(size) or 0) > 1.001:
                return "Every panel and its Bleed must be inside the canvas. Make the canvas bigger or move the panel."
    scale = canvas_px_per_mm(layout["canvas"])
    return _placing_problem(print_area_rects_px(_frames_px(layout), scale), slack=scale)     # 1 mm


def one_frame(frames: list) -> dict:
    """The box around every saved frame: the one print area the customer fills.
    Works on fractions of the canvas and on pixels alike."""
    box = {}
    for start, size, start_mm, size_mm in (("x", "width", "xMm", "widthMm"), ("y", "height", "yMm", "heightMm")):
        low = min(f[start] for f in frames)
        box[start] = low
        box[size] = max(f[start] + f[size] for f in frames) - low
        if all(start_mm in f and size_mm in f for f in frames):
            box[start_mm] = min(f[start_mm] for f in frames)
            box[size_mm] = max(f[start_mm] + f[size_mm] for f in frames) - box[start_mm]
    return {**frames[0], **box, "borderRadiusMm": 0}


def pushed_apart(faces: list, width: int, height: int) -> list:
    """Where each face sits in a preview of `width` x `height` px: a gap for
    every panel edge it lies beyond, across and down, shrunk only if it would
    not fit, and centred."""
    gap = round(max(width, height) * PREVIEW_GAP)
    slack = gap // 4            # edges this close are one line

    def lines_before(edges, start) -> int:
        count, last = 0, None
        for edge in sorted(edges):
            if edge <= start + slack and (last is None or edge - last > slack):
                count, last = count + 1, edge
        return count

    rights, bottoms = [f[2] for f in faces], [f[3] for f in faces]
    moved = []
    for left, top, right, bottom in faces:
        across, down = gap * lines_before(rights, left), gap * lines_before(bottoms, top)
        moved.append((left + across, top + down, right + across, bottom + down))
    x0, y0 = min(m[0] for m in moved), min(m[1] for m in moved)
    all_w, all_h = max(m[2] for m in moved) - x0, max(m[3] for m in moved) - y0
    scale = min(1.0, width / all_w, height / all_h)
    dx, dy = (width - all_w * scale) / 2, (height - all_h * scale) / 2
    return [
        (round(dx + (left - x0) * scale), round(dy + (top - y0) * scale),
         round(dx + (right - x0) * scale), round(dy + (bottom - y0) * scale))
        for left, top, right, bottom in moved
    ]


def preview_apart(canvas: Image.Image, faces: list) -> Image.Image:
    """The customer preview: the faces cut out of `canvas` (RGB) and pushed
    apart on white, at the canvas's own size."""
    page = Image.new("RGB", canvas.size, "white")
    for face, place in zip(faces, pushed_apart(faces, *canvas.size)):
        piece = canvas.crop(face)
        size = (place[2] - place[0], place[3] - place[1])
        if piece.size != size:
            piece = piece.resize(size, Image.Resampling.LANCZOS)
        page.paste(piece, place[:2])
        piece.close()
    return page


def as_served(definition: dict) -> dict:
    """The layout as the customer's editor and the render submit see it: one
    print area, and `splitPanels` saying where each panel's face is (`from`)
    and where a preview shows it (`to`), as fractions of the canvas. Any other
    layout is returned unchanged. The stored layout is never touched."""
    if not is_split(definition) or len(definition.get("frames") or []) < 2:
        return definition
    canvas = definition["canvas"]
    width, height = int(canvas["width"]), int(canvas["height"])
    faces = print_area_rects_px(_frames_px(definition), canvas_px_per_mm(canvas))

    def share(box):
        left, top, right, bottom = box
        return {"x": left / width, "y": top / height,
                "width": (right - left) / width, "height": (bottom - top) / height}

    return {
        **definition,
        "frames": [one_frame(definition["frames"])],
        "splitPanels": [
            {"from": share(face), "to": share(place)}
            for face, place in zip(faces, pushed_apart(faces, width, height))
        ],
    }
