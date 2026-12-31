"""
A layout's DPI (300, or 150 for very large prints), through the real engine:
the print file is labelled with it, so it opens at the layout's own size, and
the production marks keep their size on paper.

Needs Pillow and Django settings (run in the backend container):
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_print_dpi
"""
from __future__ import annotations

import os
import sys

# Sets Django up, and lends the wrap's layout and photo.
from services.tests.test_bleed_wrap import _layout, _split_photo, _work

from PIL import Image

from layout_engine.engine import LayoutEngine
from services.print_marks import BORDER
from services.print_sheet import print_dpi


def _at_dpi(dpi, sheet=None):
    """The wrap's layout at the same paper size, drawn at `dpi` (it is 254)."""
    layout = _layout(sheet=sheet)
    canvas = layout["canvas"]           # print areas are fractions of it
    k = dpi / canvas["dpi"]
    canvas.update(width=round(canvas["width"] * k), height=round(canvas["height"] * k), dpi=dpi)
    return layout


def _render(definition, export_format="png"):
    work = _work()
    exports = os.path.join(work, "out")
    os.makedirs(exports, exist_ok=True)
    engine = LayoutEngine(os.path.join(work, "layouts"), exports, layout_definition=definition)
    return engine.generate(definition["name"], [_split_photo(work)], export_format=export_format)[0]


def _paper_inches(path):
    with Image.open(path) as img:
        dpi_x, dpi_y = img.info["dpi"]
        return round(dpi_x), img.width / dpi_x, img.height / dpi_y


def test_the_dpi_is_the_layouts_own_and_300_for_nonsense():
    assert print_dpi({"dpi": 150}) == 150
    for bad in (None, {}, {"dpi": None}, {"dpi": 0}, {"dpi": -5}, {"dpi": "high"}, {"dpi": float("nan")}, {"dpi": float("inf")}):
        assert print_dpi(bad) == 300, bad


def test_the_file_opens_at_the_layouts_size_at_300_and_at_150():
    (dpi_300, w_300, h_300), (dpi_150, w_150, h_150) = (_paper_inches(_render(_at_dpi(d))) for d in (300, 150))
    assert (dpi_300, dpi_150) == (300, 150)
    assert abs(w_300 - w_150) < 0.02 and abs(h_300 - h_150) < 0.02, (w_300, w_150, h_300, h_150)


def test_a_pdf_page_is_the_same_size_at_both():
    sizes = []
    for dpi in (300, 150):
        with open(_render(_at_dpi(dpi), export_format="pdf"), "rb") as pdf:
            box = pdf.read().split(b"/MediaBox", 1)[1].split(b"[", 1)[1].split(b"]", 1)[0].split()
        sizes.append((float(box[2]), float(box[3])))
    assert abs(sizes[0][0] - sizes[1][0]) < 1 and abs(sizes[0][1] - sizes[1][1]) < 1, sizes


def test_the_marks_strip_is_half_an_inch_at_150_too():
    sheet = {"mode": "canvas", "bleedFill": "blur"}
    marked = {**sheet, "marks": True}
    with Image.open(_render(_at_dpi(150, sheet=sheet))) as plain, Image.open(_render(_at_dpi(150, sheet=marked))) as page:
        half = BORDER // 2
        assert page.size == (plain.width + 2 * half, plain.height + 2 * half), (page.size, plain.size)
        assert page.convert("RGB").crop((half, half, half + plain.width, half + plain.height)).tobytes() \
            == plain.convert("RGB").tobytes()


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
