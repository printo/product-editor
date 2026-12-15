"""The vector PDF: outlines, black ink, script runs, icons, the pictures switch."""
import io
import os
import tempfile
import zlib
import re

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "product_editor.settings")

import django

django.setup()

from fontTools.pens.boundsPen import BoundsPen
from fontTools.svgLib.path import parse_path
from PIL import Image, ImageDraw, ImageFilter

from services import icon_store
from services.vector_print import _Font, _runs, icon_paths, inks_something, render_vector_pdf

try:
    import cv2  # noqa: F401
    HAS_CV2 = True
except ImportError:  # the CI image has no mediapipe, and with it no OpenCV
    HAS_CV2 = False

CANVAS = {"width": 600, "height": 300, "widthMm": 50.8, "heightMm": 25.4}


def _content(pdf: bytes) -> str:
    """The page's operators (the fourth object)."""
    stream = re.search(rb"4 0 obj\n.*?stream\n(.*?)\nendstream", pdf, re.S).group(1)
    return zlib.decompress(stream).decode("ascii")


def _text(text, colour="#ff0000", **extra):
    return {"type": "text", "text": text, "color": colour, "fontSize": 60, "x": 50, "y": 50, **extra}


def test_page_is_the_layouts_real_size_and_text_is_black_outlines():
    pdf = render_vector_pdf(CANVAS, [_text("Printo")])
    assert b"/MediaBox [0 0 144.000 72.000]" in pdf  # 2 x 1 inch
    body = _content(pdf)
    assert "0 g" in body and " c\n" in body and body.rstrip().endswith("Q")
    assert b"/Font" not in pdf and b"/Image" not in pdf


def test_white_stays_white_and_everything_else_is_black():
    box = {"type": "shape", "shapeType": "rect", "x": 0, "y": 0, "width": 100, "height": 100, "fill": "#112233"}
    body = _content(render_vector_pdf(CANVAS, [box, _text("A", "#ffffff")]))
    assert body.index("0 g") < body.index("1 g")


def test_the_colour_rule_decides_what_prints():
    keep = lambda rgba: rgba[:3]  # noqa: E731
    body = _content(render_vector_pdf(CANVAS, [_text("A", "#ff8000")], colour_rule=keep))
    assert "1 0.502 0 rg" in body and "0 g" not in body


def test_what_inks_a_page():
    assert inks_something([_text("A")])
    for overlays in ([], [_text("   ")], [_text("A", "#fff")]):
        assert not inks_something(overlays), overlays
        render_vector_pdf(CANVAS, overlays)  # a blank side is a blank page, not a failure


def test_items_the_file_cannot_draw_are_refused_up_front():
    from services.vector_print import MAX_ITEMS_PER_SIDE, MAX_TEXT_CHARS, MAX_TEXT_PER_SIDE, check_overlays

    picture = {"type": "image", "fileId": "u"}
    bad = [
        [{"type": "sticker"}], [{"type": "image"}], [{**_text("A"), "text": ["A"]}], [{**_text("A"), "svgPath": 5}],
        [{**_text("A"), "fontSize": 10 ** 400}], [_text("x" * (MAX_TEXT_CHARS + 1))], [_text("A")] * (MAX_ITEMS_PER_SIDE + 1),
        [_text("x" * MAX_TEXT_CHARS)] * (MAX_TEXT_PER_SIDE // MAX_TEXT_CHARS + 1),
    ]
    for overlays in bad:
        try:
            check_overlays(overlays)
        except ValueError:
            continue
        raise AssertionError(f"accepted {str(overlays)[:60]}")
    check_overlays([_text("x" * MAX_TEXT_CHARS), picture, {"type": "shape"}])


def test_impossible_numbers_are_refused():
    for bad in ({"x": 1e308}, {"rotation": "nan"}, {"fontSize": float("inf")}):
        try:
            render_vector_pdf(CANVAS, [{**_text("A"), **bad}])
        except ValueError:
            continue
        raise AssertionError(f"accepted {bad}")


def test_a_pale_mark_is_traced_but_a_soft_shadow_is_not():
    if not HAS_CV2:
        return print('skipped: OpenCV is not installed')
    from services.vector_print import _OFF_PAPER, _trace

    def lowest(image) -> float:
        """The bottom edge of what the trace draws, as a share of the height."""
        _, height, paths = _trace(image, (255, 255, 255), _OFF_PAPER)
        bottoms = []
        for d, _, dy in paths:
            bounds = BoundsPen(None)
            parse_path(d, bounds)
            bottoms.append(bounds.bounds[3] + dy)
        return max(bottoms) / height

    def art():
        image = Image.new("RGBA", (600, 300), (255, 255, 255, 255))
        ImageDraw.Draw(image).rectangle((20, 20, 580, 150), fill=(0, 0, 0, 255))
        return image

    pale = (184, 184, 184, 255)
    block, words, shaded = art(), art(), art()
    ImageDraw.Draw(block).rectangle((100, 220, 500, 250), fill=pale)
    ImageDraw.Draw(words).text((100, 220), "a pale tagline under the logo " * 2, fill=pale)
    shadow = Image.new("L", shaded.size, 0)
    ImageDraw.Draw(shadow).ellipse((150, 200, 450, 290), fill=80)
    shaded.paste((0, 0, 0, 255), (0, 0), shadow.filter(ImageFilter.GaussianBlur(20)))
    assert lowest(block) > 0.8 and lowest(words) > 0.73
    assert lowest(shaded) < 0.55


def test_a_huge_upload_is_shrunk_before_it_is_embedded():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "photo.png")
        photo = Image.new("RGBA", (6000, 4000), (200, 30, 30, 255))
        ImageDraw.Draw(photo).rectangle((0, 0, 3000, 4000), fill=(20, 120, 40, 255))
        photo.save(path)
        overlay = {"type": "image", "source": "local", "fileId": "u1", "x": 0, "y": 0, "width": 50, "height": 100}
        pdf = render_vector_pdf(CANVAS, [overlay], {"u1": path})
    assert b"/Width 1500 /Height 1000" in pdf


