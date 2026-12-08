"""
Icons for the editor's Icons tab, served from our own cache.

The editor used to load every icon tile straight from api.iconify.design, in
the customer's browser: sixty requests a search. Iconify (behind Cloudflare)
limits each internet address to roughly 180 requests in a few minutes and then
answers 429 for about five, so tiles turned into broken images, for a whole
office at once since it shares one address, and a design with icons could not
be submitted while the block lasted (found 2026-11-05).

Now the browser asks us:

  * `icon_svg(prefix, name)` — process memory, then the durable cache in
    storage (`icon-cache/<prefix>/<name>.svg`; S3 on prod), then Iconify, once.
    An icon never changes, so it is kept for good.
  * `search(query)` — the names Iconify finds, kept a week in the Django
    cache. A search also warms the icons it found, one request per icon SET
    (Iconify's `<prefix>.json?icons=a,b,c`), not one per icon, so the tiles
    that follow are cache hits.

Everything we fetch goes through one spending cap (`ICON_UPSTREAM_BUDGET`
requests per five minutes, for the whole server): past it we answer
`IconUnavailable` (503) instead of risking Iconify blocking the server's own
address, which would break uncached icons for every customer. Only
api.iconify.design is ever contacted, redirects are refused, names are checked
against a strict pattern, and each SVG passes the same safety check as an
uploaded mask before it is stored or served.
"""
from __future__ import annotations

import json
import logging
import math
import re
import threading
import time
from collections import OrderedDict
from typing import Callable, Iterable, Optional
from urllib.parse import quote

logger = logging.getLogger(__name__)

API = "https://api.iconify.design"
# (connect, read) seconds.
TIMEOUT = (4, 10)
MAX_SVG_BYTES = 512 * 1024
MAX_JSON_BYTES = 4 * 1024 * 1024
SEARCH_LIMIT = 60
SEARCH_TTL = 7 * 24 * 3600
MISSING_TTL = 24 * 3600
BUDGET_WINDOW = 300
DEFAULT_BUDGET = 100
WARM_WORKERS = 8

_PREFIX_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,49}$")
_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,99}$")
_QUERY_RE = re.compile(r"^[\w .+&'-]{2,50}$", re.UNICODE)


class IconNotFound(Exception):
    """No such icon (or not one we are willing to serve)."""


class IconUnavailable(Exception):
    """The icon could not be fetched just now: Iconify is unreachable, we are
    at the spending cap, or the cache could not answer. Try again later."""


class BudgetSpent(IconUnavailable):
    """Our own cap for the window is spent. Expected under a burst of new
    searches; not an outage, so it is not an alert and is fetched later."""


def valid_icon(prefix: str, name: str) -> bool:
    return bool(_PREFIX_RE.match(prefix or "") and _NAME_RE.match(name or ""))


def _cache_name(prefix: str, name: str) -> str:
    return f"{prefix}/{name}.svg"


# ── Seams for tests ─────────────────────────────────────────────────────────


def _http_get(url: str, max_bytes: int):
    """(status, body) for a GET of an Iconify URL."""
    import requests

    with requests.get(url, timeout=TIMEOUT, allow_redirects=False, stream=True,
                      headers={"User-Agent": "product-editor-icon-cache/1"}) as resp:
        body = bytearray()
        for chunk in resp.iter_content(64 * 1024):
            body += chunk
            if len(body) > max_bytes:
                raise IconUnavailable(f"Response over {max_bytes} bytes from Iconify")
        return resp.status_code, bytes(body)


http_get: Callable[[str, int], tuple] = _http_get


def _default_cache():
    from django.core.cache import cache
    return cache


get_cache: Callable[[], object] = _default_cache


def _budget() -> int:
    from django.conf import settings
    return int(getattr(settings, "ICON_UPSTREAM_BUDGET", DEFAULT_BUDGET))


# ── Spending cap ────────────────────────────────────────────────────────────


def _window() -> int:
    return int(time.time()) // BUDGET_WINDOW


