"""A canvas too large for the print engine is refused when the layout is saved.

`oversized_canvases` is the one rule; it must look at every canvas a render
draws (the layout's own, each side, a book's cover and pages, a calendar's
cover sheets) and say nothing about a layout that fits.

Run: python -m services.tests.test_layout_size
"""
import sys

from services.layout_size import limit_from_text, megapixels, oversized_canvases, too_large_message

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
    assert found == [{"side": "default", "width": 9900, "height": 12900, "megapixels": 127.7,
                      "widthIn": 33.0, "heightIn": 43.0}], found
    text = too_large_message(found, 70)
    assert "9900 x 12900 px" in text and "127.7 million pixels" in text and "70 million pixels" in text, text
    assert text.startswith("This canvas is 33 x 43 in"), text
    # The largest canvas of the same shape that fits: 33 x 43 in shrunk to 70 million pixels.
    assert "the largest that fits is about 24.4 x 31.8 in" in text, text
    # Ops are told what to do, never how to get round it.
    assert "MAX_LAYOUT_MEGAPIXELS" not in text and "megapixels" not in text, text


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


def test_the_size_in_inches_comes_from_millimetres_or_from_the_dpi():
    by_mm = oversized_canvases({"canvas": {"width": 9000, "height": 9000, "widthMm": 762, "heightMm": 762}}, 70)
    assert (by_mm[0]["widthIn"], by_mm[0]["heightIn"]) == (30.0, 30.0), by_mm
    by_dpi = oversized_canvases({"canvas": {"width": 9000, "height": 9000, "dpi": 150}}, 70)
    assert (by_dpi[0]["widthIn"], by_dpi[0]["heightIn"]) == (60.0, 60.0), by_dpi
    plain = oversized_canvases({"canvas": {"width": 9000, "height": 9000}}, 70)
    assert (plain[0]["widthIn"], plain[0]["heightIn"]) == (30.0, 30.0), plain


def test_a_mistyped_limit_falls_back_to_the_default_and_never_switches_the_check_off():
    assert limit_from_text("70", 70.0) == 70.0
    assert limit_from_text(" 45.5 ", 70.0) == 45.5
    assert limit_from_text("0", 70.0) == 0.0          # the documented way to switch it off
    for typo in (None, "", "   ", "seventy", "nan", "inf", "-inf", "-5"):
        assert limit_from_text(typo, 70.0) == 70.0, typo


def test_the_setting_is_read_the_same_way():
    """settings.py carries its own copy of the parser (it must not import the
    services package while Django is still starting): the two agree."""
    from product_editor import settings as project_settings
    for raw in (None, "", "70", "0", "45.5", "nan", "inf", "-1", "seventy"):
        assert project_settings._layout_megapixel_limit(raw) == limit_from_text(raw, 70.0), raw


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