def test_an_unknown_item_fails_instead_of_being_left_out():
    try:
        render_vector_pdf(CANVAS, [_text("A"), {"type": "hologram"}])
    except ValueError:
        return
    raise AssertionError("an unknown overlay was skipped")


def test_each_script_is_shaped_on_its_own():
    assert _runs("Dr. किर्ति 12") == ["Dr. ", "किर्ति 12"]
    assert _runs("12 தமிழ்") == ["12 தமிழ்"]
    font = _Font(None, 400)
    assert len(font.shape("AB")[0]) == 2 and font.shape("AB")[1] > 0


def test_print_box_crops_the_page():
    pdf = render_vector_pdf(CANVAS, [_text("A")], print_box=(150, 0, 450, 300))
    assert b"/MediaBox [0 0 72.000 72.000]" in pdf


def test_only_single_colour_filled_icons_become_paths():
    def svg(body):
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">{body}</svg>'.encode()

    assert icon_paths(svg('<path fill="currentColor" d="M0 0h24v24z"/>'))
    assert icon_paths(svg('<g fill="#123456"><circle cx="1" cy="1" r="1"/></g>'))
    for body in (
        '<path fill="#f00" d="M0 0h1v1z"/><path fill="#00f" d="M1 1h1v1z"/>',  # two colours
        '<path fill="#fff" d="M0 0h1v1z"/>',                                    # white
        '<path fill="none" stroke="currentColor" d="M0 0h1"/>',                 # stroked
        '<path opacity=".3" d="M0 0h1v1z"/>',
        '<defs><linearGradient id="a"/></defs><path fill="url(#a)" d="M0 0h1v1z"/>',
    ):
        assert icon_paths(svg(body)) is None, body


def test_a_convertible_icon_is_drawn_as_paths():
    real = icon_store.icon_svg
    icon_store.icon_svg = lambda p, n: (
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>'
    )
    try:
        overlay = {"type": "image", "source": "clipart", "x": 0, "y": 0, "width": 50, "height": 100,
                   "src": "https://api.iconify.design/mdi/square.svg", "fileId": "raster"}
        pdf = render_vector_pdf(CANVAS, [overlay])
    finally:
        icon_store.icon_svg = real
    assert b"/Image" not in pdf and "25.000 25.000 m" in _content(pdf)


def test_pictures_keep_their_colour_until_the_switch_is_on():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "logo.png")
        Image.new("RGBA", (60, 60), (240, 200, 30, 255)).save(path)
        overlay = {"type": "image", "source": "local", "fileId": "u1", "x": 0, "y": 0, "width": 50, "height": 100}
        plain = render_vector_pdf(CANVAS, [overlay], {"u1": path})
        os.environ["VECTOR_SOLID_BLACK"] = "1"
        try:
            black = render_vector_pdf(CANVAS, [overlay], {"u1": path})
        finally:
            del os.environ["VECTOR_SOLID_BLACK"]
    assert b"/DeviceRGB" in plain
    assert b"/Image" not in black and " m\n" in _content(black)


def test_black_and_white_artwork_is_traced_into_paths():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "logo.png")
        art = Image.new("RGBA", (200, 200), (255, 255, 255, 255))
        ImageDraw.Draw(art).ellipse((20, 20, 180, 180), fill=(0, 0, 0, 255))
        art.save(path)
        overlay = {"type": "image", "source": "local", "fileId": "u1", "x": 0, "y": 0, "width": 50, "height": 100}
        pdf = render_vector_pdf(CANVAS, [overlay], {"u1": path})
    assert b"/Image" not in pdf and _content(pdf).count(" c\n") >= 4


def test_black_ink_on_cream_paper_is_traced_without_the_paper():
    from services.vector_print import _is_one_ink, _paper, _trace

    art = Image.new("RGBA", (200, 200), (240, 222, 190, 255))
    ImageDraw.Draw(art).ellipse((60, 60, 140, 140), fill=(25, 22, 20, 255))
    assert _is_one_ink(art, _paper(art))
    width, _, paths = _trace(art, _paper(art), 90)
    bounds = BoundsPen(None)
    for d, _, _ in paths:
        parse_path(d, bounds)
    left = bounds.bounds[0] + paths[0][1]
    assert len(paths) == 1 and left > width * 0.2, (len(paths), left, width)  # the dot, not the sheet


def test_one_ink_of_any_dark_colour_counts_but_two_or_pale_do_not():
    from services.vector_print import _is_one_ink

    def art(*inks):
        image = Image.new("RGBA", (200, 200), (255, 255, 255, 255))
        for i, ink in enumerate(inks):
            ImageDraw.Draw(image).rectangle((20 + 90 * i, 20, 90 + 90 * i, 180), fill=ink)
        return image

    paper = (255, 255, 255)
    assert _is_one_ink(art((60, 60, 170, 255)), paper)
    assert not _is_one_ink(art((60, 60, 170, 255), (190, 30, 40, 255)), paper)
    assert not _is_one_ink(art((240, 200, 30, 255)), paper)
    grey = Image.linear_gradient("L").convert("RGBA")
    assert not _is_one_ink(grey, paper)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok {name}")
