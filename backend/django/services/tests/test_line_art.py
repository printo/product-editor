"""services/line_art.py. Skips where OpenCV is absent (the CI image)."""
import importlib.util

from PIL import Image, ImageDraw, ImageFilter


def _have_cv2() -> bool:
    return importlib.util.find_spec("cv2") is not None


def test_colours_become_one_ink_lines_and_a_logo_loses_only_its_paper():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.line_art import line_art
    from services.vector_print import _single_ink, _paper

    art = Image.new("RGBA", (400, 300), (255, 255, 255, 255))
    draw = ImageDraw.Draw(art)
    draw.ellipse((40, 60, 180, 240), fill=(30, 90, 200, 255), outline=(0, 0, 0, 255), width=5)
    draw.rectangle((220, 60, 360, 240), fill=(210, 40, 40, 255))
    out = line_art(art)
    assert out is not None and max(out.size) == 1600
    assert out.getpixel((0, 0))[3] == 0          # ground is see-through
    assert out.getpixel((440, 600))[3] == 0      # a flat colour becomes empty
    assert _single_ink(out, _paper(out))         # so the print traces it
    assert line_art(out) is None

    logo = Image.new("RGBA", (400, 300), (250, 246, 240, 255))
    ImageDraw.Draw(logo).ellipse((100, 50, 300, 250), fill=(20, 40, 160, 255))
    bare = line_art(logo)
    assert bare.size == logo.size and bare.getpixel((0, 0))[3] == 0
    assert bare.getpixel((200, 150)) == (20, 40, 160, 255)
    assert line_art(bare) is None                # shown and printed alike from here on

    draw = ImageDraw.Draw(logo)
    draw.rectangle((100, 270, 300, 285), fill=(200, 200, 200, 255))  # a pale tagline
    assert line_art(logo).getpixel((200, 277)) == (20, 40, 160, 255)  # shown in the full ink, as traced

    stamp = Image.new("RGB", (400, 300), (255, 255, 255))
    ImageDraw.Draw(stamp).ellipse((150, 200, 250, 255), fill=(185, 185, 185))
    stamp = stamp.filter(ImageFilter.GaussianBlur(4)).convert("RGBA")  # a soft shadow
    ImageDraw.Draw(stamp).ellipse((120, 70, 280, 230), fill=(20, 40, 160, 255))
    bare = line_art(stamp)
    assert bare.getpixel((200, 238))[3] == 0     # the print leaves it out, so it is not shown
    assert bare.getpixel((200, 150))[3] == 255

    white = Image.new("RGBA", (400, 300), (0, 0, 0, 0))
    ImageDraw.Draw(white).ellipse((100, 50, 300, 250), fill=(255, 255, 255, 255))
    assert line_art(white) is None               # a white logo is kept, not emptied


if __name__ == "__main__":
    test_colours_become_one_ink_lines_and_a_logo_loses_only_its_paper()
    print("ok")
