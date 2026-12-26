"""A vector layout end to end: saved, submitted with no photo, rendered to PDF."""
import json
import os
import shutil
import tempfile
import uuid
import zipfile
import base64
import io
from datetime import timedelta
from unittest.mock import patch

from django.test import override_settings
from django.utils import timezone
from PIL import Image
from rest_framework.test import APITestCase

from api.models import APIKey, CanvasData, EmbedSession, LayoutCatalogue, RenderJob, UploadedFile
from api.tasks import notify_caller_webhook_task, render_canvas_task


class VectorLayoutTest(APITestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        folders = override_settings(
            STORAGE_ROOT=self.root,
            EXPORTS_DIR=os.path.join(self.root, "exports"),
            UPLOADS_DIR=os.path.join(self.root, "uploads"),
        )
        folders.enable()
        self.addCleanup(folders.disable)
        os.makedirs(os.path.join(self.root, "exports"))
        self.key = APIKey.objects.create(key="vector-key", name="vector", is_ops_team=True, can_generate_layouts=True)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer vector-key")

    def _save(self, **extra):
        layout = {
            "name": "zz_stamp",
            "canvas": {"width": 600, "height": 300, "widthMm": 50.8, "heightMm": 25.4},
            "frames": [{"x": 0, "y": 0, "width": 1, "height": 1}],
            **extra,
        }
        response = self.client.post("/api/ops/layouts/zz_stamp", {"layout_data": json.dumps(layout)})
        self.assertEqual(response.status_code, 200, response.data)
        return LayoutCatalogue.objects.get(name="zz_stamp").definition

    def _submit(self, overlays, **body):
        return self.client.post("/api/editor/render", {
            "layout_name": "zz_stamp", "order_id": "STAMP-1",
            "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                          "frames": [{"frame_index": 0, "upload_id": None}], "overlays": overlays}], **body,
        }, format="json")

    def test_the_setting_survives_a_save_that_does_not_send_it(self):
        self.assertTrue(self._save(vectorOutput=True)["vectorOutput"])
        self.assertTrue(self._save()["vectorOutput"])
        self.assertNotIn("vectorOutput", self._save(vectorOutput=False))

    def test_a_typed_design_prints_a_pdf_with_a_preview(self):
        self._save(vectorOutput=True)
        text = {"type": "text", "text": "Printo", "color": "#cc0000", "fontSize": 60, "x": 50, "y": 50}
        response = self._submit([text])
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        # In this process: the worker's signals would close the test's connection.
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job = RenderJob.objects.get(id=response.data["job_id"])
        self.assertEqual(job.status, "completed", job.error_message)
        download = self.client.get(f"/api/jobs/{job.id}/download/")
        names = zipfile.ZipFile(io.BytesIO(b"".join(download.streaming_content))).namelist()
        self.assertEqual(sorted(n.rsplit(".", 1)[1] for n in names), ["jpg", "pdf"], names)

    def test_an_empty_design_is_refused_at_the_submit(self):
        self._save(vectorOutput=True)
        self.assertEqual(self._submit([]).status_code, 400)

    def test_a_photo_in_a_print_area_is_refused_not_left_out(self):
        self._save(vectorOutput=True)
        response = self.client.post("/api/editor/render", {
            "layout_name": "zz_stamp", "order_id": "STAMP-2",
            "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                          "frames": [{"frame_index": 0, "upload_id": "0f8fad5b-d9cb-469f-a165-70867728950e"}],
                          "overlays": [{"type": "text", "text": "a"}]}],
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("main photo", response.data["detail"])

    def test_white_text_or_a_bad_number_is_refused_at_the_submit(self):
        self._save(vectorOutput=True)
        for overlay in ({"type": "text", "text": "a", "color": "#ffffff"}, {"type": "text", "text": "a", "x": "nan"}):
            self.assertEqual(self._submit([overlay]).status_code, 400, overlay)

    def test_white_text_is_taken_where_the_product_shows_through(self):
        self._save(vectorOutput=True, printSheet={"mode": "bleed", "background": "transparent"})
        response = self._submit([{"type": "text", "text": "a", "color": "#ffffff"}])
        self.assertEqual(response.status_code, 202, response.data)
        self.assertEqual(self._submit([]).status_code, 400)

    def test_bad_items_are_refused_at_the_submit_not_in_the_worker(self):
        self._save(vectorOutput=True)
        text = {"type": "text", "text": "a"}
        for bad in (
            {"type": "sticker"}, {"type": "image", "fileId": "0f8fad5b-d9cb-469f-a165-70867728950e"},
            {**text, "fontSize": 10 ** 400}, {**text, "text": "word " * 100_000}, {"type": "shape", "svgPath": 5},
        ):
            self.assertEqual(self._submit([text, bad]).status_code, 400, str(bad)[:50])

    def test_the_refusal_says_what_is_wrong(self):
        self._save(vectorOutput=True)
        response = self._submit([{"type": "text", "text": "x" * 2001}])
        self.assertEqual(response.status_code, 400)
        self.assertIn("2000 characters", response.data["detail"])

    def test_one_blank_side_still_prints(self):
        self._save(vectorOutput=True)
        side = {"surface_key": "canvas", "frames": [{"frame_index": 0, "upload_id": None}]}
        response = self.client.post("/api/editor/render", {
            "layout_name": "zz_stamp", "order_id": "STAMP-3",
            "canvases": [{**side, "canvas_index": 0, "overlays": [{"type": "text", "text": "a"}]},
                         {**side, "canvas_index": 1, "overlays": []}],
        }, format="json")
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job.refresh_from_db()
        self.assertEqual((job.status, len(job.output_paths)), ("completed", 2), job.error_message)

    def test_an_order_quantity_does_not_apply(self):
        self._save(vectorOutput=True)
        EmbedSession.objects.create(order_id="STAMP-1", api_key=self.key, qty=5,
                                    expires_at=timezone.now() + timedelta(hours=1))
        response = self._submit([{"type": "text", "text": "a"}])
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        self.assertIsNone(job.render_state["qty_summary"])

    def test_the_webhook_offers_no_uploads_link_for_a_typed_design(self):
        self._save(vectorOutput=True)
        job = RenderJob.objects.get(id=self._submit([{"type": "text", "text": "a"}]).data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        CanvasData.objects.filter(id=job.canvas_data_id).update(callback_url="https://example.com/hook")
        with patch("services.url_safety.post_webhook_safely") as post:
            post.return_value.status_code = 200
            notify_caller_webhook_task.run(str(job.canvas_data_id), str(job.id))
        sent = json.loads(post.call_args.kwargs.get("data") or post.call_args.args[1])
        self.assertIsNone(sent["uploads_download_url"])
        self.assertEqual(sent["export_format"], "pdf")

    def test_black_or_colour_is_checked_and_kept(self):
        self.assertEqual(self._save(vectorOutput=True, vectorInk="colour")["vectorInk"], "colour")
        self.assertEqual(self._save(vectorOutput=True)["vectorInk"], "colour")
        self.assertNotIn("vectorInk", self._save(vectorOutput=False, vectorInk="colour"))
        for bad in ("red", 3, True):
            layout = {"name": "zz_stamp", "canvas": {"width": 600, "height": 300}, "vectorOutput": True,
                      "frames": [{"x": 0, "y": 0, "width": 1, "height": 1}], "vectorInk": bad}
            response = self.client.post("/api/ops/layouts/zz_stamp", {"layout_data": json.dumps(layout)})
            self.assertEqual(response.status_code, 400, bad)

    def test_the_number_of_colours_comes_from_the_session(self):
        self._save(vectorOutput=True, vectorInk="colour")
        two = [{"type": "text", "text": "a", "color": c} for c in ("#ff0000", "#0000ff")]
        black = [{"type": "text", "text": "a", "color": "#000000"}]

        def submit(items, **body):
            return self.client.post("/api/editor/render", {
                "layout_name": "zz_stamp", "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                "frames": [{"frame_index": 0, "upload_id": None}], "overlays": items}], **body,
            }, format="json", HTTP_X_ORDER_ID="C-1").status_code

        def session(**body):
            return self.client.post("/api/embed/session", {"order_id": "C-1", **body}, format="json")

        def told():
            return self.client.get("/api/editor/init?layout=zz_stamp", HTTP_X_ORDER_ID="C-1").data["colours"]

        self.assertEqual(session().data["colours"], None)
        self.assertEqual((told(), submit(two), submit(black)), (None, 400, 202))   # nothing sent: black
        self.assertEqual(submit(two, colours=2), 400)                              # nor from the browser
        self.assertEqual(session(colours="2").data["colours"], 2)
        self.assertEqual((told(), submit(two)), (2, 202))
        session()                                                                  # the latest session decides
        self.assertEqual((told(), submit(two)), (None, 400))
        for bad in (0, 9, 2.5, True, "two"):
            self.assertEqual(session(colours=bad).status_code, 400, bad)

    def test_a_black_layout_ignores_the_number(self):
        self._save(vectorOutput=True, vectorInk="black")
        red = [{"type": "text", "text": "a", "color": "#ff0000"}]
        self.assertEqual(self._submit(red, colours=5).status_code, 400)

    def test_the_converter_names_the_colours_and_changes_them(self):
        art = Image.new("RGBA", (900, 900), (255, 255, 255, 255))
        art.paste((200, 30, 40), (100, 100, 450, 800))
        art.paste((30, 60, 200), (450, 100, 700, 800))

        def convert(picture, **fields):
            data = io.BytesIO()
            picture.save(data, "PNG")
            data.seek(0)
            data.name = "a.png"
            return self.client.post("/api/vector/line-art", {"file": data, **fields})

        first = convert(art, colours="2").data
        self.assertEqual([ink for ink, _ in first["inks"]], ["#c81e28", "#1e3cc8"])
        made = Image.open(io.BytesIO(base64.b64decode(first["art"]))).convert("RGBA")
        again = convert(made, colours="2").data
        self.assertEqual((again["inks"], again["art"]), (first["inks"], None))     # already right
        one = convert(made, colours="2", recolour="1e3cc8>c81e28").data
        self.assertEqual([ink for ink, _ in one["inks"]], ["#c81e28"])
        self.assertEqual([ink for ink, _ in convert(made, colours="1").data["inks"]], ["#000000"])
        lettered = made.copy()
        lettered.paste((255, 255, 255, 255), (made.width // 4 - 40, made.height // 2 - 40, made.width // 4 + 40, made.height // 2 + 40))
        self.assertIsNone(convert(lettered, colours="2").data["art"])               # white is the paper here
        self.assertIsNotNone(convert(lettered, colours="2", white="1").data["art"])
        self.assertEqual(convert(art, colours="2", recolour="1e3cc8>c81e28").status_code, 400)
        self.assertEqual(convert(made, colours="2", recolour="red>blue").status_code, 400)

    def _upload(self, picture):
        uid = str(uuid.uuid4())
        folder = os.path.join(self.root, "uploads")
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, f"{uid}.png")
        picture.save(path)
        UploadedFile.objects.create(
            api_key=self.key, upload_session_id=uid, file_path=path, original_filename="logo.png",
            file_size_bytes=os.path.getsize(path), order_id="STAMP-1")
        return {"type": "image", "source": "local", "fileId": uid, "x": 5, "y": 5, "width": 40, "height": 80}

    def test_a_design_over_the_colour_limit_is_refused(self):
        self._save(vectorOutput=True, vectorInk="colour")
        art = Image.new("RGBA", (2400, 2400), (0, 0, 0, 0))
        art.paste((200, 30, 40, 255), (200, 200, 1200, 2200))
        art.paste((30, 60, 200, 255), (1200, 200, 2200, 2200))
        logo = self._upload(art)
        text = {"type": "text", "text": "a", "x": 70, "y": 50, "fontSize": 40}
        refused = self._submit([logo, {**text, "color": "#00aa00"}], colours=2)
        self.assertEqual(refused.status_code, 400)
        self.assertIn("up to 2 colours", refused.data["detail"])
        photo = self._upload(Image.linear_gradient("L").convert("RGB"))
        self.assertEqual(self._submit([photo], colours=2).status_code, 400)

        taken = self._submit([logo, {**text, "color": "#c81e28"}], colours=2)
        self.assertEqual(taken.status_code, 202, taken.data)
        job = RenderJob.objects.get(id=taken.data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job.refresh_from_db()
        self.assertEqual(job.status, "completed", job.error_message)
        with open(next(p for p in job.output_paths if p.endswith(".pdf")), "rb") as pdf:
            self.assertNotIn(b"/Subtype /Image", pdf.read())
        self.assertTrue(job.render_state["exact_inks"])

    def test_white_counts_only_on_the_side_the_product_shows_through(self):
        side = {"canvas": {"width": 600, "height": 300, "widthMm": 50.8, "heightMm": 25.4},
                "frames": [{"x": 0, "y": 0, "width": 1, "height": 1}]}
        see_through = {"mode": "canvas", "background": "transparent"}
        self._save(type="product", vectorOutput=True, vectorInk="colour", surfaces=[
            {"key": "front", "label": "Front", **side, "printSheet": see_through}, {"key": "back", "label": "Back", **side}])
        texts = {c: {"type": "text", "text": "a", "color": c} for c in ("#ff0000", "#0000ff", "#ffffff")}

        def submit(front, back):
            return self.client.post("/api/editor/render", {
                "layout_name": "zz_stamp", "order_id": "STAMP-9", "colours": 2,
                "canvases": [{"canvas_index": i, "surface_key": key, "frames": [{"frame_index": 0, "upload_id": None}],
                              "overlays": [texts[c] for c in colours]}
                             for i, (key, colours) in enumerate((("front", front), ("back", back)))],
            }, format="json")

        self.assertEqual(submit(["#ff0000"], ["#0000ff", "#ffffff"]).status_code, 202)
        self.assertEqual(submit(["#ff0000", "#ffffff"], ["#0000ff"]).status_code, 400)

    def test_the_converter_answers_busy_rather_than_queue_for_ever(self):
        from api.views import media
        picture = io.BytesIO()
        Image.new("RGB", (80, 80), (200, 30, 40)).save(picture, "PNG")
        with patch.object(media, "COLOUR_ART_WAIT_SECONDS", 0.01), media._COLOUR_ART_SLOT:
            picture.seek(0)
            picture.name = "a.png"
            response = self.client.post("/api/vector/line-art", {"file": picture, "colours": "2"})
        self.assertEqual(response.status_code, 429)

    def test_the_converter_checks_the_number_of_colours(self):
        for bad in ("0", "9", "x"):
            response = self.client.post("/api/vector/line-art", {"file": io.BytesIO(b"x"), "colours": bad})
            self.assertEqual(response.status_code, 400, bad)
            self.assertIn("colours", response.data["detail"])

    def test_an_ordinary_layout_still_needs_a_photo(self):
        self._save()
        self.assertEqual(self._submit([{"type": "text", "text": "a"}]).status_code, 400)
