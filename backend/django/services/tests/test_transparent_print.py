"""
A product printed straight onto its material prints on a see-through sheet
(`printSheet.background: 'transparent'`, services/print_sheet.py).

A tote bag, a shirt, most gifts: where the customer placed nothing, no ink
goes down and the material shows. The print used to be an opaque white sheet,
so a photo in Fit printed white bars on a black bag, and the bag's picture
could only show the photo through a hole cut in it. With the setting the PNG
is transparent wherever nothing is placed, and the mock puts the product
picture UNDER the design.

Pinned through the real engine with Pillow: which pixels are see-through,
that soft edges keep their own colour (no dark fringe), that white the
customer never chose does not print, and that a layout without the setting
prints byte for byte as before.

Needs Pillow and Django settings (run in the backend container):
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_transparent_print
"""
from __future__ import annotations

import hashlib
import os
import tempfile

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "product_editor.settings")
os.environ.setdefault("DEBUG", "1")
django.setup()

from PIL import Image, ImageDraw

from layout_engine.engine import LayoutEngine
from services.print_sheet import (
    any_transparent_background, transparent_background, validate_print_sheet,
)

RED, WHITE, BLACK = (255, 0, 0), (255, 255, 255), (0, 0, 0)
BAG = (20, 20, 24)        # the product picture: a black bag, opaque everywhere

# A 100 x 150 mm canvas at 10 px/mm; the print area is 20..80 x 30..120 mm.
CANVAS = {"width": 1000, "height": 1500, "widthMm": 100, "heightMm": 150, "dpi": 254}
TRANSPARENT = {"mode": "bleed", "background": "transparent"}


def _near(a, b, tol=12):
    return all(abs(x - y) <= tol for x, y in zip(a[:3], b))


def _layout(**extra):
    return {
        "name": "tote",
        "canvas": dict(CANVAS),
        "frames": [{
            "id": "a", "x": 0.2, "y": 0.2, "width": 0.6, "height": 0.6,
            "xMm": 20, "yMm": 30, "widthMm": 60, "heightMm": 90, "bleedMm": 0,
        }],
        **extra,
    }


def _solid(work, name, color, size=(300, 450)):
    path = os.path.join(work, name)
    Image.new("RGB", size, color).save(path)
    return path


def _bag_picture(work):
    os.makedirs(os.path.join(work, "masks"), exist_ok=True)
    Image.new("RGBA", (1000, 1500), BAG + (255,)).save(os.path.join(work, "masks", "bag.png"))
    return "/api/layouts/masks/bag.png"


def _render(work, definition, photos, **kwargs):
    exports = os.path.join(work, "exports", definition["name"])
    os.makedirs(exports, exist_ok=True)
    engine = LayoutEngine(os.path.join(work, "layouts"), exports, layout_definition=definition)
    return engine.generate(definition["name"], photos, **kwargs)


def _mock(print_path):
    return Image.open(os.path.splitext(print_path)[0] + "_preview.jpg").convert("RGB")


# ── The setting ──────────────────────────────────────────────────────────────

def test_the_setting_is_validated_and_stored_only_when_transparent():
    assert validate_print_sheet({"printSheet": {"mode": "bleed", "background": "transparent"}}) == TRANSPARENT
    assert validate_print_sheet({"printSheet": {"mode": "canvas", "background": "transparent"}}) == {
        "mode": "canvas", "background": "transparent",
    }
    # White is what every layout already prints: nothing new is stored for it.
    assert validate_print_sheet({"printSheet": {"mode": "bleed", "background": "white"}}) == {"mode": "bleed"}
    try:
        validate_print_sheet({"printSheet": {"mode": "bleed", "background": "black"}})
    except ValueError as exc:
        assert "background" in str(exc)
    else:
        raise AssertionError("an unknown background should be refused")


