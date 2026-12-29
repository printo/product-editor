"""The vector PDF: outlines, the customer's colours, script runs, icons, pictures."""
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


def test_page_is_the_layouts_real_size_and_text_is_outlines_in_its_own_colour():
    pdf = render_vector_pdf(CANVAS, [_text("Printo")])
    assert b"/MediaBox [0 0 144.000 72.000]" in pdf  # 2 x 1 inch
    body = _content(pdf)
    assert "1 0 0 rg" in body and " c\n" in body and body.rstrip().endswith("Q")
    assert b"/Font" not in pdf and b"/Image" not in pdf


def test_every_item_keeps_its_own_colour_white_included():
    box = {"type": "shape", "shapeType": "rect", "x": 0, "y": 0, "width": 100, "height": 100, "fill": "#112233"}
    body = _content(render_vector_pdf(CANVAS, [box, _text("A", "#ffffff")]))
    assert body.index("0.0667 0.133 0.2 rg") < body.index("1 g")


def test_an_outline_keeps_its_colour_and_a_wild_colour_stays_a_valid_number():
    box = {"type": "shape", "shapeType": "rect", "x": 10, "y": 10, "width": 50, "height": 50,
           "fill": "#00ff00", "stroke": "#ff0000", "strokeWidth": 4}
    body = _content(render_vector_pdf(CANVAS, [box]))
    assert "0 1 0 rg" in body and "1 0 0 RG" in body
    assert "1 0 0 rg" in _content(render_vector_pdf(CANVAS, [_text("A", "rgb(1000000000,0,0)")]))


def test_what_inks_a_page():
    assert inks_something([_text("A")])
    for overlays in ([], [_text("   ")], [_text("A", "#fff")]):
        assert not inks_something(overlays), overlays
        render_vector_pdf(CANVAS, overlays)  # a blank side is a blank page, not a failure
    assert inks_something([_text("A", "#fff")], white_shows=True)
    assert not inks_something([_text("   ", "#fff")], white_shows=True)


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
    from services.vector_print import _trace

    def lowest(image) -> float:
        """The bottom edge of what the trace draws, as a share of the height."""
        _, height, paths = _trace(image, (255, 255, 255))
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
    assert icon_paths(svg('<path fill="#fff" d="M0 0h1v1z"/>'))
    for body in (
        '<path fill="#f00" d="M0 0h1v1z"/><path fill="#00f" d="M1 1h1v1z"/>',  # two colours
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
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "icon.png")
            Image.new("RGBA", (60, 60), (0, 0, 0, 255)).save(path)
            faded = render_vector_pdf(CANVAS, [{**overlay, "opacity": 0.6}], {"raster": path})
    finally:
        icon_store.icon_svg = real
    assert b"/Image" in faded  # paths are solid: a faded icon stays a picture
    assert b"/Image" not in pdf and "25.000 25.000 m" in _content(pdf)


def test_pictures_keep_their_colour():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "logo.png")
        Image.new("RGBA", (60, 60), (240, 200, 30, 255)).save(path)
        overlay = {"type": "image", "source": "local", "fileId": "u1", "x": 0, "y": 0, "width": 50, "height": 100}
        plain = render_vector_pdf(CANVAS, [overlay], {"u1": path})
    assert b"/DeviceRGB" in plain


def test_one_ink_artwork_is_traced_into_paths_of_that_ink():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "logo.png")
        art = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
        ImageDraw.Draw(art).ellipse((20, 20, 180, 180), fill=(20, 40, 160, 255))
        art.save(path)
        overlay = {"type": "image", "source": "local", "fileId": "u1", "x": 0, "y": 0, "width": 50, "height": 100}
        pdf = render_vector_pdf(CANVAS, [overlay], {"u1": path})
        # White the customer still sees is not dropped: the picture goes in whole.
        ImageDraw.Draw(art).rectangle((80, 80, 120, 120), fill=(255, 255, 255, 255))
        art.save(path)
        with_white = render_vector_pdf(CANVAS, [overlay], {"u1": path})
        # Nor is a faded tagline, which a trace would drop or make solid.
        for alpha in (102, 153):
            art = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
            ImageDraw.Draw(art).ellipse((40, 10, 160, 130), fill=(20, 40, 160, 255))
            ImageDraw.Draw(art).rectangle((30, 160, 170, 175), fill=(20, 40, 160, alpha))
            art.save(path)
            assert b"/Image" in render_vector_pdf(CANVAS, [overlay], {"u1": path}), alpha
    assert b"/Image" not in pdf and _content(pdf).count(" c\n") >= 4
    assert "0.0784 0.157 0.627 rg" in _content(pdf)
    assert b"/Image" in with_white


