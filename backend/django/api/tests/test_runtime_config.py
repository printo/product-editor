"""
GET /api/config publishes `serverPhotoCopies`, the kill switch for keeping a
server copy of each photo as it is added (frontend lib/server-copy.ts).

Switching it is an environment change and a backend restart, so what the
browser is told must follow the setting, and the response must stay
cacheable for a short while without ever carrying anything else sensitive.
"""
from django.test import Client, TestCase, override_settings


class RuntimeConfigPhotoCopiesTest(TestCase):

    def _config(self):
        res = Client().get('/api/config')
        self.assertEqual(res.status_code, 200)
        return res

    def test_each_mode_reaches_the_browser(self):
        for mode in ('webkit', 'all', 'off'):
            with override_settings(SERVER_PHOTO_COPIES=mode):
                self.assertEqual(self._config().json()['serverPhotoCopies'], mode)

    def test_the_default_is_the_narrow_one(self):
        from django.conf import settings
        with override_settings():
            del settings.SERVER_PHOTO_COPIES
            self.assertEqual(self._config().json()['serverPhotoCopies'], 'webkit')

    def test_orientation_mode_is_still_published(self):
        with override_settings(AUTO_ORIENTATION_MODE='off'):
            self.assertEqual(self._config().json()['autoOrientationMode'], 'off')

    def test_the_answer_may_be_cached_briefly_and_is_public(self):
        self.assertIn('max-age=30', self._config()['Cache-Control'])

    def test_only_these_settings_are_published(self):
        self.assertEqual(set(self._config().json()),
                         {'autoOrientationMode', 'serverPhotoCopies', 'curvedText', 'maxLayoutMegapixels'})

    def test_curved_text_follows_its_setting_and_is_off_by_default(self):
        for mode in ('off', 'vector', 'all'):
            with override_settings(CURVED_TEXT=mode):
                self.assertEqual(self._config().json()['curvedText'], mode)
        from django.conf import settings
        with override_settings():
            del settings.CURVED_TEXT
            self.assertEqual(self._config().json()['curvedText'], 'off')