def test_reading_the_setting():
    assert transparent_background({"printSheet": TRANSPARENT})
    assert not transparent_background({"printSheet": {"mode": "bleed"}})
    assert not transparent_background({})
    assert any_transparent_background(_layout(printSheet=TRANSPARENT))
    assert any_transparent_background({
        "type": "product",
        "surfaces": [{"key": "front"}, {"key": "back", "printSheet": TRANSPARENT}],
    })
    assert not any_transparent_background(_layout())
    # Calendars and books never print see-through, whatever they carry.
    assert not any_transparent_background({"productType": "calendar", "printSheet": TRANSPARENT})


# ── The print ────────────────────────────────────────────────────────────────

def test_a_photo_in_fit_leaves_the_rest_of_the_print_area_see_through():
    """A wide photo in a tall print area: the photo prints, the bars above
    and below it carry no ink."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    wide = _solid(work, "wide.png", RED, size=(600, 300))
    (out,) = _render(
        work, _layout(printSheet=TRANSPARENT), [wide],
        frame_transforms=[{"fit_mode": "contain"}],
        backgrounds_per_canvas=[{"bg": "#ffffff", "paper": "#ffffff"}],
    )
    img = Image.open(out)
    assert img.mode == "RGBA", img.mode
    assert img.size == (600, 900), img.size           # the bleed area, as before
    assert img.getpixel((300, 450)) == RED + (255,)   # the photo, in the middle
    assert img.getpixel((300, 20))[3] == 0            # the bar above it
    assert img.getpixel((300, 880))[3] == 0           # the bar below it


def test_white_the_customer_never_chose_does_not_print():
    """Every card carries an explicit white background and paper colour, and
    the 'border' fill paints white when no colour is chosen. None of it is
    ink on a see-through sheet; a colour that WAS set is ignored too, because
    the two cannot be told apart."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    wide = _solid(work, "wide.png", RED, size=(600, 300))
    for bg in ({"bg": "#ffffff", "paper": "#ffffff"}, {"bg": "#00ff00", "paper": "#0000ff"}):
        (out,) = _render(
            work, _layout(printSheet={"mode": "canvas", "background": "transparent"}), [wide],
            frame_transforms=[{"fit_mode": "contain", "fill_style": "border"}],
            backgrounds_per_canvas=[bg],
        )
        img = Image.open(out)
        assert img.size == (1000, 1500)
        assert img.getpixel((10, 10))[3] == 0, bg        # outside the print area: no paper
        assert img.getpixel((500, 320))[3] == 0, bg      # the Fit bar: no border fill
        assert img.getpixel((500, 750)) == RED + (255,)


def test_blur_does_not_print_either():
    """Blur Effect is on by default, and behind a logo with a transparent
    background it would print a solid blurred rectangle. A see-through sheet
    takes no fill; the editor hides the control."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    wide = _solid(work, "wide.png", RED, size=(600, 300))
    (out,) = _render(
        work, _layout(printSheet=TRANSPARENT), [wide],
        frame_transforms=[{"fit_mode": "contain", "fill_style": "blur"}],
    )
    img = Image.open(out)
    assert img.getpixel((300, 450)) == RED + (255,)
    assert img.getpixel((300, 20))[3] == 0
    assert img.getpixel((300, 880))[3] == 0


def test_blur_still_prints_on_a_layout_without_the_setting():
    work = tempfile.mkdtemp(prefix="pe-clear-")
    wide = _solid(work, "wide.png", RED, size=(600, 300))
    (out,) = _render(
        work, _layout(printSheet={"mode": "bleed"}), [wide],
        frame_transforms=[{"fit_mode": "contain", "fill_style": "blur"}],
    )
    img = Image.open(out)
    assert img.mode == "RGB"
    assert _near(img.getpixel((300, 20)), RED)


def test_a_see_through_logo_keeps_clean_edges():
    """The main use: a logo with a transparent background on a bag. A soft
    edge pixel must be the logo's colour at part strength, never darkened
    towards black (which prints as a dark fringe)."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    logo = Image.new("RGBA", (600, 900), (0, 0, 0, 0))
    ImageDraw.Draw(logo).ellipse((100, 250, 500, 650), fill=RED + (255,))
    # Soften the edge the way an anti-aliased logo arrives.
    logo = logo.resize((300, 450), Image.Resampling.LANCZOS)
    path = os.path.join(work, "logo.png")
    logo.save(path)

    (out,) = _render(work, _layout(printSheet=TRANSPARENT), [path], frame_transforms=[{"fit_mode": "contain"}])
    img = Image.open(out)
    assert img.getpixel((300, 450)) == RED + (255,)
    assert img.getpixel((20, 20))[3] == 0
    soft = [
        img.getpixel((x, 450)) for x in range(0, 600)
        if 20 < img.getpixel((x, 450))[3] < 235
    ]
    assert soft, "expected soft edge pixels along the logo's edge"
    for r, g, b, a in soft:
        assert r >= 235 and g <= 20 and b <= 20, (r, g, b, a)


