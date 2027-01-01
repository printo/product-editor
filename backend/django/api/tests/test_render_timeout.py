"""A render that runs out of time fails once, cleanly. Needs Postgres, like the rest of api/tests/."""
import os
import shutil
import tempfile
from datetime import timedelta
from unittest import mock

from celery.exceptions import SoftTimeLimitExceeded
from django.test import TestCase, override_settings
from django.utils import timezone

from api.models import APIKey, CanvasData, LayoutCatalogue, RenderJob
from api.tasks import render_canvas_task


class RenderTimeoutTest(TestCase):

    def test_the_job_fails_the_caller_is_told_and_partial_files_go(self):
        exports = tempfile.mkdtemp(prefix='timeout-')
        self.addCleanup(shutil.rmtree, exports, True)
        key = APIKey.objects.create(name='timeout', key='timeout-key')
        LayoutCatalogue.objects.create(name='slow', definition={'name': 'slow'})
        canvas = CanvasData.objects.create(
            order_id='ORD-SLOW', api_key=key, layout_name='slow',
            callback_url='https://hook.example.com/cb', expires_at=timezone.now() + timedelta(days=3),
        )
        job = RenderJob.objects.create(canvas_data=canvas, queue_name='standard')
        job_dir = os.path.join(exports, str(job.id))

        def run_out_of_time(*args, **kwargs):
            open(os.path.join(job_dir, 'first_page.png'), 'wb').close()
            raise SoftTimeLimitExceeded()

        with override_settings(EXPORTS_DIR=exports), \
                mock.patch('api.tasks._free_space_mb', return_value=10_000), \
                mock.patch('layout_engine.engine.LayoutEngine.generate', side_effect=run_out_of_time), \
                mock.patch('api.tasks.notify_caller_render_failed_task.apply_async') as notify:
            render_canvas_task.run(str(canvas.id), str(job.id))

        job.refresh_from_db()
        self.assertEqual((job.status, job.error_message), ('failed', 'Render timed out after 570s'))
        notify.assert_called_once()
        self.assertFalse(os.path.exists(job_dir))
