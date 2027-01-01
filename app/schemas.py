"""对外稳定契约：批改结果与学情输出的 JSON Schema（带 schema_version）。

- 批改结果 `schema_version`：1 = 基础字段；2 = 标准答案规则引擎写入后额外带 rule_result / decision_source 等字段（向后兼容，都是可选）。
- 学情报告 `schema_version`：1。
新增字段只在同一大版本内追加且可选；删除或改语义才升版本。
"""
from __future__ import annotations

from pydantic import BaseModel, Field

GRADING_RESULT_SCHEMA_VERSION = 1
REPORT_SCHEMA_VERSION = 1

# 题框：四个角点 [[x, y] × 4]；识别不到时可能是 [] 或 null
_BOX = {"type": ["array", "null"], "items": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}}

ANSWER_SCHEMA = {
    "type": "object",
    "required": ["handwriting"],
    "properties": {
        "handwriting": {"type": "string", "description": "识别到的学生作答（LaTeX 原样）"},
        "is_correct": {"type": ["boolean", "string", "null"], "enum": [True, False, "partial", None],
                       "description": "true 对 / false 错 / \"partial\" 半对 / null 未判定"},
        "right_answer": {"type": "string"}, "analysis": {"type": "string"}, "box": dict(_BOX),
        "teacher_comment": {"type": "string"}, "error_type": {"type": "string"},
        "reviewed": {"type": "boolean"}, "score": {"type": "number"}, "full_score": {"type": "number"},
        # schema_version 2 追加（标准答案规则引擎）
        "rule_result": {"type": ["object", "null"]}, "decision_source": {"type": "string"},
        "needs_review": {"type": "boolean"}, "reason_code": {"type": ["string", "null"]},
    },
}

QUESTION_SCHEMA = {
    "type": "object",
    "required": ["index", "title", "answers"],
    "properties": {
        "index": {"type": ["string", "integer"]}, "type": {"type": "string"}, "title": {"type": "string"},
        "options": {"type": "array", "items": {"type": "string"}}, "right_answer": {"type": "string"},
        "knowledge_points": {"type": "array", "items": {"type": "string"}}, "analysis": {"type": "string"},
        "box": dict(_BOX), "score": {"type": "number"}, "full_score": {"type": "number"},
        "answers": {"type": "array", "items": ANSWER_SCHEMA},
    },
}

GRADING_RESULT_SCHEMA = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "$id": "https://teacher-work.local/schemas/grading-result.v1.json",
    "title": "GradingResult", "description": "一页或一批作业的批改结果",
    "type": "object",
    "required": ["schema_version", "status", "pages", "stats"],
    "properties": {
        "schema_version": {"type": "integer", "enum": [GRADING_RESULT_SCHEMA_VERSION, 2],
                           "description": "1 = 基础字段；2 = 标准答案规则引擎写入后（追加可选字段，向后兼容）"},
        "status": {"type": "string", "description": "云端任务状态：DONE / FAIL / RUN 等"},
        "error": {"type": ["object", "null"], "properties": {"code": {"type": "string"}, "message": {"type": "string"}}},
        "revision": {"type": "integer", "description": "每次复核保存 +1，用于并发保护"},
        "grading_run_id": {"type": "string"}, "paper_version_id": {"type": "string"},
        "pages": {"type": "array", "items": {
            "type": "object", "required": ["questions"],
            "properties": {"page_id": {"type": "string"}, "image_name": {"type": "string"}, "width": {"type": "integer"},
                           "height": {"type": "integer"}, "questions": {"type": "array", "items": QUESTION_SCHEMA}}}},
        "stats": {"type": "object", "required": ["correct", "wrong"], "properties": {
            "questions": {"type": "integer"}, "answers": {"type": "integer"}, "correct": {"type": "integer"},
            "wrong": {"type": "integer"}, "partial": {"type": "integer"}, "unknown": {"type": "integer"},
            "score": {"type": "number"}, "full_score": {"type": "number"}}},
    },
}