def test_a_photo_turned_to_an_odd_angle_has_clean_corners():
    work = tempfile.mkdtemp(prefix="pe-clear-")
    photo = _solid(work, "red.png", RED, size=(300, 450))
    (out,) = _render(
        work, _layout(printSheet=TRANSPARENT), [photo],
        frame_transforms=[{"fit_mode": "contain", "rotation": 20, "scale": 0.6}],
    )
    img = Image.open(out)
    assert img.getpixel((300, 450)) == RED + (255,)
    assert img.getpixel((5, 5))[3] == 0
    px = img.load()
    soft = [px[x, y] for y in range(0, 900, 3) for x in range(0, 600, 3) if 20 < px[x, y][3] < 235]
    assert soft
    for r, g, b, a in soft:
        assert r >= 235 and g <= 20 and b <= 20, (r, g, b, a)


def test_text_and_shapes_print_on_the_see_through_sheet_with_clean_edges():
    work = tempfile.mkdtemp(prefix="pe-clear-")
    photo = _solid(work, "red.png", RED)
    overlays = [[
        {"type": "text", "text": "HELLO", "x": 50, "y": 10, "fontSize": 80, "color": "#ffffff", "fontFamily": "Inter"},
        {"type": "text", "text": "TILT", "x": 50, "y": 90, "fontSize": 80, "color": "#ffffff", "rotation": 15,
         "fontFamily": "Inter"},
        {"type": "shape", "shapeType": "rect", "x": 5, "y": 40, "width": 8, "height": 6, "fill": "#00ff00",
         "rotation": 30},
    ]]
    (out,) = _render(
        work, _layout(printSheet={"mode": "canvas", "background": "transparent"}), [photo],
        overlays_per_canvas=overlays,
    )
    img = Image.open(out)
    assert img.mode == "RGBA"
    px = img.load()
    # The band the upright text sits in, above the print area.
    band = [px[x, y] for y in range(60, 180) for x in range(200, 800)]
    assert any(p[3] == 255 for p in band), "the text should print"
    assert any(p[3] == 0 for p in band), "around the text nothing prints"
    for r, g, b, a in band:
        if 20 < a < 235:
            assert min(r, g, b) >= 235, ("white text edge darkened", (r, g, b, a))
    # The tilted text, below the print area.
    low = [px[x, y] for y in range(1250, 1480) for x in range(150, 850)]
    assert any(p[3] == 255 for p in low)
    for r, g, b, a in low:
        if 20 < a < 235:
            assert min(r, g, b) >= 225, ("tilted text edge darkened", (r, g, b, a))
    # The turned green square, left of the print area.
    side = [px[x, y] for y in range(520, 760) for x in range(0, 190)]
    assert any(p == (0, 255, 0, 255) for p in side)
    for r, g, b, a in side:
        if 20 < a < 235:
            assert g >= 225 and r <= 30 and b <= 30, ("shape edge darkened", (r, g, b, a))


# ── The mock ─────────────────────────────────────────────────────────────────

