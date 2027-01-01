"""/api/v1 版本化接口：创建批次、状态、结果与错题汇总（schema_version）、OpenAPI、Webhook 管理与 Token 权限。"""
import importlib
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import jsonschema
from fastapi.testclient import TestClient
from PIL import Image

from app.schemas import SCHEMAS


class FakeSender:
    def __init__(self):
        self.calls = []

    def send(self, url, body, headers):
        self.calls.append((url, body, headers))
        return 200, None


class OpenAPIV1Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            cls.api = importlib.reload(importlib.import_module("app.api"))
        cls.sender = FakeSender()
        cls.api.webhooks.sender = cls.sender
        cls.api.webhooks.autostart = False
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("platform@example.com", "平台管理员")
        with cls.auth._db() as db:
            identity = cls.auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with cls.auth._db() as db:
            identity = cls.auth._identity(db, admin["id"])
        school = cls.auth.create_school(identity, "甲学校")
        other = cls.auth.create_school(identity, "乙学校")
        cls.teacher = cls.auth.create_user(identity, "a@example.com", "甲老师", school["id"], "teacher")
        cls.foreign = cls.auth.create_user(identity, "b@example.com", "乙老师", other["id"], "teacher")
        cls.session, cls.other = TestClient(cls.api.app), TestClient(cls.api.app)
        for client, user in ((cls.session, cls.teacher), (cls.other, cls.foreign)):
            r = client.post("/api/auth/login", json={"username": user["username"], "password": user["initial_password"]})
            client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
            r = client.post("/api/auth/change-password", json={"current_password": user["initial_password"], "new_password": "Long-synthetic-password-123!"})
            client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        cls.write_token = cls.session.post("/api/auth/tokens", json={"name": "集成", "scopes": ["grading:read", "grading:write", "report:read"]}).json()["token"]
        cls.read_token = cls.session.post("/api/auth/tokens", json={"name": "只读", "scopes": ["grading:read"]}).json()["token"]
        cls.writer, cls.reader = TestClient(cls.api.app), TestClient(cls.api.app)
        cls.writer.headers["Authorization"] = f"Bearer {cls.write_token}"
        cls.reader.headers["Authorization"] = f"Bearer {cls.read_token}"

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def png(self):
        out = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(out, "PNG")
        return out.getvalue()

    def test_1_openapi_document(self):
        spec = self.writer.get("/api/openapi.json").json()
        self.assertEqual(spec["info"]["version"], "2.0")
        for path in ("/api/v1/batches", "/api/v1/batches/{batch_id}/result", "/api/v1/batches/{batch_id}/report",
                     "/api/v1/webhooks", "/api/v1/schema"):
            self.assertIn(path, spec["paths"], path)
        self.assertIn("V1Result", spec["components"]["schemas"])
        self.assertEqual(self.writer.get("/api/docs").status_code, 200)
        self.assertEqual(self.writer.get("/api/v1/schema").json()["versions"], {"result": 1, "report": 1})

    def test_2_batch_lifecycle_with_token(self):
        with patch.object(self.api.service, "enqueue", return_value=False):
            created = self.writer.post("/api/v1/batches", data={"title": "第三单元", "subject": "math", "grade": "g7"},
                                       files=[("files", ("张三-1.png", self.png(), "image/png"))])
        self.assertEqual(created.status_code, 201, created.text)
        batch = created.json()
        self.assertEqual((batch["status"], batch["total"], batch["subject"], batch["grade"]), ("pending", 1, "math", "g7"))
        self.assertIn("id", batch)
        self.assertEqual(self.reader.post("/api/v1/batches", data={"title": "x"},
                                          files={"files": ("a.png", self.png(), "image/png")}).status_code, 403)
        # 列表与状态
        listed = self.writer.get("/api/v1/batches").json()
        self.assertEqual([b["id"] for b in listed], [batch["id"]])
        status = self.writer.get(f"/api/v1/batches/{batch['id']}").json()
        self.assertEqual(status["status"], "pending")
        self.assertEqual(self.other.get(f"/api/v1/batches/{batch['id']}").status_code, 404)
        pages = self.writer.get(f"/api/v1/batches/{batch['id']}/pages").json()
        self.assertEqual(pages[0]["marked_image_url"], f"/api/v1/pages/{pages[0]['id']}/marked")
        # 结果还没出来：schema_version 仍在，pages 里没有题目
        result = self.writer.get(f"/api/v1/batches/{batch['id']}/result")
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()["schema_version"], 1)
        self.assertEqual(result.json()["report_url"], f"/api/v1/batches/{batch['id']}/report")

        # 写入识别结果后：结果与报告都要通过固化的 JSON Schema
        page_id = pages[0]["id"]
        done = {"status": "DONE", "revision": 0, "stats": {}, "pages": [{"width": 8, "height": 8, "questions": [
            {"index": "3", "type": "解答题", "title": "3. 解方程 $2x+1=5$", "knowledge_points": ["一元一次方程"], "right_answer": "x=2",
             "answers": [{"handwriting": "x=3", "is_correct": False, "right_answer": "x=2", "analysis": "", "box": [[0, 0], [1, 0], [1, 1], [0, 1]]},
                         {"handwriting": "x=2", "is_correct": True, "right_answer": "x=2", "analysis": "", "box": []}]},
            {"index": "4", "type": "填空题", "title": "4. 计算", "knowledge_points": [], "right_answer": "1",
             "answers": [{"handwriting": "", "is_correct": None, "right_answer": "1", "analysis": "", "box": []}]}]}]}
        with self.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE id=?", (json.dumps(done), page_id))
        result = self.writer.get(f"/api/v1/batches/{batch['id']}/result").json()
        jsonschema.validate(result["result"], SCHEMAS["result"])
        self.assertEqual(result["schema_version"], 1)
        self.assertEqual(result["result"]["stats"]["wrong"], 1)
        report = self.writer.get(f"/api/v1/batches/{batch['id']}/report")
        self.assertEqual(report.status_code, 200, report.text)
        body = report.json()
        jsonschema.validate(body, SCHEMAS["report"])
        self.assertEqual(body["schema_version"], 1)
        self.assertEqual(body["mistakes"], [{"knowledge_point": "一元一次方程", "wrong": 1, "references": ["第1页·第3题"]}])
        self.assertEqual(body["accuracy"], 0.5)
        # 只读 Token 不能拉报告（要 report:read）
        self.assertEqual(self.reader.get(f"/api/v1/batches/{batch['id']}/report").status_code, 403)
        self.assertEqual(self.reader.get(f"/api/v1/batches/{batch['id']}/result").status_code, 403)
        # 原图
        image = self.writer.get(f"/api/v1/pages/{page_id}/image")
        self.assertEqual((image.status_code, image.headers["content-type"]), (200, "image/jpeg"))
        self.assertEqual(self.other.get(f"/api/v1/pages/{page_id}/image").status_code, 404)
        # 与 /api/batches 对齐：step_correction / essay_full_score 可以显式指定（之前只有内部接口认）
        with patch.object(self.api.service, "enqueue", return_value=False):
            stepped = self.writer.post("/api/v1/batches", data={"title": "步骤批改", "subject": "math", "grade": "g7", "step_correction": "true"},
                                       files=[("files", ("b.png", self.png(), "image/png"))]).json()
            plain = self.writer.post("/api/v1/batches", data={"title": "关闭步骤", "subject": "math", "grade": "g7", "step_correction": "false"},
                                     files=[("files", ("c.png", self.png(), "image/png"))]).json()
        with self.api.service._db() as db:
            modes = [(row[0], row[1]) for row in db.execute("SELECT id, mode FROM batches WHERE id IN (?, ?)", (stepped["id"], plain["id"]))]
        by_id = dict(modes)
        self.assertEqual((by_id[stepped["id"]], by_id[plain["id"]]), ("step", "standard"))
        self.__class__.batch_id, self.__class__.page_id = batch["id"], page_id

    def test_3_webhook_management_and_delivery(self):
        made = self.writer.post("/api/v1/webhooks", json={"url": "https://example.com/hook", "events": ["batch.completed"]})
        self.assertEqual(made.status_code, 201, made.text)
        endpoint = made.json()
        self.assertTrue(endpoint["secret"].startswith("whsec_"))
        listed = self.writer.get("/api/v1/webhooks").json()
        self.assertEqual([e["id"] for e in listed], [endpoint["id"]])
        self.assertNotIn("secret", listed[0])
        self.assertEqual(self.other.get("/api/v1/webhooks").json(), [])
        self.assertEqual(self.other.delete(f"/api/v1/webhooks/{endpoint['id']}").status_code, 404)
        self.assertEqual(self.reader.post("/api/v1/webhooks", json={"url": "https://x.example"}).status_code, 403)
        self.assertEqual(self.writer.post("/api/v1/webhooks", json={"url": "ftp://x"}).status_code, 400)
        # 批次到达终态 → 入队 → 投递（签名可用 secret 验证）
        self.api.service._notify_finished(self.batch_id)
        deliveries = self.writer.get("/api/v1/webhooks/deliveries").json()
        self.assertEqual([(d["event"], d["status"], d["attempts"]) for d in deliveries], [("batch.completed", "pending", 0)])
        self.assertEqual(self.api.webhooks.deliver_pending(), 1)
        url, body, headers = self.sender.calls[0]
        self.assertEqual(url, "https://example.com/hook")
        from app.webhooks import verify
        self.assertTrue(verify(endpoint["secret"], headers["X-TeacherWork-Signature"], body))
        payload = json.loads(body)
        self.assertEqual(payload["event"], "batch.completed")
        self.assertEqual(payload["data"]["batch"]["id"], self.batch_id)
        self.assertEqual(self.writer.get("/api/v1/webhooks/deliveries").json()[0]["status"], "success")
        # 幂等：再通知一次不重复投递
        self.api.service._notify_finished(self.batch_id)
        self.assertEqual(len(self.writer.get("/api/v1/webhooks/deliveries").json()), 1)
        # 停用后不再入队；重试接口对别人的记录返回 404
        off = self.writer.post(f"/api/v1/webhooks/{endpoint['id']}/active", json={"active": False})
        self.assertFalse(off.json()["active"])
        delivery_id = deliveries[0]["id"]
        self.assertEqual(self.other.post(f"/api/v1/deliveries/{delivery_id}/retry").status_code, 404)
        self.assertEqual(self.writer.post(f"/api/v1/deliveries/{delivery_id}/retry").status_code, 200)
        self.assertEqual(self.writer.delete(f"/api/v1/webhooks/{endpoint['id']}").json(), {"ok": True})
        self.assertEqual(self.writer.get("/api/v1/webhooks").json(), [])

    def test_4_create_batch_can_register_webhook_inline(self):
        with patch.object(self.api.service, "enqueue", return_value=False):
            created = self.writer.post("/api/v1/batches", data={"title": "带回调", "webhook_url": "https://example.com/inline"},
                                       files=[("files", ("a.png", self.png(), "image/png"))])
        self.assertEqual(created.status_code, 201, created.text)
        urls = [e["url"] for e in self.writer.get("/api/v1/webhooks").json()]
        self.assertEqual(urls.count("https://example.com/inline"), 1)
        # 同一地址再建批次：复用端点，不重复登记
        with patch.object(self.api.service, "enqueue", return_value=False):
            self.writer.post("/api/v1/batches", data={"title": "再建", "webhook_url": "https://example.com/inline"},
                             files=[("files", ("a.png", self.png(), "image/png"))])
        urls = [e["url"] for e in self.writer.get("/api/v1/webhooks").json()]
        self.assertEqual(urls.count("https://example.com/inline"), 1)



class SchemaFixtureTests(unittest.TestCase):
    def test_real_describe_response_conforms(self):
        """真实云端响应经规范化后必须符合固化的结果与报告 Schema（含规则引擎写入的 v2 字段）。"""
        import base64
        from PIL import Image
        from pathlib import Path
        from app.homework_marker import normalize_result
        from app.learning_report import build_learning_report
        raw = json.loads((Path(__file__).parent / "fixtures" / "rot90_describe.json").read_text())
        buf = io.BytesIO()
        Image.new("RGB", (40, 60), "white").save(buf, "PNG")
        result = json.loads(json.dumps(normalize_result(raw, [("a.png", base64.b64encode(buf.getvalue()).decode())])))
        jsonschema.validate(result, SCHEMAS["result"])
        jsonschema.validate(json.loads(json.dumps(build_learning_report(result))), SCHEMAS["report"])
        result["schema_version"] = 2
        for question in result["pages"][0]["questions"]:
            for answer in question["answers"]:
                answer.update(rule_result={"status": "correct"}, decision_source="rule", needs_review=False, reason_code=None)
        jsonschema.validate(result, SCHEMAS["result"])


if __name__ == "__main__":
    unittest.main()
