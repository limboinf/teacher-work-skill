# 输入 / 输出结构（teacher-work Skill）

所有命令：stdout 一行 JSON，stderr 人读提示。`ok=false` 时看 `error`。

## 输入

| 项 | 说明 |
|---|---|
| 图片 / PDF | `png / jpg / jpeg / bmp / pdf`，单个 ≤ 20MB；目录会按文件名排序当作页序 |
| `--subject` | `math` / `chinese` / `english`（决定批改策略与知识点树） |
| `--grade` | `g1` … `g9` |
| `--task-type` | `general`（常规）或 `essay`（作文，配 `--essay-full-score`） |
| `--step-correction` | 分步纠正策略 |
| `--style` | 通报风格 `brief` 简短 / `formal` 正式 / `warm` 温和 |

## 命令输出（stdout JSON）

```json
{"ok": true, "command": "grade", "batch_id": "…", "status": "done", "out": "reports/第三单元测试",
 "outputs": {"result": "…/result.json", "report": "…/report.json", "report_md": "…/report.md", "summary": "…/summary.md"}}
```

`status` ∈ `pending`（排队）· `running`（批改中）· `done` · `partial`（部分页失败）· `failed`。

## result.json（GradingResult，带 schema_version）

```
schema_version: 1 | 2            # 2 = 标准答案规则引擎写入后，answers 多出可选字段
batch_id, title, pages[]         # pages[].marked_image_url / image_url（带同一个 Token 请求）
result:
  status, error?, revision
  stats: {questions, answers, correct, wrong, partial, unknown, score?, full_score?}
  pages[].questions[]
    index, type, title, knowledge_points[], right_answer, analysis, score?, full_score?
    answers[]: handwriting, is_correct(true|false|"partial"|null), right_answer, analysis,
               teacher_comment?, error_type?, reviewed?, score?, full_score?
               # v2 追加：rule_result?, decision_source?, needs_review?, reason_code?
```

JSON Schema：`schemas/result.schema.json`（draft-07）。同大版本内只追加可选字段。

## report.json（LearningReport，schema_version = 1）

```
accuracy: 0..1 | null            # 半对按 0.5；无已判定作答为 null
totals: {pages, questions, answers, correct, wrong, partial, unknown, reviewed}
knowledge_points[]: {name, questions, correct, wrong, unknown, references[]}   # 按错题数排序
mistakes[]: {knowledge_point|null, wrong, references[]}                         # 按知识点归并的错题汇总
questions[]: {reference, index, title, knowledge_points[], correct, wrong, partial, unknown, total}
review_checklist[]: 讲评清单，按错的人数排序（含 rank、examples 为错例截图区域）
recommendations[]: 讲评建议（文字）
```

JSON Schema：`schemas/report.schema.json`。

## summary.json（跨批次汇总，schema_version = 1）

```
scope: "cross-batch", totals{batches,…}, accuracy,
knowledge_points[]（按名称合并，含出现在哪些批次）, error_types{}, mistakes[], review_checklist[]（合并后按错的人数排序）
```

## 草稿输出

- `lesson_plan.md`：教学目标 / 重难点 / 学情分析 / 教学过程（按课时长度分配时间）/ 板书设计 / 作业布置 / 附讲评清单。
- `notice.txt`：家长群通报（默认不点名未交学生）。两者只生成，不代发。
