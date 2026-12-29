"""A shaded logo (metal effect, soft gradient) in flat solid inks: one for its
greys, one for each of its hues. No dots and no shades. `colour_art` is tried
first; this answers None for anything that is not a logo on plain paper.
"""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image

from services.orientation import _FACE_MIN_SCORE, _FACE_RUN_LOCK, _get_face_detector
from services.vector_print import FLAT_ART_PX, _paper

_MARK = 40            # a pixel this far from the paper is part of the art
_PALE = 8             # an enclosed patch further than this from the paper is a highlight, not a hole
_GREY_CHROMA = 16     # Lab chroma under which a pixel is grey
_HUE_SPREAD = 30      # degrees either side of a hue that are the same ink
_MAX_HUES = 3
_MIN_SHARE = 0.03     # of the art: a smaller family gets no ink of its own
_MAX_ART = 0.6        # of the picture: more is a photo or a full card, not a logo on paper
_DARK = 30            # Lab lightness under which a grey is black
_THICK = FLAT_ART_PX // 25   # half the widest stroke a logo has; photos are solid blocks
_MAX_THICK = 0.05     # of the art; more is filled shapes, which a logo draws smooth and crisp
_GUARD_PX = 600        # long side at which smoothness and crispness are read
_MIN_SMOOTH = 0.65     # of the art's inside; photos are textured
_MIN_CRISP = 70        # brightness step at the softer quarter of the outline; a cut-out photo fades
_SHARP = 60            # a highlight fades into its surround; an eye or a letter has a hard rim
_NEAR_HUE = 8          # a grey this tinted belongs to the hue beside it (dark navy)
_EDGE = 25             # a step in lightness this big in the upload is a drawn detail
_MAX_LOST_EDGES = 0.2  # of those: more and lines inside the shapes are gone (a drawing, a photo)
_OFF = 25              # Lab lightness an ink may stray from what it replaces
_MAX_OFF = 0.08        # of the art: more and two shades of one hue were one ink
_MAX_BANDED = 0.2      # of where two inks meet: more with no edge in the upload is a gradient cut in two
_MIN_MEET = 200        # pixels; inks that barely touch are not judged
_INK_PERCENTILE = 30   # of each family: the middle one is washed out by highlights and soft edges
_MAX_MARKS = 250      # separate marks: more is a page of small print


