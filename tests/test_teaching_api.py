"""延伸闭环 HTTP 接口：家校沟通草稿、讲评课教案、个人资料库、用量与额度、知识点树；租户隔离与权限。"""
import importlib
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image


class TeachingAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            cls.api = importlib.reload(importlib.import_module("app.api"))
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("platform@example.com", "平台管理员")
        cls.admin_password = admin["initial_password"]
        with cls.auth._db() as db:
            cls.admin_identity = cls.auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with cls.auth._db() as db:
            cls.admin_identity = cls.auth._identity(db, admin["id"])
        school = cls.auth.create_school(cls.admin_identity, "甲学校")
        other = cls.auth.create_school(cls.admin_identity, "乙学校")
        cls.school = school["id"]
        cls.teacher = cls.auth.create_user(cls.admin_identity, "a@example.com", "甲老师", school["id"], "teacher")
        cls.foreign = cls.auth.create_user(cls.admin_identity, "b@example.com", "乙老师", other["id"], "teacher")
        cls.manager = cls.auth.create_user(cls.admin_identity, "m@example.com", "甲校管理员", school["id"], "school_admin")
        cls.foreign_manager = cls.auth.create_user(cls.admin_identity, "n@example.com", "乙校管理员", other["id"], "school_admin")
        cls.session, cls.other, cls.admin_client, cls.foreign_admin = (TestClient(cls.api.app) for _ in range(4))
        for client, user in ((cls.session, cls.teacher), (cls.other, cls.foreign), (cls.admin_client, cls.manager),
                             (cls.foreign_admin, cls.foreign_manager)):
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

        def result(handwriting, correct):
            return json.dumps({"status": "DONE", "revision": 0, "stats": {}, "pages": [{"width": 8, "height": 8, "questions": [
                {"index": "3", "type": "解答题", "title": "3. 解方程 $2x+1=5$", "knowledge_points": ["一元一次方程"],
                 "right_answer": "x=2", "answers": [{"handwriting": handwriting, "is_correct": correct, "right_answer": "x=2", "analysis": "", "box": []}]}]}]})
        with cls.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE id=?", (result("x=3", False), pages[0]["id"]))
            db.execute("UPDATE pages SET status='done', result=? WHERE id=?", (result("x=2", True), pages[1]["id"]))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_1_notice_lesson_plan_and_material_library(self):
        notice = self.session.post(f"/api/batches/{self.batch}/communication/notice",
                                   json={"style": "brief", "polish": False})
        self.assertEqual(notice.status_code, 200, notice.text)
        body = notice.json()
        self.assertIn("已批改完成", body["text"])
        self.assertIn("一元一次方程", body["text"])
        self.assertFalse(body["polished"])
        # 别的学校的老师不能给这个批次生成
        self.assertEqual(self.other.post(f"/api/batches/{self.batch}/communication/notice", json={}).status_code, 404)
        # 没配置 LLM 却要求润色 → 400，而不是假装润色过
        polished = self.session.post(f"/api/batches/{self.batch}/communication/notice", json={"polish": True})
        self.assertEqual(polished.status_code, 400 if not polished.json().get("polished") else 200)

        plan = self.session.post(f"/api/batches/{self.batch}/lesson-plan", json={"duration": 40})
        self.assertEqual(plan.status_code, 200, plan.text)
        self.assertIn("教学目标", plan.json()["text"])
        self.assertIn("典型错例：x=3", plan.json()["text"])
        self.assertEqual(plan.json()["tree"]["一元一次方程"]["id"], "math.middle.方程与不等式.一元一次方程")
        self.assertEqual(self.session.post(f"/api/batches/{self.batch}/lesson-plan", json={"duration": 5}).status_code, 400)

        # 自动沉淀到「我的资料」
        mine = self.session.get("/api/materials").json()
        self.assertEqual(sorted(m["kind"] for m in mine), ["lesson_plan", "notice"])
        self.assertEqual(mine[0]["batch_title"] and True, True)
        self.assertEqual(len(self.session.get(f"/api/materials?batch_id={self.batch}").json()), 2)
        self.assertEqual(len(self.session.get("/api/materials?kind=notice").json()), 1)
        self.assertEqual(self.other.get("/api/materials").json(), [])
        material = self.session.get(f"/api/materials/{body['material_id']}").json()
        self.assertEqual(material["kind_label"], "班级通报草稿")
        self.assertTrue(material["can_edit"])
        edited = self.session.patch(f"/api/materials/{body['material_id']}", json={"title": "改过的通报", "body": "新正文"})
        self.assertEqual((edited.status_code, edited.json()["title"]), (200, "改过的通报"))
        self.assertEqual(self.other.patch(f"/api/materials/{body['material_id']}", json={"title": "x"}).status_code, 404)
        self.assertEqual(self.other.delete(f"/api/materials/{body['material_id']}").status_code, 404)
        self.assertEqual(self.session.delete(f"/api/materials/{body['material_id']}").json(), {"ok": True})
        self.assertEqual(self.session.get(f"/api/materials/{body['material_id']}").status_code, 404)
        self.assertEqual(self.session.post("/api/materials", json={"kind": "nope", "title": "t", "body": "b"}).status_code, 400)
        manual = self.session.post("/api/materials", json={"kind": "report", "title": "我的记录", "body": "内容"})
        self.assertEqual((manual.status_code, manual.json()["kind_label"]), (200, "学情报告"))

    def test_2_student_message_uses_real_evidence(self):
        cls = self.session.post("/api/classes", json={"name": "三(2)班", "grade": "g7", "subject": "math", "privacy_confirmed": True}).json()
        imported = self.session.post(f"/api/classes/{cls['id']}/students/import", data={"text": "学号 姓名\n01 张三\n02 李四", "append": "false"})
        students = {s["display_name"]: s["id"] for s in imported.json()["students"]}
        bound = self.session.put(f"/api/pages/{self.pages[0]['id']}/student", json={"student_id": students["张三"]})
        self.assertEqual(bound.status_code, 200, bound.text)
        message = self.session.post(f"/api/students/{students['张三']}/communication/message", json={"style": "formal"})
        self.assertEqual(message.status_code, 200, message.text)
        text = message.json()["text"]
        self.assertIn("张三家长", text)
        self.assertIn("x=3", text)
        self.assertIn("我是甲老师，", text)
        self.assertNotIn("李四", text)
        self.assertEqual(self.other.post(f"/api/students/{students['张三']}/communication/message", json={}).status_code, 404)
        self.assertEqual(len(self.session.get("/api/materials?kind=message").json()), 1)

    def test_3_usage_quota_and_enforcement(self):
        mine = self.session.get("/api/usage").json()
        self.assertEqual((mine["pages"], mine["questions"], mine["batches"]), (2, 2, 1))
        self.assertIsNone(mine["quota"])
        self.assertFalse(mine["exhausted"])
        self.assertEqual(self.session.get("/api/usage?month=2027-13").status_code, 400)
        # 老师不能改限额
        self.assertEqual(self.session.put("/api/admin/quota", json={"scope": "school", "id": self.school, "monthly_pages": 2}).status_code, 403)
        # 别的学校的学校管理员碰不到本校；老师不管哪个学校都是 403
        self.assertEqual(self.foreign_admin.put("/api/admin/quota", json={"scope": "school", "id": self.school, "monthly_pages": 2}).status_code, 404)
        self.assertEqual(self.other.put("/api/admin/quota", json={"scope": "school", "id": self.school, "monthly_pages": 2}).status_code, 403)
        # 本校管理员只能给本校老师设限额
        self.assertEqual(self.admin_client.put("/api/admin/quota", json={"scope": "user", "id": self.foreign["id"], "monthly_pages": 5}).status_code, 404)
        # 本校管理员设学校限额 2 页：已用 2，再传 1 页 → 402
        denied = self.admin_client.put("/api/admin/quota", json={"scope": "school", "id": self.school, "monthly_pages": 2})
        self.assertEqual(denied.status_code, 200, denied.text)
        mine = self.session.get("/api/usage").json()
        self.assertEqual((mine["quota"], mine["remaining"], mine["warn"], mine["exhausted"]), (2, 0, True, True))
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        with patch.object(self.api.service, "enqueue", return_value=False):
            blocked = self.session.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                        files={"files": ("new.png", image.getvalue(), "image/png")})
            self.assertEqual(blocked.status_code, 402)
            self.assertIn("额度不足", blocked.json()["detail"])
            # 老师级限额 10 优先于学校级：放行
            self.assertEqual(self.admin_client.put("/api/admin/quota", json={"scope": "user", "id": self.teacher["id"], "monthly_pages": 10}).status_code, 200)
            allowed = self.session.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                        files={"files": ("new.png", image.getvalue(), "image/png")})
            self.assertEqual(allowed.status_code, 200, allowed.text)
        # 学校管理员看全校：按老师拆分
        school_view = self.admin_client.get("/api/usage").json()
        self.assertEqual([(t["name"], t["pages"], t["quota"]) for t in school_view["teachers"]], [("甲老师", 3, 10)])
        self.assertEqual(school_view["school_quota"], 2)
        # 平台管理员可以设任何学校
        platform = TestClient(self.api.app)
        r = platform.post("/api/auth/login", json={"username": "platform@example.com", "password": self.admin_password})
        platform.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        self.assertEqual(platform.put("/api/admin/quota", json={"scope": "school", "id": self.school, "monthly_pages": None}).status_code, 200)
        self.assertIsNone(self.session.get("/api/usage").json()["school_quota"])

    def test_4_knowledge_tree_and_match(self):
        tree = self.session.get("/api/knowledge/tree?subject=math&grade=g7").json()
        self.assertEqual(tree["stage"], "middle")
        self.assertEqual(tree["nodes"][0]["label"], "初中")
        self.assertEqual(self.session.get("/api/knowledge/tree?subject=history").status_code, 400)
        matched = self.session.post("/api/knowledge/match", json={"subject": "math", "grade": "g7", "labels": ["一元一次方程", "不知名"]}).json()
        self.assertEqual(matched["matches"]["一元一次方程"]["path"], "方程与不等式 / 一元一次方程")
        self.assertIsNone(matched["matches"]["不知名"]["id"])


if __name__ == "__main__":
    unittest.main()
