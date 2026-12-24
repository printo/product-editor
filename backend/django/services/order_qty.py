"""
Order-quantity enforcement — the server-side half of the `qty` rule.

`qty` is the number of items the customer ordered. It shipped in the browser
first (`checkOrderQty` in `frontend/nextjs/src/lib/submit-guards.ts`, PR #106),
travelling as a `?qty=N` parameter on the iframe URL. That URL belongs to the
customer's browser, so the cap it enforced was advisory: edit the number, or
post straight at `/api/editor/render`, and it was gone.

This module is the tamper-proof half. The quantity now rides the same path
`order_id` already takes — caller → `POST /api/embed/session` → `EmbedSession`
row → embed-proxy cache → `X-Order-Qty` header → `EditorRenderView` — so the
value the server checks against is the one the *caller* set, never the one the
browser carries.

Three properties are deliberate, and each has a reason worth not "tidying":

  1. **The asymmetry survives.** Over-quantity is rejected; under-quantity is
     accepted, exactly as in the browser. A wrong `qty` from the caller must
     never strand a real order at checkout, and the cost of a customer who
     cannot buy far exceeds the cost of one who ordered 12 and submitted 8.
     `qty_violation` therefore has one `>` in it and no lower bound.

  2. **It fails open.** An unreadable layout, an absent header, a header the
     proxy somehow mangled — all mean "do not check", not "reject". The check
     exists to stop tampering, and a guard that can 400 a legitimate order on
     its own uncertainty is worse than no guard.

  3. **It is narrower than the browser's rule, never wider.** The browser
     flattens a calendar template to a single surface and so caps it; this
     module exempts calendars and books outright, because their printed
     surface count comes from the template (12 months) or the customer's page
     count, not from "how many items were ordered". Being more permissive here
     cannot reject a submission the editor allowed — the reverse could.

Pure functions only: no Django, no DB, no I/O. `services/tests/test_order_qty.py`
pins it.
"""
from __future__ import annotations

from typing import Any, Iterable, Mapping, Optional

# Upper bound on an accepted quantity. Not a product limit — a sanity gate, so
# a caller's stray `qty: 99999999` cannot be stored and later reported back as
# though it meant something. Real Printo batches top out in the low hundreds
# (see docs/LOAD_BASELINE.md); 10,000 leaves several orders of magnitude of
# headroom while still rejecting obvious nonsense.
MAX_ORDER_QTY = 10_000

# productTypes where the printed surface count is fixed by the template
# (a calendar is always 12 months) or chosen by the customer (a book's page
# count), so a "quantity ordered" figure does not describe it. Mirrors the
# `surfaceCount > 1` opt-out in checkOrderQty, which reaches these products via
# their materialized surface count rather than by name.
QTY_EXEMPT_PRODUCT_TYPES = frozenset({'calendar', 'book'})


class InvalidOrderQty(ValueError):
    """A supplied quantity cannot be interpreted as one."""


def parse_order_qty(raw: Any) -> Optional[int]:
    """
    Normalise a caller-supplied quantity.

    Returns `None` when nothing was sent (absent, empty, whitespace) — that is
    a valid state meaning "the caller did not specify", not an error. Returns a
    positive `int` within `MAX_ORDER_QTY` otherwise, and raises
    `InvalidOrderQty` for anything else.

    Bools are rejected rather than silently read as 0/1: `qty: true` is a
    caller mistake, and `int(True) == 1` would turn it into a one-item cap.
    """
    if raw is None:
        return None
    if isinstance(raw, bool):
        raise InvalidOrderQty('qty must be a positive integer.')
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return None
    elif isinstance(raw, float):
        # 12.0 is a quantity; 12.5 is not. JSON has no int/float distinction,
        # so a caller sending 12 through a JS client can legitimately arrive
        # here as a float.
        if not raw.is_integer():
            raise InvalidOrderQty('qty must be a whole number.')
        raw = int(raw)

    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise InvalidOrderQty('qty must be a positive integer.')

    if value <= 0:
        raise InvalidOrderQty('qty must be a positive integer.')
    if value > MAX_ORDER_QTY:
        raise InvalidOrderQty(f'qty must not exceed {MAX_ORDER_QTY}.')
    return value


def layout_surface_count(layout: Mapping[str, Any]) -> int:
    """
    How many physical surfaces this layout defines.

    Mirrors `normalizeLayout` in `src/lib/layout-utils.ts`: a layout is
    multi-surface only when it declares `type: "product"` *and* carries a
    `surfaces` list. Anything else — canvas and frames at the root — is the one
    implicit `default` surface the editor builds for it.
    """
    surfaces = layout.get('surfaces')
    if layout.get('type') == 'product' and isinstance(surfaces, list):
        return len(surfaces)
    return 1