def _spend(cap: Optional[int] = None) -> None:
    """Count one request to Iconify against the server-wide cap (or the lower
    `cap`, which the background re-fetch uses to leave room for customers).
    Raises IconUnavailable when the window is spent. A cache that can't count
    lets the request through: an outage of ours must not look like one of
    theirs."""
    key = f"icon-upstream:{_window()}"
    limit = _budget() if cap is None else min(cap, _budget())
    try:
        cache = get_cache()
        if cache.add(key, 1, BUDGET_WINDOW * 2):
            return
        if cache.incr(key) > limit:
            raise BudgetSpent("Icon fetch budget spent for this window")
    except IconUnavailable:
        raise
    except Exception:  # noqa: BLE001
        logger.warning("Icon budget counter unavailable; fetching anyway", exc_info=True)


def _fetch(url: str, max_bytes: int, cap: Optional[int] = None) -> tuple[int, bytes]:
    _spend(cap)
    try:
        status, body = http_get(url, max_bytes)
    except IconUnavailable:
        raise
    except Exception as exc:  # noqa: BLE001 — network errors, timeouts
        raise IconUnavailable(f"Iconify unreachable: {exc}") from exc
    if status == 429 or status >= 500:
        raise IconUnavailable(f"Iconify answered {status}")
    return status, body


# ── One icon ────────────────────────────────────────────────────────────────

_MEMORY: "OrderedDict[str, bytes]" = OrderedDict()
_MEMORY_MAX = 2000
_MEMORY_LOCK = threading.Lock()


def _remember(cache_name: str, data: bytes) -> None:
    with _MEMORY_LOCK:
        _MEMORY[cache_name] = data
        _MEMORY.move_to_end(cache_name)
        while len(_MEMORY) > _MEMORY_MAX:
            _MEMORY.popitem(last=False)


def _stored(cache_name: str) -> Optional[bytes]:
    """The icon from memory or storage; None when it isn't cached."""
    from services.storage import IconCacheUnavailable, get_storage

    with _MEMORY_LOCK:
        data = _MEMORY.get(cache_name)
    if data is not None:
        return data
    try:
        data = get_storage().read_icon_file(cache_name)
    except FileNotFoundError:
        return None
    except IconCacheUnavailable as exc:
        raise IconUnavailable(str(exc)) from exc
    _remember(cache_name, data)
    return data


def _store(cache_name: str, data: bytes) -> None:
    """Best effort: we hold the icon, so a failed write costs a re-fetch
    later, not this request."""
    from services.storage import get_storage

    _remember(cache_name, data)
    try:
        get_storage().write_icon_file(cache_name, data)
    except Exception:  # noqa: BLE001
        logger.warning("Could not cache icon %s", cache_name, exc_info=True)


def _safe(data: bytes) -> bool:
    from services.svg_mask import validate_svg_mask

    try:
        validate_svg_mask(data, "Icons")
    except ValueError as exc:
        logger.warning("Refusing an icon that failed the SVG check: %s", exc)
        return False
    return True


def _missing_key(cache_name: str) -> str:
    return f"icon-missing:{cache_name}"


def icon_svg(prefix: str, name: str) -> bytes:
    """The icon's SVG. Raises IconNotFound or IconUnavailable."""
    if not valid_icon(prefix, name):
        raise IconNotFound(f"{prefix}:{name}")
    cache_name = _cache_name(prefix, name)
    data = _stored(cache_name)
    if data is not None:
        return data

    cache = get_cache()
    try:
        if cache.get(_missing_key(cache_name)):
            raise IconNotFound(f"{prefix}:{name}")
    except IconNotFound:
        raise
    except Exception:  # noqa: BLE001
        pass

    status, body = _fetch(f"{API}/{quote(prefix)}/{quote(name)}.svg", MAX_SVG_BYTES)
    if status != 200 or not _safe(body):
        try:
            cache.set(_missing_key(cache_name), 1, MISSING_TTL)
        except Exception:  # noqa: BLE001
            pass
        raise IconNotFound(f"{prefix}:{name}")
    _store(cache_name, body)
    return body


# ── Search ──────────────────────────────────────────────────────────────────


def search(query: str) -> list[str]:
    """Up to SEARCH_LIMIT icon names ("prefix:name") for `query`, and the
    icons themselves warmed into the cache. Raises ValueError for a query we
    won't send, IconUnavailable when Iconify can't be asked."""
    names, fresh = _search_names(query)
    if fresh:
        warm(names)
    return names


