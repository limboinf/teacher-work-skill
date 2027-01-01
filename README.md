# teacher-work-skill · 作业批改 MVP

面向**小学（1–6 年级）与初中（7–9 年级）语文、数学、英语**的作业批改台。基于腾讯云 OCR「试题批改 Agent」（`SubmitQuestionMarkAgentJob`）与「作文批改 Agent」（`SubmitMarkEssayAgentJob`），按学科、年级和作业类型自动调度批改策略与本地规则复核，并在原图上提供画笔复核与单文件 HTML 报告导出。

当前提供精简后的 Web 批改台（仅保留登录、作业批改、账号管理与基础设置）、批改 API 和独立命令行工具。

## Web 批改台（web/ + app/）

老师端 Web 界面：选择学科与年级（小学 1–6 / 初中 7–9，语文/数学/英语）→ 上传作业照片 → 按学科/年级策略路由云端引擎并执行本地复核规则 → 在卷面上直接用画笔改判留痕。

```bash
# 后端：批次和结果保存在 reports/workbench/
.venv/bin/pip install -r requirements.txt
# 首次初始化平台管理员；生成的初始密码只显示一次，请妥善保存
.venv/bin/python -m app.auth bootstrap-admin --database reports/workbench/batches.sqlite3 --username admin@example.com --name 平台管理员
# 本地 HTTP 开发才设置此项；线上 HTTPS 不得设置
TEACHER_INSECURE_LOCAL_COOKIE=1 .venv/bin/uvicorn app.api:app --port 8765
# 前端：Vite 把 /api 代理到 8765
pnpm --dir web install
pnpm --dir web dev
```

打开 http://localhost:5173/login ，首次登录需修改初始密码。平台管理员可建校和以邮箱开通账号，学校管理员可管理本校老师、只读查看本校所有老师的批改，也能处理自己的作业；历史批改数据不会自动归属给新账号。

如需隔离本地测试数据，可在初始化和启动 API 时统一设置 `TEACHER_WORK_DATA_DIR`，并让初始化命令的 `--database` 指向该目录下的 `batches.sqlite3`。部署到 HTTPS 时保留 Secure Cookie，反向代理需正确传递原始 Host 和协议；若源站不一致，显式配置 `TEACHER_PUBLIC_ORIGIN`。先完成管理员初始化及越权验证，再移除旧 Nginx Basic Auth；首次上线还需明确历史批次归属。

卷面编辑器基于 react-konva + perfect-freehand（均为 MIT）：