def test_art_in_exact_inks_prints_as_shapes_in_only_those_inks():
    from services.vector_print import FLAT_ART_PX, flat_colours

    art = Image.new("RGBA", (FLAT_ART_PX, FLAT_ART_PX), (0, 0, 0, 0))
    draw = ImageDraw.Draw(art)
    draw.ellipse((200, 200, 2200, 2200), fill=(200, 30, 40, 255))
    draw.rectangle((900, 900, 1500, 1500), fill=(250, 210, 40, 255))
    draw.ellipse((1100, 1100, 1300, 1300), fill=(0, 0, 0, 0))
    assert flat_colours(art) == [(200, 30, 40), (250, 210, 40)]
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "logo.png")
        art.save(path)
        overlay = {"type": "image", "source": "local", "fileId": "u1", "x": 0, "y": 0, "width": 50, "height": 100}
        pdf = render_vector_pdf(CANVAS, [overlay], {"u1": path}, exact_inks=True)
        # A layout with no colour limit prints the same file as it always did.
        assert b"/Image" in render_vector_pdf(CANVAS, [overlay], {"u1": path})
        # One thin dark ink keeps its exact colour, the one counted at the submit.
        thin = Image.new("RGBA", (FLAT_ART_PX, 600), (0, 0, 0, 0))
        for x in range(50, 2300, 40):
            ImageDraw.Draw(thin).line((x, 40, x + 300, 560), fill=(30, 91, 28, 255), width=5)
        thin.save(path)
        one = _content(render_vector_pdf(CANVAS, [overlay], {"u1": path}, exact_inks=True))
        assert set(re.findall(r"^.* rg$", one, re.M)) == {"0.118 0.357 0.11 rg"}
        art.resize((900, 900)).save(path)
        try:
            render_vector_pdf(CANVAS, [overlay], {"u1": path}, exact_inks=True)
            raise AssertionError("a picture that is not in exact colours must fail the job")
        except ValueError:
            pass
    body = _content(pdf)
    assert b"/Image" not in pdf
    assert re.findall(r"^.* rg$", body, re.M) == ["0.784 0.118 0.157 rg", "0.98 0.824 0.157 rg"]
    for other in (art.resize((1000, 1000)), Image.new("RGBA", (FLAT_ART_PX, 10), (1, 2, 3, 120))):
        assert flat_colours(other) is None


def test_a_colour_limit_covers_the_whole_design():
    from services.vector_print import colour_limit, refuse_colours

    colour = {"vectorOutput": True, "vectorInk": "colour"}
    assert [colour_limit(colour, n) for n in (3, None, 9, True, "3")] == [3, 1, 1, 1, 1]
    assert colour_limit({"vectorOutput": True, "vectorInk": "black"}, 3) == 1
    for unset in ({"vectorInk": "colour"}, {"vectorOutput": True}, {"vectorOutput": True, "vectorInk": "red"}):
        assert colour_limit(unset, 3) is None, unset

    logo = {"type": "image", "source": "local", "fileId": "logo"}
    inks = {"logo": [(255, 0, 0), (0, 0, 255)]}.get
    check = lambda items, limit, white=False: refuse_colours([(items, white)], limit, inks)  # noqa: E731
    assert check([logo, _text("A", "#ff0000")], 2) is None
    assert "has 3" in check([logo, _text("A", "#00ff00")], 2)
    assert check([logo, _text("A", "#ffffff"), _text(" ", "#00ff00")], 2) is None   # neither prints
    assert "has 3" in check([logo, _text("A", "#ffffff")], 2, white=True)
    assert "delete it" in check([{**logo, "fileId": "photo"}], 2)
    assert "delete it" in check([{**logo, "source": "icon"}], 2)   # an icon never converted
    assert "faded" in check([{**logo, "opacity": 0.5}], 2)
    assert check([{**logo, "fileId": "photo", "opacity": 0}], 2) is None
    assert check([_text("A", "#000000")], 1) is None
    assert "black only" in check([_text("A", "#ff0000")], 1)
    # One ink may be white where white shows, but not both.
    assert check([_text("A", "#ffffff")], 1, white=True) is None
    assert check([_text("A", "#ff0000"), _text("B", "#ff0000")], 1, white=True) is None
    assert "same colour" in check([_text("A", "#ff0000"), _text("B", "#000000")], 1, white=True)
    # A side that is white paper keeps the whole design black.
    assert "black only" in refuse_colours([([_text("A", "#ff0000")], True), ([], False)], 1, inks)
    box = {"type": "shape", "fill": "transparent", "stroke": "#00ff00", "strokeWidth": 2}
    assert check([logo, {**box, "strokeWidth": 0}], 2) is None and "has 3" in check([logo, box], 2)
    assert check([logo, {**box, "opacity": 0}], 2) is None
    assert check([logo, {"type": "shape", "fill": "#00ff00", "opacity": 0}], 2) is None
    # Sides are counted together, white only on the one the product shows through.
    white = _text("A", "#ffffff")
    assert refuse_colours([([logo], True), ([white], False)], 2, inks) is None
    assert "has 3" in refuse_colours([([logo], False), ([white], True)], 2, inks)
    assert "has 3" in refuse_colours([([logo], False), ([_text("A", "#00ff00")], False)], 2, inks)
    many = [{**logo, "fileId": str(i)} for i in range(21)]
    assert "at most 20" in refuse_colours([(many, False)], 2, lambda _: [(0, 0, 0)])