def shaded_art(picture: Image.Image, limit: int) -> Image.Image | None:
    """The logo in at most `limit` flat inks on a see-through ground, or None."""
    paper = _paper(picture)
    ground = Image.new("RGBA", picture.size, (*paper, 255))
    ground.alpha_composite(picture)
    pixels = np.asarray(ground.convert("RGB"))
    edge = np.concatenate([pixels[0], pixels[-1], pixels[:, 0], pixels[:, -1]]).astype(np.int16)
    if (np.abs(edge - paper).max(1) <= _MARK).mean() < 0.9:
        return None
    scale = FLAT_ART_PX / max(pixels.shape[:2])
    size = (max(1, round(pixels.shape[1] * scale)), max(1, round(pixels.shape[0] * scale)))
    big = np.asarray(Image.fromarray(pixels).resize(size, Image.Resampling.LANCZOS))
    big = cv2.GaussianBlur(big, (0, 0), 1.5)
    strength = np.abs(big.astype(np.int16) - paper).max(2)
    art = strength > _MARK
    if not 0 < art.mean() <= _MAX_ART or _not_a_logo(art, pixels, paper):
        return None
    lab = cv2.cvtColor(big.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    hue = np.degrees(np.arctan2(lab[..., 2], lab[..., 1])) % 360
    families = _families(art, chroma, hue, lab[..., 0])
    if families is None or len(families) > limit:
        return None
    inks = np.array([np.percentile(big[mask], _INK_PERCENTILE, axis=0) for mask in families]).round().astype(np.uint8)
    labels = np.full(art.shape, len(inks), np.uint8)
    for i, mask in enumerate(families):
        labels[mask] = i
    _fill_highlights(labels, big, strength, len(inks))
    labels = cv2.medianBlur(labels, 5)
    _join_gradients(lab[..., 0], chroma, labels, inks)
    every = np.vstack([inks, np.uint8(paper)])
    alpha = np.where(np.arange(len(every)) < len(inks), 255, 0).astype(np.uint8)
    if _loses_detail(lab[..., 0], every[labels], labels < len(inks)) or _has_face(ground.convert("RGB")):
        return None
    return Image.fromarray(np.dstack([every[labels], alpha[labels]]), "RGBA")


def _join_gradients(light: np.ndarray, chroma: np.ndarray, labels: np.ndarray, inks: np.ndarray) -> None:
    """Two inks that meet where the upload shows no edge are one gradient cut in
    two: the smaller takes the larger's ink, so no hard band is printed."""
    wide = np.ones((7, 7), np.uint8)
    edge = np.maximum(cv2.morphologyEx(light, cv2.MORPH_GRADIENT, wide), cv2.morphologyEx(chroma, cv2.MORPH_GRADIENT, wide))
    window = np.ones((3, 3), np.uint8)
    for i in range(len(inks)):
        for j in range(i + 1, len(inks)):
            first, second = (cv2.dilate((labels == k).astype(np.uint8), window) > 0 for k in (i, j))
            meet = first & second
            if meet.sum() < _MIN_MEET or (edge[meet] < _EDGE / 2).mean() <= _MAX_BANDED:
                continue
            if (labels == j).sum() > (labels == i).sum():
                inks[i] = inks[j]
            labels[labels == j] = i


def _has_face(picture: Image.Image) -> bool:
    """True when a real person's face is in the picture: flat inks would ruin it.
    A face on a card is small, so overlapping pieces are searched too."""
    detector = _get_face_detector()
    if detector is None:
        return False
    import mediapipe as mp  # optional, like the detector itself

    for across in (1, 2, 3):
        width, height = picture.width // across, picture.height // across
        for i in range(2 * across - 1):
            for j in range(2 * across - 1):
                left, top = i * width // 2, j * height // 2
                piece = picture.crop((left, top, left + width, top + height))
                piece.thumbnail((640, 640))
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(piece))
                with _FACE_RUN_LOCK:
                    found = detector.detect(image).detections
                if any(d.categories[0].score >= _FACE_MIN_SCORE for d in found):
                    return True
    return False


