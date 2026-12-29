"""What an uploaded picture prints as on a vector layout, shown to the customer as
soon as they upload it, so what they approve is what prints.

A many-coloured picture becomes black lines on a see-through ground, which the
vector print traces like any one-ink art. One-ink art keeps its colour and loses
its paper, which the print leaves out too.
"""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image, ImageChops

from services.colour_art import colour_art, too_intricate
from services.shaded_art import shaded_art
from services.vector_print import (
    _OFF_PAPER, _PAPER_NOISE, FLAT_ART_PX, _off_paper, _pale_marks, _paper, _single_ink, faint_marks, flat_colours, shows_paper,
)

_LONG_SIDE = 1600  # the thresholds below are in pixels of a picture this size
_DARK = 75         # grey level that is solid ink whatever surrounds it
_SPECK = 60        # marks smaller than this many pixels are noise


def line_art(picture: Image.Image) -> Image.Image | None:
    """None when the picture prints as it is: one ink on a see-through ground, or
    nothing a line could be drawn from (a white logo)."""
    paper = _paper(picture)
    ink = _single_ink(picture, paper)
    if ink:
        return _without_paper(picture, paper, ink) if shows_paper(picture, paper) else None
    scale = _LONG_SIDE / max(picture.size)
    size = (max(1, round(picture.width * scale)), max(1, round(picture.height * scale)))
    flat = Image.new("RGBA", picture.size, (255, 255, 255, 255))
    flat.alpha_composite(picture)
    pixels = np.asarray(flat.resize(size, Image.Resampling.LANCZOS).convert("RGB"))
    grey = cv2.cvtColor(cv2.bilateralFilter(pixels, 9, 60, 60), cv2.COLOR_RGB2GRAY)
    lines = cv2.adaptiveThreshold(grey, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 9)
    lines[grey < _DARK] = 0
    ink = (lines == 0).astype(np.uint8)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(ink)
    ink[np.isin(labels, np.flatnonzero(stats[:, cv2.CC_STAT_AREA] < _SPECK))] = 0
    if not ink.any():
        return None
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    out.putalpha(Image.fromarray(ink * 255))
    return out


def limited_art(picture: Image.Image, limit: int, white_counts: bool = False) -> Image.Image | None:
    """The picture for a layout that prints at most `limit` colours: solid shapes
    in exact inks, so the customer sees what prints. One colour is always black.
    Art that is not solid-colour becomes black lines; None when nothing can be drawn."""
    if limit > 1:
        makers = [lambda: colour_art(picture, limit, white_counts)]
        if not white_counts:  # shaded_art reads every white area as paper, which would cut holes where white prints
            makers.append(lambda: shaded_art(picture, limit))
        for make in makers:
            art = make()
            if art and not too_intricate(art, flat_colours(art)):
                return art
    ink = _single_ink(picture, _paper(picture))
    lines = line_art(picture) or (picture if ink else None)
    if lines is None and limit == 1 and _one_plain_shape(picture):
        lines = picture  # a white or pale logo: its shape
    if lines is None:
        return None
    scale = FLAT_ART_PX / max(lines.size)
    size = (max(1, round(lines.width * scale)), max(1, round(lines.height * scale)))
    alpha = lines.getchannel("A").resize(size, Image.Resampling.LANCZOS).point(lambda v: 255 if v > 127 else 0)
    if not alpha.getbbox():
        return None
    colour = ink if ink and limit > 1 else (0, 0, 0)
    out = Image.new("RGBA", size, colour)
    out.putalpha(alpha)
    return None if too_intricate(out, [colour]) else out


def _one_plain_shape(picture: Image.Image) -> bool:
    """One flat colour on a see-through ground. Lettering or shading in a second
    pale colour would be lost in a solid black block."""
    pixels = np.asarray(picture).astype(int)
    solid = pixels[pixels[:, :, 3] > 200][:, :3]
    share = len(solid) / (picture.width * picture.height)
    marks = (pixels[:, :, 3] > 20).mean()   # not the barely visible rim shrinking leaves
    if not 0 < share < 0.98 or share < marks * 0.3:   # nothing, the whole picture, or a soft glow
        return False
    return (np.abs(solid - np.median(solid, axis=0)).max(axis=1) > 12).mean() < 0.005


def recoloured(art: Image.Image, changes: dict) -> Image.Image:
    """Art of exact inks with some of them changed: {(r, g, b): (r, g, b)}."""
    pixels = np.array(art)
    masks = [(np.all(pixels[:, :, :3] == ink, axis=2) & (pixels[:, :, 3] > 0), to) for ink, to in changes.items()]
    for mask, to in masks:
        pixels[mask, :3] = to
    return Image.fromarray(pixels, "RGBA")


def _without_paper(picture: Image.Image, paper: tuple, ink: tuple) -> Image.Image:
    """One-ink art with its paper made see-through."""
    off = _off_paper(picture, paper)
    full = max(abs(i - p) for i, p in zip(ink, paper))
    shade = off.point(lambda v: min(255, v * 255 // full) if v > _PAPER_NOISE else 0)
    # A pale tagline prints in the full ink (_trace), so it shows in it. A soft
    # shadow or scan speck does not print, so it goes.
    alpha = ImageChops.lighter(shade, _pale_marks(off))
    # A lighter shade of the ink is no shadow: the print inks it, so it shows solid.
    faint = faint_marks(alpha)
    shade_of_ink = ImageChops.multiply(faint, off.point(lambda v: 255 if v > _OFF_PAPER else 0))
    out = Image.new("RGBA", picture.size, ink)
    out.putalpha(ImageChops.lighter(ImageChops.subtract(alpha, faint), shade_of_ink))
    return out
