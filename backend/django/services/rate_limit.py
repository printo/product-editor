"""The API's per-address request limit (api/middleware.RateLimitMiddleware).

One number: how many requests one client address may make in a minute before
the API answers 429. Production runs the default. It is a setting because the
address is only as good as whatever sits in front of the server: nginx tells
customers apart in production, but a stack with no edge server (the browser
suite's, frontend/nextjs/e2e) sees every visitor as one address, and there the
default refuses a run of ordinary requests.

The setting can only raise the limit, and only so far. nginx does not limit
the direct /api/ location, so this is the only per-address limit those
requests meet: a value that lowered it would refuse customers, and one with no
ceiling would switch it off in all but name.

Pure and DB-free, and the one place the value is read: settings.py keeps the
environment's text as it is and this module decides what it means.
"""
from __future__ import annotations

from typing import Any

DEFAULT_PER_MINUTE = 200
MAX_PER_MINUTE = 10_000
WINDOW_SECONDS = 60


def _accepted(raw: Any) -> int | None:
    """The number a setting's text gives, when it is one this module will
    use: a whole number from the default up to MAX_PER_MINUTE. None for
    anything else."""
    if raw is None or isinstance(raw, bool):
        return None
    text = str(raw).strip()
    if not text:
        return None
    try:
        value = int(text)
    except (TypeError, ValueError):
        return None
    return value if DEFAULT_PER_MINUTE <= value <= MAX_PER_MINUTE else None


def limit_from_text(raw: Any) -> int:
    """The limit a setting's text stands for. Anything but a whole number from
    the default up to MAX_PER_MINUTE (empty, unreadable, fractional, below the
    default, above the ceiling) is a typo, not a decision, and means the
    default: the site still starts and the limit stays on."""
    value = _accepted(raw)
    return DEFAULT_PER_MINUTE if value is None else value


def _setting() -> Any:
    from django.conf import settings

    return getattr(settings, 'API_RATE_LIMIT_PER_MINUTE', None)


def per_minute() -> int:
    """The limit in force."""
    return limit_from_text(_setting())


def startup_note() -> str | None:
    """What to log when a process starts, or None when the setting is absent
    or the default. A limit that is not the default, and a value that was not
    used, are both worth one line: neither can otherwise be seen without
    asking the server."""
    raw = _setting()
    if raw is None or not str(raw).strip():
        return None
    limit = _accepted(raw)
    if limit is None:
        return (
            f"API_RATE_LIMIT_PER_MINUTE={str(raw).strip()[:40]!r} is not a whole number from "
            f"{DEFAULT_PER_MINUTE} to {MAX_PER_MINUTE}: the limit stays at {DEFAULT_PER_MINUTE} "
            "requests a minute per address."
        )
    if limit == DEFAULT_PER_MINUTE:
        return None
    return (
        f"API_RATE_LIMIT_PER_MINUTE: one address may make {limit} requests a minute, not the default "
        f"{DEFAULT_PER_MINUTE}. Right for a test stack that sees every visitor as one address; "
        "on production it weakens the limit."
    )