- **工具**：选择/改判（V）、红笔（P，支持手写笔压感）、荧光笔（H）、批改符号印章（S：对、半对、叉、圈、问号）、批语（T）、整笔橡皮（E）、抓手（空格）。
- **改判**：点卷面上的 AI 勾叉选中，按 1/2/3/4 判对/错/半对/待定，双击循环切换；右侧面板逐题改判。判定是四态（对 / 错 / **半对** / 待定）：半对按 0.5 计分，每空默认 1 分（`full_score` 可改），出现半对时卷面右上角以红笔写「得分/总分」，学情报告与班级档案的得分率同样把半对算 0.5。
- **错因**：判错的作答由规则引擎自动归类（计算错误 / 概念不清 / 审题错误 / 步骤缺失 / 书写不规范，依据云端解析文本、题型与作答形态），复核台可在下拉里改成任意类别或清空；改判后自动重算，老师显式选过的保留。学情报告按主错因计数。
- **批注避让**：红笔勾叉的默认落点会避开卷面上的题目框和作答框——叉/问号总是找空白处（答案右侧同行 → 右上 → 右下 → 左侧 → 上下），对勾只在答案框很窄（口算填空）时才挪到旁边；HTML 报告、导出 PNG 与编辑器用同一套规则。
- **复核提效**：逐题面板可切「只看待复核」（系统标记、待定、LLM 分歧），一键确认全部高置信度判定；每处作答可写文字批语、点选常用批语（本机记住最近使用）；LLM 复核与 AI 原判不一致时可一键采纳 LLM 判定，仍保留 AI 原判留痕。批次页可切到「按题复核」：选一道题，横向浏览全班该题作答截图，按页批量改判、确认、写批语，一次保存。
- **公式**：题干、作答、参考答案与解析用 KaTeX 正式渲染，复杂分式、根号不再退化成纯文本。
- **作文评分**：AI 建议分旁可「确认 / 修改评分」——改总分、分项分、等级、评语并保存（分项改动自动求和，等级未动时按比例重算，可一键回到 AI 建议）；AI 原建议始终并列保留。卷面右上角与整批导出写的是老师确认后的分数/等级。「补充发现」里的错别字/病句可一键「标注到卷面」（点一下卷面落点）或「加入评语」。
- **编辑**：撤销/重做（⌘Z / ⇧⌘Z）、⌘S 保存、Ctrl/⌘+滚轮缩放、选中笔迹后拖动或 Delete 删除。
- **留痕**：原图不改动；老师笔迹以原图像素坐标存成独立图层；改判保留 AI 原判定 `ai_is_correct`；未保存修改自动存成本机草稿。
- **收集**：上传支持 PDF（服务端按 200 DPI 逐页拆成 PNG，单个 PDF ≤ 60 页、一次 ≤ 200 页）；手机浏览器打开「作业批改 → 手机拍照上传」可对作业本连拍，每张先查模糊/太暗/过曝/倾斜/缺角/太远（有问题提示重拍，也可保留），拍完整批上传；横拍、歪拍的照片按云端识别的 `Angle` 自动转正后再叠批注（原图旁保留 `.orig` 备份）。桌面拖入时同样做质量提醒，缩略图上标出问题。
- **联合批改**：一道题跨了两页（应用题写到下一页）时，批次页「联合批改」把 2–6 页未批改的页面合成一个云端任务（`ImageBase64List`，`AssistMarkType=0`），结果按页拆回各自页面；成员页随主页一起轮询、重试。
- **导出**：按原图分辨率导出带批注的 PNG；批次页「更多」可重命名、补传作业页（图片或 PDF）、删除批次；服务端可把整批留痕图打包成 ZIP（保持页序）或排成整班打印 PDF。
- **学情报告**：批次页「学情报告」给出正确率、按错误人数排序的讲评清单（附典型错例截图）、知识点分布与订正建议，可下载单文件 HTML（公式已排版、截图内嵌）或 Markdown。报告只反映本次作业，不做长期推断。
- **班级与名单**：侧栏「班级与名单」可建班级（化名 / 学号 / 实名三种模式，实名需勾选已获家长授权）并粘贴或上传 Excel/CSV 导入名单（每行「学号 姓名 座号」列序自由，表头可识别，GBK 的 CSV 也能读）。批次页「名单与进度」给批次选班级后，可「按文件名匹配」自动绑定页面（文件名含学号/姓名/化名即可，重名取最长匹配），也可逐页选学生；随即显示已交 / 缺交 / 未绑定名单，并可「按学生导出批注图」（单页 `张三.png`、多页 `张三-1.png`、未绑定的放 `未绑定/`）。班级详情的「知识点地图」汇总多次作业：每个知识点的全班正确率与易错学生、每个学生的薄弱点；学生「学情档案」列出每次作业正确率、知识点掌握和全部错题（含截图、批语），错题本可导出单文件 HTML 或 PDF。学情只统计已绑定学生的页面，判定以老师复核后为准。

前端测试：`pnpm --dir web test`（需要 Playwright 的 Chromium；若本机已有其它版本的 headless shell，可用 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向它）。

### 个人 API Token（给脚本 / 外部 Agent）

「设置 → 账号安全 → API Token」可自助创建：命名、选权限范围、设有效期（最长 365 天），明文只显示一次（服务端只存 SHA-256 哈希），可随时吊销。请求时带 `Authorization: Bearer <token>`，不需要 Cookie 和 CSRF：

```bash
# 只读 Token：列出我的批次、取学情报告
curl -H "Authorization: Bearer twt_xxxx_xxx" https://teacher.moneycuter.com/api/batches
curl -H "Authorization: Bearer twt_xxxx_xxx" -o 报告.html "https://teacher.moneycuter.com/api/batches/<id>/report?format=html"

# 含 grading:write 的 Token：提交批次
curl -H "Authorization: Bearer twt_xxxx_xxx" -F subject=math -F grade=g7 -F files=@作业.png https://teacher.moneycuter.com/api/batches
```

