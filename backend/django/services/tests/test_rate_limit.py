"""
The API's per-address request limit is a setting with a default that a typo
cannot break.

Until 2026-12-05 the limit was a constant in the middleware: 200 requests a
minute per client address. That is right behind nginx, which tells customers
apart, and wrong for a stack with no edge server, where every visitor shares
one address. The browser suite (frontend/nextjs/e2e) grew to 54 checks that
day, made 223 requests in one minute, and its last checks were refused with
429 although nothing they check was broken.

So the number is `API_RATE_LIMIT_PER_MINUTE` now. Three things must hold:

  * Production is unchanged: with nothing set the limit is 200.
  * A mistyped value never switches the limit off and never stops the site
    from starting; it means the default.
  * The limiter enforces whatever is in force, per address, and still leaves
    the exempt paths uncounted.

No database: the cache is a stand-in.

Run stand-alone:
    docker compose run --rm --entrypoint /opt/venv/bin/python backend \
        -m services.tests.test_rate_limit
"""
from __future__ import annotations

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
from services.rate_limit import DEFAULT_PER_MINUTE, WINDOW_SECONDS, limit_from_text  # noqa: E402

TYPOS = [None, "", "   ", "abc", "0", "-5", "1.5", "2e3", "nan", "inf", "200 a minute", True, False]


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


def test_the_default_is_200_a_minute():
    assert DEFAULT_PER_MINUTE == 200
    assert WINDOW_SECONDS == 60
    assert RateLimitMiddleware.RATE_LIMIT == 200
    assert RateLimitMiddleware.WINDOW_SECONDS == 60
    assert limit_from_text(None) == 200


def test_a_readable_number_is_used():
    assert limit_from_text("2000") == 2000
    assert limit_from_text(" 350 ") == 350
    assert limit_from_text("1") == 1
    assert limit_from_text(5000) == 5000


def test_a_typo_means_the_default_and_never_no_limit():
    for typo in TYPOS:
        assert limit_from_text(typo) == 200, repr(typo)


def test_settings_carries_the_same_rule():
    """settings.py has its own copy of the parser (it must not import the
    services package while Django is starting); the two must not drift."""
    for raw in TYPOS + ["2000", " 350 ", "1", 5000, "200"]:
        assert project_settings._rate_limit_per_minute(raw) == limit_from_text(raw), repr(raw)


def test_an_unreadable_setting_still_limits():
    for bad in ("lots", 0, -1, None, 2.5, True):
        with override_settings(API_RATE_LIMIT_PER_MINUTE=bad):
            assert rate_limit.per_minute() == 200, repr(bad)
    with override_settings(API_RATE_LIMIT_PER_MINUTE=2000):
        assert rate_limit.per_minute() == 2000


def test_the_limiter_enforces_the_setting_in_force():
    with override_settings(API_RATE_LIMIT_PER_MINUTE=3):
        cache = _FakeCache()
        responses = _send(4, cache)
    assert _statuses(responses) == [200, 200, 200, 429]
    refused = responses[-1]
    assert refused["Retry-After"] == "60"
    assert json.loads(refused.content)["retry_after"] == 60
    # The count is kept for one window from the address's first request.
    assert cache.timeouts == {"ratelimit:203.0.113.7": 60}


def test_one_address_does_not_use_up_anothers():
    with override_settings(API_RATE_LIMIT_PER_MINUTE=2):
        cache = _FakeCache()
        assert _statuses(_send(3, cache, address="203.0.113.7")) == [200, 200, 429]
        assert _statuses(_send(1, cache, address="203.0.113.8")) == [200]


def test_the_exempt_paths_are_still_not_counted():
    with override_settings(API_RATE_LIMIT_PER_MINUTE=1):
        cache = _FakeCache()
        for path in ("/api/upload/init", "/api/photos/abc/preview", "/api/render-status/abc/",
                     "/api/jobs/abc/download/", "/api/health", "/api/icons/mdi/heart.svg"):
            assert _statuses(_send(5, cache, path=path)) == [200] * 5, path
        assert cache.counts == {}
        assert _statuses(_send(2, cache)) == [200, 429]


def test_the_default_refuses_what_a_raised_limit_lets_through():
    """The run that prompted the setting: 223 requests in a minute from the
    one address a stack without an edge server sees."""
    with override_settings(API_RATE_LIMIT_PER_MINUTE=200):
        statuses = _statuses(_send(223, _FakeCache()))
    assert statuses[:200] == [200] * 200
    assert statuses[200:] == [429] * 23
    with override_settings(API_RATE_LIMIT_PER_MINUTE=2000):
        assert _statuses(_send(223, _FakeCache())) == [200] * 223


if __name__ == "__main__":
    passed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            passed += 1
            print(f"  ok  {name}")
    print(f"\n{passed} rate-limit tests passed")
