"""Line art from a many-coloured picture, for a layout that prints in one ink.

The result is black lines on a see-through ground, which the vector print traces
like any one-ink art. The customer sees it as soon as they upload, so what they
approve is what prints.
"""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image

from services.vector_print import _is_one_ink, _paper

_LONG_SIDE = 1600  # the thresholds below are in pixels of a picture this size
_DARK = 75         # grey level that is solid ink whatever surrounds it
_SPECK = 60        # marks smaller than this many pixels are noise


def line_art(picture: Image.Image) -> Image.Image | None:
    """None when the picture is already one ink: it is traced as it is."""
    if _is_one_ink(picture, _paper(picture)):
        return None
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
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    out.putalpha(Image.fromarray(ink * 255))
    return out
