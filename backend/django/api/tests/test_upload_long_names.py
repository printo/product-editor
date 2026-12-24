"""
A photo with a very long file name is stored like any other.

A disk refuses a name over 255 BYTES, and an Indian-script letter takes three,
so a name a phone or laptop accepts could fail every upload attempt.

Needs Postgres and the real cache, like the rest of api/tests/.
"""
import io
import os
import shutil
import tempfile
import uuid
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from PIL import Image

from api.models import APIKey, LayoutCatalogue, UploadedFile

LONG_ENGLISH = 'a' * 251 + '.jpg'
LONG_TAMIL = 'பிறந்தநாள் ' * 10 + '.jpg'
HOST = 'files.example.com'


def _jpeg():
    buf = io.BytesIO()
    Image.new('RGB', (120, 80), (30, 120, 200)).save(buf, format='JPEG')
    return buf.getvalue()


class LongNamesTest(TestCase):

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix='pe-long-names-test-')
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        uploads_dir = os.path.join(self.root, 'uploads')
        os.makedirs(uploads_dir)
        override = override_settings(UPLOADS_DIR=uploads_dir)
        override.enable()
        self.addCleanup(override.disable)
        self.client = Client()
        self.key = APIKey.objects.create(name='long-names-test', key='test-long-names-key', allowed_photo_hosts=HOST)
        self.order = f'JOB-{uuid.uuid4().hex[:8]}'  # the per-order counters live in the real cache
        self.headers = {'HTTP_AUTHORIZATION': f'Bearer {self.key.key}', 'HTTP_X_ORDER_ID': self.order}

    def _chunked(self, name):
        body = _jpeg()
        started = self.client.post(
            '/api/upload/init', {'filename': name, 'file_size': len(body), 'total_chunks': 1},
            content_type='application/json', **self.headers,
        )
        self.assertEqual(started.status_code, 201, started.content)
        upload_id = started.json()['upload_id']
        self.client.put(
            f'/api/upload/{upload_id}/chunk?index=0', body,
            content_type='application/octet-stream', **self.headers,
        )
        return self.client.post(
            f'/api/upload/{upload_id}/complete', {}, content_type='application/json', **self.headers,
        )

    def _assert_stored(self, extension='.jpg'):
        row = UploadedFile.objects.get(order_id=self.order)
        self.assertTrue(os.path.isfile(row.file_path))
        self.assertTrue(row.file_path.endswith(extension))
        self.assertTrue(row.original_filename.endswith(extension))
        self.assertLessEqual(len(os.path.basename(row.file_path).encode()), 255)
        # This one names the photo inside the uploads ZIP, unpacked onto a disk too.
        self.assertLessEqual(len(row.original_filename.encode()), 240)
        return row

    def test_a_long_english_name_uploads(self):
        res = self._chunked(LONG_ENGLISH)
        self.assertEqual(res.status_code, 201, res.content)
        self._assert_stored()

    def test_a_long_tamil_name_uploads(self):
        res = self._chunked(LONG_TAMIL)
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(self._assert_stored().original_filename.startswith('பிறந்தநாள்'))

    def test_an_ordinary_name_is_kept_as_it_is(self):
        self.assertEqual(self._chunked('IMG 1234 (1).JPG').status_code, 201)
        self.assertEqual(self._assert_stored('.JPG').original_filename, 'IMG 1234 (1).JPG')

    def test_a_name_that_is_only_an_extension_still_uploads(self):
        self.assertEqual(self._chunked('.jpg').status_code, 201)

    def test_a_name_with_folders_stays_in_the_orders_folder(self):
        self.assertEqual(self._chunked('../../up/photo.jpg').status_code, 201)
        self.assertIn(f'{os.sep}{self.order}{os.sep}', self._assert_stored().file_path)

    def test_a_long_tamil_name_fetched_by_link_is_stored(self):
        def fetch(_url, *, dest_path, **_kwargs):
            with open(dest_path, 'wb') as out:
                return out.write(_jpeg())

        with mock.patch('services.photo_fetch.fetch_photo', side_effect=fetch):
            res = self.client.post(
                '/api/upload/from-url', {'url': f'https://{HOST}/a.jpg', 'filename': LONG_TAMIL},
                content_type='application/json', **self.headers,
            )
        self.assertEqual(res.status_code, 201, res.content)
        self._assert_stored()

    def test_a_long_name_through_the_direct_api_is_stored(self):
        LayoutCatalogue.objects.create(name='long_names_test', definition={
            'canvas': {'width': 600, 'height': 400},
            'frames': [{'x': 0, 'y': 0, 'width': 1, 'height': 1}],
        })
        with mock.patch('api.render_submission.RenderSubmissionService.submit', return_value={'job_id': 'x'}):
            res = self.client.post('/api/layout/generate', {
                'layout': 'long_names_test', 'order_id': self.order, 'async': 'true',
                'images': SimpleUploadedFile(LONG_TAMIL, _jpeg(), content_type='image/jpeg'),
            }, **self.headers)
        self.assertEqual(res.status_code, 202, res.content)
        self._assert_stored()
