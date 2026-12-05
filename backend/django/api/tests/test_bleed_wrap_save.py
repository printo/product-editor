"""`printSheet.bleedFill: 'blur'` at the layout save.

A print that wraps (a canvas stretched over a bar) holds the photo to the print
area and fills its bleed with a blurred mirror of the edge. The save stores the
setting only when it is 'blur', per side, and refuses it together with a
transparent background, which takes no fill at all.

Run with: docker compose exec backend python manage.py test api.tests.test_bleed_wrap_save
"""
import json

from django.test import TestCase

from api.models import APIKey, LayoutCatalogue
from api.views import invalidate_layout_caches

CANVAS = {'width': 1417, 'height': 2008, 'widthMm': 120, 'heightMm': 170, 'dpi': 300}
FRAME = {'id': 'a', 'x': 0, 'y': 0, 'width': 1, 'height': 1, 'xMm': 10, 'yMm': 10, 'widthMm': 100, 'heightMm': 150,
         'bleedMm': 10}
NAME = 'zz_canvas_wrap'
WRAP = {'mode': 'bleed', 'bleedFill': 'blur'}


class BleedWrapSaveTest(TestCase):
    def setUp(self):
        self.ops = APIKey.objects.create(name='wrap-ops', key='wrap-ops-key', is_ops_team=True)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {self.ops.key}'}

    def tearDown(self):
        invalidate_layout_caches(NAME)

    def write(self, definition):
        return self.client.post(
            f'/api/ops/layouts/{NAME}', data={'layout_data': json.dumps({'name': NAME, **definition})}, **self.auth,
        )

    def stored(self):
        return LayoutCatalogue.objects.get(name=NAME).definition

    def test_the_setting_is_stored_beside_the_mode(self):
        res = self.write({'canvas': CANVAS, 'frames': [FRAME], 'printSheet': WRAP})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.stored()['printSheet'], WRAP)

    def test_it_is_served_to_the_editor_with_the_layout(self):
        self.write({'canvas': CANVAS, 'frames': [FRAME], 'printSheet': WRAP})
        res = self.client.get(f'/api/layouts/{NAME}', **self.auth)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()['printSheet'], WRAP)

    def test_the_photo_running_into_the_bleed_is_what_a_layout_already_does_and_stores_nothing_new(self):
        res = self.write({'canvas': CANVAS, 'frames': [FRAME], 'printSheet': {'mode': 'bleed', 'bleedFill': 'photo'}})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.stored()['printSheet'], {'mode': 'bleed'})

    def test_an_unknown_fill_is_refused(self):
        res = self.write({'canvas': CANVAS, 'frames': [FRAME], 'printSheet': {'mode': 'bleed', 'bleedFill': 'mirror'}})
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn('bleedFill', res.json()['detail'])
        self.assertFalse(LayoutCatalogue.objects.filter(name=NAME).exists())

    def test_it_cannot_be_combined_with_a_transparent_background(self):
        res = self.write({'canvas': CANVAS, 'frames': [FRAME],
                          'printSheet': {'mode': 'bleed', 'bleedFill': 'blur', 'background': 'transparent'}})
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn('transparent', res.json()['detail'])

    def test_each_side_of_a_product_keeps_its_own(self):
        res = self.write({'type': 'product', 'surfaces': [
            {'key': 'panel1', 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': WRAP},
            {'key': 'panel2', 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': {'mode': 'bleed'}},
        ]})
        self.assertEqual(res.status_code, 200, res.content)
        sides = {s['key']: s['printSheet'] for s in self.stored()['surfaces']}
        self.assertEqual(sides, {'panel1': WRAP, 'panel2': {'mode': 'bleed'}})

    def test_a_refused_side_is_named(self):
        res = self.write({'type': 'product', 'surfaces': [
            {'key': 'front', 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': WRAP},
            {'key': 'back', 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': {'mode': 'bleed', 'bleedFill': 'soft'}},
        ]})
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn("Surface 'back'", res.json()['detail'])

    def test_it_cannot_be_combined_with_captions(self):
        res = self.write({'canvas': CANVAS, 'frames': [FRAME], 'printSheet': WRAP, 'frameCaptionsEnabled': True})
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn('captions', res.json()['detail'])
        self.assertFalse(LayoutCatalogue.objects.filter(name=NAME).exists())

    def test_captions_without_the_setting_still_save(self):
        res = self.write({'canvas': CANVAS, 'frames': [FRAME], 'printSheet': {'mode': 'bleed'}, 'frameCaptionsEnabled': True})
        self.assertEqual(res.status_code, 200, res.content)