def is_qty_enforceable(layout: Optional[Mapping[str, Any]]) -> bool:
    """
    Is the quantity rule meaningful for this layout?

    False — do not check — when the layout could not be read at all, when it is
    a calendar or a book, or when it prints more than one surface. See the
    module docstring on why the unknown case fails open.
    """
    if not isinstance(layout, Mapping):
        return False
    product_type = str(layout.get('productType') or '').strip().lower()
    if product_type in QTY_EXEMPT_PRODUCT_TYPES:
        return False
    return layout_surface_count(layout) <= 1


def print_area_count(layout: Mapping[str, Any]) -> int:
    """Print areas on one printed sheet of a single-surface layout, at least 1."""
    side = (layout.get('surfaces') or [layout])[0] if layout.get('type') == 'product' else layout
    return len(side.get('frames') or []) or 1


def photo_quota(order_qty: Optional[int], layout: Optional[Mapping[str, Any]]) -> Optional[int]:
    """
    How many photos the ordered quantity stands for, or `None` for no limit.

    `qty` counts printed pieces (sheets, frames), so a layout with several
    print areas takes that many photos for each one ordered (Kannan,
    2026-12-24). Mirrors `photoQty` in the editor's page.tsx.
    """
    if order_qty is None or order_qty <= 0 or not is_qty_enforceable(layout):
        return None
    return order_qty * print_area_count(layout)


def count_print_areas(canvases: Optional[Iterable[Mapping[str, Any]]]) -> int:
    """Print areas submitted, blank ones included: the engine prints a sheet for
    every `print_area_count` of them, however they are split into cards."""
    return sum(len(c.get('frames') or []) for c in canvases or [] if isinstance(c, Mapping))


def is_single_design(layout: Optional[Mapping[str, Any]]) -> bool:
    """
    Does this product take ONE design however many are ordered (badges,
    letterheads)? Ops tick it per layout (`singleDesign`). It replaces the
    quantity rule, so it means something only where that rule applies: products
    of several sides, calendars and books already take one design each.
    """
    return is_qty_enforceable(layout) and layout.get('singleDesign') is True


def single_design_violation(
    canvases: Optional[Iterable[Mapping[str, Any]]],
    layout: Optional[Mapping[str, Any]],
) -> Optional[str]:
    """
    The 400 detail for more than one design on such a product, else `None`.

    Frames are counted as well as cards, blank ones included (`count_print_areas`).
    """
    if not is_single_design(layout):
        return None
    cards = [c for c in canvases or [] if isinstance(c, Mapping)]
    if len(cards) <= 1 and count_print_areas(cards) <= print_area_count(layout):
        return None
    return 'This product takes one design per order. Remove the extra designs or photos and submit again.'


def count_placed_photos(canvases: Optional[Iterable[Mapping[str, Any]]]) -> int:
    """
    Photos the submission actually places, counted the way the browser counts
    them: one per frame holding an `upload_id`.

    Frame *placements*, not distinct files — the qty auto-fill deliberately
    repeats one photo across the remaining slots, so a 3-photo pick filling a
    12-item order arrives as 12 placements of 3 uploads and must read as 12,
    matching `files.length` at the moment `checkOrderQty` ran. (The editor also
    repeats photos to fill the last sheet of a layout with several print areas;
    those are placements too, and `photo_quota` leaves room for them.)

    A frame whose photo was lost client-side carries no `upload_id` and prints
    blank, so it is not a placed photo.
    """
    if not canvases:
        return 0
    from services.calendar_covers import is_cover_key

    total = 0
    for canvas in canvases:
        if not isinstance(canvas, Mapping):
            continue
        # A calendar's cover sheets are not part of its photo count.
        if is_cover_key(canvas.get('surface_key')):
            continue
        frames = canvas.get('frames')
        # list/tuple explicitly, not Iterable: this parses a JSON body, where
        # frames is always an array, and a permissive check would happily
        # iterate the keys of a stray object.
        if not isinstance(frames, (list, tuple)):
            continue
        for frame in frames:
            if not isinstance(frame, Mapping):
                continue
            if str(frame.get('upload_id') or '').strip():
                total += 1
    return total


def qty_violation(
    placed: int,
    order_qty: Optional[int],
    layout: Optional[Mapping[str, Any]],
    submitted_areas: int = 0,
) -> Optional[str]:
    """
    The 400 detail for a submission that carries more photos than were ordered,
    or `None` to let it through.

    On a layout with several print areas `submitted_areas` (`count_print_areas`)
    counts too, or half-empty sheets would print more sheets than were ordered.

    The Python twin of `checkOrderQty`, minus the 'under' verdict — the server
    has no banner to show and no auto-fill to offer, so a shortfall is simply
    accepted. Keep it that way; see the module docstring.
    """
    quota = photo_quota(order_qty, layout)
    if quota is None:
        return None
    if print_area_count(layout) > 1:
        placed = max(placed, submitted_areas)
    if placed <= quota:
        return None
    return (
        f'This order is for {quota} photo'
        f'{"" if quota == 1 else "s"}, but the submission carries {placed}. '
        'Remove the extras and submit again.'
    )


