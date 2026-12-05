"""
The API's per-address request limit is a setting that can only be raised, only
so far, and that a typo cannot break.

Until 2026-12-05 the limit was a constant in the middleware: 200 requests a
minute per client address. That is right behind nginx, which tells customers
apart, and wrong for a stack with no edge server, where every visitor shares
one address. The browser suite (frontend/nextjs/e2e) reaches its backend that
way; that day its last checks were refused with 429 although nothing they
check was broken, and the purge at its end had been refused before that.

So the number is `API_RATE_LIMIT_PER_MINUTE` now. What must hold:

  * Production is unchanged: with nothing set the limit is 200.
  * The setting can only raise the limit, to 10,000 at most. nginx does not
    limit the direct /api/ location, so a lower value would refuse customers
    and a value with no ceiling would switch the limit off in all but name.
  * A value that is not a whole number in that range is a typo: it means 200,
    and never stops the site from starting.
  * The limiter enforces whatever is in force, per address, and still leaves
    the exempt paths uncounted.
  * A limit that is not the default, and a value that was not used, are said
    once in the log when a process starts.

No database: the cache is a stand-in.

Run stand-alone:
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_rate_limit
"""
from __future__ import annotations

import inspect
import json
import os
from unittest import mock

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "product_editor.settings")
os.environ.setdefault("DEBUG", "1")
django.setup()

from django.http import HttpResponse  # noqa: E402
from django.test import RequestFactory, override_settings  # noqa: E402

from api.middleware import RateLimitMiddleware  # noqa: E402
from product_editor import settings as project_settings  # noqa: E402
from services import rate_limit  # noqa: E402
from services.rate_limit import (  # noqa: E402
    DEFAULT_PER_MINUTE,
    MAX_PER_MINUTE,
    WINDOW_SECONDS,
    limit_from_text,
)

NOT_A_LIMIT = [
    None, "", "   ", "abc", "1.5", "2e3", "nan", "inf", "200 a minute", True, False,
    # below the default: a lower limit would refuse customers
    "0", "-5", "1", "20", "199", 199,
    # above the ceiling: no limit in all but name
    "10001", "999999999999", 10_001,
]


class _FakeCache:
    """The two calls the limiter makes, with the meaning Django's cache gives them."""

    def __init__(self):
        self.counts: dict[str, int] = {}
        self.timeouts: dict[str, int] = {}

    def add(self, key, value, timeout=None):
        if key in self.counts:
            return False
        self.counts[key] = value
        self.timeouts[key] = timeout
        return True

    def incr(self, key):
        self.counts[key] += 1
        return self.counts[key]


def _send(count, cache, path="/api/layouts", address="203.0.113.7"):
    """`count` requests from one address through the limiter; their responses."""
    limiter = RateLimitMiddleware(get_response=lambda request: HttpResponse("ok"))
    factory = RequestFactory()
    with mock.patch("django.core.cache.cache", cache):
        return [limiter(factory.get(path, REMOTE_ADDR=address)) for _ in range(count)]


def _statuses(responses):
    return [r.status_code for r in responses]


def test_the_default_is_200_a_minute_and_the_ceiling_10000():
    assert DEFAULT_PER_MINUTE == 200
    assert MAX_PER_MINUTE == 10_000
    assert WINDOW_SECONDS == 60
    assert RateLimitMiddleware.WINDOW_SECONDS == 60
    assert limit_from_text(None) == 200


def test_a_whole_number_from_the_default_to_the_ceiling_is_used():
    assert limit_from_text("200") == 200
    assert limit_from_text("2000") == 2000
    assert limit_from_text(" 350 ") == 350
    assert limit_from_text(5000) == 5000
    assert limit_from_text("10000") == 10_000


def test_anything_else_means_the_default_never_less_and_never_no_limit():
    for raw in NOT_A_LIMIT:
        assert limit_from_text(raw) == 200, repr(raw)


def test_settings_reads_the_variable_and_leaves_its_meaning_to_this_module():
    """One reader of the text, so two parsers cannot drift; and the name the
    environment uses is the name every doc gives."""
    source = inspect.getsource(project_settings)
    assert 'API_RATE_LIMIT_PER_MINUTE = os.getenv("API_RATE_LIMIT_PER_MINUTE", "")' in source
    assert "_rate_limit_per_minute" not in source


