"""services/line_art.py. Skips where OpenCV is absent (the CI image)."""
import importlib.util

from PIL import Image, ImageDraw


def _have_cv2() -> bool:
    return importlib.util.find_spec("cv2") is not None


def test_colours_become_one_ink_lines_and_one_ink_is_left_alone():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.line_art import line_art
    from services.vector_print import _is_one_ink, _paper

    art = Image.new("RGBA", (400, 300), (255, 255, 255, 255))
    draw = ImageDraw.Draw(art)
    draw.ellipse((40, 60, 180, 240), fill=(30, 90, 200, 255), outline=(0, 0, 0, 255), width=5)
    draw.rectangle((220, 60, 360, 240), fill=(210, 40, 40, 255))
    out = line_art(art)
    assert out is not None and max(out.size) == 1600
    assert out.getpixel((0, 0))[3] == 0          # ground is see-through
    assert out.getpixel((440, 600))[3] == 0      # a flat colour becomes empty
    assert _is_one_ink(out, _paper(out))         # so the print traces it
    assert line_art(out) is None


if __name__ == "__main__":
    test_colours_become_one_ink_lines_and_one_ink_is_left_alone()
    print("ok")
