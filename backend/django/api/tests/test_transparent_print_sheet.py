"""`printSheet.background: 'transparent'` at the save and at the submit.

A product printed straight onto its material (a bag, a shirt) prints on a
see-through PNG. The layout save stores the setting only on a generic layout,
and a PDF, which cannot be see-through, is refused for such a layout before
anything is stored or queued.

Run with: docker compose exec backend python manage.py test api.tests.test_transparent_print_sheet
"""
import io
import json
import os
import shutil
import tempfile
import zipfile
from datetime import timedelta

from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image

from api.models import APIKey, CanvasData, LayoutCatalogue, RenderJob
from api.views import invalidate_layout_caches
from api.views.render import PDF_REFUSED_ON_TRANSPARENT

CANVAS = {'width': 236, 'height': 295, 'widthMm': 20, 'heightMm': 25, 'dpi': 300}
FRAME = {'id': 'a', 'x': 0.1, 'y': 0.1, 'width': 0.8, 'height': 0.8}
CLEAR = 'zz_clear_sheet'
WHITE = 'zz_white_sheet'
TRANSPARENT = {'mode': 'bleed', 'background': 'transparent'}


class SaveTest(TestCase):
    def setUp(self):
        self.ops = APIKey.objects.create(name='clear-ops', key='clear-ops-key', is_ops_team=True)
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {self.ops.key}'}

    def tearDown(self):
        invalidate_layout_caches(CLEAR)

    def write(self, definition):
        return self.client.post(
            f'/api/ops/layouts/{CLEAR}', data={'layout_data': json.dumps(definition)}, **self.auth,
        )

    def stored(self):
        return LayoutCatalogue.objects.get(name=CLEAR).definition

    def test_the_setting_is_stored_beside_the_mode(self):
        res = self.write({'name': CLEAR, 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': TRANSPARENT})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.stored()['printSheet'], TRANSPARENT)

    def test_white_is_what_a_layout_already_prints_and_stores_nothing_new(self):
        res = self.write({
            'name': CLEAR, 'canvas': CANVAS, 'frames': [FRAME],
            'printSheet': {'mode': 'bleed', 'background': 'white'},
        })
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.stored()['printSheet'], {'mode': 'bleed'})

    def test_an_unknown_background_is_refused(self):
        res = self.write({
            'name': CLEAR, 'canvas': CANVAS, 'frames': [FRAME],
            'printSheet': {'mode': 'bleed', 'background': 'black'},
        })
        self.assertEqual(res.status_code, 400, res.content)
        self.assertIn('background', res.json()['detail'])

    def test_each_side_of_a_product_keeps_its_own(self):
        res = self.write({'name': CLEAR, 'type': 'product', 'surfaces': [
            {'key': 'front', 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': TRANSPARENT},
            {'key': 'back', 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': {'mode': 'canvas'}},
        ]})
        self.assertEqual(res.status_code, 200, res.content)
        sheets = {s['key']: s['printSheet'] for s in self.stored()['surfaces']}
        self.assertEqual(sheets, {'front': TRANSPARENT, 'back': {'mode': 'canvas'}})


class SubmitTest(TestCase):
    def setUp(self):
        self.key = APIKey.objects.create(name='clear-partner', key='clear-partner-key')
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {self.key.key}'}
        for name, sheet in ((CLEAR, TRANSPARENT), (WHITE, {'mode': 'bleed'})):
            invalidate_layout_caches(name)
            LayoutCatalogue.objects.create(
                name=name, definition={'name': name, 'canvas': CANVAS, 'frames': [FRAME], 'printSheet': sheet},
            )

    def tearDown(self):
        invalidate_layout_caches(CLEAR)
        invalidate_layout_caches(WHITE)

    def submit(self, layout, export_format):
        body = {'layout_name': layout, 'order_id': 'ZZ-clear-1', 'export_format': export_format, 'canvases': [
            {'canvas_index': 0, 'frames': [{'frame_index': 0, 'upload_id': '00000000-0000-4000-8000-000000000001'}]},
        ]}
        return self.client.post('/api/editor/render', data=json.dumps(body), content_type='application/json', **self.auth)

    def test_a_pdf_is_refused_before_anything_is_stored_or_queued(self):
        res = self.submit(CLEAR, 'pdf')
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.json()['detail'], PDF_REFUSED_ON_TRANSPARENT)
        self.assertFalse(RenderJob.objects.exists())
        self.assertFalse(CanvasData.objects.filter(order_id='ZZ-clear-1').exists())

    def test_a_png_is_not_refused_for_being_see_through(self):
        res = self.submit(CLEAR, 'png')
        self.assertNotEqual(res.json().get('detail'), PDF_REFUSED_ON_TRANSPARENT)

    def test_a_pdf_of_a_layout_that_prints_on_white_is_not_refused(self):
        res = self.submit(WHITE, 'pdf')
        self.assertNotEqual(res.json().get('detail'), PDF_REFUSED_ON_TRANSPARENT)

    def test_the_direct_api_refuses_a_pdf_too(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        import io
        from PIL import Image
        buf = io.BytesIO()
        Image.new('RGB', (200, 250), (200, 30, 30)).save(buf, 'PNG')
        photo = SimpleUploadedFile('p.png', buf.getvalue(), content_type='image/png')
        res = self.client.post(
            '/api/layout/generate',
            data={'layout': CLEAR, 'images': [photo], 'export_format': 'pdf', 'order_id': 'ZZ-clear-2'},
            **self.auth,
        )
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.json()['detail'], PDF_REFUSED_ON_TRANSPARENT)


class FallbackMockTest(TestCase):
    """The download rebuilds a mock from the print file when a job has no
    `_preview.jpg` beside it. A see-through print must come out on white:
    a bare `convert('RGB')` made every transparent pixel black."""

    def setUp(self):
        self.exports = tempfile.mkdtemp(prefix='pe-clear-dl-')
        self.addCleanup(shutil.rmtree, self.exports, ignore_errors=True)
        override = override_settings(EXPORTS_DIR=self.exports)
        override.enable()
        self.addCleanup(override.disable)
        self.key = APIKey.objects.create(name='clear-dl', key='clear-dl-key')
        self.auth = {'HTTP_AUTHORIZATION': f'Bearer {self.key.key}'}

    def _job_with(self, image):
        canvas = CanvasData.objects.create(
            order_id=f'ZZ-clear-dl-{CanvasData.objects.count()}', api_key=self.key, layout_name=CLEAR,
            image_paths=[], render_state={}, expires_at=timezone.now() + timedelta(days=3),
        )
        job = RenderJob.objects.create(canvas_data=canvas, queue_name='standard', status='completed')
        job_dir = os.path.join(self.exports, str(job.id))
        os.makedirs(job_dir)
        out = os.path.join(job_dir, 'tote_1.png')
        image.save(out)
        job.output_paths = [out]
        job.save()
        return job

    def _mock(self, job):
        res = self.client.get(f'/api/jobs/{job.id}/download/?content=mock', **self.auth)
        self.assertEqual(res.status_code, 200, getattr(res, 'content', b'')[:200])
        archive = zipfile.ZipFile(io.BytesIO(b''.join(res.streaming_content)))
        (name,) = [n for n in archive.namelist() if n.lower().endswith('.jpg')]
        return Image.open(io.BytesIO(archive.read(name))).convert('RGB')

    @staticmethod
    def _near(pixel, colour, tol=12):
        return all(abs(a - b) <= tol for a, b in zip(pixel, colour))

    def test_a_see_through_print_is_rebuilt_on_white_not_black(self):
        sheet = Image.new('RGBA', (200, 200), (0, 0, 0, 0))
        sheet.paste((255, 0, 0, 255), (60, 60, 140, 140))
        mock_img = self._mock(self._job_with(sheet))
        self.assertTrue(self._near(mock_img.getpixel((10, 10)), (255, 255, 255)), mock_img.getpixel((10, 10)))
        self.assertTrue(self._near(mock_img.getpixel((100, 100)), (255, 0, 0), 30), mock_img.getpixel((100, 100)))

    def test_an_ordinary_print_is_rebuilt_as_it_always_was(self):
        sheet = Image.new('RGB', (200, 200), (255, 255, 255))
        sheet.paste((0, 0, 255), (60, 60, 140, 140))
        mock_img = self._mock(self._job_with(sheet))
        self.assertTrue(self._near(mock_img.getpixel((10, 10)), (255, 255, 255)))
        self.assertTrue(self._near(mock_img.getpixel((100, 100)), (0, 0, 255), 30))