def test_a_crash_inside_the_tracer_fails_the_job_instead_of_hanging_it():
    from unittest.mock import patch
    from services import vector_print

    class PanicException(BaseException):
        pass

    with patch.object(vector_print.vtracer, "convert_pixels", side_effect=PanicException("STUCK")):
        try:
            vector_print._mask_paths(Image.new("L", (10, 10), 255))
            raise AssertionError("expected a ValueError")
        except ValueError:
            pass


def test_a_colour_runs_a_little_under_the_one_beside_it():
    from services.vector_print import FLAT_ART_PX, _traced_inks

    art = Image.new("RGBA", (FLAT_ART_PX, 1000), (0, 0, 0, 0))
    art.paste((200, 30, 40, 255), (200, 200, 1400, 800))
    art.paste((30, 60, 200, 255), (1400, 200, 2200, 800))
    _, layers = _traced_inks(art)
    right, left = [], []
    for (_, paths), edge, side in zip(layers, (right, left), (2, 0)):
        for d, dx, _ in paths:
            pen = BoundsPen(None)
            parse_path(d, pen)
            edge.append(pen.bounds[side] + dx)
    assert max(right) - min(left) >= 2, (right, left)   # they overlap, so no paper shows between
    assert max(right) < 1410


def test_black_ink_on_cream_paper_is_traced_without_the_paper():
    from services.vector_print import _single_ink, _paper, _trace

    art = Image.new("RGBA", (200, 200), (240, 222, 190, 255))
    ImageDraw.Draw(art).ellipse((60, 60, 140, 140), fill=(25, 22, 20, 255))
    assert _single_ink(art, _paper(art))
    width, _, paths = _trace(art, _paper(art))
    bounds = BoundsPen(None)
    for d, _, _ in paths:
        parse_path(d, bounds)
    left = bounds.bounds[0] + paths[0][1]
    assert len(paths) == 1 and left > width * 0.2, (len(paths), left, width)  # the dot, not the sheet


def test_one_ink_of_any_dark_colour_counts_but_two_or_pale_do_not():
    from services.vector_print import _single_ink

    def art(*inks):
        image = Image.new("RGBA", (200, 200), (255, 255, 255, 255))
        for i, ink in enumerate(inks):
            ImageDraw.Draw(image).rectangle((20 + 90 * i, 20, 90 + 90 * i, 180), fill=ink)
        return image

    paper = (255, 255, 255)
    assert _single_ink(art((60, 60, 170, 255)), paper)
    assert not _single_ink(art((60, 60, 170, 255), (190, 30, 40, 255)), paper)
    assert not _single_ink(art((240, 200, 30, 255)), paper)
    grey = Image.linear_gradient("L").convert("RGBA")
    assert not _single_ink(grey, paper)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok {name}")
