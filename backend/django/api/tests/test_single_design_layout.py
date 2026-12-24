"""`singleDesign`: one design per order, whatever quantity the session carries."""
import json
import uuid
from datetime import timedelta

from django.utils import timezone
from rest_framework.test import APITestCase

from api.models import APIKey, EmbedSession, LayoutCatalogue, RenderJob, UploadedFile
from api.views import invalidate_layout_caches

NAME = "zz_badge"
CANVAS = {"width": 600, "height": 600, "widthMm": 50.8, "heightMm": 50.8}
FRAME = {"x": 0, "y": 0, "width": 1, "height": 1}


class SingleDesignLayoutTest(APITestCase):
    def setUp(self):
        self.key = APIKey.objects.create(key="badge-key", name="badge", is_ops_team=True, can_generate_layouts=True)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer badge-key")
        self.addCleanup(invalidate_layout_caches, NAME)

    def _save(self, **extra):
        layout = {"name": NAME, "canvas": CANVAS, "frames": [FRAME], **extra}
        response = self.client.post(f"/api/ops/layouts/{NAME}", {"layout_data": json.dumps(layout)})
        self.assertEqual(response.status_code, 200, response.data)
        return LayoutCatalogue.objects.get(name=NAME).definition

    def _submit(self, designs, qty=5, one_card=False):
        if qty is not None:
            EmbedSession.objects.create(order_id="BADGE-1", api_key=self.key, qty=qty,
                                        expires_at=timezone.now() + timedelta(hours=1))
        canvases = []
        for index in range(designs):
            upload_id = uuid.uuid4()
            UploadedFile.objects.create(
                api_key=self.key, order_id="BADGE-1", upload_session_id=upload_id,
                file_path=f"/tmp/badge-{upload_id}.png", original_filename="a.png", file_size_bytes=1,
            )
            canvases.append({"canvas_index": index, "surface_key": "default",
                             "frames": [{"frame_index": 0, "upload_id": str(upload_id)}]})
        if one_card:
            frames = [{**c["frames"][0], "frame_index": i} for i, c in enumerate(canvases)]
            canvases = [{**canvases[0], "frames": frames}]
        return self.client.post("/api/editor/render", {
            "layout_name": NAME, "order_id": "BADGE-1", "canvases": canvases,
        }, format="json")

    def test_the_setting_survives_a_save_that_does_not_send_it(self):
        self.assertTrue(self._save(singleDesign=True)["singleDesign"])
        self.assertTrue(self._save()["singleDesign"])
        self.assertNotIn("singleDesign", self._save(singleDesign=False))

    def test_it_is_not_stored_on_a_product_of_several_sides(self):
        side = {"canvas": CANVAS, "frames": [FRAME]}
        stored = self._save(type="product", singleDesign=True, surfaces=[
            {"key": "front", "label": "Front", **side}, {"key": "back", "label": "Back", **side}])
        self.assertNotIn("singleDesign", stored)

    def test_a_product_with_only_one_side_can_carry_it(self):
        # Made in multi-surface mode but with one side (the laptop sleeve): the
        # quantity rule applies to it, so it took a photo for each one ordered.
        stored = self._save(type="product", singleDesign=True, surfaces=[
            {"key": "front", "label": "Front", "canvas": CANVAS, "frames": [FRAME]}])
        self.assertTrue(stored["singleDesign"])
        self.assertEqual(self._submit(1).status_code, 202)
        self.assertEqual(self._submit(2).status_code, 400)

    def test_one_design_for_five_is_accepted_with_no_shortfall_reported(self):
        self._save(singleDesign=True)
        response = self._submit(1)
        self.assertEqual(response.status_code, 202, response.data)
        self.assertIsNone(RenderJob.objects.get(id=response.data["job_id"]).render_state["qty_summary"])

    def test_without_it_the_quantity_counts_sheets_of_several_photos(self):
        self._save(frames=[FRAME, FRAME, FRAME])
        response = self._submit(3, qty=1, one_card=True)
        self.assertEqual(response.status_code, 202, response.data)
        summary = RenderJob.objects.get(id=response.data["job_id"]).render_state["qty_summary"]
        self.assertEqual((summary["ordered_qty"], summary["shortfall"]), (3, 0))
        self.assertEqual(self._submit(4, qty=1, one_card=True).status_code, 400)

    def test_a_second_design_is_refused_with_or_without_a_quantity(self):
        self._save(singleDesign=True)
        for qty in (None, 5):
            response = self._submit(2, qty=qty)
            self.assertEqual(response.status_code, 400, response.data)
            self.assertIn("one design per order", response.data["detail"])

    def test_extra_photos_inside_one_design_are_refused(self):
        self._save(singleDesign=True)
        response = self._submit(5, one_card=True)
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("one design per order", response.data["detail"])

    def test_an_ordinary_layout_still_takes_a_design_for_each_piece(self):
        self._save()
        response = self._submit(5)
        self.assertEqual(response.status_code, 202, response.data)
        summary = RenderJob.objects.get(id=response.data["job_id"]).render_state["qty_summary"]
        self.assertEqual((summary["ordered_qty"], summary["placed_photos"]), (5, 5))