def qty_summary(
    placed: int,
    order_qty: Optional[int],
    layout: Optional[Mapping[str, Any]],
    acknowledged: Any,
) -> Optional[dict]:
    """
    The `qty_summary` block for the completion webhook, or `None` when the
    order carries no enforceable quantity.

    The counts are the server's own — `placed` from `count_placed_photos`,
    `ordered_qty` the photos `EmbedSession.qty` stands for (`photo_quota`) —
    never the browser's. Only the
    acknowledgement comes from the client: it says the customer was shown the
    shortfall notice and submitted anyway. It is reported only when there is a
    shortfall to acknowledge, and anything but a literal `True` reads as not
    acknowledged (an older editor build, or a direct API call).
    """
    quota = photo_quota(order_qty, layout)
    if quota is None:
        return None
    shortfall = max(quota - placed, 0)
    acked = shortfall > 0 and acknowledged is True
    return {
        'ordered_qty': quota,
        'placed_photos': placed,
        'shortfall': shortfall,
        'customer_acknowledged_shortfall': acked,
        'summary': _qty_summary_text(placed, quota, shortfall, acked),
    }


def calendar_page_count(layout: Optional[Mapping[str, Any]]) -> int:
    """
    Printed pages of a calendar layout: `monthRange.count` (12 for one month a
    page, 1 for the whole-year poster, whatever a future 6- or 8-page layout
    declares). Anything unreadable means the classic 12. Mirrors
    `calendarPageCount` in `src/lib/calendar.ts`.
    """
    month_range = layout.get('monthRange') if isinstance(layout, Mapping) else None
    count = month_range.get('count') if isinstance(month_range, Mapping) else None
    if isinstance(count, int) and not isinstance(count, bool) and count > 0:
        return count
    return 12


def calendar_photo_slots(layout: Optional[Mapping[str, Any]]) -> Optional[int]:
    """
    Photos a calendar needs for every page to have its own: pages × photo
    windows per page. `None` for anything that is not a calendar.

    This is the calendar's stand-in for `qty`: the session's `qty` counts
    calendars bought, which says nothing about photos, so the editor's
    "X of Y photos" banner, repeat picker and pre-submit notice — and the
    webhook's `qty_summary` — measure against this instead. Mirrors
    `calendarPhotoSlots` in `src/lib/calendar.ts`; both are pinned by
    storage/parity-fixtures/calendar-photo-slots.json.
    """
    if not isinstance(layout, Mapping):
        return None
    if str(layout.get('productType') or '').strip().lower() != 'calendar':
        return None
    frames = layout.get('frames')
    per_page = len(frames) if isinstance(frames, list) and frames else 1
    return calendar_page_count(layout) * per_page


def calendar_qty_summary(
    placed: int,
    layout: Optional[Mapping[str, Any]],
    acknowledged: Any,
) -> Optional[dict]:
    """
    `qty_summary` for a calendar, measured against `calendar_photo_slots`
    rather than the session's `qty`. Same shape and acknowledgement rule as
    `qty_summary`, so a caller reads every product the same way; `None` for
    anything that is not a calendar. Pages without their own photo repeat the
    customer's photos in order, so the wording says so.
    """
    needed = calendar_photo_slots(layout)
    if not needed:
        return None
    shortfall = max(needed - placed, 0)
    acked = shortfall > 0 and acknowledged is True
    if shortfall == 0:
        text = f'Customer added photos for all {needed} calendar pages.'
    else:
        lead = 'Customer agreed to proceed with' if acked else 'Customer submitted'
        tail = '' if acked else ' (acknowledgement not received)'
        text = (f'{lead} {placed} photo{"" if placed == 1 else "s"} for the {needed} '
                f'calendar pages; the other {shortfall} repeat those photos{tail}.')
    return {
        'ordered_qty': needed,
        'placed_photos': placed,
        'shortfall': shortfall,
        'customer_acknowledged_shortfall': acked,
        'summary': text,
    }


def _qty_summary_text(placed: int, ordered: int, shortfall: int, acked: bool) -> str:
    """One human-readable line for printo.in's production reference."""
    if shortfall == 0:
        return f'Customer submitted all {ordered} ordered photos.'
    if acked:
        return (f'Customer agreed to proceed with {placed} photos '
                f'instead of the {ordered} ordered.')
    return (f'Customer submitted {placed} photos instead of the {ordered} ordered '
            '(acknowledgement not received).')
