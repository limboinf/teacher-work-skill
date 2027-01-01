#!/usr/bin/env python3
"""teacher-work Skill 的命令行入口：批改作业、汇总错题学情、生成讲评教案与家校通报草稿。

两种调用方式（自动选择）：
- 远程：设置了 TEACHER_WORK_BASE_URL（如 https://teacher.example.com）和 TEACHER_WORK_TOKEN（个人 API Token，
  设置页「账号安全 → API Token」创建，需要 grading:read / grading:write / report:read）→ 走 /api/v1。
- 本地：两者都没设 → 直接用仓库里的服务层（需要仓库的 .venv，OCR 密钥读环境变量或仓库 .env）。

每个命令在 stdout 输出一行 JSON（机器可读），说明文字走 stderr。退出码：0 成功；2 用法错误；
3 缺配置 / 密钥；4 远端拒绝或出错；5 批改失败或超时。
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
import time
import uuid
from pathlib import Path

EXIT_OK, EXIT_USAGE, EXIT_CONFIG, EXIT_REMOTE, EXIT_FAILED = 0, 2, 3, 4, 5
TERMINAL = {"done", "partial", "failed"}
REPO_ROOT = Path(__file__).resolve().parents[3]


class ConfigError(Exception):
    pass


class RemoteError(Exception):
    pass


def emit(payload: dict, exit_code: int = EXIT_OK) -> int:
    json.dump(payload, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    sys.stdout.flush()
    return exit_code


def note(message: str) -> None:
    print(message, file=sys.stderr)


# ---------- 远程调用（/api/v1） ----------

class Remote:
    def __init__(self, base_url: str, token: str, timeout: float = 60.0):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _request(self, method: str, path: str, *, body: bytes | None = None, content_type: str | None = None) -> dict:
        import urllib.error
        import urllib.request
        from urllib.parse import urlparse
        headers = {"Authorization": f"Bearer {self.token}", "Accept": "application/json"}
        if content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(self.base_url + path, data=body, method=method, headers=headers)
        host = (urlparse(self.base_url).hostname or "").lower()
        # 本机 / 内网直连不走系统代理（开发机常设了 http_proxy）
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if host in {"127.0.0.1", "localhost", "::1"} else urllib.request.build_opener()
        try:
            with opener.open(request, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as error:
            detail = ""
            try:
                detail = str(json.loads(error.read().decode("utf-8")).get("detail", ""))
            except Exception:
                pass
            hints = {401: "Token 无效或已过期：到设置页「账号安全 → API Token」重新创建。",
                     402: "本月额度不足：请联系管理员调整限额，或下月再试。",
                     403: "Token 缺少权限：创建 Token 时勾选 grading:read / grading:write / report:read。"}
            raise RemoteError(f"HTTP {error.code} {detail}".strip() + (f"（{hints[error.code]}）" if error.code in hints else "")) from None
        except urllib.error.URLError as error:
            raise RemoteError(f"连不上 {self.base_url}：{error.reason}") from None

    @staticmethod
    def _multipart(fields: dict[str, str], files: list[tuple[str, bytes]]) -> tuple[bytes, str]:
        boundary = "----teacherwork" + uuid.uuid4().hex
        out = bytearray()
        for name, value in fields.items():
            out += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
        for filename, data in files:
            mime = mimetypes.guess_type(filename)[0] or "application/octet-stream"
            out += f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n".encode()
            out += data + b"\r\n"
        out += f"--{boundary}--\r\n".encode()
        return bytes(out), f"multipart/form-data; boundary={boundary}"

    def create_batch(self, files: list[tuple[str, bytes]], fields: dict[str, str]) -> dict:
        body, content_type = self._multipart(fields, files)
        return self._request("POST", "/api/v1/batches", body=body, content_type=content_type)

    def batch(self, batch_id: str) -> dict:
        return self._request("GET", f"/api/v1/batches/{batch_id}")

    def result(self, batch_id: str) -> dict:
        return self._request("GET", f"/api/v1/batches/{batch_id}/result")

    def report(self, batch_id: str) -> dict:
        return self._request("GET", f"/api/v1/batches/{batch_id}/report")

    def drafts(self, batch_id: str, *, style: str, duration: int, include_praise: bool, include_missing_names: bool) -> dict:
        plan = self._request("POST", f"/api/batches/{batch_id}/lesson-plan", body=json.dumps({"duration": duration}).encode(),
                             content_type="application/json")
        notice = self._request("POST", f"/api/batches/{batch_id}/communication/notice",
                               body=json.dumps({"style": style, "include_praise": include_praise,
                                                "include_missing_names": include_missing_names}).encode(),
                               content_type="application/json")
        return {"lesson_plan": plan, "notice": notice}

    def schema(self) -> dict:
        return self._request("GET", "/api/v1/schema")


# ---------- 本地调用（仓库服务层） ----------

class Local:
    def __init__(self):
        try:
            import app  # noqa: F401
        except ImportError:
            if (REPO_ROOT / "app").is_dir():
                sys.path.insert(0, str(REPO_ROOT))
        try:
            from app.batch_service import BatchService
            from app.llm_review import reviewer_from_env
            from app.materials import MaterialStore
            from app.usage import UsageService
        except ImportError as error:
            raise ConfigError(f"本地模式需要仓库代码与依赖（用 {REPO_ROOT}/.venv/bin/python 运行）：{error}") from None
        from app.homework_marker import load_dotenv
        load_dotenv(REPO_ROOT / ".env")
        data_root = Path(os.environ.get("TEACHER_WORK_DATA_DIR", REPO_ROOT / "reports" / "workbench"))
        self.service = BatchService(data_root, secondary_reviewer=reviewer_from_env())
        self.materials = MaterialStore(self.service.db_path)
        self.usage = UsageService(self.service.db_path)

    def create_batch(self, files: list[tuple[str, bytes]], fields: dict[str, str]) -> dict:
        from app.usage import QuotaExceeded
        # 先查密钥再提交，避免建了批次却全部失败
        import importlib
        marker = importlib.import_module("app.homework_marker")
        sid, skey = marker.get_credentials(type("Args", (), {"secret_id": None, "secret_key": None})())
        if not (sid and skey):
            raise ConfigError("本地批改需要腾讯云密钥：export TENCENTCLOUD_SECRET_ID=… TENCENTCLOUD_SECRET_KEY=…"
                              "（或写进仓库 .env；获取方式见仓库 README「密钥获取」）。远程模式则设置 TEACHER_WORK_BASE_URL / TEACHER_WORK_TOKEN。")
        try:
            self.usage.ensure_capacity(school_id=None, owner_user_id=None, additional_pages=len(files))
            batch_id = self.service.create_batch(fields.get("title") or "Skill 提交", files, subject=fields.get("subject") or None,
                                                grade=fields.get("grade") or None, task_type=fields.get("task_type") or "general",
                                                essay_full_score=int(fields["essay_full_score"]) if fields.get("essay_full_score") else None,
                                                step_correction=bool(fields.get("step_correction")), school_id=None, owner_user_id=None)
        except (ValueError, QuotaExceeded) as error:
            raise RemoteError(str(error)) from None
        self.service.enqueue(batch_id)
        batch = self.service.get_batch(batch_id)
        return {"id": batch_id, "status": "running" if self.service.is_running(batch_id) else "pending", "total": batch["total"]}

    def batch(self, batch_id: str) -> dict:
        batch = self.service.get_batch(batch_id)
        pending = sum(p["status"] in {"pending", "submitting", "polling", "timeout", "joint_wait"} for p in batch["pages"])
        if pending:
            status = "running" if any(p["status"] in ("submitting", "polling") for p in batch["pages"]) else "pending"
        else:
            status = "failed" if batch["failed"] == batch["total"] else "partial" if batch["failed"] else "done"
        return {"id": batch_id, "title": batch["title"], "status": status, "total": batch["total"], "done": batch["done"],
                "failed": batch["failed"], "pending": pending, "pages": [{k: p[k] for k in ("id", "position", "name", "status", "error")} for p in batch["pages"]]}

    def result(self, batch_id: str) -> dict:
        from app.schemas import GRADING_RESULT_SCHEMA_VERSION
        result = self.service.combined_result(batch_id)
        result.setdefault("schema_version", GRADING_RESULT_SCHEMA_VERSION)
        for page in result.get("pages") or []:
            page.pop("image_data_url", None)
        batch = self.service.get_batch(batch_id)
        return {"schema_version": result["schema_version"], "batch_id": batch_id, "title": batch["title"], "result": result,
                "pages": [{"id": p["id"], "position": p["position"], "name": p["name"], "status": p["status"]} for p in batch["pages"]],
                "report_url": None}

    def report(self, batch_id: str) -> dict:
        report = self.service.batch_report(batch_id)
        groups: dict[str | None, dict] = {}
        for item in report.get("wrong_answers") or []:
            for label in item.get("knowledge_points") or [None]:
                entry = groups.setdefault(label, {"knowledge_point": label, "wrong": 0, "references": []})
                entry["wrong"] += 0.5 if item.get("partial") else 1
                reference = item["reference"].rsplit("·作答", 1)[0]
                if reference not in entry["references"]:
                    entry["references"].append(reference)
        return {"schema_version": report.get("schema_version", 1), "batch_id": batch_id, "title": self.service.get_batch(batch_id)["title"],
                "accuracy": report.get("accuracy"), "totals": report.get("totals") or {}, "knowledge_points": report.get("knowledge_points") or [],
                "mistakes": sorted(groups.values(), key=lambda g: (-g["wrong"], g["knowledge_point"] or "")),
                "questions": report.get("questions") or [], "review_checklist": report.get("review_checklist") or [],
                "recommendations": report.get("recommendations") or [], "wrong_answers": report.get("wrong_answers") or [],
                "error_types": report.get("error_types") or {}}

    def drafts(self, batch_id: str, *, style: str, duration: int, include_praise: bool, include_missing_names: bool) -> dict:
        from app.roster import RosterService
        from app.teaching import batch_progress_and_praise, class_notice, review_lesson_plan
        batch = self.service.get_batch(batch_id)
        report = self.service.batch_report(batch_id)
        roster = RosterService(self.service.db_path, combined_result=self.service.combined_result, image_bytes=self.service.page_image_bytes)
        plan = review_lesson_plan(batch, report, duration=duration)
        _, submitted, missing, praise = batch_progress_and_praise(self.service, roster, batch, school_id=None, owner_user_id=None)
        notice = class_notice(batch, report, style=style, submitted=submitted, missing=missing, praise=praise,
                              include_praise=include_praise, include_missing_names=include_missing_names)
        self.materials.create("lesson_plan", plan["title"], plan["text"], source_batch_id=batch_id, meta={"duration": duration})
        self.materials.create("notice", notice["title"], notice["text"], source_batch_id=batch_id, meta={"style": style})
        return {"lesson_plan": plan, "notice": notice}

    def schema(self) -> dict:
        from app.schemas import GRADING_RESULT_SCHEMA_VERSION, REPORT_SCHEMA_VERSION, SCHEMAS
        return {"versions": {"result": GRADING_RESULT_SCHEMA_VERSION, "report": REPORT_SCHEMA_VERSION}, "schemas": SCHEMAS}


def backend() -> Remote | Local:
    base_url = os.environ.get("TEACHER_WORK_BASE_URL", "").strip()
    token = os.environ.get("TEACHER_WORK_TOKEN", "").strip()
    if base_url and token:
        return Remote(base_url, token)
    if base_url or token:
        raise ConfigError("TEACHER_WORK_BASE_URL 与 TEACHER_WORK_TOKEN 需要同时设置（Token 在批改台设置页「账号安全 → API Token」创建）。")
    return Local()


def read_files(paths: list[str]) -> list[tuple[str, bytes]]:
    files: list[tuple[str, bytes]] = []
    for raw in paths:
        path = Path(raw).expanduser()
        candidates = sorted(p for p in path.iterdir() if p.is_file()) if path.is_dir() else [path]
        for item in candidates:
            if item.suffix.lower() not in {".png", ".jpg", ".jpeg", ".bmp", ".pdf"}:
                continue
            if item.stat().st_size > 20 * 1024 * 1024:
                raise ConfigError(f"{item} 超过 20MB")
            files.append((item.name, item.read_bytes()))
    if not files:
        raise ConfigError("没有找到可批改的图片/PDF（支持 png / jpg / jpeg / bmp / pdf）")
    return files


def wait_terminal(api, batch_id: str, timeout: float, interval: float = 3.0) -> dict:
    deadline = time.monotonic() + timeout
    while True:
        batch = api.batch(batch_id)
        if batch["status"] in TERMINAL:
            return batch
        if time.monotonic() >= deadline:
            raise RemoteError(f"等待批改超时（{int(timeout)} 秒）。批次 {batch_id} 仍在处理，稍后用 `result {batch_id}` 取结果。")
        note(f"… {batch['status']} {batch.get('done', 0)}/{batch.get('total', 0)} 页完成")
        time.sleep(interval)


def write(path: Path, text: str) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return str(path)


def dump(path: Path, data) -> str:
    return write(path, json.dumps(data, ensure_ascii=False, indent=2))


def summarize(reports: list[dict]) -> dict:
    """跨批次汇总：知识点按名称合并，错题与讲评清单合并后按错的人数排序。"""
    points: dict[str, dict] = {}
    error_types: dict[str, int] = {}
    mistakes, checklist = [], []
    totals = dict.fromkeys(("batches", "questions", "answers", "correct", "wrong", "partial", "unknown"), 0)
    correct_weighted = 0.0
    for report in reports:
        totals["batches"] += 1
        for key in ("questions", "answers", "correct", "wrong", "partial", "unknown"):
            totals[key] += int((report.get("totals") or {}).get(key) or 0)
        for point in report.get("knowledge_points") or []:
            entry = points.setdefault(point["name"], {"name": point["name"], "questions": 0, "correct": 0, "wrong": 0, "unknown": 0, "batches": []})
            for key in ("questions", "correct", "wrong", "unknown"):
                entry[key] += int(point.get(key) or 0)
            entry["batches"].append(report.get("title") or report.get("batch_id"))
        for label, count in (report.get("error_types") or {}).items():
            error_types[label] = error_types.get(label, 0) + int(count)
        for item in report.get("review_checklist") or []:
            checklist.append({**{k: v for k, v in item.items() if k != "examples"}, "batch_title": report.get("title"), "batch_id": report.get("batch_id")})
        for item in report.get("wrong_answers") or []:
            mistakes.append({**{k: item.get(k) for k in ("reference", "title", "handwriting", "right_answer", "knowledge_points", "teacher_comment", "partial")},
                             "batch_title": report.get("title"), "batch_id": report.get("batch_id")})
    judged = totals["correct"] + totals["wrong"] + totals["partial"]
    return {"schema_version": 1, "scope": "cross-batch", "totals": totals,
            "accuracy": (totals["correct"] + totals["partial"] * 0.5) / judged if judged else None,
            "knowledge_points": sorted(points.values(), key=lambda p: (-p["wrong"], p["name"])),
            "error_types": error_types, "mistakes": mistakes,
            "review_checklist": sorted(checklist, key=lambda c: -int(c.get("wrong") or 0))}


def summary_markdown(summary: dict) -> str:
    totals = summary["totals"]
    accuracy = f"{summary['accuracy']:.0%}" if summary["accuracy"] is not None else "—"
    lines = [f"# 错题学情汇总（{totals['batches']} 次作业）", "",
             f"- 作答 {totals['answers']} 份：对 {totals['correct']}、错 {totals['wrong']}、半对 {totals['partial']}、未判定 {totals['unknown']}；得分率 {accuracy}", ""]
    if summary["knowledge_points"]:
        lines += ["## 知识点掌握（按错题数）", "", "| 知识点 | 题数 | 错 | 出现在 |", "|---|---|---|---|"]
        for p in summary["knowledge_points"][:15]:
            if p["wrong"]:
                lines.append(f"| {p['name']} | {p['questions']} | {p['wrong']} | {'、'.join(dict.fromkeys(p['batches']))} |")
        lines.append("")
    if summary["error_types"]:
        lines += ["## 错因分布", "", "| 错因 | 次数 |", "|---|---|"] + [f"| {k} | {v} |" for k, v in sorted(summary["error_types"].items(), key=lambda kv: -kv[1])] + [""]
    if summary["review_checklist"]:
        lines += ["## 讲评清单（按错的人数）", ""] + [f"- {c.get('batch_title') or ''} 第{c.get('index')}题 {c.get('title') or ''}：错 {c.get('wrong')} / {c.get('total')}"
                                                        + (f"，知识点 {', '.join(c.get('knowledge_points') or [])}" if c.get("knowledge_points") else "")
                                                        for c in summary["review_checklist"][:12]] + [""]
    return "\n".join(lines)


# ---------- 子命令 ----------

def cmd_grade(args, api) -> int:
    files = read_files(args.files)
    fields = {k: v for k, v in {"title": args.title, "subject": args.subject, "grade": args.grade, "task_type": args.task_type,
                                "essay_full_score": str(args.essay_full_score) if args.essay_full_score else "",
                                "step_correction": "true" if args.step_correction else ""}.items() if v}
    out = Path(args.out or "reports") / (args.title or f"batch-{time.strftime('%Y%m%d-%H%M%S')}")
    out.mkdir(parents=True, exist_ok=True)
    try:
        batch = api.create_batch(files, fields)
    except RemoteError as error:
        note(str(error))
        return emit({"ok": False, "command": "grade", "error": str(error)}, EXIT_REMOTE)
    batch_id = batch["id"]
    note(f"已提交 {len(files)} 页，批次 {batch_id}")
    if not args.wait:
        return emit({"ok": True, "command": "grade", "batch_id": batch_id, "status": batch.get("status"), "pages": len(files), "out": str(out)})
    try:
        final = wait_terminal(api, batch_id, args.timeout)
    except RemoteError as error:
        note(str(error))
        return emit({"ok": False, "command": "grade", "batch_id": batch_id, "error": str(error)}, EXIT_FAILED)
    outputs = collect(api, batch_id, out, with_drafts=False)
    note(f"批改结束：{final['status']}。结果写入 {out}")
    first_error = next((p.get("error") for p in final.get("pages") or [] if p.get("error")), None)
    failed = final["status"] == "failed"
    return emit({"ok": not failed, "command": "grade", "batch_id": batch_id, "status": final["status"], "out": str(out), "outputs": outputs,
                 "error": first_error}, EXIT_FAILED if failed else EXIT_OK)


def report_markdown(report: dict) -> str:
    """单次作业的人可读报告：整体、逐题对错、知识点、错题汇总、讲评清单与建议。"""
    totals = report.get("totals") or {}
    accuracy = report.get("accuracy")
    lines = [f"# {report.get('title') or '作业'}·学情报告", "",
             f"- 题 {totals.get('questions', 0)}，作答 {totals.get('answers', 0)} 份：对 {totals.get('correct', 0)}、错 {totals.get('wrong', 0)}、"
             f"半对 {totals.get('partial', 0)}、未判定 {totals.get('unknown', 0)}；得分率 {accuracy:.0%}" if accuracy is not None else
             f"- 题 {totals.get('questions', 0)}，作答 {totals.get('answers', 0)} 份；暂无已判定作答，不计算得分率", ""]
    rows = report.get("questions") or []
    if rows:
        lines += ["## 逐题", "", "| 题号 | 题干 | 知识点 | 对 | 错 | 半对 | 未判定 |", "|---|---|---|---|---|---|---|"]
        for row in rows:
            lines.append(f"| {row.get('index')} | {(row.get('title') or '')[:40]} | {', '.join(row.get('knowledge_points') or [])} | {row.get('correct', 0)} | "
                         f"{row.get('wrong', 0)} | {row.get('partial', 0)} | {row.get('unknown', 0)} |")
        lines.append("")
    if report.get("mistakes"):
        lines += ["## 错题汇总（按知识点）", "", "| 知识点 | 错题数 | 题号 |", "|---|---|---|"]
        lines += [f"| {m.get('knowledge_point') or '（无标签）'} | {m.get('wrong')} | {'、'.join(m.get('references') or [])} |" for m in report["mistakes"]]
        lines.append("")
    if report.get("review_checklist"):
        lines += ["## 讲评清单", ""] + [f"{i}. 第{c.get('index')}题 {c.get('title') or ''}：错 {c.get('wrong')} / {c.get('total')}" for i, c in enumerate(report["review_checklist"], 1)] + [""]
    if report.get("recommendations"):
        lines += ["## 建议", ""] + [f"- {r}" for r in report["recommendations"]] + [""]
    return "\n".join(lines)


def collect(api, batch_id: str, out: Path, *, with_drafts: bool, style: str = "brief", duration: int = 40) -> dict:
    result = api.result(batch_id)
    report = api.report(batch_id)
    outputs = {"result": dump(out / "result.json", result), "report": dump(out / "report.json", report),
               "report_md": write(out / "report.md", report_markdown(report))}
    outputs["summary"] = write(out / "summary.md", summary_markdown(summarize([report])))
    if with_drafts:
        drafts = api.drafts(batch_id, style=style, duration=duration, include_praise=True, include_missing_names=False)
        outputs["lesson_plan"] = write(out / "lesson_plan.md", drafts["lesson_plan"]["text"])
        outputs["notice"] = write(out / "notice.txt", drafts["notice"]["text"])
    return outputs


def cmd_status(args, api) -> int:
    try:
        batch = api.batch(args.batch_id)
    except (RemoteError, ValueError) as error:
        note(str(error))
        return emit({"ok": False, "command": "status", "error": str(error)}, EXIT_REMOTE)
    return emit({"ok": True, "command": "status", **batch})


def cmd_result(args, api) -> int:
    out = Path(args.out or f"reports/{args.batch_id}")
    try:
        outputs = collect(api, args.batch_id, out, with_drafts=False)
    except (RemoteError, ValueError) as error:
        note(str(error))
        return emit({"ok": False, "command": "result", "error": str(error)}, EXIT_REMOTE)
    return emit({"ok": True, "command": "result", "batch_id": args.batch_id, "out": str(out), "outputs": outputs})


def cmd_summary(args, api) -> int:
    out = Path(args.out or f"reports/summary-{time.strftime('%Y%m%d-%H%M%S')}")
    reports = []
    try:
        for batch_id in args.batch_ids:
            reports.append(api.report(batch_id))
    except (RemoteError, ValueError) as error:
        note(str(error))
        return emit({"ok": False, "command": "summary", "error": str(error)}, EXIT_REMOTE)
    summary = summarize(reports)
    outputs = {"summary": dump(out / "summary.json", summary), "summary_md": write(out / "summary.md", summary_markdown(summary))}
    note(f"汇总 {len(reports)} 次作业 → {out}/summary.md")
    return emit({"ok": True, "command": "summary", "batches": list(args.batch_ids), "out": str(out), "outputs": outputs,
                 "accuracy": summary["accuracy"], "top_points": [p["name"] for p in summary["knowledge_points"][:5] if p["wrong"]]})


def cmd_drafts(args, api) -> int:
    out = Path(args.out or f"reports/{args.batch_id}-drafts")
    try:
        drafts = api.drafts(args.batch_id, style=args.style, duration=args.duration, include_praise=not args.no_praise,
                            include_missing_names=args.name_missing)
    except (RemoteError, ValueError) as error:
        note(str(error))
        return emit({"ok": False, "command": "drafts", "error": str(error)}, EXIT_REMOTE)
    outputs = {"lesson_plan": write(out / "lesson_plan.md", drafts["lesson_plan"]["text"]),
               "notice": write(out / "notice.txt", drafts["notice"]["text"])}
    note(f"草稿已写入 {out}；只生成不代发，请老师复制后自行发送。")
    return emit({"ok": True, "command": "drafts", "batch_id": args.batch_id, "out": str(out), "outputs": outputs,
                 "knowledge_points": drafts["lesson_plan"].get("knowledge_points"), "weak_points": drafts["notice"].get("weak_points")})


def cmd_schema(args, api) -> int:
    out = Path(args.out or "schemas")
    try:
        spec = api.schema()
    except (RemoteError, ValueError) as error:
        note(str(error))
        return emit({"ok": False, "command": "schema", "error": str(error)}, EXIT_REMOTE)
    outputs = {name: dump(out / f"{name}.schema.json", schema) for name, schema in spec["schemas"].items()}
    dump(out / "versions.json", spec["versions"])
    return emit({"ok": True, "command": "schema", "out": str(out), "versions": spec["versions"], "outputs": outputs})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="teacher_work", description="作业批改台 Skill：批改 / 汇总 / 草稿")
    sub = parser.add_subparsers(dest="command", required=True)
    grade = sub.add_parser("grade", help="提交作业批改（图片/PDF 路径或目录）")
    grade.add_argument("files", nargs="+")
    grade.add_argument("--title", default="")
    grade.add_argument("--subject", default="", choices=["", "math", "chinese", "english"])
    grade.add_argument("--grade", default="", choices=["", *(f"g{i}" for i in range(1, 10))])
    grade.add_argument("--task-type", default="general", choices=["general", "essay"])
    grade.add_argument("--essay-full-score", type=int, default=0)
    grade.add_argument("--step-correction", action="store_true")
    grade.add_argument("--wait", action="store_true", help="等批改完成并拉取结果（否则只提交）")
    grade.add_argument("--timeout", type=float, default=900)
    grade.add_argument("--out", default="reports", help="输出目录（默认 reports/<标题或时间>/）")
    grade.set_defaults(func=cmd_grade)
    status = sub.add_parser("status", help="查询批次状态")
    status.add_argument("batch_id")
    status.set_defaults(func=cmd_status)
    result = sub.add_parser("result", help="拉取批改结果与学情报告（result.json / report.json / report.md / summary.md）")
    result.add_argument("batch_id")
    result.add_argument("--out", default="")
    result.set_defaults(func=cmd_result)
    summary = sub.add_parser("summary", help="跨批次汇总错题与知识点（summary.json / summary.md）")
    summary.add_argument("batch_ids", nargs="+")
    summary.add_argument("--out", default="")
    summary.set_defaults(func=cmd_summary)
    drafts = sub.add_parser("drafts", help="生成讲评课教案与家校通报草稿（只生成不代发）")
    drafts.add_argument("batch_id")
    drafts.add_argument("--style", default="brief", choices=["brief", "formal", "warm"])
    drafts.add_argument("--duration", type=int, default=40)
    drafts.add_argument("--no-praise", action="store_true")
    drafts.add_argument("--name-missing", action="store_true", help="通报里点名未交学生（默认不点名）")
    drafts.add_argument("--out", default="")
    drafts.set_defaults(func=cmd_drafts)
    schema = sub.add_parser("schema", help="导出输入 / 输出 JSON Schema")
    schema.add_argument("--out", default="schemas")
    schema.set_defaults(func=cmd_schema)
    return parser


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        api = backend()
    except ConfigError as error:
        note(str(error))
        return emit({"ok": False, "command": args.command, "error": str(error)}, EXIT_CONFIG)
    try:
        return args.func(args, api)
    except ConfigError as error:
        note(str(error))
        return emit({"ok": False, "command": args.command, "error": str(error)}, EXIT_CONFIG)
    except RemoteError as error:
        note(str(error))
        return emit({"ok": False, "command": args.command, "error": str(error)}, EXIT_REMOTE)


if __name__ == "__main__":
    sys.exit(main())
