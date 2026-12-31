"""
A split canvas (`printSheet.split`, services/split_canvas.py), through the real
engine: one photo across two touching print areas, one print file for each.

Needs Pillow and Django settings (run in the backend container):
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_split_canvas
"""
from __future__ import annotations

import os
import sys

# Sets Django up, and lends the wrap's canvas, colours and photo.
from services.tests.test_bleed_wrap import BLUE, CANVAS, RED, WHITE, _area, _near, _split_photo, _work

from PIL import Image

from layout_engine.engine import LayoutEngine
from services.print_marks import BORDER
from services.print_sheet import validate_print_sheet
from services.split_canvas import as_served, pushed_apart, split_refusal

# Two 30 x 90 mm panels touching at x = 50 mm, each wrapped by 5 mm (10 px/mm).
PANELS = [_area(20, 30, 30, 90, 5, fid="left"), _area(50, 30, 30, 90, 5, fid="right")]
BLEED, FACE_W, FACE_H = 50, 300, 900
BLUR = {"mode": "canvas", "split": True, "bleedFill": "blur"}


def _layout(sheet=BLUR, **extra):
    return {"name": "split", "canvas": dict(CANVAS), "frames": [dict(p) for p in PANELS], "printSheet": dict(sheet), **extra}


def _render(definition, order_id=""):
    work = _work()
    exports = os.path.join(work, "out")
    os.makedirs(exports, exist_ok=True)
    engine = LayoutEngine(os.path.join(work, "layouts"), exports, layout_definition=definition)
    engine.order_id = order_id
    return engine.generate(definition["name"], [_split_photo(work)])


def _open(path):
    with Image.open(path) as img:
        return img.convert("RGB").copy()


def test_one_photo_is_cut_into_one_file_for_each_panel():
    outputs = _render(_layout())
    assert [os.path.basename(p) for p in outputs] == ["split_1_panel1.png", "split_1_panel2.png"]
    left, right = (_open(p) for p in outputs)
    size = (FACE_W + 2 * BLEED, FACE_H + 2 * BLEED)
    assert left.size == size and right.size == size, (left.size, right.size)
    # The photo is red on the left and blue on the right: each panel got its half,
    # and its own wrap, mirrored from itself rather than from its neighbour.
    y = BLEED + FACE_H - 30
    assert _near(left.getpixel((BLEED + FACE_W - 5, y)), RED), left.getpixel((BLEED + FACE_W - 5, y))
    assert _near(right.getpixel((BLEED + 5, y)), BLUE), right.getpixel((BLEED + 5, y))
    assert _near(left.getpixel((BLEED + FACE_W + BLEED - 5, y)), RED, 40)
    assert _near(right.getpixel((5, y)), BLUE, 40)


def test_the_faces_are_the_same_pixels_as_one_unsplit_canvas():
    whole = _layout(sheet={"mode": "canvas", "bleedFill": "blur"})
    whole["frames"] = [_area(20, 30, 60, 90, 5)]
    face = _open(_render(whole)[0]).crop((200, 300, 800, 1200))
    left, right = (_open(p).crop((BLEED, BLEED, BLEED + FACE_W, BLEED + FACE_H)) for p in _render(_layout()))
    assert left.tobytes() == face.crop((0, 0, FACE_W, FACE_H)).tobytes()
    assert right.tobytes() == face.crop((FACE_W, 0, 2 * FACE_W, FACE_H)).tobytes()


def test_without_the_blur_the_photo_runs_on_into_the_bleed():
    left, right = (_open(p) for p in _render(_layout(sheet={"mode": "canvas", "split": True})))
    y = BLEED + FACE_H - 30
    # The left panel's inner bleed is the start of the right half of the photo.
    assert _near(left.getpixel((BLEED + FACE_W + 20, y)), BLUE), left.getpixel((BLEED + FACE_W + 20, y))
    assert _near(right.getpixel((20, y)), RED), right.getpixel((20, y))


