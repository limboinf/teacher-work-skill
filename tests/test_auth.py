"""真实 SQLite + HTTP 边界认证回归，不触碰工作台历史数据。"""
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.auth import AuthService, Identity, create_auth_router, get_current_identity


class AuthTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.auth = AuthService(Path(self.temp.name) / "work.sqlite3", cookie_secure=False)
        app = FastAPI()
        app.state.auth = self.auth
        app.include_router(create_auth_router(self.auth))

        @app.get("/api/work")
        def work(identity: Identity = Depends(get_current_identity)):
            return {"owner": identity.user_id}

        @app.post("/api/work")
        def write_work(identity: Identity = Depends(get_current_identity)):
            return {"owner": identity.user_id}

        self.app = app
        self.client = TestClient(app)
        result = self.auth.bootstrap_admin("admin@example.com", "管理员")
        self.admin_password = result["initial_password"]
        self.admin_id = result["id"]
        self.login(self.client, "admin@example.com", self.admin_password)
        self.change(self.client, self.admin_password, "Admin-new-password123!")
        self.admin = self.identity(self.admin_id)
        self.school = self.auth.create_school(self.admin, "第一学校")
        self.other_school = self.auth.create_school(self.admin, "第二学校")

    def identity(self, user_id):
        with self.auth._db() as db:
            return self.auth._identity(db, user_id)

    def login(self, client, username, password):
        response = client.post("/api/auth/login", json={"username": username, "password": password})
        self.assertEqual(response.status_code, 200, response.text)
        client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        return response

    def change(self, client, old, new):
        response = client.post("/api/auth/change-password", json={"current_password": old, "new_password": new})
        self.assertEqual(response.status_code, 200, response.text)
        client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        return response

    def user(self, username="teacher@example.com", school=None, role="teacher"):
        return self.auth.create_user(self.admin, username, "老师", (school or self.school)["id"], role)

    def logged_teacher(self, username="teacher@example.com", school=None, role="teacher"):
        user = self.user(username, school, role)
        client = TestClient(self.app)
        self.login(client, username, user["initial_password"])
        self.change(client, user["initial_password"], "教师专属新密码足够十二个字符123")
        return user, client

    def test_bootstrap_is_once_and_preserves_existing_tables(self):
        with self.assertRaisesRegex(Exception, "409"):
            self.auth.bootstrap_admin("otheradmin@example.com", "管理员")
        with sqlite3.connect(self.auth.db_path) as db:
            db.execute("CREATE TABLE batches(id TEXT)")
            db.execute("INSERT INTO batches VALUES('old')")
        AuthService(self.auth.db_path)
        with sqlite3.connect(self.auth.db_path) as db:
            self.assertEqual(db.execute("SELECT id FROM batches").fetchall(), [("old",)])

    def test_first_change_gate_rotation_and_unicode_password(self):
        user = self.user()
        client = TestClient(self.app)
        response = self.login(client, "teacher@example.com", user["initial_password"])
        self.assertTrue(response.json()["user"]["must_change_password"])
        old_token = client.cookies.get(self.auth.cookie_name)
        self.assertEqual(client.get("/api/auth/me").status_code, 200)
        self.assertEqual(client.get("/api/work").status_code, 403)
        self.assertEqual(client.get("/api/admin/users").status_code, 403)
        self.change(client, user["initial_password"], "教师专属新密码足够十二个字符123")
        self.assertEqual(client.get("/api/work").status_code, 200)
        stale = TestClient(self.app)
        stale.cookies.set(self.auth.cookie_name, old_token)
        self.assertEqual(stale.get("/api/auth/me").status_code, 401)
        self.assertNotEqual(old_token, client.cookies.get(self.auth.cookie_name))

    def test_update_profile_changes_name_and_keeps_session(self):
        user, client = self.logged_teacher()
        response = client.put("/api/auth/me", json={"display_name": "  王老师  "})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["user"]["display_name"], "王老师")
        self.assertEqual(self.identity(user["id"]).name, "王老师")
        # 改名不轮换会话，仍可直接访问业务接口。
        self.assertEqual(client.get("/api/work").status_code, 200)
        self.assertEqual(client.put("/api/auth/me", json={"display_name": "   "}).status_code, 422)
        self.assertEqual(client.put("/api/auth/me", json={"display_name": "x" * 101}).status_code, 422)

    def test_csrf_origin_and_anonymous(self):
        anonymous = TestClient(self.app)
        self.assertEqual(anonymous.get("/api/work").status_code, 401)
        self.assertEqual(anonymous.post("/api/auth/login", headers={"Origin": "https://evil.test"},
                         json={"username": "admin@example.com", "password": self.admin_password}).status_code, 403)
        user, client = self.logged_teacher()
        self.assertEqual(client.post("/api/work").status_code, 200)
        self.assertEqual(client.post("/api/work", headers={"X-CSRF-Token": ""}).status_code, 403)
        self.assertEqual(client.post("/api/work", headers={"Origin": "https://evil.test"}).status_code, 403)
        self.assertEqual(client.post("/api/work", headers={"Sec-Fetch-Site": "cross-site"}).status_code, 403)
        self.assertEqual(client.post("/api/work", headers={"Origin": "http://testserver"}).status_code, 200)

    def test_roles_and_school_admin_boundary(self):
        manager, manager_client = self.logged_teacher("manager@example.com", role="school_admin")
        teacher = self.user()
        other = self.user("other@example.com", self.other_school)
        listed = manager_client.get("/api/admin/users").json()
        self.assertEqual({u["id"] for u in listed}, {manager["id"], teacher["id"]})
        self.assertEqual(manager_client.post("/api/admin/users", json={"username": "newteacher@example.com", "display_name": "新老师",
                         "school_id": self.school["id"]}).status_code, 403)
        self.assertEqual(manager_client.post(f'/api/admin/users/{teacher["id"]}/reset-password').status_code, 200)
        self.assertEqual(manager_client.patch(f'/api/admin/users/{other["id"]}', json={"status": "disabled"}).status_code, 404)
        self.assertEqual(manager_client.post(f'/api/admin/users/{other["id"]}/reset-password').status_code, 404)
        self.assertEqual(manager_client.post(f'/api/admin/users/{self.admin_id}/reset-password').status_code, 404)
        self.assertEqual(manager_client.patch(f'/api/admin/schools/{self.school["id"]}', json={"status": "disabled"}).status_code, 403)
        _, client = self.logged_teacher("ordinary@example.com")
        self.assertEqual(client.get("/api/admin/users").status_code, 403)
        self.assertEqual(client.get("/api/admin/schools").status_code, 403)

    def test_disable_reset_logout_revoke_immediately(self):
        user, client = self.logged_teacher()
        self.auth.set_user_status(self.admin, user["id"], "disabled")
        self.assertEqual(client.get("/api/auth/me").status_code, 401)
        self.auth.set_user_status(self.admin, user["id"], "active")
        self.assertEqual(client.get("/api/auth/me").status_code, 401)
        self.login(client, "teacher@example.com", "教师专属新密码足够十二个字符123")
        reset = self.auth.reset_password(self.admin, user["id"])
        self.assertEqual(client.get("/api/auth/me").status_code, 401)
        self.login(client, "teacher@example.com", reset["initial_password"])
        self.assertEqual(client.get("/api/work").status_code, 403)
        self.assertEqual(client.post("/api/auth/logout").status_code, 200)
        self.assertEqual(client.get("/api/auth/me").status_code, 401)

    def test_school_disable_revokes_all_and_isolation_retains_other_school(self):
        user, client = self.logged_teacher()
        _, other = self.logged_teacher("other@example.com", self.other_school)
        self.auth.set_school_status(self.admin, self.school["id"], "disabled")
        self.assertEqual(client.get("/api/auth/me").status_code, 401)
        self.assertEqual(other.get("/api/auth/me").status_code, 200)
        self.auth.set_school_status(self.admin, self.school["id"], "active")
        self.assertEqual(client.get("/api/auth/me").status_code, 401)

    def test_hashes_only_and_private_responses(self):
        user, client = self.logged_teacher()
        token = client.cookies.get(self.auth.cookie_name)
        with sqlite3.connect(self.auth.db_path) as db:
            raw = "\n".join(str(row) for table in ("auth_users", "auth_sessions", "auth_audit_logs")
                            for row in db.execute(f"SELECT * FROM {table}"))
        self.assertNotIn(token, raw)
        self.assertNotIn(user["initial_password"], raw)
        self.assertNotIn("教师专属新密码足够十二个字符123", raw)
        self.assertIn("$argon2id$", raw)
        self.assertEqual(self.client.get("/api/admin/users").headers["cache-control"], "private, no-store")
        self.assertNotIn("password_hash", self.client.get("/api/admin/users").text)
        self.assertNotIn("initial_password", self.client.get("/api/admin/users").text)
        secure = TestClient(self.app, base_url="https://testserver")
        self.auth.cookie_secure = True
        response = secure.post("/api/auth/login", json={"username": "admin@example.com", "password": "Admin-new-password123!"})
        cookie = response.headers["set-cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("Secure", cookie)
        self.assertIn("SameSite=lax", cookie)

    def test_one_time_password_responses_are_never_cached_or_audited(self):
        created = self.client.post("/api/admin/users", json={"username": "newteacher@example.com", "display_name": "新老师",
                                   "school_id": self.school["id"]})
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.headers["cache-control"], "private, no-store")
        body = created.json()
        reset = self.client.post(f'/api/admin/users/{body["id"]}/reset-password')
        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertEqual(reset.headers["cache-control"], "private, no-store")
        self.assertNotEqual(body["initial_password"], reset.json()["initial_password"])
        with self.auth._db() as db:
            logs = str([tuple(row) for row in db.execute("SELECT * FROM auth_audit_logs")])
        self.assertNotIn(body["initial_password"], logs)
        self.assertNotIn(reset.json()["initial_password"], logs)

    def test_persistent_login_limit_expiry_and_session_expiry(self):
        anonymous = TestClient(self.app)
        for _ in range(8):
            self.assertEqual(anonymous.post("/api/auth/login", json={"username": "missing", "password": "wrong"}).status_code, 401)
        restarted = AuthService(self.auth.db_path, cookie_secure=False)
        with self.assertRaisesRegex(Exception, "429"):
            restarted.login("missing", "wrong", "testclient")
        response = anonymous.post("/api/auth/login", json={"username": "missing", "password": "wrong"})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["retry-after"], "900")
        with patch("app.auth.time.time", return_value=__import__("time").time() + 1000):
            self.assertEqual(anonymous.post("/api/auth/login", json={"username": "missing", "password": "wrong"}).status_code, 401)
        with self.auth._db(write=True) as db:
            db.execute("UPDATE auth_sessions SET expires_at=0")
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

    def test_case_insensitive_accounts_and_unusable_school(self):
        self.user("Teacher@example.com")
        response = self.client.post("/api/admin/users", json={"username": "TEACHER@example.com", "display_name": "重复",
                                   "school_id": self.school["id"]})
        self.assertEqual(response.status_code, 409)
        response = self.client.post("/api/admin/users", json={"username": "baduser@example.com", "display_name": "新老师",
                                   "school_id": "missing"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.post("/api/admin/schools", json={"name": "  "}).status_code, 422)

    def test_new_accounts_require_bare_email_addresses(self):
        bootstrap = AuthService(Path(self.temp.name) / "fresh.sqlite3")
        invalid = ["teacher", "teacher@", "teacher@example", "teacher..name@example.com",
                   "Name <teacher@example.com>", "<teacher@example.com>",
                   "teacher@example.com\nBcc: other@example.com", "老师@example.com"]
        for username in invalid:
            with self.subTest(username=username):
                response = self.client.post("/api/admin/users", json={
                    "username": username, "display_name": "老师", "school_id": self.school["id"]})
                self.assertEqual(response.status_code, 422, response.text)
                with self.assertRaises(HTTPException) as raised:
                    self.auth.create_user(self.admin, username, "老师", self.school["id"], "teacher")
                self.assertEqual(raised.exception.status_code, 422)
                with self.assertRaises(HTTPException) as raised:
                    bootstrap.bootstrap_admin(username, "管理员")
                self.assertEqual(raised.exception.status_code, 422)
        with bootstrap._db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM auth_users").fetchone()[0], 0)

    def test_email_normalization_and_international_domain_uniqueness(self):
        user = self.user(" Teacher+Math@例子.中国 ")
        canonical = "teacher+math@xn--fsqu00a.xn--fiqs8s"
        self.assertEqual(user["username"], canonical)
        for username in ["TEACHER+MATH@例子.中国", canonical.upper()]:
            with self.subTest(username=username):
                client = TestClient(self.app)
                response = self.login(client, username, user["initial_password"])
                self.assertEqual(response.json()["user"]["username"], canonical)
                duplicate = self.client.post("/api/admin/users", json={
                    "username": username, "display_name": "重复", "school_id": self.other_school["id"]})
                self.assertEqual(duplicate.status_code, 409, duplicate.text)
        bootstrap = AuthService(Path(self.temp.name) / "normalized.sqlite3")
        created = bootstrap.bootstrap_admin(" Admin@EXAMPLE.COM ", "管理员")
        self.assertEqual(created["username"], "admin@example.com")

    def test_email_accounts_longer_than_previous_username_limit(self):
        username = "t" * 64 + "@" + ".".join(["a" * 63, "b" * 63, "c" * 61])
        self.assertEqual(len(username), 254)
        created = self.client.post("/api/admin/users", json={
            "username": username, "display_name": "老师", "school_id": self.school["id"]})
        self.assertEqual(created.status_code, 200, created.text)
        self.login(TestClient(self.app), username.upper(), created.json()["initial_password"])
        too_long = self.client.post("/api/admin/users", json={
            "username": "x" + username, "display_name": "老师", "school_id": self.school["id"]})
        self.assertEqual(too_long.status_code, 422)

    def test_existing_non_email_accounts_still_log_in(self):
        teacher = self.user()
        # 模拟策略变更前已经存储的账号，不走新的账号创建校验。
        with self.auth._db(write=True) as db:
            db.execute("UPDATE auth_users SET username='legacy.teacher' WHERE id=?", (teacher["id"],))
            db.execute("UPDATE auth_users SET username='legacy.admin' WHERE id=?", (self.admin_id,))
        response = self.login(TestClient(self.app), " LEGACY.TEACHER ", teacher["initial_password"])
        self.assertEqual(response.json()["user"]["id"], teacher["id"])
        response = self.login(TestClient(self.app), "LEGACY.ADMIN", "Admin-new-password123!")
        self.assertEqual(response.json()["user"]["id"], self.admin_id)
        anonymous = TestClient(self.app)
        response = anonymous.post("/api/auth/login", json={"username": "unknown-legacy", "password": "wrong"})
        self.assertEqual(response.status_code, 401)

    def test_bootstrap_email_collision_returns_conflict(self):
        with self.auth._db(write=True) as db:
            db.execute("UPDATE auth_users SET platform_admin=0 WHERE id=?", (self.admin_id,))
        with self.assertRaises(HTTPException) as raised:
            self.auth.bootstrap_admin("ADMIN@EXAMPLE.COM", "管理员")
        self.assertEqual(raised.exception.status_code, 409)

    def test_change_password_enforces_eight_character_minimum(self):
        user = self.user()
        client = TestClient(self.app)
        self.login(client, user["username"], user["initial_password"])
        too_short = client.post(
            "/api/auth/change-password",
            json={"current_password": user["initial_password"], "new_password": "short77"},
        )
        self.assertEqual(too_short.status_code, 422)
        self.assertEqual(too_short.json()["detail"], "密码长度须为 8–128 个字符")
        self.change(client, user["initial_password"], "valid888")
        self.login(TestClient(self.app), user["username"], "valid888")


if __name__ == "__main__":
    unittest.main()
