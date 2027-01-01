"""预置知识点树：按学科、学段组织，作为批改、学情、备课的统一标签。

云端返回的 knowledge_points 是自由文本；这里用预置树把它们对到统一节点上，
对不上的保留原文（不强行归类）。树是平台预置的精简版，覆盖小学到初中的主干知识点。
"""
from __future__ import annotations

from difflib import SequenceMatcher

# 精简版知识点树：{学科: {学段: {一级: {二级: [三级...] 或 []}}}}
# 学段与 grading_profiles.GRADES 的 stage 对齐：primary_low / primary_high / middle
TREES: dict[str, dict[str, dict]] = {
    "math": {
        "primary_low": {
            "数与代数": {
                "100以内数的认识": [], "100以内加减法": ["口算加减法"], "表内乘法": [], "表内除法": [],
                "万以内数的认识": [], "万以内加减法": [], "多位数乘一位数": [], "分数的初步认识": [],
                "认识人民币": [], "时分秒": [], "测量与单位": ["长度单位", "千克与克"],
            },
            "图形与几何": {"认识图形": [], "角的初步认识": [], "观察物体": [], "周长": [], "位置与方向": []},
            "统计与概率": {"数据收集整理": [], "统计表与统计图": []},
            "综合与实践": {"数学广角": ["搭配", "集合"]},
        },
        "primary_high": {
            "数与代数": {
                "大数的认识": [], "三位数乘两位数": [], "除数是两位数的除法": [], "四则运算": [], "运算定律": [],
                "小数的意义和性质": [], "小数的加法和减法": [], "小数乘法": [], "小数除法": [], "简易方程": [],
                "分数的意义和性质": [], "分数的加法和减法": [], "分数乘法": [], "分数除法": [], "比": [],
                "百分数": [], "负数": [], "因数与倍数": [],
            },
            "图形与几何": {
                "三角形": [], "平行四边形和梯形": [], "多边形的面积": [], "长方体和正方体": [], "圆": [],
                "圆柱与圆锥": [], "图形的运动": ["平移", "旋转", "轴对称"], "图形与位置": [],
            },
            "统计与概率": {"折线统计图": [], "扇形统计图": [], "平均数": [], "可能性": []},
            "综合与实践": {"数学广角": ["植树问题", "鸡兔同笼", "优化", "数与形", "找次品"]},
        },
        "middle": {
            "数与式": {
                "有理数": ["有理数的运算", "数轴与绝对值"], "实数": ["平方根", "立方根"], "代数式": [],
                "整式的加减": [], "整式的乘法": [], "整式的除法": [], "因式分解": [], "分式": ["分式的运算"],
                "二次根式": [],
            },
            "方程与不等式": {
                "一元一次方程": ["一元一次方程的应用"], "二元一次方程组": [], "不等式与不等式组": [],
                "一元二次方程": ["根的判别式", "根与系数的关系"], "分式方程": [],
            },
            "函数": {"平面直角坐标系": [], "函数": [], "一次函数": [], "反比例函数": [], "二次函数": []},
            "图形与几何": {
                "线段、角、相交线与平行线": [], "三角形": ["三角形的三边关系", "三角形的内角和"], "全等三角形": [],
                "轴对称": ["等腰三角形", "等边三角形"], "勾股定理": [], "四边形": ["平行四边形", "矩形、菱形、正方形"],
                "圆": ["圆的基本性质", "点、直线与圆的位置关系", "正多边形与圆", "弧长与扇形面积"],
                "图形的变化": ["平移与旋转", "相似三角形", "位似"], "锐角三角函数": ["解直角三角形"],
                "投影与视图": [],
            },
            "统计与概率": {"数据的收集、整理与描述": [], "数据的分析": ["平均数、中位数与众数", "方差"], "概率": []},
        },
    },
    "chinese": {
        "primary_low": {
            "基础知识": {"拼音": [], "识字与写字": ["笔画笔顺", "形近字"], "词语": ["近义词反义词", "词语搭配"], "标点符号": []},
            "句子": {"句式变换": [], "仿写与造句": [], "修辞手法": ["比喻", "拟人"]},
            "阅读": {"古诗文": ["古诗背诵与理解"], "现代文阅读": ["课文理解", "课外阅读"]},
            "表达与写作": {"口语交际": [], "看图写话": [], "写话与习作": []},
        },
        "primary_high": {
            "基础知识": {"拼音": [], "识字与写字": ["多音字", "形近字"], "词语": ["成语", "词语搭配与运用"], "标点符号": [], "病句修改": []},
            "句子": {"句式变换": [], "仿写与造句": [], "修辞手法": ["比喻", "拟人", "排比", "夸张"], "文言文句式": []},
            "阅读": {"古诗文": ["古诗鉴赏", "文言文阅读"], "现代文阅读": ["记叙文", "说明文", "议论文"], "名著阅读": [], "非连续性文本": []},
            "表达与写作": {"口语交际": [], "综合性学习": [], "习作": ["记叙文", "说明文", "应用文"]},
        },
        "middle": {
            "基础知识": {"字音字形": [], "词语成语": [], "标点符号": [], "病句修改": [], "文学常识": []},
            "句子": {"修辞手法": [], "文言文句式": [], "语言表达与运用": []},
            "阅读": {"古诗文": ["古诗鉴赏", "文言文阅读"], "现代文阅读": ["记叙文", "说明文", "议论文", "散文"], "名著阅读": [], "非连续性文本": []},
            "表达与写作": {"写作": ["记叙文", "说明文", "议论文", "应用文"], "综合性学习": []},
        },
    },
    "english": {
        "primary_low": {"基础": {"字母与语音": [], "词汇": [], "简单句型": [], "情景交际": []}},
        "primary_high": {
            "基础": {"语音": [], "词汇": [], "语法": ["名词", "代词", "冠词", "介词", "一般现在时", "现在进行时", "一般过去时"], "句型": []},
            "技能": {"阅读理解": [], "情景交际": [], "写作": ["书面表达"]},
        },
        "middle": {
            "基础": {"语音": [], "词汇": [], "语法": ["名词", "代词", "冠词", "介词", "形容词与副词", "数词", "情态动词",
                                                   "动词时态", "被动语态", "非谓语动词", "宾语从句", "定语从句", "状语从句", "主谓一致"], "句型": ["简单句", "并列句", "复合句"]},
            "技能": {"听力": [], "阅读理解": [], "完形填空": [], "情景交际": [], "写作": ["书面表达"]},
        },
    },
}

