"""services/line_art.py. Skips where OpenCV is absent (the CI image)."""
import importlib.util
import io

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

    shades = Image.new("RGBA", (400, 300), (255, 255, 255, 255))   # one hue, light and dark
    ImageDraw.Draw(shades).rectangle((50, 50, 250, 250), fill=(200, 16, 32, 255))
    ImageDraw.Draw(shades).rectangle((251, 50, 340, 250), fill=(255, 75, 75, 255))
    bare = line_art(shades)
    assert bare.getpixel((300, 150))[3] == 255   # the light half used to vanish

    white = Image.new("RGBA", (400, 300), (0, 0, 0, 0))
    ImageDraw.Draw(white).ellipse((100, 50, 300, 250), fill=(255, 255, 255, 255))
    assert line_art(white) is None               # a white logo is kept, not emptied


def test_a_limit_gives_exact_inks_and_no_more_of_them():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.line_art import limited_art
    from services.vector_print import flat_colours

    red, blue, green = (210, 30, 40), (30, 90, 200), (20, 140, 60)
    logo = Image.new("RGBA", (600, 400), (255, 255, 255, 255))
    draw = ImageDraw.Draw(logo)
    draw.ellipse((40, 60, 280, 300), fill=red)
    draw.rectangle((320, 60, 560, 300), fill=blue)
    draw.rectangle((380, 120, 500, 240), fill=(255, 255, 255))
    draw.rectangle((40, 340, 560, 370), fill=green)
    assert set(flat_colours(limited_art(logo, 8))) == {red, blue, green}
    two = limited_art(logo, 2)
    assert len(flat_colours(two)) == 2 and set(flat_colours(two)) < {red, blue, green}
    assert two.getpixel((4 * 440, 4 * 180))[3] == 0     # white inside the logo stays paper
    assert flat_colours(limited_art(logo, 1)) == [(0, 0, 0)]

    # A white part of a see-through logo is an ink only where white shows.
    clear = Image.new("RGBA", (600, 400), (0, 0, 0, 0))
    draw = ImageDraw.Draw(clear)
    draw.rectangle((40, 40, 560, 360), fill=blue)
    draw.rectangle((60, 60, 250, 340), fill=(255, 255, 255))
    draw.rectangle((300, 60, 540, 340), fill=red)
    assert len(flat_colours(limited_art(clear, 2))) == 3
    assert len(flat_colours(limited_art(clear, 2, white_counts=True))) == 2

    one = Image.new("RGBA", (600, 400), (255, 255, 255, 255))
    ImageDraw.Draw(one).ellipse((100, 50, 400, 350), fill=(20, 40, 160))
    assert flat_colours(limited_art(one, 3)) == [(20, 40, 160)]
    assert flat_colours(limited_art(one, 1)) == [(0, 0, 0)]   # a blue logo prints black
    for pale in ((255, 255, 255, 255), (250, 240, 215, 255)):   # and so does a white one
        logo = Image.new("RGBA", (400, 200), (0, 0, 0, 0))
        ImageDraw.Draw(logo).ellipse((100, 20, 300, 180), fill=pale)
        black = limited_art(logo, 1)
        assert flat_colours(black) == [(0, 0, 0)] and black.getbbox()[0] > 500
    thin = Image.new("RGBA", (2400, 1200), (255, 255, 255, 0))   # soft edges, as a shrunk logo has
    draw = ImageDraw.Draw(thin)
    draw.ellipse((800, 200, 1600, 1000), outline=(255, 255, 255, 255), width=16)
    for y in range(400, 800, 60):
        draw.line((950, y, 1450, y), fill=(255, 255, 255, 255), width=10)
    assert limited_art(thin.resize((600, 300), Image.Resampling.LANCZOS), 1) is not None
    glow = Image.new("RGBA", (400, 200), (255, 255, 255, 0))
    glow.putalpha(Image.radial_gradient("L").resize((400, 200)).point(lambda v: max(0, 210 - v * 2)))
    assert limited_art(glow, 1) is None
    card = Image.new("RGBA", (400, 200), (0, 0, 0, 0))   # pale lettering would be lost in a black block
    draw = ImageDraw.Draw(card)
    draw.rectangle((40, 20, 360, 180), fill=(255, 255, 255, 255))
    for x in range(120, 280, 30):
        draw.rectangle((x, 80, x + 12, 120), fill=(250, 240, 215, 255))
    fade = Image.new("RGBA", (400, 200), (0, 0, 0, 0))
    for x in range(60, 340):
        ImageDraw.Draw(fade).line((x, 40, x, 160), fill=(255, 255, 255 - (x - 60) // 5, 255))
    blank = Image.new("RGBA", (400, 200), (255, 255, 255, 255))
    for picture in (card, fade, blank):
        assert limited_art(picture, 1) is None
    assert limited_art(fade, 3) is None


def test_lettering_on_a_coloured_ground_survives_the_limit():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.colour_art import colour_art

    badge = Image.new("RGBA", (600, 400), (255, 255, 255, 255))
    draw = ImageDraw.Draw(badge)
    draw.rectangle((40, 40, 560, 360), fill=(242, 140, 30))     # orange ground
    draw.rectangle((100, 120, 500, 180), fill=(255, 214, 51))   # yellow lettering, its nearest neighbour
    draw.rectangle((100, 220, 500, 300), fill=(27, 127, 58))
    out = colour_art(badge, 2)
    assert out.getpixel((4 * 300, 4 * 150)) != out.getpixel((4 * 300, 4 * 80))
    assert out.getpixel((4 * 300, 4 * 260)) != out.getpixel((4 * 300, 4 * 80))


def test_gradients_and_blurred_pictures_are_not_solid_colour_art():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.colour_art import colour_art
    from services.line_art import limited_art
    from services.vector_print import flat_colours

    soft = Image.linear_gradient("L").resize((400, 300))
    shaded = Image.new("RGBA", (600, 400), (255, 255, 255, 255))
    shaded.paste(Image.composite(Image.new("RGB", (400, 300), (250, 120, 30)), Image.new("RGB", (400, 300), (200, 30, 90)), soft), (100, 50))
    assert colour_art(shaded) is None
    slight = Image.new("RGBA", (600, 400), (255, 255, 255, 255))   # a gentle one, few flat colours
    slight.paste(Image.composite(Image.new("RGB", (400, 300), (60, 120, 180)), Image.new("RGB", (400, 300), (40, 90, 140)), soft), (100, 50))
    assert colour_art(slight) is None

    text = Image.new("RGB", (600, 400), (255, 255, 255))
    draw = ImageDraw.Draw(text)
    for x in range(40, 560, 14):
        draw.rectangle((x, 100, x + 5, 300), fill=(200, 30, 40) if x % 4 else (30, 60, 200))
    assert colour_art(text.filter(ImageFilter.GaussianBlur(4)).convert("RGBA")) is None
    flat = limited_art(shaded, 3)
    assert flat is None or len(flat_colours(flat)) == 1            # one flat ink, never hard bands


def test_filled_logo_shapes_convert_and_a_textured_picture_does_not():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    import numpy as np

    from services.shaded_art import shaded_art

    logo = Image.new("RGB", (600, 600), "white")
    ImageDraw.Draw(logo).ellipse((100, 100, 500, 500), fill=(230, 160, 40))
    ImageDraw.Draw(logo).ellipse((260, 220, 340, 300), fill=(20, 20, 20))
    assert shaded_art(logo.convert("RGBA"), 4) is not None
    grain = np.random.default_rng(1).integers(-40, 40, (400, 400, 1))
    photo = np.full((600, 600, 3), 255, np.int16)
    photo[100:500, 100:500] = np.array([180, 130, 100]) + grain
    assert shaded_art(Image.fromarray(photo.clip(0, 255).astype(np.uint8)).convert("RGBA"), 4) is None


def test_white_in_a_shaded_logo_is_never_cut_out_where_white_prints():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from unittest.mock import patch

    from services.line_art import limited_art

    art = Image.new("RGBA", (600, 400), (255, 255, 255, 255))
    ImageDraw.Draw(art).rectangle((100, 180, 500, 210), fill=(200, 140, 30))
    with patch("services.line_art.colour_art", return_value=None), \
            patch("services.line_art.shaded_art", return_value=None) as shaded:
        limited_art(art, 4, True)
        assert not shaded.called   # it reads white as paper, so it may not be tried
        limited_art(art, 4, False)
        assert shaded.called


def test_a_shaded_logo_prints_in_flat_inks_and_a_solid_block_does_not():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.line_art import limited_art
    from services.shaded_art import shaded_art
    from services.vector_print import flat_colours

    # Metal effect: the same bars shaded light to dark, in silver and in gold.
    fade = Image.linear_gradient("L").rotate(90).resize((600, 400))
    logo = Image.new("RGBA", (600, 400), (255, 255, 255, 255))
    for top, light, dark in ((60, (215, 218, 222), (105, 108, 114)), (230, (250, 210, 100), (160, 110, 30))):
        bars = Image.new("L", (600, 400), 0)
        for x in range(60, 540, 60):
            ImageDraw.Draw(bars).rectangle((x, top, x + 24, top + 110), fill=255)
        logo.paste(Image.composite(Image.new("RGB", (600, 400), light), Image.new("RGB", (600, 400), dark), fade), (0, 0), bars)
    inks = flat_colours(limited_art(logo, 4))
    assert len(inks) == 2
    grey, gold = sorted(inks, key=lambda c: c[0] - c[2])
    assert max(grey) - min(grey) < 20 and gold[0] - gold[2] > 80
    assert shaded_art(logo, 1) is None             # more materials than colours ordered

    block = Image.new("RGBA", (600, 400), (255, 255, 255, 255))   # a photo is a solid block
    block.paste(fade.resize((400, 300)).convert("RGB"), (100, 50))
    assert shaded_art(block, 4) is None


def test_a_half_see_through_part_keeps_its_colour_over_white():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.line_art import limited_art
    from services.vector_print import flat_colours

    def inks(*boxes):
        logo = Image.new("RGBA", (700, 300), (0, 0, 0, 0))
        for i, fill in enumerate(boxes):
            logo.paste(fill, (20 + 230 * i, 40, 210 + 230 * i, 260))
        return flat_colours(limited_art(logo, 8))

    def close(found, *wanted):
        return len(found) == len(wanted) and all(
            any(max(abs(a - b) for a, b in zip(f, w)) <= 2 for f in found) for w in wanted)

    found = inks((220, 30, 40, 255), (255, 255, 255, 255), (0, 0, 0, 140))
    assert close(found, (220, 30, 40), (255, 255, 255), (115, 115, 115)), found   # was green
    found = inks((255, 255, 255, 255), (30, 60, 200, 255), (200, 20, 30, 153))
    assert close(found, (255, 255, 255), (30, 60, 200), (222, 114, 120)), found   # was olive


def test_what_would_print_wrong_or_never_finish_is_not_taken():
    if not _have_cv2():
        print("skip: no OpenCV")
        return
    from services.colour_art import _inks, _redraw, colour_art, too_intricate
    from services.line_art import limited_art
    import numpy as np

    # Small marks of several colours each: there is no one colour to read from them.
    word = Image.new("RGBA", (500, 300), (255, 255, 255, 255))
    draw = ImageDraw.Draw(word)
    draw.rectangle((60, 40, 440, 130), fill=(27, 127, 58))
    for x in range(60, 440, 12):
        draw.line((x, 180, x + 4, 210), fill=(200, 30, 40), width=2)
        draw.line((x + 4, 210, x + 8, 240), fill=(20, 60, 200), width=2)
    assert colour_art(word) is None

    # A few small letters on a big logo, a tiny share of the art: kept in their own colour.
    label = Image.new("RGBA", (900, 900), (255, 255, 255, 255))
    draw = ImageDraw.Draw(label)
    draw.ellipse((20, 20, 880, 880), fill=(242, 140, 30))
    assert colour_art(label) is not None
    for x in range(300, 600, 14):
        draw.rectangle((x, 600, x + 3, 660), fill=(138, 28, 28))
    assert {c[:3] for _, c in colour_art(label).getcolors() if c[3]} == {(242, 140, 30), (138, 28, 28)}

    # The blend along black on white is grey: it must not become the grey ink elsewhere.
    grey = Image.new("RGB", (400, 200), (255, 255, 255))
    draw = ImageDraw.Draw(grey)
    draw.ellipse((20, 20, 180, 180), fill=(0, 0, 0))
    draw.rectangle((260, 40, 380, 160), fill=(128, 128, 128))
    pixels = np.asarray(grey.resize((390, 195), Image.Resampling.LANCZOS))
    inks = _inks(pixels)
    label = _redraw(pixels, inks, (255, 255, 255))
    half = label[:, : label.shape[1] // 2]
    middle = [i for i, ink in enumerate(inks) if 100 < ink[0] < 160]
    assert len(middle) == 1 and not (half == middle[0]).any()

    # A colour that is JPEG noise, never twice the same, is no ink.
    noisy = np.full((300, 300, 3), 255, np.uint8)
    noisy[20:140, 20:280] = (30, 60, 200)
    rough = np.random.default_rng(1).normal(0, 6, (100, 260, 3))
    noisy[180:280, 20:280] = np.clip(np.array((60, 140, 90)) + rough, 0, 255)
    assert len(_inks(noisy)) == 2

    dots = np.random.default_rng(1).integers(0, 2, (400, 400), np.uint8) * 255
    dither = Image.fromarray(dots).resize((1600, 1600), Image.Resampling.NEAREST).convert("RGBA")
    assert limited_art(dither, 2) is None and limited_art(dither, 1) is None

    comb = Image.new("RGBA", (2400, 2400), (0, 0, 0, 0))   # one piece, an endless outline
    draw = ImageDraw.Draw(comb)
    draw.rectangle((0, 0, 2400, 20), fill=(0, 0, 0))
    for x in range(0, 2400, 4):
        draw.rectangle((x, 0, x + 1, 2399), fill=(0, 0, 0))
    assert too_intricate(comb, [(0, 0, 0)])


def test_small_lettering_keeps_its_colour():
    """Strokes too thin to have a solid middle: a tagline under a logo, words on a badge."""
    if not _have_cv2():
        return
    import numpy as np

    from services.colour_art import colour_art
    from services.fonts import get_font

    grey, purple, orange = (88, 89, 91), (102, 45, 145), (244, 121, 32)

    def logo(tag, badge=purple, size=20, see_through=False):
        """The logo, and where its two lines of small text are."""
        big = Image.new("RGBA", (2100, 1500), (255, 255, 255, 0 if see_through else 255))
        text = [Image.new("L", big.size, 0) for _ in range(2)]
        draw = ImageDraw.Draw(big)
        draw.ellipse((600, 0, 1500, 900), fill=badge)
        draw.rectangle((1600, 200, 1900, 700), fill=orange)
        for layer, xy, words, colour in ((text[0], (560, 1100), "easy, one-stop printing", tag),
                                         (text[1], (800, 420), "since 2006", (255, 255, 255))):
            draw.text(xy, words, font=get_font(size * 3), fill=colour)
            ImageDraw.Draw(layer).text(xy, words, font=get_font(size * 3), fill=255)
        small = (700, 500)
        return big.resize(small, Image.Resampling.LANCZOS), [np.asarray(t.resize((1600, 1143))) > 127 for t in text]

    def covered(art, where, matches):
        """Overlap of the pixels that match with the lettering, near the lettering."""
        ys, xs = np.nonzero(where)
        box = np.s_[ys.min() - 5:ys.max() + 6, xs.min() - 5:xs.max() + 6]
        pixels, where = np.asarray(art.resize(where.shape[::-1], Image.Resampling.NEAREST)).astype(int)[box], where[box]
        hit = matches(pixels)
        return (hit & where).sum() / (hit | where).sum()

    def near(colour):
        return lambda p: (np.abs(p[:, :, :3] - colour).max(2) <= 20) & (p[:, :, 3] > 0)

    for tag in (grey, (20, 40, 160), (150, 150, 150)):
        for size in (14, 20, 26):
            # Mid-grey on see-through loses the dots of its i's, and is drawn as lines.
            for see_through in ((False,) if tag == (150, 150, 150) else (False, True)):
                picture, (tagline, inside) = logo(tag, size=size, see_through=see_through)
                art = colour_art(picture)
                assert art is not None, (tag, size, see_through)
                assert len({c for _, c in art.getcolors() if c[3]}) == (4 if see_through else 3)
                assert covered(art, tagline, near(tag)) > 0.75, (tag, size, see_through)
                white = near((255, 255, 255)) if see_through else lambda p: p[:, :, 3] == 0
                assert covered(art, inside, white) > 0.75, (tag, size, see_through)

    # Two colours: the tagline joins one of them and stays readable.
    picture, (tagline, _) = logo(grey)
    art = colour_art(picture, 2)
    assert len({c for _, c in art.getcolors() if c[3]}) == 2
    assert covered(art, tagline, lambda p: p[:, :, 3] > 0) > 0.8
    # Lettering in an ink the logo already has adds none.
    assert len({c for _, c in colour_art(logo(purple)[0]).getcolors() if c[3]}) == 2


def test_a_shape_cropped_to_the_picture_edge_stays_round():
    if not _have_cv2():
        return
    import numpy as np

    from services.colour_art import colour_art

    big = Image.new("RGBA", (1200, 1200), "white")
    ImageDraw.Draw(big).ellipse((0, 0, 1199, 1199), fill=(102, 45, 145))
    art = colour_art(big.resize((300, 300), Image.Resampling.LANCZOS))
    top = (np.asarray(art)[0, :, 3] > 0).sum()
    assert top <= 0.1 * art.width, top  # it was a flat stretch


def test_small_words_come_out_in_their_true_colour_or_not_at_all():
    if not _have_cv2():
        return
    from services.colour_art import colour_art
    from services.fonts import get_font

    def art(ground, words, size, tag, see_through=False, blur=0.0, jpeg=None):
        """Words of one colour on a disc, and a tagline under it."""
        big = Image.new("RGBA", (2100, 1500), (255, 255, 255, 0 if see_through else 255))
        draw = ImageDraw.Draw(big)
        draw.ellipse((300, 30, 1800, 1200), fill=ground)
        draw.text((1050, 600), "Tiny skill.", font=get_font(size * 3), fill=words, anchor="mm")
        if tag:
            draw.text((1050, 1350), "easy, one-stop printing", font=get_font(42), fill=tag, anchor="mm")
        small = big.resize((700, 500), Image.Resampling.LANCZOS)
        small = small.filter(ImageFilter.GaussianBlur(blur))
        if jpeg:
            data = io.BytesIO()
            small.convert("RGB").save(data, "JPEG", quality=jpeg)
            small = Image.open(data).convert("RGBA")
        out = colour_art(small)
        return out and sorted(c[:3] for _, c in out.getcolors() if c[3])

    def close(inks, wanted, by):
        return len(inks) == len(wanted) and all(max(abs(a - b) for a, b in zip(i, w)) <= by for i, w in zip(inks, wanted))

    # The ground put behind a see-through logo must not tint its small words.
    for tag in ((0, 0, 0), (88, 89, 91), (190, 190, 190)):
        inks = art((240, 106, 106), (240, 106, 106), 30, tag, see_through=True)
        assert close(inks, [tag, (240, 106, 106)], 6), (tag, inks)
    # Light words that are not white: solid with thin parts (54), all thin (24).
    for size in (24, 54):
        inks = art((0, 0, 0), (150, 150, 150), size, None)
        assert close(inks, [(0, 0, 0), (150, 150, 150)], 20), (size, inks)
    # White words cut out of the shape are the paper, not a pale ink.
    assert art((20, 60, 150), (255, 255, 255), 16, None) == [(20, 60, 150)]
    # Blurred words show no pixel of their own colour.
    assert art((102, 45, 145), (255, 255, 255), 24, (88, 89, 91)) is not None
    for blur in (1.0, 1.5):
        assert art((102, 45, 145), (255, 255, 255), 24, (88, 89, 91), blur=blur) is None
    # A sharp yellow JPEG is not a blurred picture, though its blue edges are wide.
    inks = art((255, 200, 0), (255, 200, 0), 30, (88, 89, 91), jpeg=85)
    assert close(inks, [(88, 89, 91), (255, 200, 0)], 20), inks


def test_a_line_that_was_lost_is_noticed():
    if not _have_cv2():
        return
    import numpy as np

    from services.colour_art import _differs
    from services.fonts import get_font

    page = Image.new("RGB", (900, 900), "white")
    ImageDraw.Draw(page).ellipse((20, 20, 880, 780), fill=(200, 30, 30))
    without = np.asarray(page).copy()
    ImageDraw.Draw(page).text((400, 850), "small print", font=get_font(14), fill=(0, 0, 0))
    inks = np.array([(255, 255, 255), (200, 30, 30)], np.uint8)
    assert _differs(np.asarray(page), without, inks, (255, 255, 255))
    assert not _differs(without, without, inks, (255, 255, 255))


if __name__ == "__main__":
    test_small_words_come_out_in_their_true_colour_or_not_at_all()
    test_a_line_that_was_lost_is_noticed()
    test_small_lettering_keeps_its_colour()
    test_a_shape_cropped_to_the_picture_edge_stays_round()
    test_a_half_see_through_part_keeps_its_colour_over_white()
    test_what_would_print_wrong_or_never_finish_is_not_taken()
    test_a_limit_gives_exact_inks_and_no_more_of_them()
    test_lettering_on_a_coloured_ground_survives_the_limit()
    test_gradients_and_blurred_pictures_are_not_solid_colour_art()
    test_colours_become_one_ink_lines_and_a_logo_loses_only_its_paper()
    test_filled_logo_shapes_convert_and_a_textured_picture_does_not()
    test_white_in_a_shaded_logo_is_never_cut_out_where_white_prints()
    test_a_shaded_logo_prints_in_flat_inks_and_a_solid_block_does_not()
    print("ok")
