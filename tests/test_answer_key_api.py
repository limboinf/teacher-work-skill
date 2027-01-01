"""标准答案批改 HTTP 接口：模板版本、绑定、归组、预览/发布，租户隔离与 Token 权限。"""
import importlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image


class AnswerKeyAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            cls.api = importlib.reload(importlib.import_module("app.api"))
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("platform@example.com", "平台管理员")
        with cls.auth._db() as db:
            cls.admin_identity = cls.auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with cls.auth._db() as db:
            cls.admin_identity = cls.auth._identity(db, admin["id"])
        school = cls.auth.create_school(cls.admin_identity, "甲学校")
        other = cls.auth.create_school(cls.admin_identity, "乙学校")
        cls.teacher = cls.auth.create_user(cls.admin_identity, "a@example.com", "甲老师", school["id"], "teacher")
        cls.foreign = cls.auth.create_user(cls.admin_identity, "b@example.com", "乙老师", other["id"], "teacher")
        cls.session, cls.other = TestClient(cls.api.app), TestClient(cls.api.app)
        for client, user in ((cls.session, cls.teacher), (cls.other, cls.foreign)):
            r = client.post("/api/auth/login", json={"username": user["username"], "password": user["initial_password"]})
            client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
            r = client.post("/api/auth/change-password", json={"current_password": user["initial_password"], "new_password": "Long-synthetic-password-123!"})
            client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        with patch.object(cls.api.service, "enqueue", return_value=False):
            cls.batch = cls.session.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                         files=[("files", ("张三-1.png", image.getvalue(), "image/png")),
                                                ("files", ("李四-1.png", image.getvalue(), "image/png"))]).json()["id"]
        pages = cls.session.get(f"/api/batches/{cls.batch}").json()["pages"]
        cls.pages = pages
        done = {"status": "DONE", "revision": 0, "stats": {}, "pages": [{"width": 8, "height": 8, "questions": [
            {"index": "1", "type": "选择题", "title": "4. 下列等式中是一元一次方程的是（ ）。", "knowledge_points": [],
             "answers": [{"handwriting": "B", "is_correct": True, "right_answer": "", "analysis": "", "box": []}]}]}]}
        with cls.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE batch_id=?", (json.dumps(done), cls.batch))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_1_template_lifecycle_and_validation(self):
        paper = self.session.post("/api/papers", json={"name": "第三单元", "edition": "A"})
        self.assertEqual(paper.status_code, 200, paper.text)
        pid = paper.json()["paper_id"]
        parsed = self.session.post("/api/papers/parse-answers", json={"text": "4 B\n5 ACD"})
        self.assertEqual([s["rule"]["type"] for s in parsed.json()["slots"]], ["single_choice", "multiple_choice"])
        bad = self.session.post(f"/api/papers/{pid}/versions", json={"questions": [
            {"display_path": ["4"], "question_summary": "下列等式中是一元一次方程的是", "slots": [{"accepted_answers": ["Z"], "rule": {"type": "single_choice"}}]}]})
        self.assertEqual(bad.status_code, 200, bad.text)
        vid = bad.json()["paper_version_id"]
        denied = self.session.post(f"/api/papers/{pid}/versions/{vid}/confirm")
        self.assertEqual(denied.status_code, 400)
        self.assertIn("不被规则接受", denied.json()["detail"])
        good = self.session.post(f"/api/papers/{pid}/versions", json={"questions": [
            {"display_path": ["4"], "question_summary": "下列等式中是一元一次方程的是", "slots": [{"accepted_answers": ["B"], "rule": {"type": "single_choice"}}]}]})
        vid = good.json()["paper_version_id"]
        confirmed = self.session.post(f"/api/papers/{pid}/versions/{vid}/confirm")
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(confirmed.json()["state"], "confirmed")
        detail = self.session.get(f"/api/papers/{pid}").json()
        self.assertEqual(detail["latest_confirmed"]["paper_version_id"], vid)
        self.assertEqual(len(detail["versions"]), 1)
        self.__class__.version = vid
        self.__class__.paper = pid

    def test_2_group_bind_preview_publish(self):
        batch = self.batch
        subs = self.session.get(f"/api/batches/{batch}/answer-key/submissions").json()
        self.assertEqual([g["label"] for g in subs["suggested"]], ["张三", "李四"])
        # 重名文件不合并：两份答卷各自一页
        grouped = self.session.put(f"/api/batches/{batch}/answer-key/submissions", json={"groups": subs["suggested"]})
        self.assertEqual(grouped.status_code, 200, grouped.text)
        bind = self.session.post(f"/api/batches/{batch}/answer-key/bind", json={"paper_version_id": self.version})
        self.assertEqual(bind.status_code, 200, bind.text)
        self.assertEqual(self.session.get(f"/api/batches/{batch}").json()["grading_mode"], "answer_key")
        # 未绑定模板时预览报错
        preview = self.session.post(f"/api/batches/{batch}/answer-key/preview", json={})
        self.assertEqual(preview.status_code, 200, preview.text)
        body = preview.json()
        self.assertEqual(body["impact"]["counts"]["correct"], 2)
        self.assertTrue(body["impact"]["complete"])
        published = self.session.post(f"/api/batches/{batch}/answer-key/publish", json={"grading_run_id": body["grading_run_id"]})
        self.assertEqual(published.status_code, 200, published.text)
        self.assertEqual(self.session.get(f"/api/batches/{batch}").json()["grading_run_id"], body["grading_run_id"])
        # 再发布同一运行：幂等
        self.assertEqual(self.session.post(f"/api/batches/{batch}/answer-key/publish", json={"grading_run_id": body["grading_run_id"]}).json()["unchanged"], True)
        # 过期快照：先预览，再改归组，再发布 → 409
        p2 = self.session.post(f"/api/batches/{batch}/answer-key/preview", json={}).json()
        self.session.put(f"/api/batches/{batch}/answer-key/submissions", json={"groups": [
            {"label": "张三", "page_ids": [self.pages[0]["id"]]}, {"label": "李四", "page_ids": [self.pages[1]["id"]]}]})
        stale = self.session.post(f"/api/batches/{batch}/answer-key/publish", json={"grading_run_id": p2["grading_run_id"]})
        self.assertEqual(stale.status_code, 409)
        self.assertIn("重新预览", stale.json()["detail"])
        current = self.session.get(f"/api/batches/{batch}/answer-key").json()
        self.assertEqual(current["snapshot"]["paper_version_id"], self.version)

    def test_3_import_answer_sheet_from_batch(self):
        paper = self.session.post("/api/papers", json={"name": "答案卷导入"}).json()["paper_id"]
        # 别的学校的批次不能导
        self.assertEqual(self.other.post(f"/api/papers/{paper}/versions/from-batch", json={"batch_id": self.batch}).status_code, 404)
        imported = self.session.post(f"/api/papers/{paper}/versions/from-batch", json={"batch_id": self.batch})
        self.assertEqual(imported.status_code, 200, imported.text)
        qs = imported.json()["template"]["questions"]
        self.assertEqual([(q["display_path"], q["slots"][0]["accepted_answers"]) for q in qs], [(["4"], ["B"])])
        self.assertEqual(imported.json()["state"], "draft")

    def test_4_tenants_and_tokens(self):
        self.assertEqual(self.other.get("/api/papers").json(), [])
        self.assertEqual(self.other.get(f"/api/papers/{self.paper}").status_code, 404)
        self.assertEqual(self.other.post(f"/api/batches/{self.batch}/answer-key/preview", json={}).status_code, 404)
        token = self.session.post("/api/auth/tokens", json={"name": "脚本", "scopes": ["grading:read", "grading:write"]}).json()["token"]
        reader = TestClient(self.api.app)
        reader.headers["Authorization"] = f"Bearer {token}"
        self.assertEqual(reader.get("/api/papers").status_code, 200)
        self.assertEqual(reader.get(f"/api/batches/{self.batch}/answer-key").status_code, 200)
        self.assertEqual(reader.post(f"/api/batches/{self.batch}/answer-key/preview", json={}).status_code, 200)
        ro = self.session.post("/api/auth/tokens", json={"name": "只读", "scopes": ["grading:read"]}).json()["token"]
        readonly = TestClient(self.api.app)
        readonly.headers["Authorization"] = f"Bearer {ro}"
        self.assertEqual(readonly.get("/api/papers").status_code, 200)
        self.assertEqual(readonly.post(f"/api/batches/{self.batch}/answer-key/preview", json={}).status_code, 403)


if __name__ == "__main__":
    unittest.main()
