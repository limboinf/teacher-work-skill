import io
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app import batch_service
from app.batch_service import BatchService


def image_bytes(fmt="PNG"):
    out = io.BytesIO()
    Image.new("RGB", (20, 30), "white").save(out, format=fmt)
    return out.getvalue()


def raw_done():
    return {"JobStatus": "DONE", "QuestionInfo": [{"Width": 20, "Height": 30,
            "ResultList": []}]}


def sample_result():
    return {"status": "DONE", "error": None, "pages": [{"image_name": "样例.png",
        "questions": [{"answers": [{"is_correct": True}, {"is_correct": None}]}]}],
        "stats": {}}


class BatchServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.service = BatchService(self.root)
        self.client = patch.object(batch_service.marker, "build_client", return_value=object())
        self.client.start()
        self.addCleanup(self.client.stop)
        self.addCleanup(self.temp.cleanup)

    def create(self, count=1):
        return self.service.create_batch("测试", [(f"页{i}.png", image_bytes()) for i in range(count)])

    def page(self, batch_id):
        return self.service.get_batch(batch_id)["pages"][0]

    def finish(self, batch_id):
        deadline = time.monotonic() + 3
        while self.service.is_running(batch_id) and time.monotonic() < deadline:
            time.sleep(0.005)
        self.assertFalse(self.service.is_running(batch_id), "测试后台线程未结束")

    def set_fields(self, page_id, **fields):
        self.service._update(page_id, **fields)

    def test_validation_uses_real_format_and_base64_limit(self):
        with self.assertRaises(ValueError):
            self.service.create_batch("伪装", [("假.png", b"not image")])
        with patch.object(batch_service.marker, "MAX_BASE64_BYTES", 7):
            with self.assertRaisesRegex(ValueError, "10MB"):
                self.create()
        for fmt in ("PNG", "JPEG", "BMP"):
            batch_id = self.service.create_batch("合法", [("../名字.bin", image_bytes(fmt))])
            page = self.page(batch_id)
            self.assertEqual(page["name"], "名字.bin")
            self.assertEqual((page["width"], page["height"]), (20, 30))
            self.assertTrue(Path(page["image_path"]).is_relative_to(self.root))
        self.assertEqual(len(self.service.list_batches()), 3)

    def test_restart_marks_unknown_submission_and_requires_confirmation(self):
        batch_id = self.create()
        page_id = self.page(batch_id)["id"]
        self.set_fields(page_id, status="submitting")
        recovered = BatchService(self.root)
        self.assertEqual(recovered.get_batch(batch_id)["pages"][0]["status"], "uncertain")
        with self.assertRaisesRegex(ValueError, "明确"):
            recovered.retry_page(page_id)
        with patch.object(batch_service.marker, "submit_job") as submit:
            recovered.start(batch_id)
            self.finish(batch_id)
            submit.assert_not_called()
        recovered.retry_page(page_id, allow_resubmit=True)
        self.assertEqual(self.page(batch_id)["status"], "pending")

    def test_known_job_recovers_polling_without_submission(self):
        batch_id = self.create()
        self.set_fields(self.page(batch_id)["id"], status="polling", job_id="existing")
        recovered = BatchService(self.root)
        self.assertEqual(self.page(batch_id)["status"], "timeout")
        with patch.object(batch_service.marker, "submit_job") as submit, \
             patch.object(batch_service.marker, "poll_job", return_value=raw_done()) as poll:
            recovered.start(batch_id)
            self.finish(batch_id)
            submit.assert_not_called()
            poll.assert_called_once_with(unittest.mock.ANY, "existing", quiet=True,
                                         on_status=unittest.mock.ANY)
        self.assertEqual(self.page(batch_id)["status"], "done")

    def test_multiple_instances_and_repeated_start_submit_once(self):
        batch_id = self.create()
        other_batch = self.create()
        entered, release = threading.Event(), threading.Event()

        def poll(*args, **kwargs):
            entered.set()
            release.wait(2)
            return raw_done()

        with patch.object(batch_service.marker, "submit_job", return_value=("job", 1, {})) as submit, \
             patch.object(batch_service.marker, "poll_job", side_effect=poll):
            self.assertTrue(self.service.start(batch_id))
            self.assertTrue(entered.wait(1))
            other = BatchService(self.root)
            self.assertEqual(self.page(batch_id)["status"], "polling")
            self.assertTrue(other.start(batch_id))
            self.assertFalse(other.start(other_batch))
            self.assertEqual(self.page(batch_id)["job_id"], "job")
            release.set()
            self.finish(batch_id)
            self.service.start(batch_id)
            self.finish(batch_id)
            submit.assert_called_once()
        self.assertFalse(submit.call_args.args[2].enable_image_crop)

    def test_submit_exception_is_unknown_and_does_not_stop_next_page(self):
        batch_id = self.create(2)
        with patch.object(batch_service, "SUBMIT_INTERVAL", 0), \
             patch.object(batch_service.marker, "submit_job", side_effect=[
                 RuntimeError("secret-must-never-display"), ("job2", 0, {})]) as submit, \
             patch.object(batch_service.marker, "poll_job", return_value=raw_done()):
            self.service.start(batch_id)
            self.finish(batch_id)
            self.service.start(batch_id)
            self.finish(batch_id)
            self.assertEqual(submit.call_count, 2)
        pages = self.service.get_batch(batch_id)["pages"]
        self.assertEqual([p["status"] for p in pages], ["uncertain", "done"])
        self.assertNotIn("secret", pages[0]["error"])
        merged = self.service.combined_result(batch_id)
        self.assertEqual(len(merged["pages"]), 2)
        self.assertIn("error", merged["pages"][0])

    def test_missing_job_id_remains_unknown(self):
        batch_id = self.create()
        with patch.object(batch_service.marker, "submit_job", return_value=("", 0, {})), \
             patch.object(batch_service.marker, "poll_job") as poll:
            self.service.start(batch_id)
            self.finish(batch_id)
            poll.assert_not_called()
        self.assertEqual(self.page(batch_id)["status"], "uncertain")

    def test_no_detected_questions_keeps_original_for_review(self):
        batch_id = self.create()
        with patch.object(batch_service.marker, "submit_job", return_value=("job", 0, {})), \
             patch.object(batch_service.marker, "poll_job", return_value={"JobStatus": "DONE"}):
            self.service.start(batch_id)
            self.finish(batch_id)
        result = self.service.get_result(self.page(batch_id)["id"])
        self.assertEqual(result["stats"]["answers"], 0)
        self.assertEqual(len(result["pages"]), 1)
        self.assertTrue(result["pages"][0]["image_data_url"].startswith("data:image/png"))
        self.assertEqual((result["pages"][0]["width"], result["pages"][0]["height"]), (20, 30))

    def test_timeout_reuses_job_and_completed_result(self):
        batch_id = self.create()
        with patch.object(batch_service.marker, "submit_job", return_value=("job", 0, {})) as submit, \
             patch.object(batch_service.marker, "poll_job", side_effect=[TimeoutError(), raw_done()]) as poll:
            self.service.start(batch_id)
            self.finish(batch_id)
            self.assertEqual(self.page(batch_id)["status"], "timeout")
            self.assertEqual(self.page(batch_id)["job_id"], "job")
            self.service.retry_page(self.page(batch_id)["id"])
            self.service.start(batch_id)
            self.finish(batch_id)
            self.service.start(batch_id)
            self.finish(batch_id)
            submit.assert_called_once()
            self.assertEqual(poll.call_count, 2)
            self.assertEqual(self.page(batch_id)["status"], "done")

    def test_execution_file_lock_prevents_other_process_worker(self):
        batch_id = self.create()
        script = """import fcntl, pathlib, sys
lock = (pathlib.Path(sys.argv[1]) / '.worker.lock').open('a+')
fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
print('ready', flush=True)
sys.stdin.readline()
"""
        process = subprocess.Popen([sys.executable, "-c", script, str(self.root)],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(process.stdout.readline().strip(), "ready")
            with patch.object(batch_service.marker, "submit_job") as submit:
                self.assertFalse(BatchService(self.root).start(batch_id))
                submit.assert_not_called()
        finally:
            process.communicate("stop\n", timeout=2)
        self.assertEqual(process.returncode, 0)

    def test_rate_limit_persists_across_instances(self):
        with self.service._db() as db:
            db.execute("INSERT INTO service_state VALUES ('last_submit_at','100')")
        recovered = BatchService(self.root)
        with patch.object(batch_service.time, "time", return_value=101), \
             patch.object(batch_service.time, "sleep") as sleep:
            recovered._wait_submit_slot()
            sleep.assert_called_once()
            self.assertAlmostEqual(sleep.call_args.args[0], 5.2)

    def test_review_preserves_ai_and_recounts_unknown(self):
        batch_id = self.service.import_results("离线", [("样例.png", sample_result())])
        page_id = self.page(batch_id)["id"]
        self.service.save_review(page_id, 0, 0, 0, False, "进位错误")
        self.service.save_review(page_id, 0, 0, 0, True, "复核正确")
        self.service.save_review(page_id, 0, 0, 1, False, "答案错误")
        result = BatchService(self.root).get_result(page_id)
        answers = result["pages"][0]["questions"][0]["answers"]
        self.assertIs(answers[0]["ai_is_correct"], True)
        self.assertIsNone(answers[1]["ai_is_correct"])
        self.assertEqual(answers[0]["teacher_comment"], "复核正确")
        self.assertEqual(result["stats"], {"questions": 1, "answers": 2, "correct": 1,
                                           "wrong": 1, "partial": 0, "unknown": 0})
        self.assertTrue(self.page(batch_id)["reviewed"])
        self.assertEqual(self.service.combined_result(batch_id)["stats"], result["stats"])
        with self.assertRaises(ValueError):
            self.service.save_review(page_id, 0, 0, -1, True, "")

    def test_terminal_failure_requires_explicit_resubmit_to_clear_job(self):
        batch_id = self.create()
        page_id = self.page(batch_id)["id"]
        self.set_fields(page_id, status="failed", job_id="failed-job",
                        result='{"status":"FAIL","error":{"message":"失败"},"pages":[]}')
        self.service.retry_page(page_id)
        self.assertEqual(self.page(batch_id)["job_id"], "failed-job")
        self.assertEqual(self.page(batch_id)["status"], "polling")
        self.set_fields(page_id, status="failed")
        self.service.retry_page(page_id, allow_resubmit=True)
        self.assertEqual(self.page(batch_id)["status"], "pending")
        self.assertIsNone(self.page(batch_id)["job_id"])
        self.assertIsNone(self.service.get_result(page_id))
        with patch.object(batch_service.marker, "submit_job", return_value=("replacement", 0, {})) as submit, \
             patch.object(batch_service.marker, "poll_job", return_value=raw_done()):
            self.service.start(batch_id)
            self.finish(batch_id)
            submit.assert_called_once()
        self.assertEqual(self.page(batch_id)["job_id"], "replacement")

    def test_cloud_failure_sanitized_and_next_page_continues(self):
        batch_id = self.create(2)
        with patch.object(batch_service, "SUBMIT_INTERVAL", 0), \
             patch.object(batch_service.marker, "submit_job", side_effect=[("j1", 0, {}), ("j2", 0, {})]), \
             patch.object(batch_service.marker, "poll_job", side_effect=lambda _c, job, **_: {
                 "j1": {"JobStatus": "FAIL", "ErrorMessage": "secret"}, "j2": raw_done()}[job]):
            self.service.start(batch_id)
            self.finish(batch_id)
        self.assertEqual([p["status"] for p in self.service.get_batch(batch_id)["pages"]],
                         ["failed", "done"])
        self.assertNotIn("secret", str(self.service.combined_result(batch_id)))


    def test_next_page_submits_while_previous_still_polling(self):
        batch_id = self.create(2)
        second_submitted, first_running, release = (threading.Event(), threading.Event(),
                                                     threading.Event())
        jobs = iter([("j1", 8, {}), ("j2", 3, {})])

        def submit(*_):
            job = next(jobs)
            if job[0] == "j2":
                second_submitted.set()
            return job

        def poll(_client, job, on_status=None, **_):
            on_status("RUN")
            if job == "j1":
                first_running.set()
                release.wait(2)
            return raw_done()

        with patch.object(batch_service, "SUBMIT_INTERVAL", 0), \
             patch.object(batch_service.marker, "submit_job", side_effect=submit), \
             patch.object(batch_service.marker, "poll_job", side_effect=poll):
            self.service.start(batch_id)
            # 第 1 页还卡在轮询，第 2 页也必须已经提交
            self.assertTrue(second_submitted.wait(1) and first_running.wait(1))
            first = self.page(batch_id)
            self.assertEqual((first["status"], first["cloud_status"], first["question_count"]),
                             ("polling", "RUN", 8))
            self.assertIsNotNone(first["submitted_at"])
            release.set()
            self.finish(batch_id)
        batch = self.service.get_batch(batch_id)
        self.assertEqual([p["status"] for p in batch["pages"]], ["done", "done"])
        self.assertTrue(all(p["finished_at"] for p in batch["pages"]))
        self.assertLess(batch["eta_seconds"], batch_service.DEFAULT_ETA_SECONDS)

    def test_eta_defaults_without_history(self):
        self.assertEqual(self.service.get_batch(self.create())["eta_seconds"],
                         batch_service.DEFAULT_ETA_SECONDS)


if __name__ == "__main__":
    unittest.main()