| scope | 允许 |
|---|---|
| `grading:read` | 读取自己的批次、页面、结果、原图与局部截图；班级、名单、收集进度与学生档案；答案模板与版本、标准答案批改快照 |
| `grading:write` | 创建批次、补传页面、重试、保存复核/批语/作文评分、重命名与删除批次；班级与名单维护、页面绑定学生；答案模板维护、答卷归组、绑定模板、预览与发布判分；生成沟通草稿 / 讲评课教案、资料增删改 |
| `report:read` | 学情报告（JSON/HTML/Markdown）、整批留痕图 ZIP、整班打印 PDF、按学生导出批注图、错题本（HTML/PDF）；个人资料读取、知识点树、用量与额度 |

Token 只能访问 `/api/v1/*`（推荐，稳定契约）、MCP 端点 `/mcp` 以及 `/api/batches*`、`/api/pages*`、`/api/classes*`、`/api/students*`、`/api/papers*`、`/api/materials*`、`/api/knowledge*`、`/api/usage`、`/api/grading/options`，账号与管理接口一律 403；权限按接口自动判定（写操作要 `grading:write`，报告/导出要 `report:read`）。每个 Token 独立限频（5 分钟 600 次，超限 429 并带 `Retry-After`），每次调用写入审计（接口、状态码、耗时、本次提交页数），设置页可查最近记录。多租户隔离与浏览器会话一致：Token 只能操作所属老师自己的批次。

本地后端测试依赖：`pip install -r requirements-dev.txt`；运行 `.venv/bin/python -m unittest discover -s tests`。

## 标准答案批改（同一套卷子批全班）

面向“同一套卷子批改全班”：老师录一次标准答案并确认版本，之后每个批次绑定这份模板，由**本地规则**判分，不再为每页请求云端判对错。识别或匹配存疑的作答不会倒推，统一进入复核。

```mermaid
flowchart LR
    A[答案模板<br/>粘贴「题号 答案」→ 草稿 → 确认版本] --> B[批次：答卷归组<br/>一人多页算一份]
    B --> C[绑定已确认版本]
    C --> D[预览影响<br/>本地规则判分，不落库]
    D --> E[发布<br/>逐页写回 is_correct]
    E --> F[复核台<br/>待复核 / 老师已判保留]
    D -.输入变化（复核保存、归组调整）.-> D
```

- **答案模板**（`/papers`）：粘贴「题号 答案」生成草稿，或把标准答案卷拍照上传成批次、识别后一键导入；逐题可改答案、规则、分值。模板版本不可变，确认时校验每条认可答案都能被自己的规则接受。规则有单选、判断、多选、固定文字、数值、评分点（人工）六种，数值支持分数/小数互化、单位换算与容差。
- **答卷归组**：按文件名前缀建议分组（`张三-1.png`、`张三-2.png` 算一份），重名文件不合并；可以解散、把页面移入其他答卷。
- **题目匹配**：按卷面印刷题号对题，题号重复或题干对不上（不同卷版）的进复核，不按顺序硬套。
- **预览 → 发布**：预览只算不写；发布时核对输入未变，变了返回 409 要求重新预览。老师已判定的作答保留，与新规则冲突时标为待重新确认。
- **批量重判**：模板改了就确认新版本，在批次里重新预览并发布，整批一次切过去。

接口：`/api/papers*`（模板）、`/api/batches/{id}/answer-key/*`（归组、绑定、预览、发布、当前快照）。设计细节见 [标准答案批改技术方案](docs/标准答案批改技术方案.md)。

## 开放 API（`/api/v1`）与 Webhook

面向脚本、外部 Agent 和自动化工作流的稳定契约。用个人 Token 访问（`Authorization: Bearer twt_…`），交互式文档在 **`/api/docs`**（OpenAPI JSON：`/api/openapi.json`，nginx 已放行 `/api/` 前缀）。

