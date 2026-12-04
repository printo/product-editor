"""A canvas too large for the print engine is refused when the layout is saved.

`oversized_canvases` is the one rule; it must look at every canvas a render
draws (the layout's own, each side, a book's cover and pages, a calendar's
cover sheets) and say nothing about a layout that fits.

Run: python -m services.tests.test_layout_size
"""
import sys

from services.layout_size import megapixels, oversized_canvases, too_large_message

# 4 x 6 in at 300 DPI, and a 30 x 40 in canvas with a 1.5 in wrap.
SMALL = {"width": 1200, "height": 1800, "widthMm": 101.6, "heightMm": 152.4, "dpi": 300}
HUGE = {"width": 9900, "height": 12900, "widthMm": 838.2, "heightMm": 1092.2, "dpi": 300}
FRAME = {"x": 0, "y": 0, "width": 1, "height": 1}


def test_megapixels_are_width_times_height():
    assert megapixels(SMALL) == 2.16
    assert round(megapixels(HUGE), 1) == 127.7
    assert megapixels({}) == 0
    assert megapixels({"width": "1200", "height": "1800"}) == 2.16
    assert megapixels({"width": "wide", "height": None}) == 0


def test_a_layout_that_fits_is_left_alone():
    assert oversized_canvases({"canvas": SMALL, "frames": [FRAME]}, 70) == []


def test_a_plain_layout_over_the_limit_is_named_with_its_size():
    found = oversized_canvases({"canvas": HUGE, "frames": [FRAME]}, 70)
    assert found == [{"side": "default", "width": 9900, "height": 12900, "megapixels": 127.7}], found
    text = too_large_message(found, 70)
    assert "9900 x 12900 px" in text and "127.7 megapixels" in text and "70 megapixels" in text, text
    assert text.startswith("This canvas"), text


def test_exactly_the_limit_fits():
    assert oversized_canvases({"canvas": {"width": 7000, "height": 10000}}, 70) == []
    assert oversized_canvases({"canvas": {"width": 7001, "height": 10000}}, 70) != []


def test_only_the_side_that_is_too_large_is_named():
    layout = {"type": "product", "surfaces": [
        {"key": "front", "canvas": SMALL, "frames": [FRAME]},
        {"key": "back", "canvas": HUGE, "frames": [FRAME]},
    ]}
    found = oversized_canvases(layout, 70)
    assert [f["side"] for f in found] == ["back"], found
    assert "Side 'back'" in too_large_message(found, 70)


def test_a_book_and_a_calendar_cover_are_checked_too():
    book = {"productType": "book", "book": {
        "cover": {"canvas": HUGE}, "innerPage": {"canvas": SMALL}, "backCover": {"canvas": SMALL}}}
    assert [f["side"] for f in oversized_canvases(book, 70)] == ["cover"]
    calendar = {"productType": "calendar", "canvas": SMALL, "frontCover": {"canvas": SMALL}, "backCover": {"canvas": HUGE}}
    assert [f["side"] for f in oversized_canvases(calendar, 70)] == ["backCover"]


def test_no_limit_checks_nothing():
    for off in (0, None, -1):
        assert oversized_canvases({"canvas": HUGE}, off) == []


def test_an_unreadable_layout_is_not_judged():
    for odd in (None, "a string", [], {"canvas": "nope"}, {"surfaces": "nope"}, {"surfaces": [None, {"canvas": None}]}):
        assert oversized_canvases(odd, 70) == []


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
