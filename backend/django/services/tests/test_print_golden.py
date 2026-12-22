"""
The print safety net: a fixed set of products, rendered through the real
engine, must come out exactly as the reference files in
`services/tests/print_golden/`.

Every other engine test checks structure and a few sampled pixels. This one
compares whole files, pixel for pixel, so a change that moves, blurs, recolours
or resizes anything on an existing product fails here even when nobody thought
to write a test for it. It exists so that new print features (a canvas wrap, a
new fill) can be added to the engine with proof that a photo print, a framed
photo, a badge, a front/back product and a see-through print still print as
they did.

The photos are drawn here, not stored: no customer photo is involved. The
references are small (a 100 x 150 mm sheet at 3 px/mm) because the engine's
code path does not depend on the size.

**When a change is MEANT to alter a print**, or Pillow is bumped (which also
needs the real-photo comparison in `scripts/render-compare`):

    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_print_golden --update

then look at every file git reports as changed before committing it. A
reference that changed without a reason you can name is a bug, not an update.

Not covered: calendars and books (their pages depend on the style and holiday
files under storage/), PDF export, and photos with a colour profile.

Needs Pillow and Django settings (run in the backend container):
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_print_golden
"""
from __future__ import annotations

import glob
import os
import shutil
import sys
import tempfile

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "product_editor.settings")
os.environ.setdefault("DEBUG", "1")
django.setup()

from PIL import Image, ImageChops, ImageDraw

from layout_engine.engine import LayoutEngine

GOLDEN_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "print_golden")
PX_PER_MM = 3
UPDATE_HINT = (
    "If this change is meant to alter the print, re-run with --update and review the changed "
    "files (see this module's docstring). If it is not, the engine change is a regression."
)


# ── Layout and photo builders ───────────────────────────────────────────────

def _canvas(w_mm, h_mm):
    return {"width": w_mm * PX_PER_MM, "height": h_mm * PX_PER_MM,
            "widthMm": w_mm, "heightMm": h_mm, "dpi": round(PX_PER_MM * 25.4, 2)}


def _area(x_mm, y_mm, w_mm, h_mm, bleed_mm=0, radius_mm=0, canvas_mm=(100, 150), fid="a"):
    """A print area as the ops editor stores it: the fraction rectangle is the
    print area grown by its bleed on every side (`mapFramesForSave`)."""
    cw, ch = canvas_mm
    return {
        "id": fid,
        "x": (x_mm - bleed_mm) / cw, "y": (y_mm - bleed_mm) / ch,
        "width": (w_mm + 2 * bleed_mm) / cw, "height": (h_mm + 2 * bleed_mm) / ch,
        "xMm": x_mm, "yMm": y_mm, "widthMm": w_mm, "heightMm": h_mm,
        "bleedMm": bleed_mm, "borderRadiusMm": radius_mm,
    }


