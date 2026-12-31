"""工作台与离线报告共用的 Markdown / LaTeX 显示入口。"""

import base64
import re
from functools import lru_cache
from html import escape
from pathlib import Path

from markdown_it import MarkdownIt
from mdit_py_plugins.dollarmath import dollarmath_plugin


ASSETS = Path(__file__).resolve().parent.parent / "assets" / "katex"


def math_markdown(text):
    """统一云端公式分隔符，保留公式内的反斜杠、对齐符与换行命令。"""
    text = str(text or "")
    # 代码示例按原样显示；只规范代码之外的数学分隔符。
    parts = re.split(r"(```[\s\S]*?```|`[^`\n]*`)", text)
    for index in range(0, len(parts), 2):
        value = parts[index]
        value = re.sub(r"\\\[([\s\S]*?)\\\]", lambda m: "\n\n$$\n" + m[1].strip() + "\n$$\n\n", value)
        value = re.sub(r"\\\(([\s\S]*?)\\\)", lambda m: "$" + m[1].strip() + "$", value)
        # 云端会把正文换行写成字面 \\n；不能误伤 \\neq、\\nu 等命令。
        value = re.sub(r"(?<!\\)\\n(?![a-z])", "  \n", value)
        parts[index] = value
    return "".join(parts)


def _math_placeholder(content, options):
    display = "true" if options["display_mode"] else "false"
    return f'<span class="math-source" data-display="{display}">{escape(content)}</span>'


@lru_cache(maxsize=1)
def _markdown_parser():
    parser = MarkdownIt("commonmark", {"html": False, "breaks": True})
    parser.use(dollarmath_plugin, allow_labels=False, double_inline=True, renderer=_math_placeholder)
    # 报告不自动加载识别文本里的远程图片；只放行服务端自己生成的位图截图（典型错例）。
    parser.add_render_rule("image", _render_image)
    return parser


def _render_image(self, tokens, idx, options, env):
    token = tokens[idx]
    src = str(token.attrGet("src") or "")
    if src.startswith(("data:image/jpeg;base64,", "data:image/png;base64,")):
        return f'<img src="{src}" alt="{escape(token.content)}">'
    return escape(token.content)


def markdown_html(text, *, normalize=True):
    source = math_markdown(text) if normalize else str(text or "")
    return _markdown_parser().render(source)


@lru_cache(maxsize=1)
def math_assets():
    """内嵌 KaTeX 与字体；下载的单文件报告离线也能排版公式。"""
    css = (ASSETS / "katex.min.css").read_text(encoding="utf-8")

    def embed_font(match):
        font = ASSETS / "fonts" / match[1]
        data = base64.b64encode(font.read_bytes()).decode("ascii")
        return f'src:url(data:font/woff2;base64,{data}) format("woff2")'

    css = re.sub(r'src:url\(fonts/([^()]+\.woff2)\) format\("woff2"\)[^;}]*(?=[;}])', embed_font, css)
    script = (ASSETS / "katex.min.js").read_text(encoding="utf-8")
    return f"<style>{css}</style><script>{script}</script>"
