"""服务端会话与账号管理。初始化：python -m app.auth bootstrap-admin --help。"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from email_validator import EmailNotValidError, validate_email
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

PASSWORD_HASHER = PasswordHasher()
UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
PASSWORD_ROUTES = {"/api/auth/me", "/api/auth/change-password", "/api/auth/password", "/api/auth/logout"}


@dataclass(frozen=True)
class Identity:
    user_id: str
    username: str
    name: str
    role: str
    school_id: str | None
    school_name: str | None
    must_change_password: bool

    def public(self) -> dict:
        result = asdict(self)
        result["id"] = result.pop("user_id")
        result["display_name"] = result.pop("name")
        return result


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _password(value: str) -> str:
    if len(value) < 12 or len(value) > 128:
        raise HTTPException(422, "密码长度须为 12–128 个字符")
    return value


def _email_username(value: str) -> str:
    try:
        email = validate_email(value.strip(), check_deliverability=False,
                               allow_display_name=False, allow_smtputf8=False)
    except EmailNotValidError:
        raise HTTPException(422, "请输入有效的邮箱地址，不含姓名或尖括号") from None
    # ASCII 域名统一国际域名的不同写法，配合 NOCASE 唯一约束。
    return email.ascii_email.lower()


def _login_username(value: str) -> str:
    try:
        return _email_username(value)
    except HTTPException:
        # 历史非邮箱账号继续使用原有规则登录，不因新建账号策略被锁在门外。
        return value.strip().lower()


class AuthService:
    cookie_name = "teacher_session"

    def __init__(self, db_path: str | Path, *, cookie_secure: bool = True,
                 session_ttl: int = 43200, public_origin: str | None = None):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.cookie_secure = cookie_secure
        self.session_ttl = session_ttl
        self.public_origin = public_origin.rstrip("/") if public_origin else None
        self._dummy_hash = PASSWORD_HASHER.hash(secrets.token_urlsafe(24))
        self._initialize()

    @contextmanager
    def _db(self, *, write: bool = False):
        db = sqlite3.connect(self.db_path, timeout=30)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def _initialize(self):
        # 专属版本表与前缀，不修改现有批改数据。每个 DDL 在同一事务提交。
        statements = [
            "CREATE TABLE IF NOT EXISTS auth_schema_versions(version INTEGER PRIMARY KEY, applied_at REAL NOT NULL)",
            """CREATE TABLE IF NOT EXISTS auth_schools(
                id TEXT PRIMARY KEY, name TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
                created_at REAL NOT NULL)""",
            """CREATE TABLE IF NOT EXISTS auth_users(
                id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
                platform_admin INTEGER NOT NULL DEFAULT 0 CHECK(platform_admin IN (0,1)),
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
                must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)),
                created_at REAL NOT NULL)""",
            """CREATE TABLE IF NOT EXISTS auth_memberships(
                user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
                school_id TEXT NOT NULL REFERENCES auth_schools(id),
                role TEXT NOT NULL CHECK(role IN ('teacher','school_admin')),
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
                UNIQUE(user_id,school_id))""",
            """CREATE TABLE IF NOT EXISTS auth_sessions(
                token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id),
                created_at REAL NOT NULL, expires_at REAL NOT NULL, revoked_at REAL)""",
            "CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id)",
            """CREATE TABLE IF NOT EXISTS auth_audit_logs(
                id INTEGER PRIMARY KEY AUTOINCREMENT, created_at REAL NOT NULL,
                actor_user_id TEXT, action TEXT NOT NULL, target_id TEXT,
                details TEXT NOT NULL DEFAULT '{}')""",
            """CREATE TABLE IF NOT EXISTS auth_login_attempts(
                id INTEGER PRIMARY KEY AUTOINCREMENT, created_at REAL NOT NULL,
                username_hash TEXT NOT NULL, ip_hash TEXT NOT NULL)""",
            "CREATE INDEX IF NOT EXISTS auth_attempt_time ON auth_login_attempts(created_at)",
        ]
        with self._db(write=True) as db:
            for statement in statements:
                db.execute(statement)
            db.execute("INSERT OR IGNORE INTO auth_schema_versions VALUES(1,?)", (time.time(),))

    @staticmethod
    def _audit(db, actor: str | None, action: str, target: str | None = None, **details):
        db.execute("INSERT INTO auth_audit_logs(created_at,actor_user_id,action,target_id,details) VALUES(?,?,?,?,?)",
                   (time.time(), actor, action, target, json.dumps(details, ensure_ascii=False)))

    @staticmethod
    def _identity(db, user_id: str) -> Identity | None:
        row = db.execute("""SELECT u.*,m.school_id,m.role,m.status membership_status,
            s.name school_name,s.status school_status FROM auth_users u
            LEFT JOIN auth_memberships m ON m.user_id=u.id
            LEFT JOIN auth_schools s ON s.id=m.school_id WHERE u.id=?""", (user_id,)).fetchone()
        if not row or row["status"] != "active":
            return None
        if row["platform_admin"]:
            return Identity(row["id"], row["username"], row["display_name"], "platform_admin", None, None,
                            bool(row["must_change_password"]))
        if row["membership_status"] != "active" or row["school_status"] != "active":
            return None
        return Identity(row["id"], row["username"], row["display_name"], row["role"], row["school_id"],
                        row["school_name"], bool(row["must_change_password"]))

    def _actor(self, db, actor: Identity, *, platform: bool = False) -> Identity:
        current = self._identity(db, actor.user_id)
        roles = {"platform_admin"} if platform else {"platform_admin", "school_admin"}
        if not current or current.must_change_password or current.role not in roles:
            raise HTTPException(403, "没有账号管理权限")
        return current

    def bootstrap_admin(self, username: str, name: str) -> dict:
        """仅允许首次初始化；后续平台管理员由服务器另行受控管理。"""
        username = _email_username(username)
        name = name.strip()
        if not name or len(name) > 100:
            raise HTTPException(422, "姓名须为 1–100 字符")
        initial = secrets.token_urlsafe(18)
        password_hash = PASSWORD_HASHER.hash(initial)
        with self._db(write=True) as db:
            if db.execute("SELECT 1 FROM auth_users WHERE platform_admin=1").fetchone():
                raise HTTPException(409, "平台管理员已初始化，禁止重复初始化")
            user_id = secrets.token_hex(16)
            try:
                db.execute("""INSERT INTO auth_users(id,username,display_name,password_hash,platform_admin,created_at)
                    VALUES(?,?,?,?,1,?)""", (user_id, username, name, password_hash, time.time()))
            except sqlite3.IntegrityError:
                raise HTTPException(409, "登录账号已存在") from None
            self._audit(db, None, "bootstrap_admin", user_id)
        return {"id": user_id, "username": username, "initial_password": initial}

    def check_origin(self, request: Request):
        if request.headers.get("sec-fetch-site") == "cross-site":
            raise HTTPException(403, "不允许跨站请求")
        origin = request.headers.get("origin")
        expected = self.public_origin or str(request.base_url).rstrip("/")
        if origin and origin != expected:
            raise HTTPException(403, "请求来源不匹配")
        # 浏览器都会附带 Origin 或 Fetch Metadata；无这些头的 CLI 仍须持有 CSRF token。

    @staticmethod
    def csrf_token(token: str) -> str:
        return hmac.new(token.encode(), b"teacher-work-csrf-v1", hashlib.sha256).hexdigest()

    def require_identity(self, request: Request, *, allow_password_change: bool = False) -> Identity:
        token = request.cookies.get(self.cookie_name, "")
        if not token or len(token) > 256:
            raise HTTPException(401, "请先登录")
        with self._db() as db:
            session = db.execute("SELECT user_id FROM auth_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?",
                                 (_digest(token), time.time())).fetchone()
            identity = self._identity(db, session["user_id"]) if session else None
        if not identity:
            raise HTTPException(401, "登录已失效，请重新登录")
        if request.method in UNSAFE_METHODS:
            self.check_origin(request)
            csrf = request.headers.get("x-csrf-token", "")
            if not re.fullmatch(r"[a-f0-9]{64}", csrf) or not hmac.compare_digest(csrf, self.csrf_token(token)):
                raise HTTPException(403, "CSRF 校验失败")
        if identity.must_change_password and not allow_password_change and request.url.path not in PASSWORD_ROUTES:
            raise HTTPException(403, "首次登录或重置后须先修改密码")
        request.state.identity = identity
        return identity

    def _new_session(self, db, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        now = time.time()
        db.execute("DELETE FROM auth_sessions WHERE expires_at<? OR revoked_at<?", (now, now - 86400))
        db.execute("INSERT INTO auth_sessions VALUES(?,?,?,?,NULL)",
                   (_digest(token), user_id, now, now + self.session_ttl))
        return token

    def login(self, username: str, password: str, ip: str) -> tuple[Identity, str]:
        username = _login_username(username)
        now = time.time()
        error = None
        result = None
        # 限速与会话签发原子执行，禁用/重置不会与登录产生有效旧会话。
        with self._db(write=True) as db:
            db.execute("DELETE FROM auth_login_attempts WHERE created_at<?", (now - 900,))
            by_name, by_ip = _digest(username), _digest(ip)
            counts = db.execute("""SELECT COALESCE(SUM(username_hash=?),0),COALESCE(SUM(ip_hash=?),0)
                FROM auth_login_attempts""", (by_name, by_ip)).fetchone()
            if counts[0] >= 8 or counts[1] >= 40:
                self._audit(db, None, "login_rate_limited", username_hash=by_name)
                error = HTTPException(429, "尝试过多，请 15 分钟后再试", headers={"Retry-After": "900"})
            else:
                user = db.execute("SELECT * FROM auth_users WHERE username=?", (username,)).fetchone()
                valid = False
                try:
                    valid = PASSWORD_HASHER.verify(user["password_hash"] if user else self._dummy_hash, password)
                except (VerificationError, InvalidHashError):
                    pass
                identity = self._identity(db, user["id"]) if user else None
                if not valid or not identity:
                    db.execute("INSERT INTO auth_login_attempts(created_at,username_hash,ip_hash) VALUES(?,?,?)",
                               (now, by_name, by_ip))
                    self._audit(db, None, "login_failed", username_hash=by_name)
                    error = HTTPException(401, "账号或密码错误，或账号不可用")
                else:
                    if PASSWORD_HASHER.check_needs_rehash(user["password_hash"]):
                        db.execute("UPDATE auth_users SET password_hash=? WHERE id=?",
                                   (PASSWORD_HASHER.hash(password), identity.user_id))
                    token = self._new_session(db, identity.user_id)
                    self._audit(db, identity.user_id, "login_success", identity.user_id)
                    result = (identity, token)
        if error:
            raise error
        return result

    def set_cookie(self, response: Response, token: str):
        response.set_cookie(self.cookie_name, token, max_age=self.session_ttl, httponly=True,
                            secure=self.cookie_secure, samesite="lax", path="/")
        response.headers["Cache-Control"] = "private, no-store"

    def logout(self, token: str):
        with self._db(write=True) as db:
            session = db.execute("SELECT user_id FROM auth_sessions WHERE token_hash=?", (_digest(token),)).fetchone()
            db.execute("UPDATE auth_sessions SET revoked_at=? WHERE token_hash=?", (time.time(), _digest(token)))
            if session:
                self._audit(db, session["user_id"], "logout", session["user_id"])

    def change_password(self, actor: Identity, current: str, new: str) -> tuple[Identity, str]:
        _password(new)
        if current == new:
            raise HTTPException(422, "新密码不能与原密码相同")
        with self._db(write=True) as db:
            identity = self._identity(db, actor.user_id)
            if not identity:
                raise HTTPException(401, "登录已失效")
            row = db.execute("SELECT password_hash FROM auth_users WHERE id=?", (actor.user_id,)).fetchone()
            try:
                PASSWORD_HASHER.verify(row["password_hash"], current)
            except (VerificationError, InvalidHashError):
                raise HTTPException(400, "原密码错误") from None
            db.execute("UPDATE auth_users SET password_hash=?,must_change_password=0 WHERE id=?",
                       (PASSWORD_HASHER.hash(new), actor.user_id))
            self._revoke(db, actor.user_id)
            token = self._new_session(db, actor.user_id)
            self._audit(db, actor.user_id, "password_changed", actor.user_id)
            return self._identity(db, actor.user_id), token

    def update_profile(self, actor: Identity, name: str) -> Identity:
        name = name.strip()
        with self._db(write=True) as db:
            identity = self._identity(db, actor.user_id)
            if not identity:
                raise HTTPException(401, "登录已失效")
            db.execute("UPDATE auth_users SET display_name=? WHERE id=?", (name, actor.user_id))
            self._audit(db, actor.user_id, "profile_updated", actor.user_id)
            return self._identity(db, actor.user_id)

    @staticmethod
    def _revoke(db, user_id: str):
        db.execute("UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL", (time.time(), user_id))

    def create_school(self, actor: Identity, name: str) -> dict:
        school_id = secrets.token_hex(16)
        with self._db(write=True) as db:
            self._actor(db, actor, platform=True)
            db.execute("INSERT INTO auth_schools(id,name,created_at) VALUES(?,?,?)", (school_id, name.strip(), time.time()))
            self._audit(db, actor.user_id, "school_created", school_id)
            return dict(db.execute("SELECT * FROM auth_schools WHERE id=?", (school_id,)).fetchone())

    def list_schools(self, actor: Identity) -> list[dict]:
        with self._db() as db:
            actor = self._actor(db, actor)
            query = "SELECT * FROM auth_schools"
            rows = db.execute(query if actor.role == "platform_admin" else query + " WHERE id=?",
                              () if actor.role == "platform_admin" else (actor.school_id,)).fetchall()
            return [dict(row) for row in rows]

    def create_user(self, actor: Identity, username: str, name: str, school_id: str, role: str) -> dict:
        username = _email_username(username)
        initial = secrets.token_urlsafe(18)
        password_hash = PASSWORD_HASHER.hash(initial)
        if role not in {"teacher", "school_admin"}:
            raise HTTPException(422, "不支持的角色")
        with self._db(write=True) as db:
            self._actor(db, actor, platform=True)
            school = db.execute("SELECT status FROM auth_schools WHERE id=?", (school_id,)).fetchone()
            if not school or school["status"] != "active":
                raise HTTPException(422, "学校不存在或已停用")
            user_id = secrets.token_hex(16)
            try:
                db.execute("INSERT INTO auth_users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)",
                           (user_id, username, name.strip(), password_hash, time.time()))
                db.execute("INSERT INTO auth_memberships(user_id,school_id,role) VALUES(?,?,?)", (user_id, school_id, role))
            except sqlite3.IntegrityError:
                raise HTTPException(409, "登录账号已存在") from None
            self._audit(db, actor.user_id, "user_created", user_id, school_id=school_id, role=role)
            return {**self._identity(db, user_id).public(), "status": "active", "initial_password": initial}

    def list_users(self, actor: Identity) -> list[dict]:
        with self._db() as db:
            actor = self._actor(db, actor)
            query = """SELECT u.id,u.username,u.display_name,u.status,u.must_change_password,u.created_at,
                CASE WHEN u.platform_admin=1 THEN 'platform_admin' ELSE m.role END role,
                m.school_id,s.name school_name FROM auth_users u
                LEFT JOIN auth_memberships m ON m.user_id=u.id LEFT JOIN auth_schools s ON s.id=m.school_id"""
            rows = db.execute(query if actor.role == "platform_admin" else query + " WHERE m.school_id=? AND u.platform_admin=0",
                              () if actor.role == "platform_admin" else (actor.school_id,)).fetchall()
            return [{**dict(row), "must_change_password": bool(row["must_change_password"])} for row in rows]

    def _managed_user(self, db, actor: Identity, user_id: str):
        actor = self._actor(db, actor)
        user = db.execute("""SELECT u.*,m.school_id,m.role FROM auth_users u
            LEFT JOIN auth_memberships m ON m.user_id=u.id WHERE u.id=?""", (user_id,)).fetchone()
        if not user or (actor.role == "school_admin" and
                        (user["school_id"] != actor.school_id or user["role"] != "teacher" or user["platform_admin"])):
            raise HTTPException(404, "账号不存在")
        # 平台管理员凭据仅走服务器受控流程；不允许网页重置/停用平台账号。
        if user["platform_admin"] or user_id == actor.user_id:
            raise HTTPException(403, "不可通过账号管理修改此账号")
        return user

    def reset_password(self, actor: Identity, user_id: str) -> dict:
        initial = secrets.token_urlsafe(18)
        password_hash = PASSWORD_HASHER.hash(initial)
        with self._db(write=True) as db:
            self._managed_user(db, actor, user_id)
            db.execute("UPDATE auth_users SET password_hash=?,must_change_password=1 WHERE id=?", (password_hash, user_id))
            self._revoke(db, user_id)
            self._audit(db, actor.user_id, "password_reset", user_id)
        return {"id": user_id, "initial_password": initial}

    def set_user_status(self, actor: Identity, user_id: str, status: str) -> dict:
        if status not in {"active", "disabled"}:
            raise HTTPException(422, "账号状态无效")
        with self._db(write=True) as db:
            self._managed_user(db, actor, user_id)
            db.execute("UPDATE auth_users SET status=? WHERE id=?", (status, user_id))
            self._revoke(db, user_id)
            self._audit(db, actor.user_id, "user_status_changed", user_id, status=status)
        return {"id": user_id, "status": status}

    def set_school_status(self, actor: Identity, school_id: str, status: str) -> dict:
        if status not in {"active", "disabled"}:
            raise HTTPException(422, "学校状态无效")
        with self._db(write=True) as db:
            self._actor(db, actor, platform=True)
            result = db.execute("UPDATE auth_schools SET status=? WHERE id=?", (status, school_id))
            if result.rowcount != 1:
                raise HTTPException(404, "学校不存在")
            db.execute("""UPDATE auth_sessions SET revoked_at=? WHERE user_id IN
                (SELECT user_id FROM auth_memberships WHERE school_id=?) AND revoked_at IS NULL""", (time.time(), school_id))
            self._audit(db, actor.user_id, "school_status_changed", school_id, status=status)
        return {"id": school_id, "status": status}


def get_current_identity(request: Request) -> Identity:
    return request.app.state.auth.require_identity(request)


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)


class PasswordBody(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=128)


class ProfileBody(BaseModel):
    display_name: str = Field(min_length=1, max_length=100, pattern=r"\S")


class SchoolBody(BaseModel):
    name: str = Field(min_length=1, max_length=100, pattern=r"\S")


class UserBody(BaseModel):
    username: str = Field(min_length=3, max_length=254)
    display_name: str = Field(min_length=1, max_length=100, pattern=r"\S")
    school_id: str = Field(min_length=1, max_length=64)
    role: Literal["teacher", "school_admin"] = "teacher"


class StatusBody(BaseModel):
    status: Literal["active", "disabled"]


def create_auth_router(auth: AuthService) -> APIRouter:
    def private_response(response: Response):
        response.headers["Cache-Control"] = "private, no-store"

    router = APIRouter(dependencies=[Depends(private_response)])

    def payload(identity, token):
        return {"user": identity.public(), "csrf_token": auth.csrf_token(token)}

    @router.post("/api/auth/login")
    def login(body: LoginBody, request: Request, response: Response):
        auth.check_origin(request)
        identity, token = auth.login(body.username, body.password, request.client.host if request.client else "unknown")
        # 登录替换浏览器已有会话，避免共享电脑遗留会话继续有效。
        old_token = request.cookies.get(auth.cookie_name)
        if old_token:
            auth.logout(old_token)
        auth.set_cookie(response, token)
        return payload(identity, token)

    @router.get("/api/auth/me")
    def me(request: Request, response: Response, identity: Identity = Depends(get_current_identity)):
        response.headers["Cache-Control"] = "private, no-store"
        return payload(identity, request.cookies[auth.cookie_name])

    @router.put("/api/auth/me")
    def update_me(body: ProfileBody, identity: Identity = Depends(get_current_identity)):
        return {"user": auth.update_profile(identity, body.display_name).public()}

    @router.post("/api/auth/logout")
    def logout(request: Request, response: Response, identity: Identity = Depends(get_current_identity)):
        auth.logout(request.cookies[auth.cookie_name])
        response.delete_cookie(auth.cookie_name, path="/", secure=auth.cookie_secure, httponly=True, samesite="lax")
        response.headers["Cache-Control"] = "private, no-store"
        return {"ok": True}

    @router.post("/api/auth/password", include_in_schema=False)
    @router.post("/api/auth/change-password")
    def change_password(body: PasswordBody, response: Response, identity: Identity = Depends(get_current_identity)):
        identity, token = auth.change_password(identity, body.current_password, body.new_password)
        auth.set_cookie(response, token)
        return payload(identity, token)

    @router.get("/api/admin/schools")
    def schools(identity: Identity = Depends(get_current_identity)):
        return auth.list_schools(identity)

    @router.post("/api/admin/schools")
    def create_school(body: SchoolBody, identity: Identity = Depends(get_current_identity)):
        return auth.create_school(identity, body.name)

    @router.patch("/api/admin/schools/{school_id}")
    def school_status(school_id: str, body: StatusBody, identity: Identity = Depends(get_current_identity)):
        return auth.set_school_status(identity, school_id, body.status)

    @router.get("/api/admin/users")
    def users(identity: Identity = Depends(get_current_identity)):
        return auth.list_users(identity)

    @router.post("/api/admin/users")
    def create_user(body: UserBody, identity: Identity = Depends(get_current_identity)):
        return auth.create_user(identity, body.username, body.display_name, body.school_id, body.role)

    @router.patch("/api/admin/users/{user_id}")
    def user_status(user_id: str, body: StatusBody, identity: Identity = Depends(get_current_identity)):
        return auth.set_user_status(identity, user_id, body.status)

    @router.post("/api/admin/users/{user_id}/reset-password")
    def reset_password(user_id: str, identity: Identity = Depends(get_current_identity)):
        return auth.reset_password(identity, user_id)

    return router


def main():
    parser = argparse.ArgumentParser(description="受控初始化平台管理员；密码仅输出一次，不接受命令行明文密码")
    commands = parser.add_subparsers(dest="command", required=True)
    bootstrap = commands.add_parser("bootstrap-admin")
    bootstrap.add_argument("--database", type=Path, required=True)
    bootstrap.add_argument("--username", required=True, help="平台管理员登录邮箱")
    bootstrap.add_argument("--name", default="平台管理员")
    args = parser.parse_args()
    try:
        result = AuthService(args.database).bootstrap_admin(args.username, args.name)
    except HTTPException as error:
        parser.exit(1, f"{error.detail}\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
