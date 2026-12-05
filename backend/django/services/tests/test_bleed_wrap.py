"""
A print that wraps (`printSheet.bleedFill: 'blur'`, services/print_sheet.py).

A canvas is stretched over a wooden bar: the print area is the face the room
sees and its bleed goes round the side. With the setting, the photo is fitted
to the print area alone, exactly as the customer framed it, and the bleed is a
blurred mirror of the print area's own edge, so nothing sharp (half a face, a
line of text) goes round the side and the colours still meet at the fold.

Pinned through the real engine with Pillow: the print area is pixel for pixel
what a layout with no bleed would print, the ring is a blurred copy of the
edge next to it, and a layout without the setting prints byte for byte as
before.

Needs Pillow and Django settings (run in the backend container):
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_bleed_wrap
"""
from __future__ import annotations

import os
import sys
import tempfile

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "product_editor.settings")
os.environ.setdefault("DEBUG", "1")
django.setup()

from PIL import Image, ImageChops, ImageDraw, ImageStat

from layout_engine.engine import LayoutEngine
from services.print_sheet import blurred_bleed, validate_print_sheet

RED, BLUE, GREEN, WHITE = (230, 20, 20), (20, 40, 220), (20, 170, 60), (255, 255, 255)

# A 100 x 150 mm canvas at 10 px/mm. The print area is 20..80 x 30..120 mm with
# a 5 mm bleed, so the saved frame is 15..85 x 25..125 mm.
CANVAS = {"width": 1000, "height": 1500, "widthMm": 100, "heightMm": 150, "dpi": 254}
BLEED = 50                      # px
FACE = (200, 300, 800, 1200)    # px box of the print area
WRAP = {"mode": "canvas", "bleedFill": "blur"}


def _near(a, b, tol=14):
    return all(abs(x - y) <= tol for x, y in zip(a[:3], b))


def _area(x_mm, y_mm, w_mm, h_mm, bleed_mm, radius_mm=0, fid="a"):
    """A print area as the ops editor stores it: grown by its bleed."""
    return {
        "id": fid,
        "x": (x_mm - bleed_mm) / 100, "y": (y_mm - bleed_mm) / 150,
        "width": (w_mm + 2 * bleed_mm) / 100, "height": (h_mm + 2 * bleed_mm) / 150,
        "xMm": x_mm, "yMm": y_mm, "widthMm": w_mm, "heightMm": h_mm,
        "bleedMm": bleed_mm, "borderRadiusMm": radius_mm,
    }


def _layout(bleed_mm=5, sheet=WRAP, radius_mm=0, **extra):
    layout = {"name": "wrap", "canvas": dict(CANVAS), "frames": [_area(20, 30, 60, 90, bleed_mm, radius_mm)], **extra}
    if sheet is not None:
        layout["printSheet"] = dict(sheet)
    return layout


