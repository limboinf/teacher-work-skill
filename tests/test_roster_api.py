"""班级与名单的 HTTP 接口：隐私确认、名单导入、绑定、进度与租户隔离、Token 权限。"""
import importlib
import io
import json
import os
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image


class RosterAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        # app.api 是模块级单例；前面的测试模块可能已用别的临时目录导入过，这里强制重建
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
        cls.teacher = cls.auth.create_user(cls.admin_identity, "a@example.com", "甲老师", school["id"], "teacher")
        cls.manager = cls.auth.create_user(cls.admin_identity, "m@example.com", "学校管理员", school["id"], "school_admin")
        other_school = cls.auth.create_school(cls.admin_identity, "乙学校")
        cls.foreign = cls.auth.create_user(cls.admin_identity, "b@example.com", "乙老师", other_school["id"], "teacher")
        cls.session, cls.admin_session, cls.other = TestClient(cls.api.app), TestClient(cls.api.app), TestClient(cls.api.app)
        for client, user in ((cls.session, cls.teacher), (cls.admin_session, cls.manager), (cls.other, cls.foreign)):
            result = client.post("/api/auth/login", json={"username": user["username"], "password": user["initial_password"]})
            assert result.status_code == 200, result.text
            client.headers["X-CSRF-Token"] = result.json()["csrf_token"]
            result = client.post("/api/auth/change-password", json={"current_password": user["initial_password"],
                                                                     "new_password": "Long-synthetic-password-123!"})
            assert result.status_code == 200, result.text
            client.headers["X-CSRF-Token"] = result.json()["csrf_token"]
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        with patch.object(cls.api.service, "enqueue", return_value=False):
            cls.batch = cls.session.post("/api/batches", data={"subject": "math", "grade": "g3"},
                                         files=[("files", ("张三.png", image.getvalue(), "image/png")),
                                                ("files", ("01.jpg", image.getvalue(), "image/jpeg"))]).json()["id"]

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_1_real_names_need_confirmation_and_import_accepts_text_and_files(self):
        denied = self.session.post("/api/classes", json={"name": "三(2)班", "grade": "g3"})
        self.assertEqual(denied.status_code, 400)
        self.assertIn("授权", denied.json()["detail"])
        created = self.session.post("/api/classes", json={"name": "三(2)班", "grade": "g3", "subject": "math",
                                                          "privacy_confirmed": True})
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual((created.json()["mode"], created.json()["can_edit"], created.json()["owner_name"]),
                         ("name", True, "甲老师"))
        class_id = created.json()["id"]
        imported = self.session.post(f"/api/classes/{class_id}/students/import",
                                     data={"text": "学号 姓名\n01 张三\n02 李四", "append": "false"})
        self.assertEqual(imported.status_code, 200, imported.text)
        self.assertEqual([s["display_name"] for s in imported.json()["students"]], ["张三", "李四"])
        csv_file = "姓名,学号\n王五,03\n".encode("gb18030")
        appended = self.session.post(f"/api/classes/{class_id}/students/import", data={"append": "true"},
                                     files={"file": ("名单.csv", csv_file, "text/csv")})
        self.assertEqual([s["display_name"] for s in appended.json()["students"]], ["张三", "李四", "王五"])
        listed = self.session.get("/api/classes").json()
        self.assertEqual([(c["id"], c["student_count"]) for c in listed], [(class_id, 3)])

    def test_2_binding_progress_and_exports(self):
        class_id = self.session.get("/api/classes").json()[0]["id"]
        students = self.session.get(f"/api/classes/{class_id}/students").json()
        self.assertEqual(self.session.put(f"/api/batches/{self.batch}/class", json={"class_id": class_id}).status_code, 200)
        bound = self.session.post(f"/api/batches/{self.batch}/roster/auto-bind").json()
        self.assertEqual(bound, {"bound": 2, "ambiguous": []})
        progress = self.session.get(f"/api/batches/{self.batch}/roster").json()
        self.assertEqual(progress["class"]["name"], "三(2)班")
        self.assertEqual([s["display_name"] for s in progress["submitted"]], ["张三"])
        self.assertEqual([s["display_name"] for s in progress["missing"]], ["李四", "王五"])
        page = self.session.get(f"/api/batches/{self.batch}").json()["pages"][0]
        self.assertEqual((page["name"], page["student_name"]), ("张三.png", "张三"))
        self.assertEqual(self.session.get(f"/api/batches/{self.batch}").json()["class_name"], "三(2)班")
        # 手动改绑给王五
        wang = students[2]["id"]
        changed = self.session.put(f"/api/pages/{page['id']}/student", json={"student_id": wang})
        self.assertEqual(changed.json(), {"page_id": page["id"], "student_id": wang})
        self.assertEqual(self.session.put(f"/api/pages/{page['id']}/student", json={"student_id": "stu_xxx"}).status_code, 400)
        # 页面写入合成结果（无需云端），导出时把渲染步骤替换掉，只验证按学生重命名
        done = {"status": "DONE", "revision": 0, "stats": {"questions": 0},
                "pages": [{"width": 8, "height": 8, "image_data_url": "data:image/png;base64,AAAA", "questions": []}]}
        with self.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE batch_id=?", (json.dumps(done), self.batch))
        with patch.object(self.api, "_marked_images", return_value=[("001_张三.png", b"x"), ("002_01.png", b"y")]):
            exported = self.session.get(f"/api/batches/{self.batch}/export/by-student.zip")
        self.assertEqual(exported.status_code, 200, exported.text)
        self.assertEqual(exported.headers["content-type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
            self.assertEqual(archive.namelist(), ["王五.png", "张三.png"])
        # 把第二页解绑后放进「未绑定」
        second = self.session.get(f"/api/batches/{self.batch}").json()["pages"][1]["id"]
        self.session.put(f"/api/pages/{second}/student", json={"student_id": None})
        with patch.object(self.api, "_marked_images", return_value=[("001_张三.png", b"x"), ("002_01.png", b"y")]):
            exported = self.session.get(f"/api/batches/{self.batch}/export/by-student.zip")
        with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
            self.assertEqual(archive.namelist(), ["王五.png", "未绑定/002_01.png"])
        profile = self.session.get(f"/api/students/{wang}/profile")
        self.assertEqual(profile.status_code, 200)
        self.assertEqual(profile.json()["totals"], {"batches": 0, "answers": 0, "correct": 0, "wrong": 0, "accuracy": None})
        self.assertEqual(self.session.get(f"/api/students/{wang}/mistakes?format=html").status_code, 200)
        self.assertEqual(self.session.get(f"/api/students/{wang}/mistakes?format=pdf").status_code, 400)
        self.assertEqual(self.session.get(f"/api/classes/{class_id}/map").json()["scope"][:2], "只统")

    def test_3_tenants_and_tokens(self):
        class_id = self.session.get("/api/classes").json()[0]["id"]
        student_id = self.session.get(f"/api/classes/{class_id}/students").json()[0]["id"]
        # 外校老师完全看不到
        for path in (f"/api/classes/{class_id}", f"/api/classes/{class_id}/students", f"/api/classes/{class_id}/map",
                     f"/api/students/{student_id}/profile", f"/api/batches/{self.batch}/roster"):
            self.assertEqual(self.other.get(path).status_code, 404, path)
        self.assertEqual(self.other.get("/api/classes").json(), [])
        # 本校管理员可读、不可改
        self.assertEqual(self.admin_session.get(f"/api/classes/{class_id}").json()["can_edit"], False)
        self.assertEqual(self.admin_session.get(f"/api/batches/{self.batch}/roster").status_code, 200)
        self.assertEqual(self.admin_session.get(f"/api/classes/{class_id}/map").status_code, 200)
        self.assertEqual(self.admin_session.post(f"/api/classes/{class_id}/students", json={"items": [{"name": "赵六"}]}).status_code, 404)
        self.assertEqual(self.admin_session.put(f"/api/batches/{self.batch}/class", json={"class_id": None}).status_code, 404)
        self.assertEqual(self.admin_session.delete(f"/api/classes/{class_id}").status_code, 404)
        # 个人 API Token：名单读取要 grading:read，错题本要 report:read，绑定要 grading:write
        token = self.session.post("/api/auth/tokens", json={"name": "脚本", "scopes": ["grading:read"]}).json()["token"]
        reader = TestClient(self.api.app)
        reader.headers["Authorization"] = f"Bearer {token}"
        self.assertEqual(reader.get("/api/classes").status_code, 200)
        self.assertEqual(reader.get(f"/api/batches/{self.batch}/roster").status_code, 200)
        self.assertEqual(reader.get(f"/api/students/{student_id}/mistakes?format=html").status_code, 403)
        self.assertEqual(reader.put(f"/api/pages/x/student", json={"student_id": None}).status_code, 403)
        report_token = self.session.post("/api/auth/tokens", json={"name": "报告", "scopes": ["report:read"]}).json()["token"]
        reporter = TestClient(self.api.app)
        reporter.headers["Authorization"] = f"Bearer {report_token}"
        self.assertEqual(reporter.get(f"/api/students/{student_id}/mistakes?format=html").status_code, 200)
        self.assertEqual(reporter.get("/api/classes").status_code, 403)


if __name__ == "__main__":
    unittest.main()
