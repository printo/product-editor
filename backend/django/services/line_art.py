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

from services.vector_print import _PAPER_NOISE, _off_paper, _pale_marks, _paper, _single_ink, faint_marks, shows_paper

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


def _without_paper(picture: Image.Image, paper: tuple, ink: tuple) -> Image.Image:
    """One-ink art with its paper made see-through."""
    off = _off_paper(picture, paper)
    full = max(abs(i - p) for i, p in zip(ink, paper))
    shade = off.point(lambda v: min(255, v * 255 // full) if v > _PAPER_NOISE else 0)
    # A pale tagline prints in the full ink (_trace), so it shows in it. A soft
    # shadow or scan speck does not print, so it goes.
    alpha = ImageChops.lighter(shade, _pale_marks(off))
    out = Image.new("RGBA", picture.size, ink)
    out.putalpha(ImageChops.subtract(alpha, faint_marks(alpha)))
    return out
