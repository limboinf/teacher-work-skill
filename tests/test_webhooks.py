"""Webhook：签名与校验、端点管理、事件入队幂等、投递超时 / 失败重试与上限。"""
import http.server
import json
import pathlib
import sqlite3
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from app import webhooks as wh
from app.webhooks import Sender, WebhookService, sign, validate_url, verify


class FakeSender:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    def send(self, url, body, headers):
        self.calls.append((url, body, headers))
        return self.outcomes.pop(0) if self.outcomes else (200, None)


def make_service(tmp, sender=None):
    path = str(pathlib.Path(tmp) / "w.db")
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE batches(id TEXT PRIMARY KEY, title TEXT, school_id TEXT, owner_user_id TEXT);
        CREATE TABLE pages(id TEXT PRIMARY KEY, batch_id TEXT, position INTEGER, name TEXT, status TEXT, error TEXT);
        INSERT INTO batches VALUES ('b1', '甲的班', 's1', 'u1'), ('b2', '乙的班', 's2', 'u2');
        INSERT INTO pages VALUES ('p1', 'b1', 0, 'a.png', 'done', NULL), ('p2', 'b1', 1, 'b.png', 'failed', '云端失败');
        INSERT INTO pages VALUES ('p3', 'b2', 0, 'c.png', 'done', NULL);
    """)
    db.commit()
    db.close()
    return WebhookService(path, sender=sender or FakeSender([]), autostart=False)


class SignatureTests(unittest.TestCase):
    def test_sign_and_verify(self):
        body = json.dumps({"event": "batch.completed"}).encode()
        header = sign("whsec_x", 1700000000, body)
        self.assertTrue(header.startswith("t=1700000000,v1="))
        self.assertTrue(verify("whsec_x", header, body, now=1700000000))
        self.assertFalse(verify("whsec_y", header, body, now=1700000000))
        self.assertFalse(verify("whsec_x", header, body + b" ", now=1700000000))  # 正文被改
        self.assertFalse(verify("whsec_x", header, body, now=1700000000 + 301))   # 时间戳过期（防重放）
        self.assertFalse(verify("whsec_x", "garbage", body))
        self.assertFalse(verify("whsec_x", "t=abc,v1=00", body))
        self.assertFalse(verify("whsec_x", None, body))

    def test_url_validation(self):
        self.assertEqual(validate_url(" https://example.com/hook "), "https://example.com/hook")
        for bad in ("ftp://x", "example.com/hook", "https://user:pw@example.com/", ""):
            with self.assertRaises(ValueError):
                validate_url(bad)


class EndpointTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.svc = make_service(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_create_list_active_delete_and_scoping(self):
        made = self.svc.create("https://example.com/hook", ["batch.failed", "batch.completed", "batch.failed"],
                               school_id="s1", owner_user_id="u1")
        self.assertTrue(made["secret"].startswith("whsec_"))
        self.assertEqual(made["events"], ["batch.completed", "batch.failed"])
        listed = self.svc.list(school_id="s1", owner_user_id="u1")
        self.assertEqual([e["id"] for e in listed], [made["id"]])
        self.assertNotIn("secret", listed[0])  # 列表不回显密钥
        self.assertEqual(self.svc.list(school_id="s2", owner_user_id="u2"), [])
        off = self.svc.set_active(made["id"], False, school_id="s1", owner_user_id="u1")
        self.assertFalse(off["active"])
        with self.assertRaises(ValueError):
            self.svc.delete(made["id"], school_id="s2", owner_user_id="u2")
        self.svc.delete(made["id"], school_id="s1", owner_user_id="u1")
        self.assertEqual(self.svc.list(school_id="s1", owner_user_id="u1"), [])
        with self.assertRaises(ValueError):
            self.svc.create("https://example.com", ["batch.exploded"], school_id="s1", owner_user_id="u1")
        # 不传事件 = 订阅全部
        self.assertEqual(self.svc.create("https://example.com", None, school_id="s1", owner_user_id="u1")["events"], list(wh.EVENTS))


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.sender = FakeSender([])
        self.svc = make_service(self.tmp.name, sender=self.sender)

    def tearDown(self):
        self.tmp.cleanup()

    def test_enqueues_once_per_endpoint_and_event(self):
        both = self.svc.create("https://a.example/1", None, school_id="s1", owner_user_id="u1")
        only_failed = self.svc.create("https://a.example/2", ["batch.failed"], school_id="s1", owner_user_id="u1")
        inactive = self.svc.create("https://a.example/3", None, school_id="s1", owner_user_id="u1")
        self.svc.set_active(inactive["id"], False, school_id="s1", owner_user_id="u1")
        self.svc.create("https://b.example/other", None, school_id="s2", owner_user_id="u2")
        ids = self.svc.on_batch_finished("b1", "batch.completed", {"title": "甲的班", "status": "partial"})
        self.assertEqual(len(ids), 1)  # 只有订阅了 completed 的活跃端点
        self.assertEqual(self.svc.on_batch_finished("b1", "batch.completed"), [])  # 幂等
        self.assertEqual(len(self.svc.on_batch_finished("b1", "batch.failed")), 2)
        self.assertEqual(self.svc.on_batch_finished("b1", "batch.unknown"), [])
        rows = self.svc.deliveries(school_id="s1", owner_user_id="u1")
        self.assertEqual(sorted(r["event"] for r in rows), ["batch.completed", "batch.failed", "batch.failed"])
        self.assertEqual(self.svc.deliveries(endpoint_id=only_failed["id"], school_id="s1", owner_user_id="u1")[0]["event"], "batch.failed")
        payload = json.loads(rows[0]["payload"])
        self.assertEqual(payload["data"]["batch"], {"id": "b1", "title": "甲的班", "status": "partial", "total": 2, "done": 1, "failed": 1, "pending": 0})
        self.assertEqual(payload["data"]["pages"][1]["status"], "failed")

    def test_delivery_success_signature_and_retry_schedule(self):
        endpoint = self.svc.create("https://a.example/hook", None, school_id="s1", owner_user_id="u1")
        (did,) = self.svc.on_batch_finished("b1", "batch.completed")
        self.sender.outcomes = [(500, "HTTP 500"), (None, "timeout"), (204, None)]
        self.assertEqual(self.svc.deliver_pending(), 0)
        row = self.svc.deliveries(school_id="s1", owner_user_id="u1")[0]
        self.assertEqual((row["status"], row["attempts"], row["response_status"], row["last_error"]), ("pending", 1, 500, "HTTP 500"))
        self.assertIsNotNone(row["next_retry_at"])
        # 没到重试时间：不再发送
        self.assertEqual(self.svc.deliver_pending(), 0)
        self.assertEqual(len(self.sender.calls), 1)
        # 把重试时间拨回过去
        with self.svc._db(write=True) as db:
            db.execute("UPDATE webhook_deliveries SET next_retry_at='2000-01-01T00:00:00'")
        self.assertEqual(self.svc.deliver_pending(), 0)
        self.assertEqual(self.svc.deliveries(school_id="s1", owner_user_id="u1")[0]["attempts"], 2)
        with self.svc._db(write=True) as db:
            db.execute("UPDATE webhook_deliveries SET next_retry_at='2000-01-01T00:00:00'")
        self.assertEqual(self.svc.deliver_pending(), 1)
        row = self.svc.deliveries(school_id="s1", owner_user_id="u1")[0]
        self.assertEqual((row["status"], row["attempts"], row["response_status"]), ("success", 3, 204))
        url, body, headers = self.sender.calls[0]
        self.assertEqual(url, "https://a.example/hook")
        self.assertEqual(headers["X-TeacherWork-Event"], "batch.completed")
        self.assertEqual(headers["X-TeacherWork-Delivery"], did)
        self.assertTrue(verify(endpoint["secret"], headers["X-TeacherWork-Signature"], body))

    def test_gives_up_after_max_attempts_and_manual_retry(self):
        self.svc.create("https://a.example/hook", ["batch.failed"], school_id="s1", owner_user_id="u1")
        (did,) = self.svc.on_batch_finished("b1", "batch.failed")
        self.sender.outcomes = [(None, "Connection refused")] * wh.MAX_ATTEMPTS
        for _ in range(wh.MAX_ATTEMPTS):
            self.assertEqual(self.svc.deliver_pending(), 0)
            with self.svc._db(write=True) as db:
                db.execute("UPDATE webhook_deliveries SET next_retry_at='2000-01-01T00:00:00'")
        row = self.svc.deliveries(school_id="s1", owner_user_id="u1")[0]
        self.assertEqual((row["status"], row["attempts"]), ("failed", wh.MAX_ATTEMPTS))
        self.assertEqual(len(self.sender.calls), wh.MAX_ATTEMPTS)
        self.assertEqual(self.svc.deliver_pending(), 0)  # 放弃后不再发
        with self.assertRaises(ValueError):
            self.svc.retry(did, school_id="s2", owner_user_id="u2")
        self.svc.sender = FakeSender([(200, None)])
        self.svc.retry(did, school_id="s1", owner_user_id="u1")
        self.assertEqual(self.svc.deliveries(school_id="s1", owner_user_id="u1")[0]["status"], "pending")
        self.assertEqual(self.svc.deliver_pending(), 1)
        self.assertEqual(self.svc.deliveries(school_id="s1", owner_user_id="u1")[0]["status"], "success")

    def test_background_thread_waits_for_retry_without_new_events(self):
        """第一次失败后线程要活到重试时刻，不能空闲几秒就退出（否则没人 kick 就永远不重试）。"""
        svc = WebhookService(self.svc.db_path, sender=self.sender, autostart=True)
        svc.create("https://a.example/hook", None, school_id="s1", owner_user_id="u1")
        self.sender.outcomes = [(500, "HTTP 500")]  # 第一次失败，之后成功
        svc.on_batch_finished("b1", "batch.completed")  # kick() 起线程
        thread = svc._thread
        self.assertIsNotNone(thread)
        deadline = time.time() + 5
        while time.time() < deadline and svc.deliveries(school_id="s1", owner_user_id="u1")[0]["attempts"] < 1:
            time.sleep(0.05)
        row = svc.deliveries(school_id="s1", owner_user_id="u1")[0]
        self.assertEqual((row["status"], row["attempts"]), ("pending", 1))
        # 重试本该排在 1 分钟后；这里拨到 1 秒后，期间没有任何新事件
        with svc._db(write=True) as db:
            db.execute("UPDATE webhook_deliveries SET next_retry_at=?",
                       ((datetime.now() + timedelta(seconds=1)).isoformat(timespec="seconds"),))
        thread.join(timeout=15)
        self.assertFalse(thread.is_alive(), "没有待投递记录后线程应退出")
        row = svc.deliveries(school_id="s1", owner_user_id="u1")[0]
        self.assertEqual((row["status"], row["attempts"], len(self.sender.calls)), ("success", 2, 2))


class SenderTests(unittest.TestCase):
    def test_real_sender_posts_signed_json_and_times_out(self):
        seen = {}

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                seen["signature"] = self.headers.get("X-TeacherWork-Signature")
                seen["body"] = self.rfile.read(int(self.headers["Content-Length"]))
                if self.path == "/slow":
                    time.sleep(1.5)
                self.send_response(500 if self.path == "/fail" else 200)
                self.end_headers()

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            sender = Sender()
            self.assertEqual(sender.send(f"{base}/fail", b"{}", {"X-TeacherWork-Signature": sign("k", 1, b"{}")}), (500, "HTTP 500"))
            self.assertEqual(seen["signature"], sign("k", 1, b"{}"))
            self.assertTrue(verify("k", seen["signature"], seen["body"], now=1))
            with patch.object(wh, "TIMEOUT_SECONDS", 0.3):
                status, error = sender.send(f"{base}/slow", b"{}", {})
            self.assertEqual((status, error[0]), (None, "T"))
            self.assertIn("timed out", error.lower())
            # 连接层异常（DNS / 拒绝连接）→ (None, 错误文本)，不会抛出
            with patch("urllib.request.urlopen", side_effect=OSError("Connection refused")):
                status, error = sender.send("https://nowhere.invalid/hook", b"{}", {})
            self.assertEqual((status, error), (None, "OSError: Connection refused"))
        finally:
            server.shutdown()


if __name__ == "__main__":
    unittest.main()