def _scene(size, variant=0):
    """A drawn picture with something different in every corner, so a turn, a
    flip, a shift or a softer resize all change the result."""
    w, h = size
    ramp = Image.linear_gradient("L")
    bands = [ramp.resize(size), ramp.transpose(Image.Transpose.ROTATE_90).resize(size),
             Image.radial_gradient("L").resize(size)]
    bands = bands[variant % 3:] + bands[:variant % 3]
    img = Image.merge("RGB", bands)
    d = ImageDraw.Draw(img)
    u = max(4, min(w, h) // 12)
    d.rectangle([u, u, 3 * u, 3 * u], fill=(220, 30, 30))
    d.ellipse([w - 4 * u, h // 2 - u, w - 2 * u, h // 2 + u], fill=(30, 170, 60))
    d.polygon([(w // 2, h - 4 * u), (w // 2 - 2 * u, h - u), (w // 2 + 2 * u, h - u)], fill=(250, 210, 40))
    cell = max(2, u // 2)
    for i in range(6):
        for j in range(6):
            if (i + j) % 2 == 0:
                x0, y0 = w // 2 - 3 * cell + i * cell, u + j * cell
                d.rectangle([x0, y0, x0 + cell - 1, y0 + cell - 1], fill=(20, 20, 60))
    d.line([(0, h - 1), (w - 1, 0)], fill=(255, 255, 255), width=max(1, u // 4))
    return img


def _photo(work, name, size, variant=0):
    path = os.path.join(work, name)
    _scene(size, variant).save(path)
    return path


def _jpeg_stored_sideways(work, name, size, variant=0):
    """A JPEG whose orientation flag says "turn me a quarter turn to show me",
    the way a phone stores an upright photo."""
    path = os.path.join(work, name)
    exif = Image.Exif()
    exif[0x0112] = 6
    _scene(size, variant).save(path, "JPEG", quality=92, exif=exif)
    return path


def _frame_picture(work, name, canvas_px, hole_px, colour=(120, 70, 36)):
    """A product picture covering the canvas, see-through over `hole_px` (or
    opaque everywhere when it is None); saved where the engine reads masks."""
    os.makedirs(os.path.join(work, "masks"), exist_ok=True)
    img = Image.new("RGBA", canvas_px, colour + (255,))
    if hole_px:
        img.paste((0, 0, 0, 0), hole_px)
    img.save(os.path.join(work, "masks", name))
    return f"/api/layouts/masks/{name}"


# ── The products ───────────────────────────────────────────────────────────
# Each returns (layout definition, photo paths, engine.generate keyword arguments).

def _photo_print(work):
    layout = {"name": "photo_print", "canvas": _canvas(100, 150), "frames": [_area(0, 0, 100, 150)]}
    # Two photos into a one-photo layout: two files. The first is large enough
    # to go through the engine's pre-shrink before it is placed.
    return layout, [_photo(work, "a.png", (1500, 1000)), _photo(work, "b.png", (480, 720), 1)], {}


def _moved_zoomed_turned(work):
    layout = {"name": "moved", "canvas": _canvas(100, 150), "frames": [_area(5, 7, 90, 136)]}
    return layout, [_photo(work, "a.png", (900, 600), 2)], {
        "frame_transforms": [{"offset_x": -18, "offset_y": 12, "scale": 1.4, "rotation": 90, "fit_mode": "cover"}],
    }


def _fit_with_blur(work):
    layout = {"name": "fit_blur", "canvas": _canvas(100, 150), "frames": [_area(5, 7, 90, 136)]}
    return layout, [_photo(work, "a.png", (900, 600))], {
        "fit_mode": "contain", "frame_transforms": [{"fit_mode": "contain", "fill_style": "blur"}],
    }


def _fit_with_border_colour(work):
    layout = {"name": "fit_border", "canvas": _canvas(100, 150), "frames": [_area(10, 15, 80, 120, radius_mm=8)]}
    return layout, [_photo(work, "a.png", (900, 600), 1)], {
        "fit_mode": "contain", "frame_transforms": [{"fit_mode": "contain", "fill_style": "border"}],
        "backgrounds_per_canvas": [{"bg": "#fff8e1", "paper": "#1e3a8a"}],
    }


def _fit_turned_to_an_odd_angle(work):
    layout = {"name": "fit_angle", "canvas": _canvas(100, 150), "frames": [_area(5, 7, 90, 136)]}
    return layout, [_photo(work, "a.png", (600, 900), 2)], {
        "fit_mode": "contain",
        "frame_transforms": [{"fit_mode": "contain", "fill_style": "blur", "rotation": 17, "scale": 0.9}],
    }


def _framed_photo_bleed_area(work):
    """A photo frame: the print is the print area plus its bleed, and the
    frame picture is in the preview only."""
    canvas = _canvas(100, 150)
    layout = {
        "name": "framed", "canvas": canvas, "frames": [_area(20, 30, 60, 90, bleed_mm=3)],
        "printSheet": {"mode": "bleed"},
        "frameMaskUrl": _frame_picture(work, "frame.png", (canvas["width"], canvas["height"]),
                                       (20 * PX_PER_MM, 30 * PX_PER_MM, 80 * PX_PER_MM, 120 * PX_PER_MM)),
    }
    return layout, [_photo(work, "a.png", (600, 900), 1)], {}


def _two_print_areas_one_sheet(work):
    layout = {
        "name": "two_areas", "canvas": _canvas(100, 150),
        "frames": [_area(10, 12, 80, 55, bleed_mm=2, fid="a"), _area(10, 82, 80, 55, bleed_mm=2, fid="b")],
        "printSheet": {"mode": "bleed"},
    }
    return layout, [_photo(work, "a.png", (900, 600)), _photo(work, "b.png", (900, 600), 2)], {}


def _round_badge(work):
    layout = {"name": "badge", "canvas": _canvas(58, 58),
              "frames": [_area(0, 0, 58, 58, radius_mm=29, canvas_mm=(58, 58))]}
    return layout, [_photo(work, "a.png", (600, 600), 1)], {}


def _round_badge_with_bleed(work):
    """A 48 mm circle with 2 mm bleed, printed as the bleed area: both the print
    area and the bleed edge are circles (corner + bleed)."""
    layout = {"name": "badge_bleed", "canvas": _canvas(52, 52),
              "frames": [_area(2, 2, 48, 48, bleed_mm=2, radius_mm=24, canvas_mm=(52, 52))],
              "printSheet": {"mode": "bleed"}}
    return layout, [_photo(work, "a.png", (600, 600), 1)], {}


def _a_ring_on_a_round_badge(work):
    """A 48 mm round badge with a top and a bottom curved text sharing one band
    (PRD D12): the print draws the ring each letter on its own place of the circle."""
    layout = {"name": "badge_ring", "canvas": _canvas(52, 52),
              "frames": [_area(2, 2, 48, 48, bleed_mm=2, radius_mm=24, canvas_mm=(52, 52))],
              "printSheet": {"mode": "bleed"}}
    ring = {"type": "arcText", "x": 50, "y": 50, "letterSpacing": 0.05, "fontSize": 14, "fontFamily": "Inter",
            "color": "#ffffff"}
    overlays = [[
        {**ring, "text": "ACME STAMP CO", "radius": 33, "centerAngle": 0, "reading": "cw"},
        {**ring, "text": "EST. 2026", "radius": 36, "centerAngle": 180, "reading": "ccw"},
    ]]
    return layout, [_photo(work, "a.png", (600, 600), 1)], {"overlays_per_canvas": overlays}


def _rounded_photo_with_bleed_on_paper(work):
    """A 60 x 40 mm photo with a 6 mm corner and 3 mm bleed on a coloured paper
    mat: the hole in the mat and the bleed edge are rounded at corner + bleed,
    concentric with the print area."""
    layout = {"name": "rounded_bleed_paper", "canvas": _canvas(80, 60),
              "frames": [_area(10, 10, 60, 40, bleed_mm=3, radius_mm=6, canvas_mm=(80, 60))]}
    return layout, [_photo(work, "a.png", (900, 600), 1)], {
        "backgrounds_per_canvas": [{"bg": "#fff8e1", "paper": "#1e3a8a"}],
    }


def _front_and_back(work):
    layout = {
        "name": "two_sided", "type": "product",
        "surfaces": [
            {"key": "front", "label": "Front", "canvas": _canvas(100, 150), "frames": [_area(8, 10, 84, 130)]},
            {"key": "back", "label": "Back", "canvas": _canvas(100, 150), "frames": [_area(20, 40, 60, 70)]},
        ],
    }
    return layout, [_photo(work, "a.png", (600, 900)), _photo(work, "b.png", (900, 600), 1)], {
        "canvases_meta": [{"surface_key": "front", "frame_count": 1}, {"surface_key": "back", "frame_count": 1}],
    }


def _see_through_print(work):
    """Printed straight onto the product: nothing placed, nothing printed."""
    canvas = _canvas(100, 150)
    layout = {
        "name": "see_through", "canvas": canvas, "frames": [_area(20, 30, 60, 90)],
        "printSheet": {"mode": "canvas", "background": "transparent"},
        "frameMaskUrl": _frame_picture(work, "bag.png", (canvas["width"], canvas["height"]), None, (20, 20, 24)),
    }
    return layout, [_photo(work, "a.png", (900, 600), 2)], {
        "fit_mode": "contain", "frame_transforms": [{"fit_mode": "contain", "scale": 0.9}],
    }


def _phone_photo_stored_sideways(work):
    layout = {"name": "sideways", "canvas": _canvas(100, 150), "frames": [_area(0, 0, 100, 150)]}
    return layout, [_jpeg_stored_sideways(work, "a.jpg", (900, 600))], {}


def _text_and_shapes(work):
    layout = {"name": "decorated", "canvas": _canvas(100, 150), "frames": [_area(5, 7, 90, 136)]}
    overlays = [[
        {"type": "shape", "shapeType": "rect", "x": 10, "y": 70, "width": 80, "height": 16, "rotation": 0,
         "fill": "rgba(255, 255, 255, 0.7)", "stroke": "#222222", "strokeWidth": 2, "opacity": 1.0},
        {"type": "shape", "shapeType": "ellipse", "x": 60, "y": 12, "width": 26, "height": 14, "rotation": 12,
         "fill": "#FFD54F", "stroke": "#5D4037", "strokeWidth": 3, "opacity": 0.9},
        {"type": "text", "text": "Happy Birthday", "x": 50, "y": 78, "fontSize": 26, "color": "#1e3a8a",
         "fontFamily": "Inter", "fontWeight": 700, "textAlign": "center", "rotation": 0},
        {"type": "text", "text": "two lines of smaller text that wrap", "x": 50, "y": 30, "fontSize": 14,
         "color": "#ffffff", "fontFamily": "Inter", "textAlign": "left", "rotation": -8, "width": 50},
    ]]
    return layout, [_photo(work, "a.png", (600, 900))], {"overlays_per_canvas": overlays}


def _canvas_with_a_blurred_wrap(work):
    """A canvas stretched over a bar: the photo is held to the print area and
    the bleed that goes round the side is a blurred mirror of its edge."""
    layout = {"name": "wrap", "canvas": _canvas(100, 150), "frames": [_area(15, 15, 70, 120, bleed_mm=10)],
              "printSheet": {"mode": "bleed", "bleedFill": "blur"}}
    return layout, [_photo(work, "a.png", (600, 900), 1)], {}


def _rounded_wrap_in_fit(work):
    """The same wrap round a print area with rounded corners, the photo in
    Fit with its Blur Effect inside the print area."""
    layout = {"name": "wrap_fit", "canvas": _canvas(100, 150),
              "frames": [_area(15, 20, 70, 110, bleed_mm=6, radius_mm=8)],
              "printSheet": {"mode": "canvas", "bleedFill": "blur"}}
    return layout, [_photo(work, "a.png", (900, 600), 2)], {
        "fit_mode": "contain", "frame_transforms": [{"fit_mode": "contain", "fill_style": "blur", "scale": 0.9}],
    }


CASES = {
    "photo_print": _photo_print,
    "moved_zoomed_turned": _moved_zoomed_turned,
    "fit_with_blur": _fit_with_blur,
    "fit_with_border_colour": _fit_with_border_colour,
    "fit_turned_to_an_odd_angle": _fit_turned_to_an_odd_angle,
    "framed_photo_bleed_area": _framed_photo_bleed_area,
    "two_print_areas_one_sheet": _two_print_areas_one_sheet,
    "round_badge": _round_badge,
    "round_badge_with_bleed": _round_badge_with_bleed,
    "a_ring_on_a_round_badge": _a_ring_on_a_round_badge,
    "rounded_photo_with_bleed_on_paper": _rounded_photo_with_bleed_on_paper,
    "front_and_back": _front_and_back,
    "see_through_print": _see_through_print,
    "phone_photo_stored_sideways": _phone_photo_stored_sideways,
    "text_and_shapes": _text_and_shapes,
    "canvas_with_a_blurred_wrap": _canvas_with_a_blurred_wrap,
    "rounded_wrap_in_fit": _rounded_wrap_in_fit,
}


# ── Rendering and comparing ─────────────────────────────────────────────────

def _render_case(name, dest):
    """Render one product through the engine and copy every file it wrote
    (print files and their previews) into `dest` as `<case>__<file>`."""
    work = tempfile.mkdtemp(prefix="pe-golden-")
    try:
        definition, photos, kwargs = CASES[name](work)
        exports = os.path.join(work, "exports")
        os.makedirs(exports)
        engine = LayoutEngine(os.path.join(work, "layouts"), exports, layout_definition=definition)
        engine.generate(definition["name"], photos, **kwargs)
        written = []
        for path in sorted(glob.glob(os.path.join(exports, "*"))):
            target = os.path.join(dest, f"{name}__{os.path.basename(path)}")
            shutil.copy(path, target)
            written.append(os.path.basename(target))
        return written
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _difference(actual_path, reference_path):
    """None when the two pictures are the same pixel for pixel, else what differs."""
    with Image.open(actual_path) as actual, Image.open(reference_path) as reference:
        actual.load()
        reference.load()
        if actual.mode != reference.mode or actual.size != reference.size:
            return (f"is {actual.mode} {actual.size[0]}x{actual.size[1]}, "
                    f"the reference is {reference.mode} {reference.size[0]}x{reference.size[1]}")
        if actual.tobytes() == reference.tobytes():
            return None
        bands = ImageChops.difference(actual, reference).split()
        worst = max(band.getextrema()[1] for band in bands)
        any_band = bands[0]
        for band in bands[1:]:
            any_band = ImageChops.lighter(any_band, band)
        total = actual.size[0] * actual.size[1]
        changed = total - any_band.histogram()[0]
        return f"{changed} of {total} pixels differ, by up to {worst} of 255"


def _check(name):
    actual_dir = tempfile.mkdtemp(prefix=f"pe-golden-actual-{name}-")
    written = _render_case(name, actual_dir)
    expected = sorted(os.path.basename(p) for p in glob.glob(os.path.join(GOLDEN_DIR, f"{name}__*")))
    assert expected, f"no reference files for '{name}' in {GOLDEN_DIR}. Run with --update to create them."
    problems = []
    if sorted(written) != expected:
        problems.append(f"wrote {sorted(written)}, the references are {expected}")
    for filename in written:
        reference = os.path.join(GOLDEN_DIR, filename)
        if not os.path.exists(reference):
            continue
        diff = _difference(os.path.join(actual_dir, filename), reference)
        if diff:
            problems.append(f"{filename}: {diff}")
    if problems:
        raise AssertionError(
            f"the print of '{name}' changed: " + "; ".join(problems)
            + f". What was rendered is kept in {actual_dir}. " + UPDATE_HINT
        )
    shutil.rmtree(actual_dir, ignore_errors=True)


def _make_test(name):
    def test():
        _check(name)
    test.__name__ = f"test_{name}_prints_as_before"
    return test


for _name in CASES:
    globals()[f"test_{_name}_prints_as_before"] = _make_test(_name)


def test_every_reference_file_belongs_to_a_product():
    """A reference nobody renders any more would be passed over in silence."""
    strays = [
        os.path.basename(p) for p in glob.glob(os.path.join(GOLDEN_DIR, "*"))
        if os.path.basename(p).split("__")[0] not in CASES
    ]
    assert not strays, f"reference files with no product behind them: {strays}"


def test_the_references_are_what_they_claim():
    """Guards the guard: the files compared really are whole prints of the
    right kind, so an empty or mis-sized reference cannot pass for a match."""
    with Image.open(os.path.join(GOLDEN_DIR, "photo_print__photo_print_1.png")) as whole:
        assert whole.size == (100 * PX_PER_MM, 150 * PX_PER_MM), whole.size
    # A Bleed area print is the print area plus its bleed, not the canvas.
    with Image.open(os.path.join(GOLDEN_DIR, "framed_photo_bleed_area__framed_1.png")) as cropped:
        assert cropped.size == (66 * PX_PER_MM, 96 * PX_PER_MM), cropped.size
        assert len(cropped.convert("RGB").getcolors(maxcolors=1 << 20) or []) > 50, "the print is not a picture"
    # A see-through print keeps its transparency.
    with Image.open(os.path.join(GOLDEN_DIR, "see_through_print__see_through_1.png")) as clear:
        assert clear.mode == "RGBA" and clear.getpixel((2, 2))[3] == 0
    names = {os.path.basename(p) for p in glob.glob(os.path.join(GOLDEN_DIR, "*"))}
    assert {"front_and_back__two_sided_front_1.png", "front_and_back__two_sided_back_1.png",
            "photo_print__photo_print_2.png"} <= names, sorted(names)


def _update():
    os.makedirs(GOLDEN_DIR, exist_ok=True)
    fresh = tempfile.mkdtemp(prefix="pe-golden-new-")
    counts = {"new": 0, "changed": 0, "same": 0, "removed": 0}
    keep = set()
    for name in CASES:
        for filename in _render_case(name, fresh):
            keep.add(filename)
            reference = os.path.join(GOLDEN_DIR, filename)
            if not os.path.exists(reference):
                state = "new"
            elif _difference(os.path.join(fresh, filename), reference) is None:
                state = "same"
            else:
                state = "changed"
            counts[state] += 1
            if state != "same":
                shutil.copy(os.path.join(fresh, filename), reference)
                print(f"  {state:8s}{filename}")
    for path in glob.glob(os.path.join(GOLDEN_DIR, "*")):
        if os.path.basename(path) not in keep:
            os.remove(path)
            counts["removed"] += 1
            print(f"  removed {os.path.basename(path)}")
    shutil.rmtree(fresh, ignore_errors=True)
    print(f"references: {counts['new']} new, {counts['changed']} changed, {counts['same']} unchanged, "
          f"{counts['removed']} removed. Look at each new or changed file before committing it.")


if __name__ == "__main__":
    if "--update" in sys.argv:
        _update()
        sys.exit(0)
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