def _search_names(query: str, cap: Optional[int] = None) -> tuple[list[str], bool]:
    """search()'s names, and whether they were fetched just now (not cached)."""
    q = " ".join((query or "").lower().split())
    if not _QUERY_RE.match(q):
        raise ValueError("Search for two to fifty letters or numbers.")
    key = f"icon-search:{q}"
    cache = get_cache()
    try:
        cached = cache.get(key)
    except Exception:  # noqa: BLE001
        cached = None
    if cached is not None:
        return list(cached), False

    status, body = _fetch(f"{API}/search?query={quote(q)}&limit={SEARCH_LIMIT}", MAX_JSON_BYTES, cap)
    if status != 200:
        raise IconUnavailable(f"Iconify search answered {status}")
    try:
        found = json.loads(body).get("icons") or []
    except (ValueError, AttributeError) as exc:
        raise IconUnavailable(f"Iconify search was not JSON: {exc}") from exc
    names = [n for n in found if isinstance(n, str) and valid_icon(*_split(n))][:SEARCH_LIMIT]
    try:
        cache.set(key, names, SEARCH_TTL)
    except Exception:  # noqa: BLE001
        pass
    return names, True


def _split(full_name: str) -> tuple[str, str]:
    prefix, _, name = full_name.partition(":")
    return prefix, name


def warm(names: Iterable[str]) -> int:
    """Fetch the icons that aren't cached yet, one request per icon set, and
    return how many were stored. Never raises: whatever is left is fetched one
    by one when its tile asks for it."""
    return _warm(names)[0]


def _warm(names: Iterable[str], cap: Optional[int] = None) -> tuple[int, list[str]]:
    """warm(), also naming the icons left because Iconify could not be asked
    just now (cap spent, unreachable)."""
    by_prefix: dict[str, list[str]] = {}
    for full in names:
        prefix, name = _split(full)
        if not valid_icon(prefix, name):
            continue
        try:
            if _stored(_cache_name(prefix, name)) is None:
                by_prefix.setdefault(prefix, []).append(name)
        except IconUnavailable:
            return 0, [f"{p}:{n}" for p, n in map(_split, names) if valid_icon(p, n)]
    if not by_prefix:
        return 0, []

    def one_set(item: tuple[str, list[str]]) -> tuple[int, list[str]]:
        prefix, wanted = item
        try:
            status, body = _fetch(f"{API}/{quote(prefix)}.json?icons={quote(','.join(wanted))}", MAX_JSON_BYTES, cap)
        except IconUnavailable as exc:
            logger.info("Icon warm-up skipped %s: %s", prefix, exc)
            return 0, [f"{prefix}:{n}" for n in wanted]
        if status != 200:
            return 0, []
        try:
            data = json.loads(body)
        except ValueError:
            return 0, []
        count = 0
        for name in wanted:
            svg = svg_from_set(data, name)
            if svg is not None and _safe(svg):
                _store(_cache_name(prefix, name), svg)
                count += 1
        return count, []

    # A search of sixty icons spans some forty sets; one after another that
    # took over five seconds, side by side about one.
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=WARM_WORKERS) as pool:
        results = list(pool.map(one_set, by_prefix.items()))
    return sum(r[0] for r in results), [n for r in results for n in r[1]]


# ── Fetching later what was refused ─────────────────────────────────────────
#
# An icon or a search refused because the window was spent used to stay
# unfetched until some customer happened to ask again (57 of 57 refused on
# 2026-12-07 were still missing a day later). Now each refusal is noted for the
# NEXT window and one background task per window fetches them all at its start,
# grouped by icon set, using at most REFETCH_SHARE of that window's budget so
# customers keep the rest. What is still refused goes on to the window after,
# up to REFETCH_ATTEMPTS times. Notes live in the cache as numbered slots
# (`incr` hands each its own number), so parallel refusals never overwrite
# each other.

REFETCH_SHARE = 0.5
REFETCH_ATTEMPTS = 3
REFETCH_DELAY_AFTER_WINDOW = 10
# One window fetches at most about half the budget's worth of icon sets, so
# more notes than this only cost the task cache reads (the icon address is
# public: made-up names would otherwise pile up without limit).
REFETCH_MAX_NOTES = 500


def _schedule_task(window: int, countdown: int) -> None:
    from api.tasks import refetch_icons_task
    refetch_icons_task.apply_async(args=[window], countdown=countdown, queue="standard")