def test_one_preview_shows_the_panels_apart_and_the_others_are_empty():
    first, second = (os.path.splitext(p)[0] + "_preview.jpg" for p in _render(_layout()))
    assert os.path.getsize(second) == 0
    preview = _open(first)
    w, h = preview.size
    assert _near(preview.getpixel((w // 2, h // 2)), WHITE), preview.getpixel((w // 2, h // 2))


def test_each_panel_carries_its_own_marks():
    plain = _open(_render(_layout())[0])
    pages = [_open(p) for p in _render(_layout(sheet={**BLUR, "marks": True}), order_id="PE-1")]
    border = round(BORDER * CANVAS["dpi"] / 300)
    for page in pages:
        assert page.size == (plain.width + 2 * border, plain.height + 2 * border), page.size
        # A fold mark in line with the face's left edge, in the white strip.
        assert page.getpixel((border + BLEED, border // 3))[0] < 80
    # "PANEL 1 of 2" and "PANEL 2 of 2" differ.
    assert pages[0].crop((0, pages[0].height - border, pages[0].width, pages[0].height)).tobytes() \
        != pages[1].crop((0, pages[1].height - border, pages[1].width, pages[1].height)).tobytes()


def test_the_editor_is_served_one_print_area_and_the_panels():
    served = as_served(_layout())
    assert len(served["frames"]) == 1
    frame = served["frames"][0]
    assert abs(frame["x"] - 0.15) < 1e-6 and abs(frame["width"] - 0.70) < 1e-6, frame
    assert (frame["xMm"], frame["widthMm"], frame["bleedMm"]) == (20, 60, 5)
    first, second = served["splitPanels"]
    assert first["from"] == {"x": 0.2, "y": 0.2, "width": 0.3, "height": 0.6}, first
    assert second["to"]["x"] > second["from"]["x"] and first["to"]["x"] < first["from"]["x"]
    assert len(_layout()["frames"]) == 2            # the stored layout is untouched
    unsplit = _layout(sheet={"mode": "canvas"})
    assert as_served(unsplit) is unsplit
    assert as_served(None) is None


def test_a_preview_too_wide_for_the_canvas_is_shrunk_to_fit():
    faces = [(0, 0, 500, 400), (500, 0, 1000, 400)]
    places = pushed_apart(faces, 1000, 400)
    assert places[0][0] == 0 and places[1][2] == 1000, places
    assert places[1][0] - places[0][2] > 0


def test_a_panel_a_hair_off_line_is_not_pushed_out_of_place():
    # A 2 x 2 set whose lower right panel was dragged 2 px off its column and row.
    faces = [(0, 0, 400, 400), (400, 0, 800, 400), (0, 400, 400, 800), (402, 401, 800, 800)]
    places = pushed_apart(faces, 1000, 1000)
    assert abs(places[3][0] - places[1][0]) <= 2 and abs(places[3][1] - places[2][1]) <= 2, places
    # Nudged into its neighbour, a panel still gets its gap.
    places = pushed_apart([(0, 0, 400, 400), (398, 0, 800, 400)], 1000, 1000)
    assert places[1][0] - places[0][2] >= 25, places
    # A taller panel in the middle: the two beside it stay where they are against it.
    faces = [(0, 30, 300, 330), (300, 0, 600, 360), (600, 30, 900, 330)]
    places = pushed_apart(faces, 1000, 400)
    assert places[0][1] - places[1][1] == 30 and places[2][1] == places[0][1], places


def test_panels_must_meet_edge_to_edge():
    def of(*areas):
        layout = _layout()
        layout["frames"] = [_area(*a, 5, fid=str(i)) for i, a in enumerate(areas)]
        return split_refusal(layout)

    # A tall panel beside two small ones, and three in a row: every edge meets.
    assert of((10, 30, 30, 90), (40, 30, 30, 45), (40, 75, 30, 40)) is None
    assert of((10, 30, 20, 90), (30, 30, 20, 90), (50, 30, 20, 90)) is None
    assert "gap" in of((10, 30, 30, 90), (45, 30, 30, 90))
    assert "no gaps" in of((10, 20, 30, 40), (40, 60, 30, 40))      # corners only
    assert "overlap" in of((10, 30, 30, 90), (35, 30, 30, 90))
    # A block of four with one panel slid sideways or down still touches, and is refused.
    block = [(10, 30, 30, 30), (40, 30, 30, 30), (10, 60, 30, 30), (40, 60, 30, 30)]
    assert of(*block) is None
    assert "1 and 2" in of(block[0], (45, 30, 30, 30), block[2], block[3])
    assert "3 and 4" in of(block[0], block[1], block[2], (45, 60, 30, 30))
    assert "2 and 4" in of(block[0], block[1], block[2], (40, 65, 30, 30))
    # The team's own sets: a tall panel with small ones beside, on each side or below.
    assert of((32, 30, 36, 50), (8, 30, 24, 24), (8, 54, 24, 24), (68, 30, 24, 24), (68, 54, 24, 24)) is None
    assert of((10, 20, 36, 50), (10, 70, 24, 24), (34, 70, 24, 24)) is None
    # Panels at different heights, short ones between tall ones, meet edge to edge.
    assert of((10, 40, 16, 40), (26, 30, 16, 60), (42, 40, 16, 40), (58, 30, 16, 60), (74, 40, 16, 40)) is None


def test_what_a_split_canvas_cannot_be():
    assert split_refusal(_layout()) is None
    assert split_refusal(_layout(sheet={"mode": "canvas"}, vectorOutput=True)) is None
    one = _layout()
    one["frames"] = one["frames"][:1]
    uneven = _layout()
    uneven["frames"][1]["bleedMm"] = 8
    outside = _layout()
    outside["frames"][1]["x"] = 0.8
    product = _layout(type="product")
    product["surfaces"] = [{"key": "front", "printSheet": {"split": True}}]
    for bad in (one, uneven, outside, product, _layout(vectorOutput=True), _layout(productType="book")):
        assert split_refusal(bad), bad
    assert validate_print_sheet({"printSheet": {"mode": "canvas", "split": True}}) == {"mode": "canvas", "split": True}
    for bad in ({"split": "yes"}, {"split": True, "background": "transparent"}):
        try:
            validate_print_sheet({"printSheet": {"mode": "canvas", **bad}})
        except ValueError:
            continue
        raise AssertionError(bad)


if __name__ == "__main__":
    failed = 0
    for name, test in list(globals().items()):
        if name.startswith("test_") and callable(test):
            try:
                test()
                print(f"ok   {name}")
            except Exception as exc:  # noqa: BLE001 - report every failure
                failed += 1
                print(f"FAIL {name}: {exc!r}")
    sys.exit(1 if failed else 0)
