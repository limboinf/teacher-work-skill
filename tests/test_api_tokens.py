"""个人 API Token：仅存哈希、最小权限 scope、独立限频、调用审计，且复用多租户隔离。"""

import hashlib
import importlib
import io
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image


class ApiTokenTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        # app.api 是模块级单例；前面的测试模块可能已用别的临时目录导入过，这里强制重建
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            cls.api = importlib.reload(importlib.import_module("app.api"))
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("platform@example.com", "平台管理员")
        with cls.auth._db(write=True) as db:
            cls.admin_identity = cls.auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with cls.auth._db() as db:
            cls.admin_identity = cls.auth._identity(db, admin["id"])
        school_a = cls.auth.create_school(cls.admin_identity, "甲学校")
        school_b = cls.auth.create_school(cls.admin_identity, "乙学校")
        cls.teacher_a = cls.auth.create_user(cls.admin_identity, "a@example.com", "甲老师", school_a["id"], "teacher")
        cls.teacher_b = cls.auth.create_user(cls.admin_identity, "b@example.com", "乙老师", school_b["id"], "teacher")
        cls.session = TestClient(cls.api.app)
        cls.login(cls.session, cls.teacher_a)
        cls.other = TestClient(cls.api.app)
        cls.login(cls.other, cls.teacher_b)
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        with patch.object(cls.api.service, "enqueue", return_value=False):
            cls.batch = cls.session.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                         files={"files": ("a.png", image.getvalue(), "image/png")}).json()["id"]
            cls.foreign_batch = cls.other.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                               files={"files": ("b.png", image.getvalue(), "image/png")}).json()["id"]

    @classmethod
    def login(cls, client, user):
        result = client.post("/api/auth/login", json={"username": user["username"], "password": user["initial_password"]})
        assert result.status_code == 200, result.text
        client.headers["X-CSRF-Token"] = result.json()["csrf_token"]
        result = client.post("/api/auth/change-password", json={"current_password": user["initial_password"],
                                                                 "new_password": "Long-synthetic-password-123!"})
        assert result.status_code == 200, result.text
        client.headers["X-CSRF-Token"] = result.json()["csrf_token"]

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def mint(self, scopes, days=None, name="脚本"):
        response = self.session.post("/api/auth/tokens", json={"name": name, "scopes": scopes, "expires_in_days": days})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("no-store", response.headers["cache-control"])
        return response.json()

    @classmethod
    def bearer(cls, token):
        client = TestClient(cls.api.app)
        client.headers["Authorization"] = f"Bearer {token}"
        return client

    def test_plaintext_is_shown_once_and_only_hash_is_stored(self):
        created = self.mint(["grading:read"], days=30)
        token = created["token"]
        self.assertRegex(token, r"^twt_[a-f0-9]{8}_[A-Za-z0-9_-]{40,}$")
        self.assertEqual(created["scopes"], ["grading:read"])
        self.assertTrue(created["active"])
        with self.auth._db() as db:
            row = db.execute("SELECT * FROM auth_api_tokens WHERE id=?", (created["id"],)).fetchone()
            self.assertEqual(row["token_hash"], hashlib.sha256(token.encode()).hexdigest())
            self.assertNotIn(token, json.dumps(dict(row)))
            self.assertEqual(row["prefix"], token[:12])
        listed = self.session.get("/api/auth/tokens").json()
        match = [item for item in listed if item["id"] == created["id"]][0]
        self.assertNotIn("token", match)
        self.assertEqual(match["prefix"], token[:12])
        self.assertAlmostEqual(match["expires_at"] - match["created_at"], 30 * 86400, delta=5)

    def test_validation_of_name_scopes_and_expiry(self):
        for body in ({"name": "  ", "scopes": ["grading:read"]},
                     {"name": "x", "scopes": []},
                     {"name": "x", "scopes": ["admin:*"]},
                     {"name": "x", "scopes": ["grading:read"], "expires_in_days": 0},
                     {"name": "x", "scopes": ["grading:read"], "expires_in_days": 366}):
            with self.subTest(body=body):
                self.assertEqual(self.session.post("/api/auth/tokens", json=body).status_code, 422)
        self.assertEqual(self.mint(["grading:read"], name="长期")["expires_at"], None)

    def test_scopes_gate_reads_and_writes(self):
        read_only = self.bearer(self.mint(["grading:read"])["token"])
        writer = self.bearer(self.mint(["grading:read", "grading:write"])["token"])
        reporter = self.bearer(self.mint(["report:read"])["token"])
        self.assertEqual(read_only.get("/api/batches").status_code, 200)
        self.assertIn(self.batch, [b["id"] for b in read_only.get("/api/batches").json()])
        self.assertTrue(read_only.get(f"/api/batches/{self.batch}").json()["can_edit"])
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        denied = read_only.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                files={"files": ("c.png", image.getvalue(), "image/png")})
        self.assertEqual(denied.status_code, 403)
        self.assertIn("grading:write", denied.json()["detail"])
        with patch.object(self.api.service, "enqueue", return_value=False):
            created = writer.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                  files={"files": ("c.png", image.getvalue(), "image/png")})
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(writer.get(f"/api/batches/{self.batch}/report").status_code, 403)
        self.assertEqual(reporter.get(f"/api/batches/{self.batch}/report").status_code, 200)
        self.assertEqual(reporter.get(f"/api/batches/{self.batch}/report?format=markdown").status_code, 200)
        self.assertEqual(reporter.get("/api/batches").status_code, 403)
        self.assertEqual(writer.get("/api/batches").status_code, 200)

    def test_tokens_cannot_touch_account_routes_or_mint_tokens(self):
        client = self.bearer(self.mint(["grading:read", "grading:write", "report:read"])["token"])
        for path in ("/api/auth/me", "/api/auth/tokens", "/api/auth/tokens/usage", "/api/admin/users", "/api/admin/schools"):
            with self.subTest(path=path):
                self.assertEqual(client.get(path).status_code, 403)
        self.assertEqual(client.post("/api/auth/tokens", json={"name": "x", "scopes": ["grading:read"]}).status_code, 403)
        self.assertEqual(client.delete("/api/auth/tokens/nope").status_code, 403)
        self.assertEqual(self.session.post("/api/auth/tokens", json={"name": "x", "scopes": ["grading:read"]}).status_code, 200)

    def test_tenant_isolation_holds_for_tokens(self):
        client = self.bearer(self.mint(["grading:read", "grading:write"])["token"])
        self.assertNotIn(self.foreign_batch, [b["id"] for b in client.get("/api/batches").json()])
        self.assertEqual(client.get(f"/api/batches/{self.foreign_batch}").status_code, 404)
        self.assertEqual(client.delete(f"/api/batches/{self.foreign_batch}").status_code, 404)
        self.assertEqual(self.other.get(f"/api/batches/{self.batch}").status_code, 404)

    def test_invalid_expired_revoked_and_disabled_tokens_are_rejected(self):
        self.assertEqual(self.bearer("nope").get("/api/batches").status_code, 401)
        self.assertEqual(self.bearer("twt_zzzzzzzz_nope").get("/api/batches").status_code, 401)
        token = self.mint(["grading:read"], name="将吊销")["token"]
        client = self.bearer(token)
        self.assertEqual(client.get("/api/batches").status_code, 200)
        self.assertEqual(self.session.delete("/api/auth/tokens/missing").status_code, 404)
        token_id = [t for t in self.session.get("/api/auth/tokens").json() if t["name"] == "将吊销"][0]["id"]
        revoked = self.session.delete(f"/api/auth/tokens/{token_id}")
        self.assertEqual(revoked.status_code, 200, revoked.text)
        self.assertFalse(revoked.json()["active"])
        # 吊销后立刻失效，且重复吊销幂等
        self.assertEqual(client.get("/api/batches").status_code, 401)
        self.assertEqual(self.session.delete(f"/api/auth/tokens/{token_id}").status_code, 200)
        # 吊销记录有审计
        with self.auth._db() as db:
            actions = [r[0] for r in db.execute("SELECT action FROM auth_audit_logs WHERE target_id=?", (token_id,))]
        self.assertEqual(actions.count("api_token_revoked"), 1)
        self.assertIn("api_token_created", actions)
        # 过期
        expired = self.mint(["grading:read"], name="过期")
        with self.auth._db(write=True) as db:
            db.execute("UPDATE auth_api_tokens SET expires_at=? WHERE id=?", (time.time() - 1, expired["id"]))
        self.assertEqual(self.bearer(expired["token"]).get("/api/batches").status_code, 401)
        # 所属账号停用
        disabled = self.mint(["grading:read"], name="停用")
        with self.auth._db(write=True) as db:
            db.execute("UPDATE auth_users SET status='disabled' WHERE id=?", (self.teacher_a["id"],))
        try:
            self.assertEqual(self.bearer(disabled["token"]).get("/api/batches").status_code, 401)
        finally:
            with self.auth._db(write=True) as db:
                db.execute("UPDATE auth_users SET status='active' WHERE id=?", (self.teacher_a["id"],))

    def test_rate_limit_and_audit_trail_per_token(self):
        token = self.mint(["grading:read", "grading:write"], name="审计")
        client = self.bearer(token["token"])
        image = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(image, "PNG")
        with patch.object(self.api.service, "enqueue", return_value=False):
            created = client.post("/api/batches", data={"subject": "math", "grade": "g7"},
                                  files={"files": ("d.png", image.getvalue(), "image/png")})
            self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(client.get(f"/api/batches/{created.json()['id']}").status_code, 200)
        usage = self.session.get(f"/api/auth/tokens/usage?token_id={token['id']}").json()
        self.assertEqual({entry["path"] for entry in usage}, {"/api/batches", f"/api/batches/{created.json()['id']}"})
        post = [entry for entry in usage if entry["method"] == "POST"][0]
        self.assertEqual((post["status"], post["pages"]), (200, 1))
        self.assertGreaterEqual(post["duration_ms"], 0)
        listed = [t for t in self.session.get("/api/auth/tokens").json() if t["id"] == token["id"]][0]
        self.assertIsNotNone(listed["last_used_at"])
        with patch("app.auth.TOKEN_RATE_LIMIT", 3):
            self.auth._token_hits.clear()
            for _ in range(3):
                self.assertEqual(client.get("/api/batches").status_code, 200)
            limited = client.get("/api/batches")
        self.assertEqual(limited.status_code, 429)
        self.assertTrue(int(limited.headers["retry-after"]) >= 1)
        # 限频按 Token 独立：其它 Token 不受影响
        self.assertEqual(self.bearer(self.mint(["grading:read"], name="独立")["token"]).get("/api/batches").status_code, 200)

    def test_max_active_tokens_per_account(self):
        for _ in range(20):
            self.session.post("/api/auth/tokens", json={"name": "占位", "scopes": ["grading:read"]})
        response = self.session.post("/api/auth/tokens", json={"name": "超额", "scopes": ["grading:read"]})
        self.assertEqual(response.status_code, 409)
        with self.auth._db(write=True) as db:
            db.execute("UPDATE auth_api_tokens SET revoked_at=? WHERE user_id=? AND name='占位'", (time.time(), self.teacher_a["id"]))


if __name__ == "__main__":
    unittest.main()
