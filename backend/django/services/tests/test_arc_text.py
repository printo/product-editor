"""Curved text: the placement rule, the raster ring, the vector ring, and the
rule that a ring is never printed wrongly in silence.

Run with: python -m services.tests.test_arc_text
"""
import math
import os
import re
import zlib

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "product_editor.settings")

import django

django.setup()

from PIL import Image

from services import arc_text
from services.overlay_renderer import render_overlays
from services.vector_print import _Font, render_vector_pdf

W = 600
CANVAS = {"width": W, "height": W, "widthMm": 50.8, "heightMm": 50.8}  # 300 DPI
CENTRE = W / 2
RADIUS_PCT = 38                                   # 228 px
RADIUS = RADIUS_PCT * W / 100
SIZE = 40
CAP = SIZE * 0.73                                 # Inter's capital height, close enough for a band


def ring(text="HELLO", reading="cw", centre_angle=0, **extra):
    return {"type": "arcText", "text": text, "x": 50, "y": 50, "radius": RADIUS_PCT, "centerAngle": centre_angle,
            "reading": reading, "letterSpacing": 0, "fontSize": SIZE, "fontFamily": "Inter", "color": "#000000", **extra}


def draw(overlays, keep_alpha=False):
    mode, fill = ("RGBA", (255, 255, 255, 0)) if keep_alpha else ("RGB", (255, 255, 255))
    canvas = Image.new(mode, (W, W), fill)
    return render_overlays(canvas, overlays, W, W, keep_alpha=keep_alpha)


def ink(image):
    """Distances from the centre of every dark pixel, and the pixels."""
    px = image.load()
    found = []
    for y in range(W):
        for x in range(W):
            p = px[x, y]
            alpha = p[3] if len(p) == 4 else 255
            if alpha > 128 and sum(p[:3]) < 384:
                found.append((x, y))
    return found, [math.hypot(x + 0.5 - CENTRE, y + 0.5 - CENTRE) for x, y in found]


# -- the rule -------------------------------------------------------------------

def test_top_arc_is_centred_on_its_angle_and_runs_clockwise():
    angles = arc_text.place([10, 10, 10], 100, 0, "cw", 0)
    thetas = [t for t, _ in angles]
    assert thetas[1] == 0 and thetas[0] < 0 < thetas[2]            # middle letter on the centre angle
    assert all(abs(turn - t) < 1e-9 for t, turn in angles)          # tops outward: turned by its angle


def test_bottom_arc_reads_left_to_right_and_is_turned_upright_at_the_bottom():
    angles = arc_text.place([10, 10, 10], 100, 180, "ccw", 0)
    thetas = [t for t, _ in angles]
    assert thetas[0] > thetas[1] > thetas[2] and abs(thetas[1] - 180) < 1e-9   # first letter on the left
    assert abs((angles[1][1] % 360) - 0) < 1e-9                                # upright at the bottom


def test_the_shared_fixture():
    """The same numbers the browser's twin is pinned to (storage/parity-fixtures/arc-text.json)."""
    import json
    path = os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "storage", "parity-fixtures", "arc-text.json")
    if not os.path.exists(path):
        path = "/app/storage/parity-fixtures/arc-text.json"
    doc = json.load(open(path))
    assert len(doc["cases"]) >= 6
    for case in doc["cases"]:
        got = arc_text.place(case["advances"], case["radius"], case["centerAngle"], case["reading"], case["letterSpacing"] * 1.0)
        assert len(got) == len(case["expected"]), case["name"]
        for (theta, turn), want in zip(got, case["expected"]):
            x, y = arc_text.point_on(tuple(doc["centre"]), case["radius"], theta)
            for have, expected in ((theta, want["theta"]), (turn, want["turn"]), (x, want["x"]), (y, want["y"])):
                assert abs(have - expected) < 1e-6, (case["name"], have, expected)


def test_spacing_widens_the_ring_and_the_total_excludes_the_trailing_gap():
    assert arc_text.ring_length([10, 10, 10], 2) == 34


def test_a_pair_is_kerned_and_no_ligature_forms():
    font = _Font("Inter", 400)
    pairs = arc_text.clusters(font, "AV", 100)
    apart = sum(a for _, a in arc_text.clusters(font, "A", 100) + arc_text.clusters(font, "V", 100))
    assert [c for c, _ in pairs] == ["A", "V"] and sum(a for _, a in pairs) < apart   # kern on the first letter
    assert [c for c, _ in arc_text.clusters(font, "fi", 100)] == ["f", "i"]


# -- the raster ring -------------------------------------------------------------

def test_top_arc_ink_sits_in_the_band_just_outside_the_circle():
    found, dist = ink(draw([ring()]))
    assert found and RADIUS - 3 <= min(dist) and max(dist) <= RADIUS + CAP + 4


def test_bottom_arc_ink_sits_in_the_band_just_inside_the_circle():
    found, dist = ink(draw([ring("HELLO", "ccw", 180)]))
    assert found and RADIUS - CAP - 4 <= min(dist) and max(dist) <= RADIUS + 3


def test_bottom_arc_is_not_mirrored():
    # An upright L at the bottom: the foot runs to the right of the stem.
    found, _ = ink(draw([ring("L", "ccw", 180)]))
    ys = sorted({y for _, y in found})
    top = [x for x, y in found if y == ys[2]]
    bottom = [x for x, y in found if y == ys[-3]]
    assert min(bottom) <= min(top) + 1 and max(bottom) > max(top) + 3


