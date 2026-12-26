"""An uploaded solid-colour logo as a vector layout prints it in colour: every
pixel exactly one of a few inks or see-through, with hard edges. The customer
sees this picture, and the vector print (services/vector_print.py) recognises it
by those exact colours and draws each ink as paths.

Gradients, photos and blurred pictures are not this kind of art: `colour_art`
answers None and the caller falls back to line art.
"""
from __future__ import annotations

from itertools import combinations, product
from typing import NamedTuple

import cv2
import numpy as np
from PIL import Image, ImageFilter

from services.vector_print import FLAT_ART_PX, MAX_FLAT_COLOURS, _is_white, _paper, faint_marks, ink_masks

MAX_PIECES = 3000       # separate shapes and holes in one picture; real logos tried had up to 301
MAX_OUTLINE_PX = 1_500_000  # all outlines together, about two pixels wide each
_FLAT_RANGE = 24        # a 3x3 patch varying less than this is inside a colour, not on an edge
_SAME_COLOUR = 7.0      # Lab distance under which two flat colours are one
_MIN_SHARE = 0.0005     # of the picture: a smaller colour is noise
_STEADY = 0.3           # share of an ink's pixels within 3 levels of it; JPEG noise is all over the place
_SHADE = 5.0            # a smooth area this far off its ink is shading, not JPEG noise
_MAX_SHADED = 0.02      # share of the art that may be shaded
_OFF = 40               # a pixel this far from the upload was redrawn wrongly
_MAX_OFF = 0.06         # share of the art that may be
_MAX_LOST = 0.0025      # the same for solid patches: a small word that lost its colour
_DETAIL_WEIGHT = 50.0   # what losing every edge between colours costs, in Lab distance
_THIN_SOLID = 0.05      # a mark with less solid middle than this is thin: small lettering, a (R)
_MARK_FROM = 20         # a pixel this far from its ground is part of a mark
_MIN_MARK = 3           # pixels: the dot of a small i
_MARK_SEEN = 60         # a mark that gets no further from its ground than this is JPEG noise
_ONE_COLOUR = 0.2       # how far a one-colour mark may stray from its own colour, as a share of its strength
_STRONG = 0.8           # a letter's pixels this near its strongest show its colour
_SHARP = 0.55           # share of an edge's height in its steepest step: clean logos had 0.63 or more
_SAME_THIN = 14.0       # Lab distance under which thin lettering is an ink the logo already has
_LOST_MARK = 0.5        # a mark this much redrawn wrongly is lost
_MAX_LOST_MARKS = 12    # pixels of lost marks that nobody would miss
# Backgrounds for a see-through upload: the one least like the art is used.
_KEYS = ((255, 255, 255), (255, 0, 255), (0, 255, 0), (0, 0, 0))


def colour_art(picture: Image.Image, limit: int | None = None, white_counts: bool = True) -> Image.Image | None:
    """The picture in at most `limit` inks (None: as many as it has, up to
    MAX_FLAT_COLOURS), or None when it is not solid-colour art. White is not an
    ink on white paper, so there it does not count against the limit."""
    pixels, paper, own = _on_paper(picture)
    inks = _inks(pixels)
    if inks is None or not len(inks):
        return None
    marks = _thin_marks(pixels, inks, paper, own)
    if marks and _is_blurred(pixels):
        return None
    inks = np.array([*inks, *(m.ink for m in marks if m.is_new)], np.uint8)
    labels = _redraw(pixels, inks, paper)
    _draw_thin(labels, pixels, inks, marks)
    if _is_shaded(pixels, inks, paper) or _differs(pixels, inks[labels], inks, paper):
        return None
    see_through = np.array([paper is not None and _distance(c, paper) < _SAME_COLOUR for c in inks])
    if see_through.all() or (~see_through).sum() > MAX_FLAT_COLOURS:
        return None
    if limit:
        counted = [i for i in range(len(inks)) if not see_through[i] and (white_counts or not _is_white(tuple(inks[i])))]
        inks = _reduced(inks, labels, counted, limit)
    alpha = np.where(see_through, 0, 255).astype(np.uint8)
    return Image.fromarray(np.dstack([inks[labels], alpha[labels]]), "RGBA")