def _loses_detail(before: np.ndarray, drawn: np.ndarray, inked: np.ndarray) -> bool:
    after = cv2.cvtColor(drawn.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)[..., 0]
    window = np.ones((5, 5), np.uint8)
    strong = cv2.morphologyEx(before, cv2.MORPH_GRADIENT, window) > _EDGE
    kept = cv2.morphologyEx(after, cv2.MORPH_GRADIENT, window) > 8
    kept = cv2.dilate(kept.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    off = np.abs(cv2.GaussianBlur(before, (0, 0), 3) - cv2.GaussianBlur(after, (0, 0), 3)) > _OFF
    return ((strong & ~kept).sum() > _MAX_LOST_EDGES * strong.sum()
            or (off & inked).sum() > _MAX_OFF * inked.sum())


def _not_a_logo(art: np.ndarray, pixels: np.ndarray, paper: tuple) -> bool:
    marks = art.astype(np.uint8)
    if cv2.connectedComponents(marks)[0] > _MAX_MARKS:
        return True
    thick = (cv2.distanceTransform(marks, cv2.DIST_L2, 5) > _THICK).sum()
    return thick > _MAX_THICK * art.sum() and not _drawn(pixels, paper)


def _drawn(pixels: np.ndarray, paper: tuple) -> bool:
    """True for filled shapes as a design tool draws them: smooth inside, crisp
    outside. A photo on a plain ground is textured or soft-edged."""
    scale = _GUARD_PX / max(pixels.shape[:2])
    size = (max(1, round(pixels.shape[1] * scale)), max(1, round(pixels.shape[0] * scale)))
    small = np.asarray(Image.fromarray(pixels).resize(size, Image.Resampling.LANCZOS))
    art = (np.abs(small.astype(np.int16) - paper).max(2) > _MARK).astype(np.uint8)
    window = np.ones((3, 3), np.uint8)
    step = cv2.morphologyEx(cv2.cvtColor(small, cv2.COLOR_RGB2GRAY), cv2.MORPH_GRADIENT, window)
    inside = cv2.erode(art, np.ones((5, 5), np.uint8)) > 0
    outline = (art - cv2.erode(art, window)) > 0
    if not inside.any() or not outline.any():
        return False
    crisp = np.percentile(cv2.dilate(step, window)[outline], 25)
    return (step[inside] <= 6).mean() >= _MIN_SMOOTH and crisp >= _MIN_CRISP


def _families(art: np.ndarray, chroma: np.ndarray, hue: np.ndarray, light: np.ndarray) -> list[np.ndarray] | None:
    """One mask per ink: the greys, black, then each hue. None when the hues are too many."""
    total = art.sum()
    grey = art & (chroma < _GREY_CHROMA)
    left = art & ~grey
    hues = []
    while left.sum() > _MIN_SHARE * total:
        if len(hues) == _MAX_HUES:
            return None
        peak = np.argmax(np.bincount((hue[left] // 10).astype(int), minlength=36)) * 10 + 5
        near = left & (np.abs((hue - peak + 180) % 360 - 180) <= _HUE_SPREAD)
        hues.append(near)
        left &= ~near
    # Black lettering is wider than the hairline rim of a metal effect, which opening removes.
    black = cv2.morphologyEx((grey & (light < _DARK)).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0
    if black.sum() > _MIN_SHARE * total:
        grey &= ~black
    else:
        black = np.zeros_like(black)
    if hues and grey.any():
        tint = np.median(np.stack([chroma[grey] * np.cos(np.radians(hue[grey])), chroma[grey] * np.sin(np.radians(hue[grey]))]), axis=1)
        angle = np.degrees(np.arctan2(tint[1], tint[0]))
        for i, mask in enumerate(hues):
            if np.hypot(*tint) > _NEAR_HUE and abs((np.median(hue[mask]) - angle + 180) % 360 - 180) <= _HUE_SPREAD:
                hues[i] = mask | grey
                grey = np.zeros_like(grey)
                break
    found = [mask for mask in (grey, black) if mask.sum() > _MIN_SHARE * total] + hues
    if not found:
        return None
    # Stray pixels of a hue too small for its own ink join the first one.
    found[0] = found[0] | (art & ~np.logical_or.reduce(found))
    return found


def _fill_highlights(labels: np.ndarray, big: np.ndarray, strength: np.ndarray, blank: int) -> None:
    """A highlight nearly as pale as the paper, inside a shape, takes the ink round it."""
    step = cv2.morphologyEx(cv2.cvtColor(big, cv2.COLOR_RGB2GRAY), cv2.MORPH_GRADIENT, np.ones((5, 5), np.uint8))
    count, patch, stats, _ = cv2.connectedComponentsWithStats((labels == blank).astype(np.uint8), connectivity=4)
    for i in range(1, count):
        x, y, w, h, area = stats[i]
        if area > 0.01 * labels.size:
            continue
        x0, y0 = max(x - 1, 0), max(y - 1, 0)
        window = (slice(y0, y + h + 1), slice(x0, x + w + 1))
        here = patch[window] == i
        if np.median(strength[window][here]) <= _PALE:
            continue
        ring = cv2.dilate(here.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & ~here
        if np.median(step[window][ring]) > _SHARP:
            continue
        around = labels[window][ring]
        around = around[around != blank]
        if len(around):
            labels[window][here] = np.bincount(around).argmax()