STAGES = {"primary_low": "小学低年级", "primary_high": "小学高年级", "middle": "初中"}
SIMILARITY_LIMIT = 0.45


def _flatten() -> dict[str, dict]:
    nodes: dict[str, dict] = {}
    for subject, stages in TREES.items():
        for stage, branches in stages.items():
            for branch, leaves in branches.items():
                bid = f"{subject}.{stage}.{branch}"
                nodes[bid] = {"id": bid, "label": branch, "parent": None, "subject": subject, "stage": stage}
                for leaf, subs in leaves.items():
                    lid = f"{bid}.{leaf}"
                    nodes[lid] = {"id": lid, "label": leaf, "parent": bid, "subject": subject, "stage": stage}
                    for sub in subs:
                        sid = f"{lid}.{sub}"
                        nodes[sid] = {"id": sid, "label": sub, "parent": lid, "subject": subject, "stage": stage}
    return nodes


NODES: dict[str, dict] = _flatten()
BY_LABEL: dict[str, list[str]] = {}
for _node in NODES.values():
    BY_LABEL.setdefault(_node["label"], []).append(_node["id"])


def stages_of(subject: str) -> list[str]:
    return list(TREES.get(subject, {}))


def tree(subject: str, stage: str | None = None) -> list[dict]:
    """嵌套树：[{id, label, children: [...]}]。stage 为空时返回该学科全部学段（一级为学段）。"""
    def nest(parent_id: str | None, st: str) -> list[dict]:
        return [{"id": n["id"], "label": n["label"], "children": nest(n["id"], st)}
                for n in NODES.values() if n["subject"] == subject and n["stage"] == st and n["parent"] == parent_id]
    stages = [stage] if stage else stages_of(subject)
    return [{"id": f"{subject}.{s}", "label": STAGES.get(s, s), "stage": s, "children": nest(None, s)} for s in stages]


def stage_of_grade(grade: str | None) -> str | None:
    from .grading_profiles import GRADE_MAP
    return GRADE_MAP[grade]["stage"] if grade in GRADE_MAP else None


def path(node_id: str) -> str:
    names = []
    while node_id in NODES:
        names.append(NODES[node_id]["label"])
        node_id = NODES[node_id]["parent"]
    return " / ".join(reversed(names))


def _similarity(a: str, b: str) -> float:
    a, b = a.replace(" ", ""), b.replace(" ", "")
    if not a or not b:
        return 0.0
    if a == b or a in b or b in a:
        return 1.0
    return SequenceMatcher(None, a, b).ratio()


def match_label(label: str, subject: str, stage: str | None = None) -> str | None:
    """把一个自由文本知识点对到树上最像的节点；对不上返回 None（保留原文，不强行归类）。"""
    text = str(label or "").strip()
    if not text:
        return None
    best, best_key = None, (0.0, -10**6)
    for node in NODES.values():
        if node["subject"] != subject or (stage and node["stage"] != stage):
            continue
        if node["label"] == text:
            return node["id"]
        # 同分时取长度最接近的标签：「一元一次方程」不误配到「一元一次方程的应用」
        key = (_similarity(text, node["label"]), -abs(len(node["label"]) - len(text)))
        if key > best_key:
            best, best_key = node["id"], key
    return best if best_key[0] >= SIMILARITY_LIMIT else None


def match_labels(labels, subject: str, stage: str | None = None) -> dict:
    """{原标签: {"id": 节点 id 或 None, "path": 完整路径或 None}}。"""
    out = {}
    for label in labels or []:
        label = str(label or "").strip()
        if not label or label in out:
            continue
        node = match_label(label, subject, stage)
        out[label] = {"id": node, "path": path(node) if node else None}
    return out