def _split_photo(work, name="split.png", size=(600, 900)):
    """Red on the left half, blue on the right, a green band along the top,
    and a fine black and white check over the middle: every edge of the print
    area has its own colour and the middle has sharp detail."""
    w, h = size
    img = Image.new("RGB", size, RED)
    d = ImageDraw.Draw(img)
    d.rectangle([w // 2, 0, w, h], fill=BLUE)
    d.rectangle([0, 0, w, h // 10], fill=GREEN)
    for i in range(0, w, 6):
        for j in range(h // 3, 2 * h // 3, 6):
            d.rectangle([i, j, i + 5, j + 5], fill=WHITE if (i // 6 + j // 6) % 2 else (0, 0, 0))
    path = os.path.join(work, name)
    img.save(path)
    return path


def _render(work, definition, photos, **kwargs):
    exports = os.path.join(work, "exports", f"{len(os.listdir(work))}")
    os.makedirs(exports, exist_ok=True)
    engine = LayoutEngine(os.path.join(work, "layouts"), exports, layout_definition=definition)
    outputs = engine.generate(definition["name"], photos, **kwargs)
    with Image.open(outputs[0]) as img:
        return img.convert("RGB").copy() if img.mode != "RGBA" else img.copy()


def _work():
    return tempfile.mkdtemp(prefix="pe-wrap-")


# ── The setting ────────────────────────────────────────────

def test_the_setting_is_read_and_stored_only_when_it_is_blur():
    assert validate_print_sheet({"printSheet": {"mode": "bleed", "bleedFill": "blur"}}) == {"mode": "bleed", "bleedFill": "blur"}
    assert validate_print_sheet({"printSheet": {"mode": "bleed", "bleedFill": "photo"}}) == {"mode": "bleed"}
    assert validate_print_sheet({"printSheet": {"mode": "canvas"}}) == {"mode": "canvas"}
    assert blurred_bleed({"printSheet": {"mode": "canvas", "bleedFill": "blur"}})
    for off in ({}, {"printSheet": None}, {"printSheet": {"mode": "bleed"}}, {"printSheet": {"bleedFill": "photo"}},
                {"printSheet": "blur"}, None):
        assert not blurred_bleed(off), off


def test_anything_else_is_refused():
    for bad, needle in (
        ({"mode": "bleed", "bleedFill": "mirror"}, "bleedFill"),
        ({"mode": "bleed", "bleedFill": True}, "bleedFill"),
        ({"mode": "bleed", "bleedFill": "blur", "background": "transparent"}, "transparent"),
        ({"mode": "bleed", "wrap": "blur"}, "only `mode`"),
    ):
        try:
            validate_print_sheet({"printSheet": bad})
        except ValueError as exc:
            assert needle in str(exc), (bad, str(exc))
        else:
            raise AssertionError(f"{bad} should have been refused")


def test_a_see_through_sheet_never_wraps():
    assert not blurred_bleed({"printSheet": {"mode": "bleed", "bleedFill": "blur", "background": "transparent"}})


# ── The print ──────────────────────────────────────────────

def test_the_print_area_is_exactly_what_a_layout_without_a_bleed_prints():
    work = _work()
    photo = _split_photo(work)
    wrapped = _render(work, _layout(), [photo])
    plain = _render(work, _layout(bleed_mm=0, sheet=None), [photo])
    assert wrapped.size == plain.size == (1000, 1500)
    assert wrapped.crop(FACE).tobytes() == plain.crop(FACE).tobytes(), "the customer's framing changed inside the print area"


def test_each_side_of_the_bleed_is_the_colour_of_the_edge_beside_it():
    work = _work()
    out = _render(work, _layout(), [_split_photo(work)])
    left, top, right, bottom = FACE
    mid_y = 1050                       # below the check, in plain colour
    assert _near(out.getpixel((left - BLEED // 2, mid_y)), RED), out.getpixel((left - BLEED // 2, mid_y))
    assert _near(out.getpixel((right + BLEED // 2, mid_y)), BLUE), out.getpixel((right + BLEED // 2, mid_y))
    # The green band runs along the top edge, so the top of the ring is green.
    assert _near(out.getpixel((left + 150, top - 30)), GREEN, 40), out.getpixel((left + 150, top - 30))
    # Nothing is printed outside the saved frame.
    assert _near(out.getpixel((left - BLEED - 10, mid_y)), WHITE)
    assert _near(out.getpixel((right + BLEED + 10, mid_y)), WHITE)


def test_the_bleed_is_blurred_while_the_print_area_stays_sharp():
    work = _work()
    out = _render(work, _layout(), [_split_photo(work)])
    left, top, right, bottom = FACE
    y0, y1 = 620, 880                  # rows that cross the black and white check
    sharp = ImageStat.Stat(out.crop((left + 5, y0, left + 45, y1)).convert("L")).stddev[0]
    soft = ImageStat.Stat(out.crop((left - 45, y0, left - 5, y1)).convert("L")).stddev[0]
    assert sharp > 60, sharp
    assert soft < sharp / 4, (soft, sharp)


def test_the_colours_meet_at_the_fold():
    """Just outside the fold the ring is the colour just inside it: a mirror,
    not the whole photo stretched (which put the middle of the picture there)."""
    work = _work()
    out = _render(work, _layout(), [_split_photo(work)])
    left, top, right, bottom = FACE
    for y in (1000, 1100, 1180):
        assert _near(out.getpixel((left - 3, y)), out.getpixel((left + 3, y)), 30)
        assert _near(out.getpixel((right + 2, y)), out.getpixel((right - 4, y)), 30)


def test_without_the_setting_the_photo_runs_into_the_bleed_as_it_always_has():
    work = _work()
    photo = _split_photo(work)
    untouched = _render(work, _layout(sheet=None), [photo])
    named = _render(work, _layout(sheet={"mode": "canvas", "bleedFill": "photo"}), [photo])
    assert untouched.tobytes() == named.tobytes()
    wrapped = _render(work, _layout(), [photo])
    assert ImageChops.difference(untouched, wrapped).getbbox() is not None
    # The photo fills the saved frame edge to edge: the check is sharp in the bleed too.
    left = FACE[0]
    assert ImageStat.Stat(untouched.crop((left - 45, 620, left - 5, 880)).convert("L")).stddev[0] > 60


def test_a_photo_in_fit_keeps_its_fill_inside_the_print_area_and_the_ring_follows_it():
    work = _work()
    photo = _split_photo(work, "wide.png", (900, 300))      # leaves empty space above and below
    kw = {"fit_mode": "contain", "frame_transforms": [{"fit_mode": "contain", "fill_style": "border"}],
          "backgrounds_per_canvas": [{"bg": "#ffffff", "paper": "#ffd400"}]}
    out = _render(work, _layout(), [photo], **kw)
    left, top, right, bottom = FACE
    yellow = (255, 212, 0)
    assert _near(out.getpixel((500, top + 40)), yellow), out.getpixel((500, top + 40))
    # The ring above the print area mirrors that fill, so it is yellow too.
    assert _near(out.getpixel((500, top - 25)), yellow, 24), out.getpixel((500, top - 25))


def test_an_empty_part_of_the_print_area_stays_empty_and_does_not_darken_the_ring():
    work = _work()
    photo = _split_photo(work, "wide.png", (900, 300))
    out = _render(work, _layout(), [photo], fit_mode="contain", frame_transforms=[{"fit_mode": "contain"}])
    left, top, right, bottom = FACE
    assert _near(out.getpixel((500, top + 40)), WHITE), out.getpixel((500, top + 40))
    assert _near(out.getpixel((500, top - 25)), WHITE, 6), out.getpixel((500, top - 25))


def test_a_round_print_area_stays_round_inside_its_ring():
    work = _work()
    layout = {
        "name": "badge", "canvas": {"width": 640, "height": 640, "widthMm": 64, "heightMm": 64, "dpi": 254},
        "frames": [{"id": "a", "x": 0, "y": 0, "width": 1, "height": 1, "xMm": 3, "yMm": 3, "widthMm": 58,
                    "heightMm": 58, "bleedMm": 3, "borderRadiusMm": 29}],
        "printSheet": dict(WRAP),
    }
    photo = _split_photo(work, "square.png", (600, 600))
    out = _render(work, layout, [photo])
    plain = dict(layout, printSheet={"mode": "canvas"})
    ordinary = _render(work, plain, [photo])
    assert _near(out.getpixel((4, 4)), WHITE), "outside the round frame nothing prints"
    # Half-way out along the top, between the 58 mm circle and the 64 mm one: blurred green.
    assert _near(out.getpixel((320, 14)), GREEN, 50), out.getpixel((320, 14))
    assert ImageChops.difference(out, ordinary).getbbox() is not None


def test_a_bleed_area_print_is_the_print_area_plus_its_ring():
    work = _work()
    out = _render(work, _layout(sheet={"mode": "bleed", "bleedFill": "blur"}), [_split_photo(work)])
    assert out.size == (700, 1000), out.size
    assert _near(out.getpixel((BLEED // 2, 750)), RED) and _near(out.getpixel((700 - BLEED // 2, 750)), BLUE)


def test_two_print_areas_each_get_their_own_ring():
    work = _work()
    layout = {
        "name": "pair", "canvas": dict(CANVAS), "printSheet": dict(WRAP),
        "frames": [_area(20, 15, 60, 50, 5, fid="a"), _area(20, 85, 60, 50, 5, fid="b")],
    }
    red = os.path.join(work, "red.png")
    blue = os.path.join(work, "blue.png")
    Image.new("RGB", (600, 500), RED).save(red)
    Image.new("RGB", (600, 500), BLUE).save(blue)
    out = _render(work, layout, [red, blue])
    assert _near(out.getpixel((175, 400)), RED) and _near(out.getpixel((175, 1100)), BLUE)
    assert _near(out.getpixel((500, 750)), WHITE), "the gap between the two saved frames is paper"


def test_a_bleed_with_no_room_for_a_print_area_is_ignored():
    work = _work()
    layout = {"name": "thin", "canvas": dict(CANVAS), "printSheet": dict(WRAP),
              "frames": [{"id": "a", "x": 0.4, "y": 0.4, "width": 0.05, "height": 0.05, "bleedMm": 30}]}
    plain = dict(layout, printSheet={"mode": "canvas"})
    photo = _split_photo(work)
    assert _render(work, layout, [photo]).tobytes() == _render(work, plain, [photo]).tobytes()


def test_a_layout_turned_by_orientation_keeps_its_wrap():
    """The storefront's `orientation` turns a layout a quarter turn. The print
    area moves with its Bleed, the photo is still held to the print area, and
    the ring is drawn round it where it now sits."""
    from services.layout_orientation import apply_orientation
    work = _work()
    photo = _split_photo(work)
    turned, report = apply_orientation(_layout(), "landscape")
    assert report["applied"], report
    assert turned["printSheet"].get("bleedFill") == "blur"
    plain, _ = apply_orientation(_layout(bleed_mm=0, sheet=None), "landscape")
    out = _render(work, turned, [photo])
    bare = _render(work, plain, [photo])
    assert out.size == bare.size == (1500, 1000)
    face = (300, 200, 1200, 800)        # FACE, a quarter turn clockwise
    left, top, right, bottom = face
    assert out.crop(face).tobytes() == bare.crop(face).tobytes(), "the framing changed inside the turned print area"
    # The ring is there on all four sides, and the colours still meet at the fold.
    for x, y in ((left - 25, 500), (right + 25, 500), (750, top - 25), (750, bottom + 25)):
        assert not _near(out.getpixel((x, y)), WHITE, 6), f"no ring at {(x, y)}: {out.getpixel((x, y))}"
    for y in (250, 760):
        assert _near(out.getpixel((left - 3, y)), out.getpixel((left + 3, y)), 30)
        assert _near(out.getpixel((right + 2, y)), out.getpixel((right - 4, y)), 30)
    # Nothing is printed outside the turned saved frame.
    assert _near(out.getpixel((left - BLEED - 10, 500)), WHITE)
    assert _near(out.getpixel((750, bottom + BLEED + 10)), WHITE)


def test_the_blur_strength_matches_the_shared_fixture():
    """The editor blurs its ring as strongly as the print does
    (storage/parity-fixtures/bleed-wrap.json, read by bleed-wrap.test.ts too)."""
    import json
    here = os.path.dirname(__file__)
    path = os.path.join(here, "..", "..", "..", "..", "storage", "parity-fixtures", "bleed-wrap.json")
    if not os.path.exists(path):  # inside the backend container storage is /app/storage
        path = os.path.join(here, "..", "..", "storage", "parity-fixtures", "bleed-wrap.json")
    with open(path) as f:
        cases = json.load(f)["cases"]
    assert cases, "fixture has no cases"
    for c in cases:
        got = LayoutEngine._wrap_blur_radius(c["outerW"], c["outerH"])
        assert got == c["radius"], f"{c['name']}: engine {got} px, fixture {c['radius']} px"


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    failed = 0
    for t in tests:
        try:
            t()
            print(f"  ok   {t.__name__}")
        except Exception as exc:
            failed += 1
            print(f"  FAIL {t.__name__}: {exc!r}")
    print(f"{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)
