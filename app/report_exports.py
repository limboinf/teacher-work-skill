"""工作台的报告汇总与图片导出，复用 HTML 中同一套红笔笔迹。"""

import io
import re
import zipfile
from collections import Counter

from .homework_marker import latex_to_text, render_report_html


def answer_rows(result, *, plain_text=True):
    """按页、题、作答展开；页序用于区分同名图片。"""
    rows = []
    display = latex_to_text if plain_text else lambda value: value
    for pi, page in enumerate(result.get("pages", [])):
        for qi, question in enumerate(page.get("questions", [])):
            for ai, answer in enumerate(question.get("answers", [])):
                verdict = answer.get("is_correct")
                rows.append({
                    "页码": pi + 1,
                    "图片": page.get("image_name", ""),
                    "题号": question.get("index", qi + 1),
                    "作答序号": ai + 1,
                    "题目": display(question.get("title", "")),
                    "作答": display(answer.get("handwriting", "")),
                    "判定": "正确" if verdict is True else "错误" if verdict is False else "未判定",
                    "正确答案": display(answer.get("right_answer") or question.get("right_answer", "")),
                    "老师已复核": bool(answer.get("reviewed")),
                    "老师批语": answer.get("teacher_comment", ""),
                })
    return rows


def knowledge_summary(result):
    """只汇总接口提供的错题知识点，不推断学生的长期能力。"""
    counts = Counter()
    for page in result.get("pages", []):
        for question in page.get("questions", []):
            if any(a.get("is_correct") is False for a in question.get("answers", [])):
                for point in set(str(p) for p in question.get("knowledge_points", []) if p):
                    counts[point] += 1
    return [{"知识点": point, "涉及错题数": count} for point, count in counts.most_common()]


def preview_html(result, *, selected_question=None, show_original=False):
    html = render_report_html(result, "")
    css = """<style>
    body { padding: 0; background: transparent; }
    header, .q-list, .page-head, .toc { display: none; }
    .page { max-width: none; margin: 0; }
    .layout { display: block; }
    .img-wrap { max-width: none; width: 100%; border-radius: 2px; }
    </style>"""
    html = html.replace("</head>", css + "</head>")
    script = ""
    if show_original:
        script += 'document.querySelectorAll(".img-wrap").forEach(e => e.setView("raw"));'
    elif selected_question is not None:
        script += ('document.querySelectorAll(\'[data-q="0-' + str(int(selected_question))
                   + '"]\').forEach(e => e.classList.add("flash"));')
    return html.replace("</body>", "<script>" + script + "</script></body>")


def safe_name(name):
    return re.sub(r"[^\w\-.\u4e00-\u9fff]", "_", name).strip("._")[:100] or "作业"


def export_marked_images(result):
    """将已保存的卷面批改渲染为原图分辨率 PNG，不重新请求批改接口。"""
    from playwright.sync_api import sync_playwright

    pages = [(index, page) for index, page in enumerate(result.get("pages", []), 1)
             if not page.get("error") and page.get("image_data_url")]
    if not pages:
        raise ValueError("没有可导出的已批改图片")
    images = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chromium", headless=True)
        try:
            context = browser.new_context(offline=True, device_scale_factor=1)
            tab = context.new_page()
            for index, page in pages:
                # 新文档避免前页脚本变量残留；使用同一套卷面笔迹渲染。
                tab.goto("about:blank")
                single = {**result, "pages": [page]}
                tab.set_content(preview_html(single), wait_until="load")
                width, height = tab.locator(".img-wrap img").evaluate("""async img => {
                    await img.decode();
                    return [img.naturalWidth, img.naturalHeight];
                }""")
                if not (0 < width <= 12000 and 0 < height <= 20000):
                    raise ValueError("图片尺寸过大，无法导出批改图片")
                tab.set_viewport_size({"width": width, "height": min(height, 2000)})
                tab.add_style_tag(content=".img-wrap { border: 0; border-radius: 0; }")
                tab.evaluate("async () => { await document.fonts.ready; }")
                wrapper = tab.locator(".img-wrap")
                wrapper.evaluate("element => element.setView('marked')")
                png = wrapper.screenshot(type="png", animations="disabled", timeout=30000)
                stem = safe_name(page.get("image_name", "作业").rsplit(".", 1)[0])
                images.append((f"{index:03d}_{stem}.png", png))
        finally:
            browser.close()
    return images


def zip_marked_images(images):
    """将已渲染的留痕 PNG 按顺序打包，压缩包中只包含图片。"""
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in images:
            archive.writestr(name, data)
    return output.getvalue()
