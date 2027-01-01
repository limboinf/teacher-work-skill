"""Webhook：批次完成 / 失败时回调老师登记的地址，带签名、超时与重试。

- 签名：X-TeacherWork-Signature: t=<unix 秒>,v1=<hex(HMAC-SHA256(secret, f"{t}.{raw_body}"))>
- 超时：单次 10 秒；非 2xx 或异常算失败
- 重试：最多 1 + 5 次，间隔 1m / 5m / 30m / 2h / 12h；同一 (endpoint, event, batch) 只投递一次
- 投递在后台线程里做；测试可注入 sender 并直接调 deliver_pending()
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta
from urllib.parse import urlparse

EVENTS = ("batch.completed", "batch.failed")
TIMEOUT_SECONDS = 10.0
RETRY_MINUTES = (1, 5, 30, 120, 720)
MAX_ATTEMPTS = 1 + len(RETRY_MINUTES)
SIGNATURE_TOLERANCE_SECONDS = 300

SCHEMA = """
CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id TEXT PRIMARY KEY, school_id TEXT, owner_user_id TEXT, url TEXT NOT NULL, secret TEXT NOT NULL,
    events TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id TEXT PRIMARY KEY, endpoint_id TEXT NOT NULL REFERENCES webhook_endpoints(id), event TEXT NOT NULL,
    batch_id TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT, last_error TEXT, response_status INTEGER, created_at TEXT NOT NULL,
    UNIQUE(endpoint_id, event, batch_id)
);
"""


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def sign(secret: str, timestamp: int, body: bytes | str) -> str:
    body = body.encode() if isinstance(body, str) else body
    digest = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def verify(secret: str, header: str | None, body: bytes | str, *, now: float | None = None, tolerance: int = SIGNATURE_TOLERANCE_SECONDS) -> bool:
    """消费端校验示例（常量时间比较 + 时间戳容差，防重放）。"""
    if not header or "," not in header:
        return False
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    try:
        timestamp = int(parts.get("t", ""))
    except ValueError:
        return False
    if abs((now if now is not None else time.time()) - timestamp) > tolerance:
        return False
    expected = sign(secret, timestamp, body).split("v1=", 1)[1]
    return hmac.compare_digest(expected, parts.get("v1", ""))


def validate_url(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("回调地址必须是 http(s):// 开头的完整 URL")
    if parsed.username or parsed.password:
        raise ValueError("回调地址不能带账号密码")
    return url.strip()


class Sender:
    """真实发送：POST JSON，带签名头，超时受控。返回 (状态码, None) 或 (None, 错误文本)。"""

    def send(self, url: str, body: bytes, headers: dict) -> tuple[int | None, str | None]:
        request = urllib.request.Request(url, data=body, method="POST", headers=headers)
        # 本机回环地址不走系统代理：开发机常设 http_proxy，会把 127.0.0.1 的回调也转给代理
        if (urlparse(url).hostname or "") in ("localhost", "127.0.0.1", "::1"):
            open_request = urllib.request.build_opener(urllib.request.ProxyHandler({})).open
        else:
            open_request = urllib.request.urlopen
        try:
            with open_request(request, timeout=TIMEOUT_SECONDS) as resp:
                return resp.status, None
        except urllib.error.HTTPError as error:
            return error.code, f"HTTP {error.code}"
        except Exception as error:  # 超时、连接失败、DNS…
            return None, f"{type(error).__name__}: {error}"[:300]


class WebhookService:
    def __init__(self, db_path, *, sender: Sender | None = None, autostart: bool = True):
        self.db_path = db_path
        self.sender = sender or Sender()
        # 测试传 autostart=False，直接调 deliver_pending()，避免后台线程抢着投递
        self.autostart = autostart
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._wake = threading.Event()
        with self._db() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def _db(self, *, write: bool = False):
        db = sqlite3.connect(self.db_path, timeout=30)
        db.row_factory = sqlite3.Row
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

    # ---- 管理端点 ----
    def create(self, url: str, events: list[str] | None, *, school_id: str | None, owner_user_id: str | None) -> dict:
        url = validate_url(url)
        events = sorted(set(events or EVENTS))
        if not events or any(e not in EVENTS for e in events):
            raise ValueError(f"事件只支持 {' / '.join(EVENTS)}")
        secret = "whsec_" + secrets.token_hex(24)
        endpoint_id, now = _new_id("we"), _now()
        with self._db(write=True) as db:
            db.execute("INSERT INTO webhook_endpoints(id, school_id, owner_user_id, url, secret, events, active, created_at) VALUES (?,?,?,?,?,?,1,?)",
                       (endpoint_id, school_id, owner_user_id, url, secret, json.dumps(events), now))
        return {"id": endpoint_id, "url": url, "events": events, "active": True, "secret": secret, "created_at": now}

    def list(self, *, school_id: str | None, owner_user_id: str | None) -> list[dict]:
        with self._db() as db:
            if school_id is None and owner_user_id is None:
                rows = db.execute("SELECT * FROM webhook_endpoints ORDER BY created_at DESC").fetchall()
            else:
                rows = db.execute("SELECT * FROM webhook_endpoints WHERE school_id=? AND owner_user_id=? ORDER BY created_at DESC",
                                  (school_id, owner_user_id)).fetchall()
        # secret 只在创建时返回明文，列表里不带
        return [{**{k: r[k] for k in r.keys() if k != "secret"}, "events": json.loads(r["events"]), "active": bool(r["active"])} for r in rows]

    def _owned(self, db, endpoint_id: str, *, school_id: str | None, owner_user_id: str | None) -> dict:
        if school_id is None and owner_user_id is None:
            row = db.execute("SELECT * FROM webhook_endpoints WHERE id=?", (endpoint_id,)).fetchone()
        else:
            row = db.execute("SELECT * FROM webhook_endpoints WHERE id=? AND school_id=? AND owner_user_id=?",
                             (endpoint_id, school_id, owner_user_id)).fetchone()
        if row is None:
            raise ValueError("Webhook 不存在")
        return dict(row)

    def delete(self, endpoint_id: str, *, school_id: str | None, owner_user_id: str | None) -> None:
        with self._db(write=True) as db:
            self._owned(db, endpoint_id, school_id=school_id, owner_user_id=owner_user_id)
            db.execute("DELETE FROM webhook_endpoints WHERE id=?", (endpoint_id,))
            db.execute("DELETE FROM webhook_deliveries WHERE endpoint_id=?", (endpoint_id,))

    def set_active(self, endpoint_id: str, active: bool, *, school_id: str | None, owner_user_id: str | None) -> dict:
        with self._db(write=True) as db:
            self._owned(db, endpoint_id, school_id=school_id, owner_user_id=owner_user_id)
            db.execute("UPDATE webhook_endpoints SET active=? WHERE id=?", (1 if active else 0, endpoint_id))
        return next(e for e in self.list(school_id=school_id, owner_user_id=owner_user_id) if e["id"] == endpoint_id)

    # ---- 事件入队（由批改 worker 在批次结束时调用） ----
    def on_batch_finished(self, batch_id: str, event: str, batch: dict | None = None) -> list[str]:
        """给订阅了该事件的端点各插一条待投递记录；同一事件只入队一次。"""
        if event not in EVENTS:
            return []
        with self._db(write=True) as db:
            owner = db.execute("SELECT school_id, owner_user_id FROM batches WHERE id=?", (batch_id,)).fetchone()
            if owner is None:
                return []
            endpoints = [dict(r) for r in db.execute(
                "SELECT * FROM webhook_endpoints WHERE school_id IS ? AND owner_user_id IS ? AND active=1",
                (owner["school_id"], owner["owner_user_id"])).fetchall()]
            endpoints = [e for e in endpoints if event in json.loads(e["events"])]
            if not endpoints:
                return []
            pages = [dict(r) for r in db.execute(
                "SELECT id, position, name, status, error FROM pages WHERE batch_id=? ORDER BY position", (batch_id,))]
            summary = batch or {}
            payload = json.dumps({"event": event, "created_at": _now(), "data": {
                "batch": {"id": batch_id, "title": summary.get("title"), "status": summary.get("status"),
                          "total": len(pages), "done": sum(p["status"] == "done" for p in pages),
                          "failed": sum(p["status"] in ("failed", "uncertain") for p in pages),
                          "pending": sum(p["status"] not in ("done", "failed", "uncertain") for p in pages)},
                "pages": pages}}, ensure_ascii=False)
            ids = []
            for endpoint in endpoints:
                did = _new_id("wd")
                cur = db.execute("INSERT OR IGNORE INTO webhook_deliveries(id, endpoint_id, event, batch_id, payload, status, attempts, created_at) "
                                 "VALUES (?,?,?,?,?, 'pending', 0, ?)", (did, endpoint["id"], event, batch_id, payload, _now()))
                if cur.rowcount:
                    ids.append(did)
        if ids:
            self.kick()
        return ids

    # ---- 投递 ----
    def deliver_pending(self, limit: int = 50) -> int:
        """投递到期的待发送记录；返回本次成功数。"""
        delivered = 0
        with self._db() as db:
            rows = [dict(r) for r in db.execute(
                "SELECT d.*, e.url, e.secret FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id "
                "WHERE d.status='pending' AND (d.next_retry_at IS NULL OR d.next_retry_at <= ?) ORDER BY d.created_at LIMIT ?",
                (_now(), limit)).fetchall()]
        for row in rows:
            timestamp = int(time.time())
            headers = {"Content-Type": "application/json", "User-Agent": "teacher-work-webhook/1",
                       "X-TeacherWork-Event": row["event"], "X-TeacherWork-Delivery": row["id"],
                       "X-TeacherWork-Signature": sign(row["secret"], timestamp, row["payload"])}
            try:
                status, error = self.sender.send(row["url"], row["payload"].encode(), headers)
            except Exception as exc:  # 自定义 sender 也不能把投递线程搞挂
                status, error = None, f"{type(exc).__name__}: {exc}"[:300]
            attempts = row["attempts"] + 1
            if status is not None and 200 <= status < 300:
                self._mark(row["id"], "success", attempts, None, None, status)
                delivered += 1
            elif attempts >= MAX_ATTEMPTS:
                self._mark(row["id"], "failed", attempts, None, error, status)
            else:
                retry_at = (datetime.now() + timedelta(minutes=RETRY_MINUTES[attempts - 1])).isoformat(timespec="seconds")
                self._mark(row["id"], "pending", attempts, retry_at, error, status)
        return delivered

    def _mark(self, delivery_id: str, status: str, attempts: int, next_retry_at: str | None, error: str | None, response_status: int | None):
        with self._db(write=True) as db:
            db.execute("UPDATE webhook_deliveries SET status=?, attempts=?, next_retry_at=?, last_error=?, response_status=? WHERE id=?",
                       (status, attempts, next_retry_at, error, response_status, delivery_id))

    def retry(self, delivery_id: str, *, school_id: str | None, owner_user_id: str | None) -> None:
        with self._db(write=True) as db:
            row = db.execute("SELECT d.endpoint_id FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id "
                             "WHERE d.id=? AND e.school_id IS ? AND e.owner_user_id IS ?",
                             (delivery_id, school_id, owner_user_id)).fetchone()
            if row is None:
                raise ValueError("投递记录不存在")
            db.execute("UPDATE webhook_deliveries SET status='pending', attempts=0, next_retry_at=NULL WHERE id=?", (delivery_id,))
        self.kick()

    def deliveries(self, *, endpoint_id: str | None = None, school_id: str | None, owner_user_id: str | None, limit: int = 100) -> list[dict]:
        with self._db() as db:
            if school_id is None and owner_user_id is None:
                query, args = "SELECT d.*, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id", []
            else:
                query, args = ("SELECT d.*, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id "
                               "WHERE e.school_id IS ? AND e.owner_user_id IS ?", [school_id, owner_user_id])
            if endpoint_id:
                query += " WHERE d.endpoint_id=?" if "WHERE" not in query else " AND d.endpoint_id=?"
                args.append(endpoint_id)
            rows = db.execute(query + " ORDER BY d.created_at DESC LIMIT ?", (*args, limit)).fetchall()
        return [dict(r) for r in rows]

    # ---- 后台线程 ----
    def kick(self) -> None:
        """有待投递记录时启动后台线程（幂等）；线程已在跑就把它从等待里叫醒。"""
        if not self.autostart:
            return
        self._wake.set()
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._thread = threading.Thread(target=self._loop, name="webhook-deliver", daemon=True)
            self._thread.start()

    def _seconds_until_retry(self) -> float | None:
        """还有待投递 / 待重试记录时，返回距最早一次的秒数；没有则 None，线程可以退出。"""
        with self._db() as db:
            rows = [r[0] for r in db.execute("SELECT next_retry_at FROM webhook_deliveries WHERE status='pending'").fetchall()]
        if not rows:
            return None
        now = datetime.now()
        due = [datetime.fromisoformat(r) if r else now for r in rows]
        return max((min(due) - now).total_seconds(), 0.0)

    def _loop(self) -> None:
        # 失败的投递要等到 next_retry_at 才能重发：线程得活着等到那个时刻，不能空闲几秒就退出，
        # 否则没有新批次进来时「1m / 5m / 30m … 重试」永远不会发生。新事件入队会 kick() 把它叫醒。
        while True:
            self._wake.clear()
            try:
                self.deliver_pending()
                wait = self._seconds_until_retry()
            except Exception:
                wait = 2.0
            if wait is None and not self._wake.is_set():
                return  # 没有待投递记录了；期间有人 kick 就再跑一轮
            # 最多睡 5 秒就回头看一眼：重试时间被改过（比如手动重试）或服务刚重启都能及时捡起
            self._wake.wait(min(max(wait if wait is not None else 0.0, 0.5), 5))
