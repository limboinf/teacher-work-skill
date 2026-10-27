"""租户归属与持久队列测试；只使用临时数据和模拟云任务。"""

import io
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from PIL import Image

from app import batch_service
from app.batch_service import BatchService


def image_bytes():
    output = io.BytesIO()
    Image.new("RGB", (20, 30), "white").save(output, format="PNG")
    return output.getvalue()


def raw_done():
    return {"JobStatus": "DONE", "QuestionInfo": [{
        "Width": 20, "Height": 30, "ResultList": [],
    }]}


class TenantIsolationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        # Cleanup 顺序：先等待 worker，随后停止 mock，最后删除临时目录。
        self.addCleanup(self.temp.cleanup)
        self.client = self.mock(batch_service.marker, "build_client", return_value=object())
        self.submit = self.mock(batch_service.marker, "submit_job", side_effect=[
            (f"mock-job-{index}", 1, {}) for index in range(20)
        ])
        self.poll = self.mock(batch_service.marker, "poll_job", return_value=raw_done())
        self.mock(batch_service, "SUBMIT_INTERVAL", 0)
        self.service = BatchService(self.root)
        self.addCleanup(self.wait_idle)

    def mock(self, target, name, *args, **kwargs):
        patcher = patch.object(target, name, *args, **kwargs)
        result = patcher.start()
        self.addCleanup(patcher.stop)
        return result

    def create(self, school="school-a", user="teacher-a", title="合成作业"):
        return self.service.create_batch(
            title, [("样例.png", image_bytes())],
            school_id=school, owner_user_id=user,
        )

    def page_id(self, batch_id):
        return self.service.get_batch(batch_id)["pages"][0]["id"]

    def wait_idle(self):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with batch_service._REGISTRY_LOCK:
                worker = batch_service._WORKERS.get(str(self.root.resolve()))
                running = worker and worker[1].is_alive()
            if not running:
                return
            time.sleep(0.005)
        self.fail("模拟批改 worker 未在 5 秒内结束")

    def queued_ids(self):
        with self.service._db() as db:
            return {row["batch_id"] for row in db.execute("SELECT batch_id FROM batch_queue")}

    def test_create_persists_both_owner_fields_across_restart(self):
        batch_id = self.create()
        restored = BatchService(self.root)
        batch = restored.get_batch(batch_id)
        self.assertEqual((batch["school_id"], batch["owner_user_id"]),
                         ("school-a", "teacher-a"))
        restored.require_batch_owner(batch_id, "school-a", "teacher-a")
        restored.require_page_owner(self.page_id(batch_id), "school-a", "teacher-a")

    def test_list_filters_school_and_teacher_and_excludes_legacy_batches(self):
        own = self.create()
        self.create(user="teacher-b")
        self.create(school="school-b")
        self.service.create_batch("未分配历史作业", [("历史.png", image_bytes())])
        rows = self.service.list_batches(school_id="school-a", owner_user_id="teacher-a")
        self.assertEqual([row["id"] for row in rows], [own])
        self.assertEqual(self.service.list_batches(school_id="school-c", owner_user_id="teacher-a"), [])
        self.assertEqual(self.service.list_batches(school_id="school-a", owner_user_id="teacher-c"), [])

    def test_partial_owner_arguments_are_rejected_without_creating_a_batch(self):
        for kwargs in ({"school_id": "school-a"}, {"owner_user_id": "teacher-a"}):
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    self.service.create_batch("不完整归属", [("样例.png", image_bytes())], **kwargs)
                with self.assertRaises(ValueError):
                    self.service.list_batches(**kwargs)
        self.assertEqual(self.service.list_batches(), [])

    def test_batch_and_page_guards_require_both_school_and_teacher(self):
        batch_id = self.create()
        page_id = self.page_id(batch_id)
        for school, user in (("school-a", "teacher-b"),
                             ("school-b", "teacher-a"),
                             ("school-b", "teacher-b")):
            with self.subTest(school=school, user=user):
                with self.assertRaises(ValueError):
                    self.service.require_batch_owner(batch_id, school, user)
                with self.assertRaises(ValueError):
                    self.service.require_page_owner(page_id, school, user)
        self.submit.assert_not_called()
        self.poll.assert_not_called()
        self.assertEqual(self.service.get_page(page_id)["status"], "pending")

    def test_guards_do_not_reveal_whether_foreign_resource_exists(self):
        batch_id = self.create()
        for guard, existing in ((self.service.require_batch_owner, batch_id),
                                (self.service.require_page_owner, self.page_id(batch_id))):
            with self.subTest(guard=guard.__name__):
                messages = []
                for resource_id in (existing, "missing-resource"):
                    with self.assertRaises(ValueError) as caught:
                        guard(resource_id, "school-b", "teacher-b")
                    messages.append(str(caught.exception))
                self.assertEqual(messages[0], messages[1])

    def test_legacy_batch_cannot_be_claimed_by_any_supplied_owner(self):
        legacy = self.service.create_batch("历史作业", [("历史.png", image_bytes())])
        with self.assertRaises(ValueError):
            self.service.require_batch_owner(legacy, "school-a", "teacher-a")
        with self.assertRaises(ValueError):
            self.service.require_page_owner(self.page_id(legacy), "school-a", "teacher-a")

    def test_busy_worker_drains_second_tenant_batch_without_another_start(self):
        first = self.create()
        second = self.create(school="school-b", user="teacher-b")
        first_polling, release_first = threading.Event(), threading.Event()

        def poll(_client, job_id, **_kwargs):
            if job_id == "mock-job-0":
                first_polling.set()
                if not release_first.wait(3):
                    raise TimeoutError("测试未释放第一批次")
            return raw_done()

        self.poll.side_effect = poll
        try:
            self.service.enqueue(first)
            self.assertTrue(first_polling.wait(2), "第一批次没有进入模拟轮询")
            # 第二个实例代表另一请求；同批重复入队也不能重复计费。
            other = BatchService(self.root)
            other.enqueue(second)
            other.enqueue(second)
            self.assertEqual(self.queued_ids(), {first, second})
            self.assertEqual(self.submit.call_count, 1)
        finally:
            release_first.set()
            self.wait_idle()
        self.assertEqual(self.queued_ids(), set())
        self.assertEqual(self.submit.call_count, 2)
        self.assertEqual(self.poll.call_count, 2)
        for batch_id in (first, second):
            self.assertEqual(self.service.get_page(self.page_id(batch_id))["status"], "done")
        self.assertEqual([row["id"] for row in self.service.list_batches(
            school_id="school-b", owner_user_id="teacher-b")], [second])

    def test_pending_enqueue_survives_restart_and_runs_after_lock_is_released(self):
        batch_id = self.create()
        lock = self.service._try_execution_lock()
        self.assertIsNotNone(lock)
        try:
            self.assertFalse(self.service.enqueue(batch_id))
            self.assertEqual(self.queued_ids(), {batch_id})
            BatchService(self.root)
            self.submit.assert_not_called()
        finally:
            self.service._release_execution_lock(lock)
        # 模拟服务重启：构造实例应发现持久队列并继续处理，无需再次 enqueue。
        restored = BatchService(self.root)
        self.wait_idle()
        self.assertEqual(restored.get_page(self.page_id(batch_id))["status"], "done")
        self.assertEqual(self.queued_ids(), set())
        self.submit.assert_called_once()
        self.poll.assert_called_once()


if __name__ == "__main__":
    unittest.main()