def too_intricate(art: Image.Image, inks: list) -> bool:
    """True for art of exact inks in so many separate pieces (noise, dithering),
    or with so long an outline, that tracing it would exhaust the render worker."""
    pieces = outline = 0
    for mask in ink_masks(art, inks):
        ink = np.asarray(mask)
        # The holes cost as much as the shapes.
        pieces += cv2.connectedComponents(ink, connectivity=4)[0] + cv2.connectedComponents(255 - ink, connectivity=4)[0]
        outline += cv2.countNonZero(cv2.morphologyEx(ink, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)))
    return pieces > MAX_PIECES or outline > MAX_OUTLINE_PX


def _lab(colours) -> np.ndarray:
    return cv2.cvtColor(np.asarray(colours, np.float32).reshape(1, -1, 3) / 255, cv2.COLOR_RGB2LAB)[0]


def _distance(a, b) -> float:
    return float(np.linalg.norm(_lab(a)[0] - _lab(b)[0]))


def _on_paper(picture: Image.Image) -> tuple[np.ndarray, tuple | None, np.ndarray | None]:
    """The picture's pixels on an opaque ground, and that ground's colour: None
    when the art runs to the edge on a dark ground of its own. For a see-through
    picture also its own pixels (RGBA), before the ground shows through them."""
    alpha = np.asarray(picture.getchannel("A"))
    if (alpha < 128).any():
        # A half see-through part shows as its colour over white, never over the
        # key; only the soft edge of a solid part blends into the ground.
        over_white = Image.new("RGBA", picture.size, (255, 255, 255, 255))
        over_white.alpha_composite(picture)
        picture = Image.composite(over_white, picture, _faint_parts(alpha))
        alpha = np.asarray(picture.getchannel("A"))
        solid = np.asarray(picture)[alpha >= 128][:, :3]
        sample = _lab(solid[:: max(1, len(solid) // 5000)]) if len(solid) else _lab((0, 0, 0))
        paper = max(_KEYS, key=lambda k: np.linalg.norm(sample - _lab(k), axis=1).min())
    else:
        paper = _paper(picture)
    ground = Image.new("RGBA", picture.size, (*paper, 255))
    ground.alpha_composite(picture)
    pixels = np.asarray(ground.convert("RGB"))
    edge = np.concatenate([pixels[0], pixels[-1], pixels[:, 0], pixels[:, -1]])
    on_paper = (np.abs(edge.astype(np.int16) - paper).max(1) <= _FLAT_RANGE).mean() >= 0.5
    if (alpha < 128).any():
        return pixels, paper, np.asarray(picture)
    return pixels, paper if on_paper else None, None


def _faint_parts(alpha: np.ndarray) -> Image.Image:
    """Mask of the parts that are half see-through on purpose. Small lettering has
    faint pixels too, but only thin ones: they are its soft edge."""
    faint = np.asarray(faint_marks(Image.fromarray(alpha)))
    return Image.fromarray(cv2.morphologyEx(faint, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)))


def _flat(pixels: np.ndarray) -> np.ndarray:
    patch = np.ones((3, 3), np.uint8)
    return (cv2.dilate(pixels, patch).astype(np.int16) - cv2.erode(pixels, patch)).max(2) <= _FLAT_RANGE


def _inks(pixels: np.ndarray) -> np.ndarray | None:
    """The flat colours of the art, largest first; None when there are too many.
    Read well inside each colour: JPEG noise makes false ones along the edges."""
    solid = pixels[cv2.erode(_flat(pixels).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0]
    if not len(solid):
        return None
    coarse = (solid >> 3).astype(np.int32)
    _, group, sizes = np.unique(coarse[:, 0] << 10 | coarse[:, 1] << 5 | coarse[:, 2], return_inverse=True, return_counts=True)
    inks: list[np.ndarray] = []
    for i in np.argsort(-sizes):
        if sizes[i] < _MIN_SHARE * pixels.shape[0] * pixels.shape[1]:
            break
        colour = np.median(solid[group == i], axis=0)
        if all(_distance(colour, other) >= _SAME_COLOUR for other in inks):
            inks.append(colour)
        if len(inks) > MAX_FLAT_COLOURS + 1:  # and the paper
            return None
    if not inks:
        return None
    found = np.array(inks).round().astype(np.uint8)
    label = _nearest(solid[None], found)[0][0]
    steady = np.abs(solid.astype(np.int16) - found[label]).max(1) <= 3
    return found[[i for i in range(len(found)) if steady[label == i].mean() >= _STEADY]]


class _Thin(NamedTuple):
    """Thin marks of one colour on one ground, the paper or a solid shape."""
    ink: np.ndarray
    ground: np.ndarray
    is_new: bool
    where: np.ndarray  # mask, in the upload's pixels


def _marks(pixels: np.ndarray, ground: np.ndarray) -> tuple[int, np.ndarray, np.ndarray, np.ndarray]:
    """The separate marks on a ground: how many labels, the label of each pixel,
    (x, y, w, h, area) per label and how far each pixel is from the ground."""
    strength = np.abs(pixels.astype(np.int16) - ground.astype(np.int16)).max(2)
    count, label, stats, _ = cv2.connectedComponentsWithStats((strength > _MARK_FROM).astype(np.uint8), connectivity=8)
    return count, label, stats, strength


def _thin_marks(pixels: np.ndarray, inks: np.ndarray, paper: tuple | None, own: np.ndarray | None) -> list[_Thin]:
    """Small lettering has no solid middle for `_inks` to read, only soft edges.
    Each letter is one colour fading into the ground it lies on, so its strongest
    pixels, taken over the whole line, give that colour. On a see-through ground
    they are read from the picture's `own` pixels, or the ground tints them."""
    middle = cv2.erode(_flat(pixels).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    found: list[_Thin] = []
    known = list(inks)
    for ground in inks:
        count, label, stats, strength = _marks(pixels, ground)
        if count > MAX_PIECES:
            continue
        letters = _letters(pixels, ground, (count, label, stats, strength), middle)
        # A line that is left over is caught by `_differs`.
        while letters and letters[0][3] >= _MARK_SEEN and len(found) <= 2 * MAX_FLAT_COLOURS:
            lead = letters[0]
            line = {i for i, strong, full, _ in letters if full >= 0.6 * lead[2]
                    and np.linalg.norm(strong / full - lead[1] / lead[2]) <= _ONE_COLOUR}
            letters = [letter for letter in letters if letter[0] not in line]
            where = np.isin(label, list(line))
            away = pixels[where] - ground.astype(np.float32)
            reach = np.linalg.norm(away, axis=1)
            strong = reach >= _STRONG * np.quantile(reach, 0.98)
            shift = np.median(away[strong], axis=0)
            ink = np.clip(shift + ground, 0, 255).round().astype(np.uint8)
            if own is not None and _distance(ground, paper) < _SAME_COLOUR:
                ink = np.median(own[where][strong][:, :3], axis=0).round().astype(np.uint8)
            nearest = min(known, key=lambda k: _distance(k, ink))
            is_new = _distance(nearest, ink) >= _SAME_THIN
            if is_new:
                known.append(ink)
            if is_new or (nearest != ground).any():
                found.append(_Thin(ink if is_new else nearest, ground, is_new, where))
    return found


def _letters(pixels: np.ndarray, ground: np.ndarray, marks: tuple, middle: np.ndarray) -> list[tuple]:
    """(label, colour away from the ground, its strength, its strongest channel) of
    each thin mark of one colour, strongest first."""
    count, label, stats, strength = marks
    solid = np.bincount(label[middle], minlength=count)
    letters = []
    for i in range(1, count):
        x, y, w, h, area = stats[i]
        if area < _MIN_MARK or solid[i] > _THIN_SOLID * area:
            continue
        own = label[y:y + h, x:x + w] == i
        peak = strength[y:y + h, x:x + w][own].max()
        if peak < 0.6 * _MARK_SEEN:  # a weaker letter may belong to a line that is seen
            continue
        away = pixels[y:y + h, x:x + w][own] - ground.astype(np.float32)
        reach = np.linalg.norm(away, axis=1)
        strong = away[reach >= np.quantile(reach, 0.9)].mean(axis=0)
        full = float(np.linalg.norm(strong))
        # Every pixel must lie between the ground and that one colour.
        along = away @ strong / full
        if np.quantile(np.sqrt(np.maximum(reach ** 2 - along ** 2, 0)), 0.95) <= _ONE_COLOUR * full:
            letters.append((i, strong, full, peak))
    return sorted(letters, key=lambda letter: -letter[2])


def _is_blurred(pixels: np.ndarray) -> bool:
    """True when the edges are wide ramps (a blurred or enlarged picture): the
    strongest pixels of small lettering are then not its colour."""
    # By brightness: JPEG stores colour at half size, so a yellow edge is wide in blue.
    grey = cv2.cvtColor(pixels, cv2.COLOR_RGB2GRAY)
    across = np.ones((7, 7), np.uint8)
    height = cv2.dilate(grey, across).astype(np.float32) - cv2.erode(grey, across)
    pairs = (np.ones((1, 2), np.uint8), np.ones((2, 1), np.uint8))
    step = np.maximum(*(cv2.dilate(grey, p).astype(np.float32) - cv2.erode(grey, p) for p in pairs))
    edge = height > _MARK_SEEN
    return bool(edge.any()) and float(np.median(cv2.dilate(step, across)[edge] / height[edge])) < _SHARP


def _draw_thin(labels: np.ndarray, pixels: np.ndarray, inks: np.ndarray, marks: list[_Thin]) -> None:
    """Draws the thin marks into `labels`: ink where more than half of a pixel is."""
    if not marks:
        return
    size = labels.shape[1::-1]
    big = np.asarray(Image.fromarray(pixels).resize(size, Image.Resampling.LANCZOS))
    for mark in marks:
        near = cv2.dilate(mark.where.astype(np.uint8), np.ones((3, 3), np.uint8))
        near = cv2.resize(near, size, interpolation=cv2.INTER_NEAREST) > 0
        ground = mark.ground.astype(np.float32)
        full = mark.ink - ground
        share = (big[near] - ground) @ full / (full @ full)
        ink, blank = (int(np.argmin(_away(inks[None], c))) for c in (mark.ink, mark.ground))
        labels[near] = np.where(share >= 0.5, ink, blank)


_SQUARES = (np.arange(256, dtype=np.int32) ** 2)


def _away(pixels: np.ndarray, ink: np.ndarray) -> np.ndarray:
    """Per pixel, how far it is from the ink (squared)."""
    red, green, blue = cv2.split(cv2.absdiff(pixels, np.array([*map(float, ink), 0])))
    return _SQUARES[red] + _SQUARES[green] + _SQUARES[blue]


def _nearest(pixels: np.ndarray, inks: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per pixel, the closest ink and how far it is (squared)."""
    best = np.full(pixels.shape[:2], np.iinfo(np.int32).max, np.int32)
    label = np.zeros(pixels.shape[:2], np.uint8)
    for i, ink in enumerate(inks):
        away = _away(pixels, ink)
        closer = away < best
        best[closer], label[closer] = away[closer], i
    return label, best


def _redraw(pixels: np.ndarray, inks: np.ndarray, paper: tuple | None) -> np.ndarray:
    """Which ink each pixel of the enlarged art is. The blend along an edge
    between two colours can equal a third, so a pixel takes only an ink that is
    solid close by."""
    height, width = pixels.shape[:2]
    scale = FLAT_ART_PX / max(height, width)
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    big = Image.fromarray(pixels).resize(size, Image.Resampling.LANCZOS)
    soft = np.asarray(big.filter(ImageFilter.GaussianBlur(0.4 * scale)))
    near, _ = _nearest(pixels, inks)
    flat = _flat(pixels)
    best = np.full(soft.shape[:2], np.iinfo(np.int32).max, np.int32)
    label = np.zeros(soft.shape[:2], np.uint8)
    for i, ink in enumerate(inks):
        solid = ((near == i) & flat).astype(np.uint8)
        if paper is not None and _distance(ink, paper) < _SAME_COLOUR:
            # Paper goes on past the picture: a circle cropped to its edge stays round.
            solid[[0, -1]] = 1
            solid[:, [0, -1]] = 1
        home = cv2.dilate(solid, np.ones((7, 7), np.uint8))
        away = _away(soft, ink)
        away[cv2.resize(home, size, interpolation=cv2.INTER_NEAREST) == 0] += 1 << 24
        closer = away < best
        best[closer], label[closer] = away[closer], i
    return label


def _art_size(pixels: np.ndarray, paper: tuple | None) -> int:
    ground = (255, 255, 255) if paper is None else paper
    return max(1, int((np.abs(pixels.astype(np.int16) - ground).max(2) > 20).sum()))


def _is_shaded(pixels: np.ndarray, inks: np.ndarray, paper: tuple | None) -> bool:
    """True for a gradient: smooth areas that drift away from their ink. JPEG
    noise averages out over a small patch; shading does not."""
    label, _ = _nearest(pixels, inks)
    inside = cv2.erode(_flat(pixels).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(np.float32)
    drift = (pixels.astype(np.float32) - inks[label]) * inside[..., None]
    weight = cv2.blur(inside, (9, 9))
    mean = np.abs(cv2.blur(drift, (9, 9))).max(2) / np.maximum(weight, 1e-3)
    shaded = (mean > _SHADE) & (inside > 0) & (weight > 0.5)
    return shaded.sum() > _MAX_SHADED * _art_size(pixels, paper)


def _differs(pixels: np.ndarray, drawn: np.ndarray, inks: np.ndarray, paper: tuple | None) -> bool:
    """True when the redrawn art does not match the upload (a blurred picture,
    marks too thin to have a solid colour, a small word whose colour was lost)."""
    small = cv2.resize(drawn, (pixels.shape[1], pixels.shape[0]), interpolation=cv2.INTER_AREA)
    off = (np.abs(pixels.astype(np.int16) - small).max(2) > _OFF).astype(np.uint8)
    size = _art_size(pixels, paper)
    lost = cv2.erode(off, np.ones((3, 3), np.uint8))
    for ground in inks:
        # A small line of text is a tiny share of the art, but losing it is not.
        count, label, stats, strength = _marks(pixels, ground)
        wrong = np.bincount(label[off > 0], minlength=count)[1:] > _LOST_MARK * stats[1:, cv2.CC_STAT_AREA]
        seen = np.bincount(label[strength >= _MARK_SEEN], minlength=count)[1:] > 0
        if stats[1:, cv2.CC_STAT_AREA][wrong & seen].sum() > _MAX_LOST_MARKS:
            return True
    return off.sum() > _MAX_OFF * size or lost.sum() > _MAX_LOST * size


def _reduced(inks: np.ndarray, labels: np.ndarray, counted: list[int], limit: int) -> np.ndarray:
    """`inks` with the counted ones merged into `limit` of themselves, so that
    colours that touch stay apart where they can (lettering on a coloured
    ground must not vanish) and otherwise as close to the original as possible."""
    if len(counted) <= limit:
        return inks
    size = len(inks)
    touching = np.zeros((size, size))
    for a, b in ((labels[:, 1:], labels[:, :-1]), (labels[1:], labels[:-1])):
        touching += np.bincount(a.ravel().astype(int) * size + b.ravel(), minlength=size * size).reshape(size, size)
    touching += touching.T
    areas = np.bincount(labels.ravel(), minlength=size)
    share = areas / areas[counted].sum()
    lab = _lab(inks)
    apart = np.linalg.norm(lab[:, None] - lab[None], axis=2)
    pairs = list(combinations(counted, 2))
    edges = max(1.0, sum(touching[a, b] for a, b in pairs))
    best_cost, best = np.inf, {}
    for kept in combinations(counted, limit):
        merged = [i for i in counted if i not in kept]
        for targets in product(kept, repeat=len(merged)):
            into = {**{i: i for i in kept}, **dict(zip(merged, targets))}
            cost = sum(share[i] * apart[i, j] for i, j in into.items())
            cost += _DETAIL_WEIGHT * sum(touching[a, b] for a, b in pairs if into[a] == into[b]) / edges
            if cost < best_cost:
                best_cost, best = cost, into
    out = inks.copy()
    for i, j in best.items():
        out[i] = inks[j]
    return out
