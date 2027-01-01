---
name: teacher-work
description: 批改中小学作业并产出可讲评的学情结论。老师给了作业照片/PDF（或目录）要批改、要看错题与知识点掌握、要生成讲评课教案或家校通报草稿时使用。可提交批改并等待结果、按批次拉取结构化结果与学情报告、跨批次汇总错题、生成讲评教案与通报/沟通草稿（只生成不代发）。支持远程（批改台 /api/v1 + 个人 Token）与本地（仓库服务层）两种调用方式。
---

# teacher-work：作业批改与学情讲评

这个 Skill 把「批改作业 → 看错题 → 汇总知识点 → 准备讲评课 → 写家校通报」整套工作流封装成一条命令行，输出机器可读的 JSON 和人可读的 Markdown。它只调用批改台的真实能力（云端 OCR 批改 / 本地规则），不编造成绩。

## 什么时候用

- 用户给了一张或多张作业照片、PDF，或一个装着作业图片的目录，要求「批改 / 改一下 / 看看错在哪」 → `grade --wait`
- 用户给了一个批次 ID，要「结果 / 错题 / 学情报告」 → `result`
- 用户要「这段时间 / 这几次作业的知识点汇总」 → `summary <batch_id...>`
- 用户要「讲评课教案」「家长群通报」「给某某家长的沟通草稿」 → `drafts`（草稿只生成，**不要替用户发送**）
- 用户只要 MCP 工具调用而不想跑脚本 → 见 `references/mcp-tools.md`，同一套能力也暴露为 MCP Tools（`submit_homework` / `get_batch` / `list_mistakes` / `get_learning_report` / `create_lesson_plan` / `create_parent_notice` …）

## 先决定调用方式

`{baseDir}` = 本 SKILL.md 所在目录。脚本：`{baseDir}/scripts/teacher_work.py`，只用 Python 标准库（本地模式除外）。

| 环境变量 | 含义 | 结果 |
|---|---|---|
| `TEACHER_WORK_BASE_URL` + `TEACHER_WORK_TOKEN` 都有 | 批改台地址 + 个人 API Token | **远程模式**：走 `/api/v1`，任意 Python ≥ 3.9 |
| 都没有 | 本机有仓库 | **本地模式**：直接用仓库服务层，需用 `<仓库>/.venv/bin/python` 运行，OCR 密钥读 `TENCENTCLOUD_SECRET_ID/KEY` 或仓库 `.env` |
| 只有一个 | 配置不完整 | 脚本退出码 3，并提示如何补齐 |

拿不到 Token 时告诉用户：批改台 → 设置 → 账号安全 → API Token → 新建（勾选 `grading:read`、`grading:write`、`report:read`）。不要用假数据顶替。

```bash
# 远程
export TEACHER_WORK_BASE_URL=https://teacher.example.com TEACHER_WORK_TOKEN=twt_xxx
python {baseDir}/scripts/teacher_work.py grade ./作业照片 --title "第三单元测试" --subject math --grade g7 --wait
# 本地（仓库内）
/Users/path/to/teacher-work-skill/.venv/bin/python {baseDir}/scripts/teacher_work.py grade ./作业照片 --wait
```

每个命令在 **stdout 打印一行 JSON**（`ok` / `batch_id` / `status` / `outputs`…），进度与提示走 stderr。退出码：`0` 成功，`2` 用法错误，`3` 缺配置或密钥，`4` 远端拒绝（权限 / 额度 / 批次不存在），`5` 批改失败或等待超时。

## 三个核心工作流

### 1. 批改作业（`grade`）

```bash
python scripts/teacher_work.py grade <图片|PDF|目录...> \
  [--title 标题] [--subject math|chinese|english] [--grade g1..g9] \
  [--task-type general|essay] [--essay-full-score 40] [--step-correction] \
  [--wait --timeout 900] [--out reports]
```

- 不带 `--wait`：只提交，返回 `batch_id`；之后用 `status <batch_id>` 轮询，`result <batch_id>` 取结果。
- 带 `--wait`：阻塞到批次到终态（`done` / `partial` / `failed`），自动拉取结果。页多时耐心等，不要重复提交（重复提交会重复计费）。
- 输出到 `reports/<标题或时间>/`：`result.json`（结构化批改结果）、`report.json` + `report.md`（单次学情报告）、`summary.md`（本次错题汇总）。
- `status=failed` 时 JSON 里有 `error`（例如缺密钥指引），原样转述给用户。

### 2. 汇总错题与知识点（`result` / `summary`）

```bash
python scripts/teacher_work.py result <batch_id>              # 单批次：result.json / report.json / report.md / summary.md
python scripts/teacher_work.py summary <batch_id> <batch_id>…  # 跨批次：summary.json / summary.md
```

`summary` 把多次作业的知识点按名称合并、错因分布合并、讲评清单按错的人数排序。回答用户时优先引用 `knowledge_points[].wrong` 与 `review_checklist`，不要自己猜重点。

### 3. 讲评课教案与家校通报草稿（`drafts`）

```bash
python scripts/teacher_work.py drafts <batch_id> [--style brief|formal|warm] [--duration 40] [--no-praise] [--name-missing] [--out DIR]
```

- 输出 `lesson_plan.md`（教学目标 / 重难点 / 学情分析 / 教学过程含时间分配 / 板书 / 作业）和 `notice.txt`（家长群通报）。
- 通报默认**不点名未交学生**，只有用户明确要求才加 `--name-missing`。
- 草稿会自动存进老师的「我的资料」（远程模式）。**系统不代发**：把文本给用户，由用户自己粘贴发送；不要调用任何发消息的工具去发。

## 输入 / 输出契约

完整字段说明见 `references/io-schemas.md`；JSON Schema 用 `python scripts/teacher_work.py schema --out schemas` 导出（也会随包附带在 `schemas/`）。要点：

- 输入：图片 `png/jpg/jpeg/bmp` 或 `pdf`（≤20MB），按文件名顺序对应页序；`subject` / `grade` 决定批改策略与知识点树。
- `result.json`：`schema_version`（1 = 基础字段，2 = 标准答案规则引擎追加可选字段）、`pages[].questions[].answers[]`（`handwriting`、`is_correct` ∈ true/false/"partial"/null、`score`/`full_score`、`knowledge_points`、`teacher_comment`）、`stats`。图片不内嵌，用 `pages[].marked_image_url` 取留痕图（带同一个 Token）。
- `report.json`：`accuracy`（半对按 0.5）、`totals`、`knowledge_points`、`mistakes`（按知识点归并 + 题号引用）、`questions`（逐题人数）、`review_checklist`、`recommendations`。
- 同一大版本内只追加可选字段；先看 `schema_version` 再解析。

## 边界与常见问题

- 远端返回 `4`：看 stderr 的提示 —— 401 重新创建 Token；403 补勾权限；402 本月额度用完（只拦新上传，不中断进行中的批改）；404 批次不属于当前老师。
- 本地模式缺腾讯云密钥：退出码 3 并给出获取指引，不要 mock 结果。
- 作文（`--task-type essay`）走整篇评分，题号级错题会很少；讲评以 `report.essays` 为主。
- 结果里有 `unknown`（未判定）时先提醒老师复核，不要把未判定当对或错。