| 方法 | 路径 | 说明 | Token 权限 |
|---|---|---|---|
| POST | `/api/v1/batches` | 上传图片/PDF 创建批次并开始批改；可带 `webhook_url` 顺手登记回调 | `grading:write` |
| GET | `/api/v1/batches` · `/api/v1/batches/{id}` · `/…/pages` | 批次列表、状态（pending / running / done / partial / failed）、页面列表 | `grading:read` |
| GET | `/api/v1/batches/{id}/result` | 合并后的批改结果，带 `schema_version` | `report:read` |
| GET | `/api/v1/batches/{id}/report` | 学情报告 + 错题汇总（按知识点归并，附题号引用） | `report:read` |
| GET | `/api/v1/batches/{id}/export/images.zip` · `/api/v1/pages/{id}/image` · `/…/marked` | 留痕图 ZIP、原图、单页留痕图 PNG | `report:read` |
| GET | `/api/v1/schema` | 批改结果与学情报告的 JSON Schema（draft-07） | `report:read` |
| GET/POST/DELETE | `/api/v1/webhooks` · `/api/v1/webhooks/{id}/active` · `/api/v1/webhooks/deliveries` · `/api/v1/deliveries/{id}/retry` | Webhook 登记、启停、投递记录、重试 | 读 `grading:read`，写 `grading:write` |

**契约与兼容**：破坏性变更只会出现在 `/api/v2`。批改结果 `schema_version`：1 = 基础字段；2 = 标准答案规则引擎写入后追加 `rule_result / decision_source / needs_review / reason_code`（都可选，向后兼容）。学情报告 `schema_version` = 1。同一大版本内只追加可选字段。

**Webhook**：批次全部页面到终态时触发 `batch.completed`（含部分失败）或 `batch.failed`（全部失败）。POST JSON 到你登记的地址，请求头带签名：

```
X-TeacherWork-Event: batch.completed
X-TeacherWork-Delivery: wd_xxx
X-TeacherWork-Signature: t=1767225600,v1=<hex HMAC-SHA256(secret, "{t}.{原始正文}")>
```

```python
# 消费端校验（常量时间比较 + 时间戳容差，防重放）
import hmac, hashlib, time

def verify(secret: str, header: str, body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    t = int(parts["t"])
    if abs(time.time() - t) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts["v1"])
```

单次超时 10 秒；非 2xx 或异常按 1m / 5m / 30m / 2h / 12h 重试，最多 6 次后放弃；同一（端点、事件、批次）只投递一次。密钥只在登记时返回一次；设置页「账号安全 → Webhook 回调」可看投递记录并手动重试。

## MCP Server（Codex / Claude / WorkBuddy 直接接入）

同一套能力做成标准 MCP Tools / Resources：提交批改、查批次与单页进度、取结构化结果与错题、生成学情/讲评摘要、重试失败页、查班级学情、检索资料库、生成讲评课教案与家校通报草稿。

- **Streamable HTTP**：`POST https://你的域名/mcp`，用个人 Token（`Authorization: Bearer twt_…`），Tool 内按 Scope 细分权限。
- **stdio**：`python -m app.mcp_stdio`，本地直连数据目录，身份用 `TEACHER_MCP_SCHOOL_ID / TEACHER_MCP_OWNER_USER_ID` 指定。
- 客户端配置（Claude Code、Codex、WorkBuddy / 通用 mcpServers JSON）、Tool 与 Resource 清单见 [docs/MCP接入.md](docs/MCP接入.md)。

## 延伸闭环：家校沟通、讲评备课、资料沉淀与额度

批改产出的真实错题往下走两步：给家长看（沟通草稿）、给下节课用（讲评课教案）；两者自动存进老师的个人资料库。

```mermaid
flowchart LR
    R[学情报告 / 讲评清单] --> L[讲评课教案草稿<br/>目标 · 重难点 · 学情 · 过程 · 板书 · 作业]
    R --> N[班级通报草稿<br/>简短 / 正式 / 温和]
    P[学生档案] --> M[个别沟通草稿<br/>只引用该生自己的错题证据]
    K[预置知识点树<br/>数学 · 语文 · 英语] -.对题.- L
    L & N & M --> D[我的资料 /library<br/>可改 · 复制 · 下载]
    B[批次 / 页面] --> U[用量与额度<br/>按月 · 按老师 · 按学校]
```