REPORT_SCHEMA = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "$id": "https://teacher-work.local/schemas/learning-report.v1.json",
    "title": "LearningReport", "description": "单次作业学情报告（只反映本次作业）",
    "type": "object",
    "required": ["schema_version", "totals", "questions"],
    "properties": {
        "schema_version": {"type": "integer", "const": REPORT_SCHEMA_VERSION},
        "totals": {"type": "object", "properties": {k: {"type": "integer"} for k in
                  ("pages", "questions", "answers", "correct", "wrong", "partial", "unknown", "reviewed")}},
        "accuracy": {"type": ["number", "null"], "description": "得分率：半对按 0.5 计；无已判定作答为 null"},
        "summary": {"type": "string"},
        "knowledge_points": {"type": "array", "items": {"type": "object", "required": ["name", "questions", "wrong"], "properties": {
            "name": {"type": "string"}, "questions": {"type": "integer"}, "correct": {"type": "integer"},
            "wrong": {"type": "integer"}, "unknown": {"type": "integer"}, "references": {"type": "array", "items": {"type": "string"}}}}},
        "wrong_answers": {"type": "array", "items": {"type": "object", "required": ["reference", "handwriting"], "properties": {
            "reference": {"type": "string"}, "title": {"type": "string"}, "handwriting": {"type": "string"},
            "right_answer": {"type": "string"}, "knowledge_points": {"type": "array", "items": {"type": "string"}},
            "teacher_comment": {"type": "string"}, "partial": {"type": "boolean"}}}},
        "error_types": {"type": "object", "additionalProperties": {"type": "integer"}},
        "questions": {"type": "array", "items": {"type": "object", "required": ["reference", "total"], "properties": {
            "reference": {"type": "string"}, "index": {"type": "string"}, "title": {"type": "string"},
            "knowledge_points": {"type": "array", "items": {"type": "string"}}, "correct": {"type": "integer"},
            "wrong": {"type": "integer"}, "partial": {"type": "integer"}, "unknown": {"type": "integer"}, "total": {"type": "integer"}}}},
        "review_checklist": {"type": "array", "items": {"type": "object"}},
        "recommendations": {"type": "array", "items": {"type": "string"}},
    },
}

SCHEMAS = {"result": GRADING_RESULT_SCHEMA, "report": REPORT_SCHEMA}


# ---------- /api/v1 响应模型（生成 OpenAPI 文档用） ----------

class V1Batch(BaseModel):
    id: str
    title: str
    created_at: str
    status: str = Field(description="pending / running / done / partial / failed")
    total: int
    done: int
    failed: int
    pending: int
    subject: str | None = None
    grade: str | None = None
    grading_mode: str | None = None


class V1Page(BaseModel):
    id: str
    position: int
    name: str
    status: str
    error: str | None = None
    question_count: int | None = None
    image_url: str
    marked_image_url: str


class V1Result(BaseModel):
    schema_version: int
    batch_id: str
    title: str
    pages: list[V1Page]
    result: dict = Field(description="符合 GradingResult schema 的合并结果")
    report_url: str


class V1MistakeSummary(BaseModel):
    knowledge_point: str | None
    wrong: int
    references: list[str]


class V1Report(BaseModel):
    schema_version: int
    batch_id: str
    title: str
    accuracy: float | None
    totals: dict
    knowledge_points: list[dict]
    mistakes: list[V1MistakeSummary] = Field(description="错题汇总：按知识点归并，附题号引用")
    questions: list[dict] = Field(description="逐题统计（题号、知识点、对/错/半对/未判定人数）")
    review_checklist: list[dict]
    recommendations: list[str]


class V1Webhook(BaseModel):
    id: str
    url: str
    events: list[str]
    active: bool
    secret: str | None = Field(default=None, description="只在创建时返回一次明文")
    created_at: str


class V1Delivery(BaseModel):
    id: str
    endpoint_id: str
    event: str
    batch_id: str
    status: str
    attempts: int
    next_retry_at: str | None
    last_error: str | None
    response_status: int | None
    created_at: str