schedule_task: Callable[[int, int], None] = _schedule_task


def queue_refetch(item: str, attempt: int = 1) -> None:
    """Note an icon ("i:prefix:name") or a search ("q:words") refused just now,
    to be fetched in the next window. Never raises."""
    if attempt > REFETCH_ATTEMPTS:
        return
    window = _window() + 1
    ttl = BUDGET_WINDOW * 4
    try:
        cache = get_cache()
        count_key = f"icon-refetch-count:{window}"
        # Checked before the seen key is written, so a flood of made-up names
        # adds no keys once the window is full (a few over the limit may slip
        # through between the read and the write; they are refused below).
        if int(cache.get(count_key) or 0) >= REFETCH_MAX_NOTES:
            return
        if not cache.add(f"icon-refetch-seen:{window}:{item}", 1, ttl):
            return
        n = 1 if cache.add(count_key, 1, ttl) else cache.incr(count_key)
        if n > REFETCH_MAX_NOTES:
            return
        cache.set(f"icon-refetch:{window}:{n}", (item, attempt), ttl)
        if cache.add(f"icon-refetch-task:{window}", 1, ttl):
            countdown = window * BUDGET_WINDOW - int(time.time()) + REFETCH_DELAY_AFTER_WINDOW
            schedule_task(window, max(countdown, 1))
    except Exception:  # noqa: BLE001
        logger.warning("Could not queue a later icon fetch for %s", item, exc_info=True)


def refetch(window: int) -> dict:
    """Fetch what was noted for `window`. Returns counts for the log."""
    cache = get_cache()
    try:
        count = int(cache.get(f"icon-refetch-count:{window}") or 0)
        notes = [cache.get(f"icon-refetch:{window}:{n}") for n in range(1, min(count, REFETCH_MAX_NOTES) + 1)]
    except Exception:  # noqa: BLE001
        logger.warning("Icon re-fetch notes unreadable for window %s", window, exc_info=True)
        return {"queries": 0, "icons": 0, "stored": 0, "left": 0}
    attempts = {item: attempt for item, attempt in filter(None, notes)}
    cap = max(1, int(_budget() * REFETCH_SHARE))
    left: list[str] = []
    stored = 0
    icons: list[str] = []
    for item in attempts:
        kind, _, value = item.partition(":")
        if kind == "i":
            icons.append(value)
        elif kind == "q":
            try:
                icons.extend(_search_names(value, cap)[0])
            except IconUnavailable:
                left.append(item)
            except ValueError:
                pass
    done, still = _warm(icons, cap)
    stored += done
    left.extend(f"i:{n}" for n in still)
    for item in left:
        queue_refetch(item, attempts.get(item, 1) + 1)
    queries = sum(1 for i in attempts if i.startswith("q:"))
    return {"queries": queries, "icons": len(attempts) - queries, "stored": stored, "left": len(left)}


def svg_from_set(data: dict, name: str) -> Optional[bytes]:
    """The SVG Iconify itself serves for `name`, built from an icon-set
    answer; None for anything but a plain icon (an alias, or one that is
    flipped or rotated), which is left to the single-icon fetch."""
    icons = data.get("icons") if isinstance(data, dict) else None
    icon = icons.get(name) if isinstance(icons, dict) else None
    if not isinstance(icon, dict) or not isinstance(icon.get("body"), str):
        return None
    if icon.get("rotate") or icon.get("hFlip") or icon.get("vFlip"):
        return None

    def number(key: str, default: float) -> float:
        for source in (icon, data):
            value = source.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return value
        return default

    left, top = number("left", 0), number("top", 0)
    width, height = number("width", 16), number("height", 16)
    if width <= 0 or height <= 0:
        return None
    body = icon["body"]
    # Height is 1em and the width follows the shape, rounded up to a hundredth, as Iconify does.
    em = math.ceil(width / height * 100) / 100
    xlink = ' xmlns:xlink="http://www.w3.org/1999/xlink"' if "xlink:" in body else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg"{xlink} width="{em:g}em" height="1em" '
        f'viewBox="{left:g} {top:g} {width:g} {height:g}">{body}</svg>'
    ).encode()


def clear_memory() -> None:
    """For tests."""
    with _MEMORY_LOCK:
        _MEMORY.clear()
