"""
Production marks round a canvas print (`printSheet.marks`,
services/print_marks.py), through the real engine: the print itself is
untouched, the white strip carries fold marks in line with the print area's
edges, and the order number and panel reach the label.

Needs Pillow and Django settings (run in the backend container):
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_print_marks
"""
from __future__ import annotations

import os
import sys

# Sets Django up, and lends the wrap's layout and photo.
from services.tests.test_bleed_wrap import FACE, WRAP, _layout, _render, _split_photo, _work

from PIL import Image

import services.print_marks as print_marks
from layout_engine.engine import LayoutEngine
from services.print_sheet import production_marks, validate_print_sheet

# The wrap's layout is at 254 DPI, so the strip and marks scale to it.
B = round(print_marks.BORDER * 254 / 300)
TICK_END = round(print_marks.TICK_TO * 254 / 300)
MARKED = {**WRAP, "marks": True}
BLACK, WHITE = (0, 0, 0), (255, 255, 255)


def _render_as_order(work, definition, photos, order_id):
    """Every file of a render for one order number; the last print and its
    customer preview are returned."""
    exports = os.path.join(work, "out")
    os.makedirs(exports, exist_ok=True)
    engine = LayoutEngine(os.path.join(work, "layouts"), exports, layout_definition=definition)
    engine.order_id = order_id
    sides = [{"surface_key": side["key"], "frame_count": 1} for side in definition.get("surfaces", [])]
    outputs = engine.generate(definition["name"], photos, canvases_meta=sides or None)
    with Image.open(outputs[-1]) as img, open(os.path.splitext(outputs[-1])[0] + "_preview.jpg", "rb") as preview:
        return img.convert("RGB").copy(), preview.read()


def _fold_marks_at(page, left, top, right, bottom):
    """The eight marks sit in line with these print-pixel edges, and stop short of the print."""
    w, h = page.size
    for x in (B + left, B + right):
        for y in (70, h - 70):
            assert page.getpixel((x, y)) == BLACK, (x, y, page.getpixel((x, y)))
    for y in (B + top, B + bottom):
        for x in (70, w - 70):
            assert page.getpixel((x, y)) == BLACK, (x, y, page.getpixel((x, y)))
    assert page.getpixel((B + left, B - 5)) == WHITE and page.getpixel((B - 5, B + top)) == WHITE


def test_the_setting_is_stored_only_when_true_and_refused_on_a_see_through_sheet():
    assert validate_print_sheet({"printSheet": MARKED}) == {"mode": "canvas", "bleedFill": "blur", "marks": True}
    assert validate_print_sheet({"printSheet": {"mode": "bleed", "marks": False}}) == {"mode": "bleed"}
    assert production_marks({"printSheet": MARKED}) and not production_marks({"printSheet": WRAP})
    for bad, needle in (
        ({"mode": "canvas", "marks": "yes"}, "true or false"),
        ({"mode": "canvas", "marks": True, "background": "transparent"}, "transparent"),
    ):
        try:
            validate_print_sheet({"printSheet": bad})
        except ValueError as exc:
            assert needle in str(exc), (bad, str(exc))
        else:
            raise AssertionError(f"{bad} should have been refused")


def test_the_marks_go_round_the_print_and_leave_it_untouched():
    work = _work()
    photo = _split_photo(work)
    plain = _render(work, _layout(), [photo])
    page = _render(work, _layout(sheet=MARKED), [photo])
    assert page.size == (plain.width + 2 * B, plain.height + 2 * B)
    assert page.crop((B, B, B + plain.width, B + plain.height)).tobytes() == plain.tobytes()
    _fold_marks_at(page, *FACE)
    assert page.getpixel((5, 5)) == WHITE


def test_on_a_bleed_area_print_the_marks_follow_the_crop():
    work = _work()
    page = _render(work, _layout(sheet={**MARKED, "mode": "bleed"}), [_split_photo(work)])
    # The saved frame is 150..850 x 250..1250, its print area 200..800 x 300..1200.
    assert page.size == (700 + 2 * B, 1000 + 2 * B)
    _fold_marks_at(page, 50, 50, 650, 950)


def test_the_top_mark_and_the_label_are_drawn_and_the_preview_has_neither():
    work = _work()
    photo = _split_photo(work)
    page, preview = _render_as_order(work, _layout(sheet=MARKED), [photo], "PE-42")
    _, plain_preview = _render_as_order(_work(), _layout(), [photo], "PE-42")
    assert preview == plain_preview, "the marks reached the customer's preview"
    cx = page.width // 2
    top = page.crop((cx - 160, 0, cx + 100, B - 10))
    bottom = page.crop((B + FACE[0] + 8, page.height - B + 10, B + FACE[2] - 8, page.height))
    assert top.getextrema()[0][0] == 0, "no TOP mark"
    assert bottom.getextrema()[0][0] < 120, "no label"


def test_the_order_number_and_the_panel_reach_the_label():
    seen = []
    real = print_marks.mark_label
    print_marks.mark_label = lambda *args: seen.append(real(*args)) or seen[-1]
    try:
        work = _work()
        side = _layout(sheet=MARKED)
        definition = {"name": "set", "type": "product", "surfaces": [
            {"key": key, "canvas": side["canvas"], "frames": side["frames"], "printSheet": MARKED}
            for key in ("left", "right")
        ]}
        _render_as_order(work, definition, [_split_photo(work)] * 2, "PE-42")
    finally:
        print_marks.mark_label = real
    # A 60 x 90 mm print area.
    assert seen == [
        "ORDER PE-42    |    2.4 × 3.5 in    |    PANEL 1 of 2",
        "ORDER PE-42    |    2.4 × 3.5 in    |    PANEL 2 of 2",
    ], seen


def test_the_size_on_the_label_does_not_depend_on_the_layouts_dpi():
    seen = []
    real = print_marks.mark_label
    print_marks.mark_label = lambda *args: seen.append(real(*args)) or seen[-1]
    try:
        work = _work()
        layout = _layout(sheet=MARKED)
        layout["canvas"] = {**layout["canvas"], "width": 2000, "height": 3000, "dpi": 508}
        _render_as_order(work, layout, [_split_photo(work)], "PE-42")
    finally:
        print_marks.mark_label = real
    assert "2.4 × 3.5 in" in seen[0], seen


def test_a_long_order_number_stays_between_the_fold_marks():
    work = _work()
    page, _ = _render_as_order(work, _layout(sheet=MARKED), [_split_photo(work)], "Z" * 64)
    for left, right in ((0, B + FACE[0] - 4), (B + FACE[2] + 4, page.width)):
        strip = page.crop((left, page.height - B, right, page.height - B + TICK_END))
        assert strip.getextrema() == ((255, 255),) * 3, "the label ran past a fold mark"


if __name__ == "__main__":
    failed = 0
    for name, test in list(globals().items()):
        if name.startswith("test_") and callable(test):
            try:
                test()
                print(f"ok   {name}")
            except Exception as exc:  # noqa: BLE001 - report every failure
                failed += 1
                print(f"FAIL {name}: {exc}")
    sys.exit(1 if failed else 0)
