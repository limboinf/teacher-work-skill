"""HTTP authorization checks use synthetic data and never invoke the OCR service."""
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


class TenantAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            cls.api = importlib.import_module("app.api")
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("platform@example.com", "平台管理员")
        with cls.auth._db() as db:
            admin_identity = cls.auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with cls.auth._db() as db:
            admin_identity = cls.auth._identity(db, admin["id"])
        schools = [cls.auth.create_school(admin_identity, n) for n in ("甲学校", "乙学校")]
        cls.users = [cls.auth.create_user(admin_identity, n, n, school["id"], "teacher")
                     for n, school in zip(("teacher_a@example.com", "teacher_b@example.com", "teacher_c@example.com"), (schools[0], schools[1], schools[0]))]
        cls.managers = [cls.auth.create_user(admin_identity, f"manager_{i}@example.com", "学校管理员", school["id"], "school_admin")
                        for i, school in enumerate(schools)]
        cls.clients = []
        cls.manager_clients = []
        for index, user in enumerate(cls.users + cls.managers):
            client = TestClient(cls.api.app)
            result = client.post("/api/auth/login", json={"username": user["username"], "password": user["initial_password"]})
            assert result.status_code == 200, result.text
            client.headers["X-CSRF-Token"] = result.json()["csrf_token"]
            result = client.post("/api/auth/change-password", json={"current_password": user["initial_password"], "new_password": "Long-synthetic-password-123!"})
            assert result.status_code == 200, result.text
            client.headers["X-CSRF-Token"] = result.json()["csrf_token"]
            (cls.clients if index < len(cls.users) else cls.manager_clients).append(client)
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        resources = []
        for client in (cls.clients[0], cls.clients[1], cls.manager_clients[0]):
            with patch.object(cls.api.service, "enqueue", return_value=False):
                result = client.post(
                    "/api/batches",
                    data={"subject": "math", "grade": "g7"},
                    files={"files": ("synthetic.png", image.getvalue(), "image/png")},
                )
            assert result.status_code == 200, result.text
            batch_id = result.json()["id"]
            page_id = client.get(f"/api/batches/{batch_id}").json()["pages"][0]["id"]
            # 直接写入临时库的合成结果，读取成功不依赖云端 OCR。
            with cls.api.service._db() as db:
                db.execute("UPDATE pages SET status='done',result=? WHERE id=?", (json.dumps({
                    "status": "DONE", "revision": 0, "stats": {"questions": 0},
                    "pages": [{"width": 8, "height": 8, "questions": []}],
                }), page_id))
            resources.append((batch_id, page_id))
        (cls.batch, cls.page), (cls.foreign_batch, cls.foreign_page), (cls.manager_batch, cls.manager_page) = resources

    @classmethod
    def tearDownClass(cls):
        for client in cls.clients + cls.manager_clients:
            client.close()
        cls.tmp.cleanup()

    def test_owner_can_read_and_image_is_not_cached(self):
        owner = self.clients[0]
        batches = owner.get("/api/batches").json()
        self.assertEqual([item["id"] for item in batches], [self.batch])
        self.assertTrue(batches[0]["can_edit"])
        self.assertEqual(batches[0]["owner_name"], self.users[0]["display_name"])
        self.assertTrue(owner.get(f"/api/batches/{self.batch}").json()["can_edit"])
        response = owner.get(f"/api/pages/{self.page}/image")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "private, no-store")

    def test_other_teacher_cannot_access_any_resource_or_modify(self):
        for other in self.clients[1:]:
            self.assertNotIn(self.batch, [item["id"] for item in other.get("/api/batches").json()])
            self.assertNotIn(self.manager_batch, [item["id"] for item in other.get("/api/batches").json()])
            for path in (f"/api/batches/{self.batch}", f"/api/pages/{self.page}/image", f"/api/pages/{self.page}/result"):
                self.assertEqual(other.get(path).status_code, 404, path)
            with patch.object(self.api.service, "enqueue") as enqueue:
                self.assertEqual(other.post(f"/api/batches/{self.batch}/start").status_code, 404)
                self.assertEqual(other.post(f"/api/pages/{self.page}/retry", json={}).status_code, 404)
                self.assertEqual(other.put(f"/api/pages/{self.page}/canvas", json={"expected_revision": 0, "event_id": "x"}).status_code, 404)
                enqueue.assert_not_called()

    def assert_cannot_modify(self, client, batch_id, page_id):
        with patch.object(self.api.service, "enqueue") as enqueue, \
                patch.object(self.api.service, "retry_page") as retry, \
                patch.object(self.api.service, "save_canvas") as save:
            self.assertEqual(client.post(f"/api/batches/{batch_id}/start").status_code, 404)
            self.assertEqual(client.post(f"/api/pages/{page_id}/retry", json={}).status_code, 404)
            self.assertEqual(client.put(f"/api/pages/{page_id}/canvas", json={
                "expected_revision": 0, "event_id": "forbidden-write",
            }).status_code, 404)
            enqueue.assert_not_called()
            retry.assert_not_called()
            save.assert_not_called()

    def test_school_admin_can_read_school_teacher_work_but_cannot_modify_it(self):
        manager = self.manager_clients[0]
        response = manager.get("/api/batches")
        self.assertEqual(response.status_code, 200)
        self.assertEqual({item["id"] for item in response.json()}, {self.batch, self.manager_batch})
        batches = {item["id"]: item for item in response.json()}
        self.assertFalse(batches[self.batch]["can_edit"])
        self.assertEqual(batches[self.batch]["owner_name"], self.users[0]["display_name"])
        self.assertTrue(batches[self.manager_batch]["can_edit"])
        for path in (f"/api/batches/{self.batch}", f"/api/pages/{self.page}/image", f"/api/pages/{self.page}/result"):
            with self.subTest(path=path):
                response = manager.get(path)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.headers["cache-control"], "private, no-store")
                if path.endswith("/result"):
                    self.assertEqual(response.json()["page_id"], self.page)
                elif path.startswith("/api/batches/"):
                    self.assertEqual(response.json()["pages"][0]["id"], self.page)
                    self.assertFalse(response.json()["can_edit"])
                    self.assertEqual(response.json()["owner_name"], self.users[0]["display_name"])
                    self.assertNotIn("image_path", response.text)
        self.assert_cannot_modify(manager, self.batch, self.page)

    def test_school_admin_cannot_read_or_modify_foreign_school_work(self):
        for manager, batch_id, page_id in (
            (self.manager_clients[0], self.foreign_batch, self.foreign_page),
            (self.manager_clients[1], self.batch, self.page),
        ):
            with self.subTest(batch_id=batch_id):
                self.assertNotIn(batch_id, [item["id"] for item in manager.get("/api/batches").json()])
                for path in (f"/api/batches/{batch_id}", f"/api/pages/{page_id}/image", f"/api/pages/{page_id}/result"):
                    self.assertEqual(manager.get(path).status_code, 404, path)
                self.assert_cannot_modify(manager, batch_id, page_id)

    def test_teacher_cannot_read_or_modify_school_admin_work(self):
        teacher = self.clients[0]
        for path in (f"/api/batches/{self.manager_batch}", f"/api/pages/{self.manager_page}/image", f"/api/pages/{self.manager_page}/result"):
            self.assertEqual(teacher.get(path).status_code, 404, path)
        self.assert_cannot_modify(teacher, self.manager_batch, self.manager_page)

    def test_school_admin_and_teacher_can_modify_their_own_work(self):
        for client, batch_id, page_id in (
            (self.clients[0], self.batch, self.page),
            (self.manager_clients[0], self.manager_batch, self.manager_page),
        ):
            with self.subTest(batch_id=batch_id), \
                    patch.object(self.api.service, "enqueue", return_value=False) as enqueue, \
                    patch.object(self.api.service, "retry_page") as retry, \
                    patch.object(self.api.service, "save_canvas", return_value=1) as save:
                self.assertEqual(client.post(f"/api/batches/{batch_id}/start").status_code, 200)
                self.assertEqual(client.post(f"/api/pages/{page_id}/retry", json={}).status_code, 200)
                response = client.put(f"/api/pages/{page_id}/canvas", json={
                    "expected_revision": 0, "event_id": "owner-write",
                })
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), {"revision": 1})
                self.assertEqual(enqueue.call_count, 2)
                retry.assert_called_once_with(page_id, allow_resubmit=False)
                self.assertEqual(save.call_args.args[0], page_id)

    def test_anonymous_and_missing_csrf_are_rejected(self):
        self.assertEqual(TestClient(self.api.app).get("/api/batches").status_code, 401)
        csrf = self.clients[0].headers.pop("X-CSRF-Token")
        try:
            self.assertEqual(self.clients[0].post(f"/api/batches/{self.batch}/start").status_code, 403)
        finally:
            self.clients[0].headers["X-CSRF-Token"] = csrf


if __name__ == "__main__":
    unittest.main()