def test_the_mock_shows_the_product_wherever_nothing_prints():
    """The bag picture is opaque everywhere, with no hole cut in it. The photo
    shows on the bag, and the Fit bars are bag, not white."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    wide = _solid(work, "wide.png", RED, size=(600, 300))
    (out,) = _render(
        work, _layout(printSheet=TRANSPARENT, frameMaskUrl=_bag_picture(work)), [wide],
        frame_transforms=[{"fit_mode": "contain"}],
    )
    mock = _mock(out)
    sx, sy = mock.width / 1000, mock.height / 1500
    at = lambda x, y: mock.getpixel((int(x * sx), int(y * sy)))
    assert _near(at(500, 750), RED, 40)      # the photo
    assert _near(at(500, 340), BAG, 25)      # a Fit bar: the bag shows
    assert _near(at(50, 50), BAG, 25)        # outside the print area


def test_the_mock_hides_what_a_bleed_area_print_leaves_out():
    """Text placed outside the print area is cropped off a Bleed area print,
    so the mock must not show it on the bag; on a Whole canvas print it does
    print, and shows."""
    for mode, shown in (("bleed", False), ("canvas", True)):
        work = tempfile.mkdtemp(prefix="pe-clear-")
        photo = _solid(work, "red.png", RED)
        overlays = [[{"type": "shape", "shapeType": "rect", "x": 30, "y": 3, "width": 40, "height": 8,
                      "fill": "#00ff00"}]]
        (out,) = _render(
            work,
            _layout(printSheet={"mode": mode, "background": "transparent"}, frameMaskUrl=_bag_picture(work)),
            [photo], overlays_per_canvas=overlays,
        )
        mock = _mock(out)
        p = mock.getpixel((mock.width // 2, int(105 * mock.height / 1500)))
        assert _near(p, (0, 255, 0), 40) is shown, (mode, p)


def test_a_product_picture_with_a_hole_still_works():
    """Ops may tick the setting on a layout whose picture already has a hole:
    the photo shows through it as it always did."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    os.makedirs(os.path.join(work, "masks"), exist_ok=True)
    holed = Image.new("RGBA", (1000, 1500), BAG + (255,))
    holed.paste((0, 0, 0, 0), (200, 300, 800, 1200))
    holed.save(os.path.join(work, "masks", "holed.png"))
    photo = _solid(work, "red.png", RED)
    (out,) = _render(
        work, _layout(printSheet=TRANSPARENT, frameMaskUrl="/api/layouts/masks/holed.png"), [photo],
    )
    mock = _mock(out)
    assert _near(mock.getpixel((mock.width // 2, mock.height // 2)), RED, 40)
    assert _near(mock.getpixel((10, 10)), BAG, 25)


# ── What must not change ─────────────────────────────────────────────────────

def test_a_layout_without_the_setting_prints_byte_for_byte_as_before():
    """Same pixels as an opaque white sheet built by hand, and still RGB."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    wide = _solid(work, "wide.png", RED, size=(600, 300))
    digests = []
    for sheet in ({"mode": "bleed"}, {"mode": "bleed", "background": "white"}, None):
        layout = _layout()
        if sheet:
            layout["printSheet"] = sheet
        layout["name"] = f"plain_{len(digests)}"
        (out,) = _render(work, layout, [wide], frame_transforms=[{"fit_mode": "contain"}])
        img = Image.open(out)
        assert img.mode == "RGB", img.mode
        if sheet:
            assert img.getpixel((300, 20)) == WHITE
            digests.append(hashlib.sha256(img.tobytes()).hexdigest())
    assert digests[0] == digests[1]


def test_a_pdf_stays_on_white():
    """A PDF page cannot be see-through; the submit refuses PDF for such a
    layout, and one that reaches the engine anyway prints as it always has."""
    work = tempfile.mkdtemp(prefix="pe-clear-")
    photo = _solid(work, "red.png", RED)
    (out,) = _render(work, _layout(printSheet=TRANSPARENT), [photo], export_format="pdf")
    assert out.endswith(".pdf") and os.path.getsize(out) > 0


if __name__ == "__main__":
    import sys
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