- **只生成草稿**：通报与沟通草稿都由老师复制后自行发送，系统不代发。班级通报默认不点名未交学生，个别沟通只含该学生自己的信息。配置了 `LLM_API_KEY / LLM_BASE_URL / LLM_MODEL` 时可勾选「LLM 润色」，没配置就只给确定性草稿（不 mock）。
- **讲评课教案**：从讲评清单取错得最多的题与薄弱知识点，生成教学目标 / 重难点 / 学情分析 / 教学过程（按课时长度分配时间）/ 板书 / 作业，附录讲评清单与典型错例。
- **知识点树**（`GET /api/knowledge/tree`）：平台预置的小学到初中主干知识点（数学 132 个节点，语文 89、英语 51）；云端返回的自由文本知识点会尽量对到树上，对不上的保留原文，不强行归类。
- **我的资料**（`/library`）：教案、通报、沟通草稿、手工记录都在这里，按老师隔离，可修改、复制、下载 `.md`、删除，带来源批次可回溯。
- **用量与额度**（`/settings/usage`）：按月统计每位老师的批改页数 / 题数 / 批次数；管理员可设学校级与老师级月限额（老师级优先，留空即不限）。用量按批次创建月份归属，重试不重复计。达到 80% 提醒，用完后**只拦截新上传**（HTTP 402），进行中的批改不受影响。

## 快速开始

```bash
pip3 install -r requirements.txt

# 1) 配置密钥：复制 .env.example 为 .env 填入（脚本自动读取），或 export 环境变量
#    密钥获取: https://console.cloud.tencent.com/capi （新建密钥；SecretKey 只显示一次）
cp .env.example .env   # 然后编辑填入
#    同时需在 https://console.cloud.tencent.com/ocr 开通 OCR 服务（按切题数计费）

# 2) 批改一张作业（图片或 PDF；PDF 会先按页拆到 reports/.pdf-pages/<文件名>/ 再逐页批改）
python3 -m app.homework_marker data/一年级.jpg

# 多张（注意接口限频 10 张/分钟）：每张各出一份报告，另自动生成 reports/combined_<时间>/ 合并报告
python3 -m app.homework_marker data/*.jpg

# 把已有报告合并成一份 HTML（读各目录 result.json，不调云端）
python3 -m app.homework_marker --combine reports/一年级_* reports/初中数学*_* reports/七年级*_*

# 3) 查看报告
open reports/一年级_20261024-225103/report.html
```

输出目录结构（`reports/<图名>_<时间>/`）：

| 文件 | 说明 |
|------|------|
| `report.html` | 单文件批改报告（图片已 base64 内嵌，可直接分发） |
| `result.json` | 归一化标注结果（题干/正误/坐标），后续 Skill 直接消费这个 |
| `upright.png` | 仅横拍/歪拍（云端 `Angle` 非 0）时生成：转正后的页面，坐标与叠层基于它 |
| `raw_submit.json` / `raw_describe.json` | 云端原始响应（调研留档） |

## 密钥获取（无密钥时脚本也会打印同样的指引）

