"""The API's per-address request limit (api/middleware.RateLimitMiddleware).

One number: how many requests one client address may make in a minute before
the API answers 429. Production runs the default. It is a setting because the
address is only as good as whatever sits in front of the server: nginx tells
customers apart in production, but a stack with no edge server (the browser
suite's, frontend/nextjs/e2e) sees every visitor as one address, and there the
default refuses a run of ordinary requests.

Pure and DB-free. settings.py carries its own copy of the parser (it must not
import this package while Django is still starting); services/tests/
test_rate_limit.py holds the two together.
"""
from __future__ import annotations

from typing import Any

DEFAULT_PER_MINUTE = 200
WINDOW_SECONDS = 60


def limit_from_text(raw: Any, default: int = DEFAULT_PER_MINUTE) -> int:
    """The limit as an environment variable gives it. An empty, unreadable,
    fractional, zero or negative value is a typo, not a decision: the default
    applies, so the site still starts and the limit stays on. No value
    switches the limit off."""
    if raw is None or isinstance(raw, bool):
        return default
    text = str(raw).strip()
    if not text:
        return default
    try:
        value = int(text)
    except (TypeError, ValueError):
        return default
    return value if value >= 1 else default


def per_minute() -> int:
    """The limit in force. Read through the same rule as the environment, so
    a setting overridden with something unreadable cannot switch it off."""
    from django.conf import settings

    return limit_from_text(getattr(settings, 'API_RATE_LIMIT_PER_MINUTE', None))
