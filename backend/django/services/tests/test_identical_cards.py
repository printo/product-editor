"""Identical cards are drawn once; every card still gets its own file.

500 copies of one A3 poster were drawn 500 times and ran past the worker's
time limit (order 7111932, 2026-12-29).
"""
import os
import sys
import tempfile

from celery.exceptions import SoftTimeLimitExceeded
from PIL import Image

from layout_engine.engine import LayoutEngine

CANVAS = {"width": 200, "height": 300}
LAYOUT = {"name": "t", "canvas": CANVAS, "frames": [{"x": 0, "y": 0, "width": 200, "height": 300}]}


def _render(layout, photos, **kwargs):
    out = tempfile.mkdtemp()
    engine = LayoutEngine(out, out, layout_definition=layout)
    draws = []
    real = engine._composite_canvas

    def counting(*a, **k):
        draws.append(1)
        return real(*a, **k)

    engine._composite_canvas = counting
    return out, engine.generate("t", photos, **kwargs), len(draws)


def _photo(colour):
    path = os.path.join(tempfile.mkdtemp(), f"{colour}.png")
    Image.new("RGB", (200, 300), colour).save(path)
    return path


def test_500_identical_cards_are_drawn_once():
    red = _photo("red")
    out, files, draws = _render(LAYOUT, [red] * 500)
    assert draws == 1
    assert len(files) == len(set(files)) == 500
    assert os.path.basename(files[-1]) == "t_500.png"
    assert os.path.samefile(files[0], files[-1])
    assert os.path.exists(os.path.join(out, "t_500_preview.jpg"))


def test_a_different_card_is_still_drawn():
    red, blue = _photo("red"), _photo("blue")
    _, files, draws = _render(LAYOUT, [red, blue, red])
    assert draws == 2
    assert Image.open(files[1]).getpixel((5, 5)) == (0, 0, 255)
    assert os.path.samefile(files[0], files[2])


def test_a_colour_of_its_own_makes_a_card_different():
    red = _photo("red")
    _, _, draws = _render(LAYOUT, [red, red], backgrounds_per_canvas=[{"bg": "#000000"}, {"bg": "#ffffff"}])
    assert draws == 2


def test_rendering_into_the_same_folder_again_works():
    """A redelivered job finds the first attempt's files already there."""
    red = _photo("red")
    out = tempfile.mkdtemp()
    engine = LayoutEngine(out, out, layout_definition=LAYOUT)
    engine.generate("t", [red, red])
    files = engine.generate("t", [red, red])
    assert os.path.samefile(files[0], files[1])


def test_a_calendar_timeout_is_not_wrapped():
    """Wrapped in RuntimeError it was retried three more times."""
    import inspect
    from layout_engine import engine

    source = inspect.getsource(engine)
    assert source.count("KeyboardInterrupt, SoftTimeLimitExceeded)") == 3
    assert engine.SoftTimeLimitExceeded is SoftTimeLimitExceeded


if __name__ == "__main__":
    failed = 0
    for name, fn in sorted((k, v) for k, v in globals().items() if k.startswith("test_")):
        try:
            fn()
            print(f"  OK  {name}")
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print(f"  FAIL {name}: {exc!r}")
    sys.exit(1 if failed else 0)
