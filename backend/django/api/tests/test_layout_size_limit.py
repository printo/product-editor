"""A canvas too large for the print engine is refused when ops save the layout.

The engine draws a canvas whole in the worker's memory. A worker that runs out
is killed by the kernel, the job stays in `processing` and no failure webhook
goes out, so the size has to be stopped at the save.

Run with: docker compose exec backend python manage.py test api.tests.test_layout_size_limit
"""
import json

from django.test import TestCase, override_settings

from api.models import APIKey, LayoutCatalogue

SMALL = {'width': 1200, 'height': 1800, 'widthMm': 101.6, 'heightMm': 152.4, 'dpi': 300}
HUGE = {'width': 9900, 'height': 12900, 'widthMm': 838.2, 'heightMm': 1092.2, 'dpi': 300}
FRAME = {'id': 'a', 'x': 0, 'y': 0, 'width': 1, 'height': 1}
NAME = 'zz_size_limit'


class LayoutSizeLimitTest(TestCase):
    def setUp(self):
        self.ops = APIKey.objects.create(name='size-ops', key='size-ops-key', is_ops_team=True)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {self.ops.key}'}

    def write(self, definition):
        return self.client.post(
            f'/api/ops/layouts/{NAME}', data={'layout_data': json.dumps({'name': NAME, **definition})}, **self.auth,
        )

    def test_a_canvas_over_the_limit_is_refused_with_its_size(self):
        res = self.write({'canvas': HUGE, 'frames': [FRAME]})
        self.assertEqual(res.status_code, 400, res.content)
        detail = res.json()['detail']
        self.assertIn('9900 x 12900 px', detail)
        self.assertIn('127.7 million pixels', detail)
        self.assertIn('70 million pixels', detail)
        self.assertIn('the largest that fits is about', detail)
        self.assertNotIn('MAX_LAYOUT_MEGAPIXELS', detail)
        self.assertFalse(LayoutCatalogue.objects.filter(name=NAME).exists())

    def test_an_ordinary_layout_saves(self):
        self.assertEqual(self.write({'canvas': SMALL, 'frames': [FRAME]}).status_code, 200)

    def test_one_oversized_side_of_a_product_is_named(self):
        res = self.write({'type': 'product', 'surfaces': [
            {'key': 'front', 'canvas': SMALL, 'frames': [FRAME]},
            {'key': 'back', 'canvas': HUGE, 'frames': [FRAME]},
        ]})
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn("Side 'back'", res.json()['detail'])
        self.assertNotIn("'front'", res.json()['detail'])

    @override_settings(MAX_LAYOUT_MEGAPIXELS=200)
    def test_the_limit_follows_the_setting(self):
        self.assertEqual(self.write({'canvas': HUGE, 'frames': [FRAME]}).status_code, 200)

    @override_settings(MAX_LAYOUT_MEGAPIXELS=0)
    def test_zero_switches_the_check_off(self):
        self.assertEqual(self.write({'canvas': HUGE, 'frames': [FRAME]}).status_code, 200)

    def test_a_layout_stored_before_the_limit_is_refused_only_when_saved_again(self):
        LayoutCatalogue.objects.create(name=NAME, definition={'name': NAME, 'canvas': HUGE, 'frames': [FRAME]})
        self.assertTrue(LayoutCatalogue.objects.filter(name=NAME, is_deprecated=False).exists())
        self.assertEqual(self.write({'canvas': HUGE, 'frames': [FRAME]}).status_code, 400)
        self.assertEqual(self.write({'canvas': SMALL, 'frames': [FRAME]}).status_code, 200)
