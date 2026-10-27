"""原图坐标下的老师笔迹；只保存路径和文字，与编辑器实现解耦。"""

import json
import math
import re


MAX_ANNOTATIONS = 2000
MAX_SCENE_BYTES = 4_000_000
COLOR = re.compile(r"#[0-9a-fA-F]{6}\Z")
PATH_CHARACTERS = re.compile(r"[MLQTCZmlqtcz0-9eE.,+\-\s]+\Z")
NUMBER = re.compile(r"[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?")


def _number(value, lower, upper, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{label}必须是有限数字")
    if not lower <= value <= upper:
        raise ValueError(f"{label}超出允许范围")
    return value


def _color(value, allow_none=False):
    if allow_none and value == "none":
        return value
    if not isinstance(value, str) or not COLOR.fullmatch(value):
        raise ValueError("笔迹颜色格式无效")
    return value.lower()


def validate_annotations(items, width, height):
    """返回白名单字段，禁止外部图片、HTML、任意样式或非有限坐标。"""
    if not isinstance(items, list) or len(items) > MAX_ANNOTATIONS:
        raise ValueError("笔迹数量超出限制，请减少笔迹后保存")
    if len(json.dumps(items, ensure_ascii=False).encode("utf-8")) > MAX_SCENE_BYTES:
        raise ValueError("本页笔迹过大，请减少笔迹后保存")
    extent = max(float(width or 1080), float(height or 1440)) * 8
    result, ids = [], set()
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("笔迹格式无效")
        ident = item.get("id")
        if not isinstance(ident, str) or not re.fullmatch(r"[\w-]{1,100}", ident) or ident in ids:
            raise ValueError("笔迹编号无效或重复")
        ids.add(ident)
        base = {"id": ident, "type": item.get("type")}
        if item.get("type") == "path":
            path = item.get("d")
            if not isinstance(path, str) or not path or len(path) > 100_000 or not PATH_CHARACTERS.fullmatch(path):
                raise ValueError("笔迹路径格式无效")
            if path.lstrip()[0] not in "Mm":
                raise ValueError("笔迹路径需要起点")
            for token in NUMBER.findall(path):
                _number(float(token), -extent, extent, "路径坐标")
            base.update(d=path, fill=_color(item.get("fill", "none"), True),
                        stroke=_color(item.get("stroke", "none"), True),
                        stroke_width=_number(item.get("stroke_width", 0), 0, 80, "笔宽"))
            if "opacity" in item:
                base["opacity"] = _number(item["opacity"], 0.05, 1, "透明度")
        elif item.get("type") == "text":
            text = item.get("text")
            if not isinstance(text, str) or not text.strip() or len(text) > 1000:
                raise ValueError("批语文字不能为空，且最多1000字")
            base.update(x=_number(item.get("x"), -extent, extent, "文字横坐标"),
                        y=_number(item.get("y"), -extent, extent, "文字纵坐标"), text=text,
                        color=_color(item.get("color")),
                        font_size=_number(item.get("font_size"), 4, 240, "字号"))
        else:
            raise ValueError("不支持这种笔迹类型")
        result.append(base)
    return result
