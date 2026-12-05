"""API_RATE_LIMIT_PER_MINUTE, end to end: the limiter refuses on the request
after the limit in force, through the real middleware stack and the real
cache, and the ops monitor says what that limit is. Needs Redis (the counter)
and Postgres (the ops key), which is why it sits here and not in
services/tests/, where the parser and the limiter's arithmetic are pinned.

Every test sets the limit itself, so the result does not turn on what the
container it runs in was started with."""
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings

from api.models import APIKey


class _NoWorkers:
    """Celery's inspector when no worker answers, without asking the broker."""

    def active(self):
        return None

    def reserved(self):
        return None

    def stats(self):
        return None


class RateLimitSettingTest(TestCase):
    def setUp(self):
        cache.clear()
        self.ops = APIKey.objects.create(name='rate-test-ops', key='rate-test-key-ops', is_ops_team=True)
        self.partner = APIKey.objects.create(name='rate-test-partner', key='rate-test-key-partner')

    def tearDown(self):
        cache.clear()

    def _config(self, address):
        return self.client.get('/api/config', REMOTE_ADDR=address)

    def _monitor(self, key):
        with mock.patch('celery.app.control.Control.inspect', return_value=_NoWorkers()):
            return self.client.get('/api/celery/monitor/', HTTP_AUTHORIZATION=f'Bearer {key.key}')

    @override_settings(API_RATE_LIMIT_PER_MINUTE='')
    def test_unset_the_request_after_200_is_refused(self):
        for _ in range(200):
            self.assertNotEqual(self._config('203.0.113.50').status_code, 429)
        refused = self._config('203.0.113.50')
        self.assertEqual(refused.status_code, 429)
        self.assertEqual(refused['Retry-After'], '60')
        # Another address has its own count.
        self.assertNotEqual(self._config('203.0.113.51').status_code, 429)

    @override_settings(API_RATE_LIMIT_PER_MINUTE='2000')
    def test_a_raised_limit_lets_a_burst_through(self):
        for _ in range(250):
            self.assertNotEqual(self._config('203.0.113.52').status_code, 429)

    @override_settings(API_RATE_LIMIT_PER_MINUTE='20')
    def test_the_setting_cannot_lower_the_limit(self):
        for _ in range(200):
            self.assertNotEqual(self._config('203.0.113.53').status_code, 429)
        self.assertEqual(self._config('203.0.113.53').status_code, 429)

    @override_settings(API_RATE_LIMIT_PER_MINUTE='999999999999')
    def test_the_setting_cannot_switch_the_limit_off(self):
        for _ in range(200):
            self._config('203.0.113.54')
        self.assertEqual(self._config('203.0.113.54').status_code, 429)

    @override_settings(API_RATE_LIMIT_PER_MINUTE='2000')
    def test_the_monitor_reports_the_limit_in_force(self):
        res = self._monitor(self.ops)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['rate_limit'], {'per_minute': 2000, 'window_seconds': 60})

    def test_the_monitor_reports_the_default_for_a_value_that_was_not_used(self):
        for raw in ('lots', '20', '999999999999', ''):
            with override_settings(API_RATE_LIMIT_PER_MINUTE=raw):
                self.assertEqual(self._monitor(self.ops).json()['rate_limit']['per_minute'], 200, raw)

    def test_the_monitor_stays_ops_only(self):
        self.assertEqual(self._monitor(self.partner).status_code, 403)