def test_the_limit_in_force_follows_the_setting_through_the_same_rule():
    for raw in NOT_A_LIMIT:
        with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
            assert rate_limit.per_minute() == 200, repr(raw)
    for raw, limit in (("2000", 2000), (2000, 2000), ("200", 200), ("10000", 10_000)):
        with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
            assert rate_limit.per_minute() == limit, repr(raw)


def test_the_limiter_enforces_the_limit_in_force():
    with override_settings(API_RATE_LIMIT_PER_MINUTE="250"):
        cache = _FakeCache()
        responses = _send(251, cache)
    assert _statuses(responses) == [200] * 250 + [429]
    refused = responses[-1]
    assert refused["Retry-After"] == "60"
    assert json.loads(refused.content)["retry_after"] == 60
    # The count is kept for one window from the address's first request.
    assert cache.timeouts == {"ratelimit:203.0.113.7": 60}


def test_one_address_does_not_use_up_anothers():
    with override_settings(API_RATE_LIMIT_PER_MINUTE=""):
        cache = _FakeCache()
        assert _statuses(_send(201, cache, address="203.0.113.7"))[-2:] == [200, 429]
        assert _statuses(_send(1, cache, address="203.0.113.8")) == [200]


def test_the_exempt_paths_are_still_not_counted():
    with override_settings(API_RATE_LIMIT_PER_MINUTE=""):
        cache = _FakeCache()
        for path in ("/api/upload/init", "/api/photos/abc/preview", "/api/render-status/abc/",
                     "/api/jobs/abc/download/", "/api/health", "/api/icons/mdi/heart.svg",
                     "/api/orientation/detect"):
            assert _statuses(_send(300, cache, path=path)) == [200] * 300, path
        assert cache.counts == {}
        assert _statuses(_send(201, cache))[-2:] == [200, 429]


def test_a_big_pick_does_not_starve_its_own_autosave():
    """Every picked photo asks /api/orientation/detect once; 160 of them in a
    minute (production, 2026-12-05) used up the address's 200 and the
    autosave and later checks were refused. The checks are not counted here
    (the view caps them per key and order); other requests still are."""
    with override_settings(API_RATE_LIMIT_PER_MINUTE=""):
        cache = _FakeCache()
        assert _statuses(_send(400, cache, path="/api/orientation/detect")) == [200] * 400
        assert _statuses(_send(5, cache, path="/api/canvas-state/PE-1/")) == [200] * 5
        assert _statuses(_send(200, cache))[-1] == 429


def test_the_default_refuses_what_a_raised_limit_lets_through():
    """A run of 300 requests in one window from the one address a stack
    without an edge server sees: refused past 200, let through at 2000."""
    with override_settings(API_RATE_LIMIT_PER_MINUTE=""):
        statuses = _statuses(_send(300, _FakeCache()))
    assert statuses == [200] * 200 + [429] * 100
    with override_settings(API_RATE_LIMIT_PER_MINUTE="2000"):
        assert _statuses(_send(300, _FakeCache())) == [200] * 300


def test_a_too_small_or_too_large_value_changes_nothing():
    for raw in ("20", "999999999999"):
        with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
            assert _statuses(_send(201, _FakeCache()))[-2:] == [200, 429], raw


def test_start_up_says_nothing_for_the_default():
    for raw in (None, "", "   ", "200", 200):
        with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
            assert rate_limit.startup_note() is None, repr(raw)


def test_start_up_says_when_the_limit_is_raised():
    for raw in ("2000", " 2000 ", 2000):
        with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
            note = rate_limit.startup_note()
        assert note and "2000 requests a minute" in note and "not the default 200" in note, repr(raw)


def test_start_up_says_when_a_value_was_not_used():
    for raw in ("20", "999999999999", "lots", "1.5"):
        with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
            note = rate_limit.startup_note()
        assert note and "is not a whole number from 200 to 10000" in note, raw
        assert "stays at 200" in note, raw
    with override_settings(API_RATE_LIMIT_PER_MINUTE="x" * 500):
        assert len(rate_limit.startup_note()) < 220


if __name__ == "__main__":
    passed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            passed += 1
            print(f"  ok  {name}")
    print(f"\n{passed} rate-limit tests passed")