def test_a_ring_on_a_see_through_sheet_keeps_its_own_colour_at_the_edge():
    image = draw([ring(color="#336699")], keep_alpha=True)
    px = image.load()
    for y in range(W):
        for x in range(W):
            r, g, b, a = px[x, y]
            if 40 <= a < 255:   # an 8-bit pixel this faint holds its colour only to about 400 / alpha
                assert max(abs(r - 0x33), abs(g - 0x66), abs(b - 0x99)) <= max(3, 400 / a), px[x, y]


def test_an_empty_ring_draws_nothing_and_is_not_an_error():
    assert not ink(draw([ring("   ")]))[0]


# -- the vector ring --------------------------------------------------------------

def _points(pdf: bytes, canvas=CANVAS):
    """Every outline point of the page, back in canvas px."""
    stream = re.search(rb"4 0 obj\n.*?stream\n(.*?)\nendstream", pdf, re.S).group(1)
    body = zlib.decompress(stream).decode("ascii")
    points = []   # the path numbers are canvas px: a cm in the stream maps them to the page
    for line in body.splitlines():
        parts = line.split()
        if parts and parts[-1] in ("m", "l", "c"):
            nums = [float(v) for v in parts[:-1]]
            points += [(nums[i], nums[i + 1]) for i in range(0, len(nums), 2)]
    return points


def test_the_pdf_ring_is_outlines_on_the_same_band_as_the_raster():
    pdf = render_vector_pdf(CANVAS, [ring()])
    assert b"/Font" not in pdf and b"/Image" not in pdf
    dist = [math.hypot(x - CENTRE, y - CENTRE) for x, y in _points(pdf)]
    assert dist and RADIUS - 3 <= min(dist) and max(dist) <= RADIUS + CAP + 4


def test_a_design_of_only_a_ring_is_something_to_print():
    from services.vector_print import inks_something
    assert inks_something([ring()]) and not inks_something([ring(color="#ffffff")])


# -- never printed wrongly in silence ---------------------------------------------

def test_a_ring_that_cannot_be_drawn_fails_the_order_instead_of_being_skipped():
    bad = ring(radius=0)
    try:
        draw([bad])
    except arc_text.ArcTextError:
        pass
    else:
        raise AssertionError("a ring with no radius was skipped")


def test_a_ring_with_garbage_values_fails_loud_too():
    try:
        draw([ring(reading=None, fontSize="big")])
    except arc_text.ArcTextError:
        pass
    else:
        raise AssertionError("an unreadable ring was skipped")


def test_other_unknown_items_are_still_skipped_and_straight_text_still_draws():
    image = draw([{"type": "mystery"}, {"type": "text", "text": "Hi", "x": 50, "y": 50, "fontSize": 40}])
    assert ink(image)[0]


# -- the submit's checks ------------------------------------------------------------

LAYOUT = {"canvas": {"width": W, "height": W}}


def refuse(overlays, layout=LAYOUT, key="default"):
    return arc_text.refuse_rings([{"surface_key": key, "overlays": overlays}], layout)


def test_a_good_ring_is_accepted_and_a_design_without_rings_is_left_alone():
    assert refuse([ring()]) is None
    assert refuse([{"type": "text", "text": "x" * 5000, "fontSize": 9999999}] * 150) is None   # straight text: not looked at


def test_bad_rings_are_refused_with_a_message():
    for bad in (ring(reading="sideways"), ring(radius=0), ring(fontWeight=700), ring(letterSpacing=50),
                ring("x" * 101), ring(centerAngle=float("nan")), ring(fontSize=500),
                ring("A", fontSize=W // 2 + 1, radius=300)):
        assert refuse([bad]), bad


def test_a_script_that_needs_shaping_is_refused():
    keep = arc_text.printable_text
    arc_text.printable_text = lambda family, text, weight: text   # a font that has the letters
    try:
        assert "English letters" in refuse([ring("नमस्ते")])
    finally:
        arc_text.printable_text = keep


def test_a_text_too_long_for_the_circle_is_refused_and_one_that_fits_is_not():
    assert refuse([ring("W" * 60, fontSize=60)])
    assert refuse([ring("WWWWWWWWWW", fontSize=30)]) is None


def test_a_calendar_takes_a_ring_on_a_cover_only():
    cal = {"productType": "calendar", "canvas": {"width": W, "height": W}, "frontCover": {"canvas": {"width": W, "height": W}}}
    assert refuse([ring()], cal, "cover_front") is None
    assert refuse([ring()], cal, "month_01")


def test_a_malformed_payload_without_rings_is_not_this_checks_business():
    assert arc_text.refuse_rings([{"overlays": 5}, "junk", {"overlays": [3, None]}], LAYOUT) is None


def test_a_ring_failure_shows_the_customer_a_fixed_text():
    from unittest.mock import patch
    with patch("services.overlay_renderer.get_overlay_font", side_effect=OSError("/secret/path/font.ttf")):
        try:
            draw([ring()])
        except arc_text.ArcTextError as exc:
            assert str(exc) == "Curved text could not be drawn." and "secret" not in str(exc)
        else:
            raise AssertionError("not raised")


def test_a_layout_holding_a_ring_is_found():
    assert arc_text.holds_ring({"surfaces": [{"overlays": [{"type": "text"}, ring()]}]})
    assert not arc_text.holds_ring({"overlays": [{"type": "text"}]})


if __name__ == "__main__":
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok   {name}")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"FAIL {name}: {type(exc).__name__}: {exc}")
    raise SystemExit(1 if failed else 0)