1. 打开 [API 密钥管理](https://console.cloud.tencent.com/capi)（控制台 → 访问管理 → API 密钥管理）
2. 「新建密钥」得到 `SecretId` / `SecretKey`（SecretKey 只显示一次）
3. 开通 [文字识别 OCR](https://console.cloud.tencent.com/ocr) 服务
   —— 试题批改 Agent 属于 OCR；**计费发生在提交任务后，按切题数量（QuestionCount）计**，建议先在控制台确认计价或购买资源包
4. `export TENCENTCLOUD_SECRET_ID=...` / `export TENCENTCLOUD_SECRET_KEY=...`

## 常用参数

```
--subject SUBJECT        学科（math / chinese / english），配合 --grade 启用分学科分年级策略
--grade GRADE            年级（g1~g9，覆盖小学与初中）
--task-type TYPE         作业类型（general 常规练习/试卷；essay 作文，仅语英支持）
--step-correction        步骤级批改（更细但更慢）
--no-knowledge-points    不输出知识点
--no-true-answer         不输出正确答案
--enable-image-crop      切边/弯曲/方向矫正（坐标将基于矫正后图片）
--reprocess REPORT_DIR   用已有 raw_describe.json 重新归一化+渲染（免二次计费）
--combine DIR [DIR ...]  多个报告目录合并成一份多页 HTML（顶部目录+每页小计）
--out-dir reports        输出目录
--dry-run                不调云端，用内置示例数据渲染报告（调试 UI 用）
```

## 工作原理

```
app/homework_marker.py
  │  图片 -> Base64（≤10MB，建议 ≥600x800）
  ├─ SubmitQuestionMarkAgentJob ──> JobId（+ QuestionCount 计费题数）
  ├─ DescribeQuestionMarkAgentJob ─ 每 3s 轮询 JobStatus: WAIT/RUN -> DONE/FAIL
  ├─ normalize_result(): SDK 响应 -> 标注结构
  │     · QuestionInfo[].ResultList[] 递归展开：组块（口算/找规律/分与合）
  │       的子题藏在 Question[].ResultList[] 里，逐层下钻
  │     · 判定与坐标统一出口: Answer[].AnswerElement{IsCorrect,RightAnswer,
  │       AnswerAnalysis} + Answer[].Coord；MarkInfos（旧字段）仅作兜底
  │     · 统计 对/错/未判定；公式保留原始 LaTeX，页面与内部 HTML 报告排版渲染
  └─ render_report_html(): data URL 内嵌原图 + 百分比坐标叠层 -> report.html
```

报告形态（卷面批改）：左侧原图叠**红笔手绘批注**——正确的作答直接在答案上打一笔连写的对勾，错的手绘红圈圈住错处并在旁边打叉，未判定画灰圈。墨迹按原图像素坐标画在整页 SVG 叠层上（笔宽统一），笔触模拟中性笔：起笔略钝、行笔压力波动、收笔甩尾；每个批注按坐标做种子随机抖动形状/角度，multiply 叠印不遮挡手写内容。卷面右上角可在「批改后 / 原图」间切换（只隐藏墨迹叠层）。点卷面墨迹会高亮右侧对应的题卡；点题卡会反向定位到批注，如果当时在看原图，会自动切回批改后。

## 已知限制（Demo 范围）

- PDF 按页渲染成 200 DPI 图片后逐页批改（不保留矢量文字层）；单个 PDF 最多 60 页，一次最多上传 200 页
- 横拍/歪拍照片按云端返回的 `Angle`（90/180/270）整体转正；轻微倾斜（<90°）不校正，仍可能压边
- 照片质量检查在浏览器本地完成（模糊、太暗、过曝、倾斜 >8°、缺角、纸张占画面 <35%），只提醒不拦截，判断是启发式的
- 跨页单题已通过「联合批改」接入多图批改（`ImageBase64List`，`AssistMarkType=0`，2–6 页）；`AssistMarkType` 1/2（单题文本辅助、整页答案卷辅助）未接，见 `docs/试题批改Agent（提交任务）.md`
- 错因分类是关键词规则（不额外调模型），解析文本没写原因时按题型兜底，只作建议；半对与分值来自老师改判或 LLM 复核，云端接口本身只有对/错
- 离线 HTML 报告用 KaTeX 排版公式；Web 批改台同样用 KaTeX 渲染题干、作答与参考答案
- 限频 10 张/分钟，脚本单张失败不中断，最后汇总退出码
- 服务端整批 ZIP / PDF 导出依赖 Chromium（部署脚本会下载到 `/opt/teacher-work-browsers`）；缺失时仅导出不可用，页面右上角单页导出不受影响
- 家校沟通草稿与讲评课教案默认是确定性模板，措辞不如 LLM 灵活；LLM 润色需要自行配置兼容 OpenAI 的接口。用量以「页」计（按批次创建月份），不是按云端调用次数；额度是单租户/单校的软限额，不含付费与账单
- 标准答案批改只用已有识别结果做本地规则判定，不调云端；多选不给部分分，评分点题（解答、作文）仍走人工或 LLM 复核；题目匹配靠印刷题号 + 题干相似度，题号与题干都对不上的作答进复核而不是猜

## 真机验证记录（2026-10-24）

| 样例 | 切题 | 作答 | 结果 | 验证方式 |
|------|------|------|------|----------|
| data/一年级.jpg | 8 块→25 题 | 28 | ✓23 / ✗5（82%） | 5 个错题框逐一裁图核对，全部命中写错的手写数字 |
| data/初中数学一元一次方程.jpg | 7 块→9 题 | 12 | 全对 | LaTeX 答案转写后目视核对 |
| data/七年级下册数学作业本.jpg | 3 块→6 题 | 6 | 全对（含多行解题步骤+法二） | 同上 |

## Skill 包（Codex / Claude Code / WorkBuddy 装了就能用）

`skills/teacher-work/` 是符合 Agent Skills 规范的技能包：`SKILL.md` + `scripts/teacher_work.py` + `references/` + `schemas/`。把「批改作业 → 看错题 → 汇总知识点 → 讲评课教案 → 家校通报草稿」封装成一条命令行，stdout 一行 JSON、stderr 人读提示，不编造成绩。

```bash
# 安装（任何扫描 ~/.agents/skills 的 Agent）
ln -s "$(pwd)/skills/teacher-work" ~/.agents/skills/teacher-work
# 远程模式：任意 Python；本地模式：用仓库 .venv，密钥读 TENCENTCLOUD_* 或 .env
export TEACHER_WORK_BASE_URL=https://你的域名 TEACHER_WORK_TOKEN=twt_xxx
python ~/.agents/skills/teacher-work/scripts/teacher_work.py grade ./作业照片 --title 第三单元 --subject math --grade g7 --wait
python …/teacher_work.py summary <batch_id> <batch_id>      # 跨批次错题 / 知识点汇总
python …/teacher_work.py drafts <batch_id> --style brief    # 讲评课教案 + 家校通报草稿（只生成不代发）
```

| 命令 | 输出 |
|---|---|
| `grade <图片/PDF/目录>` | `result.json`（带 `schema_version`）、`report.json` / `report.md`（学情报告）、`summary.md` |
| `result <batch_id>` | 同上（已有批次） |
| `summary <batch_id…>` | `summary.json` / `summary.md`：知识点按名称合并、错因分布、讲评清单按错的人数排序 |
| `drafts <batch_id>` | `lesson_plan.md`、`notice.txt`（默认不点名未交学生；自动存进「我的资料」） |
| `schema` | 导出 `result.schema.json` / `report.schema.json`（draft-07） |

退出码：`0` 成功、`2` 用法、`3` 缺配置或密钥（给出获取指引，不 mock）、`4` 远端拒绝（401 / 402 / 403 / 404 均附处理建议）、`5` 批改失败或超时。输入输出字段见 [skills/teacher-work/references/io-schemas.md](skills/teacher-work/references/io-schemas.md)，各 Agent 安装方式见 [installation.md](skills/teacher-work/references/installation.md)。

## 手动部署

## 手动部署

在 GitHub 仓库的 **Actions → 手动部署教师工作台 → Run workflow** 选择分支并运行。流程构建前端，将资源上传到现有 OSS，再更新服务器 API，最后发布前端入口；旧资源和后端数据卷不会自动删除。服务器存在正在运行的批改任务时，部署会退出，待任务结束后重试。

仓库 Secrets：`TENCENTCLOUD_SECRET_ID`、`TENCENTCLOUD_SECRET_KEY`、`ALIYUN_OSS_ACCESS_KEY_ID`、`ALIYUN_OSS_ACCESS_KEY_SECRET`、`DEPLOY_SSH_PRIVATE_KEY`、`DEPLOY_SSH_KNOWN_HOSTS`。Variables：`TENCENTCLOUD_REGION`、`ALIYUN_OSS_BUCKET`、`ALIYUN_OSS_ENDPOINT`、`DEPLOY_HOST`、`DEPLOY_USER`。后端当前使用广州区域，区域变量暂不改变实际调用位置。

部署会重启 API；检查运行任务与重启之间仍存在短暂竞态，建议在无人提交任务时操作。若流程失败，请先查看 Actions 日志及服务器容器状态，确认前后端版本后再重新部署。

Nginx 配置（`deploy/nginx.conf`）由服务器手动安装到 `/etc/nginx/conf.d/teacher.conf`，部署脚本不会覆盖它。启用个人 API Token 前，需要把新版配置同步到服务器并 `nginx -s reload`：`/api/` 的 location 必须保留 `Authorization` 头（旧版会清空，导致 Bearer Token 永远到不了后端），OSS 的 location 仍应清空。启用 MCP 时还要同步新增的 `location ~ ^/mcp/?$`（直连后端、同样保留 `Authorization`，客户端配 `/mcp` 或 `/mcp/` 都能到），并在服务器环境里设置 `TEACHER_PUBLIC_ORIGIN=https://你的域名`（或 `TEACHER_MCP_ALLOWED_HOSTS=你的域名`），否则 MCP 会因 Host 不在白名单返回 421。
