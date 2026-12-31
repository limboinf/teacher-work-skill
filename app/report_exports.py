"""工作台的报告汇总与图片导出，复用 HTML 中同一套红笔笔迹。"""

import io
import re
import zipfile
from collections import Counter
from pathlib import Path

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


# A4 @150dpi；留痕图等比缩放居中，页脚写文件名方便发回
A4_PX = (1240, 1754)
_FONT_CANDIDATES = (
    "/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/STHeiti Light.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)


def _cjk_font(size):
    from PIL import ImageFont

    for candidate in _FONT_CANDIDATES:
        if Path(candidate).is_file():
            try:
                return ImageFont.truetype(candidate, size)
            except OSError:
                continue
    return None


def crop_image(image_bytes, box, *, max_size=480):
    """按卷面坐标截取局部（典型错例、按题复核），长边缩到 max_size 以内，返回 JPEG。"""
    from PIL import Image

    with Image.open(io.BytesIO(image_bytes)) as image:
        image = image.convert("RGB")
        width, height = image.size
        x, y = max(0, int(box[0])), max(0, int(box[1]))
        w, h = min(int(box[2]), width - x), min(int(box[3]), height - y)
        if w <= 0 or h <= 0:
            raise ValueError("截图区域超出图片")
        crop = image.crop((x, y, x + w, y + h))
    scale = min(1.0, max_size / max(crop.size))
    if scale < 1.0:
        crop = crop.resize((max(1, round(crop.width * scale)), max(1, round(crop.height * scale))))
    output = io.BytesIO()
    crop.save(output, format="JPEG", quality=86)
    return output.getvalue()


def pdf_from_images(images, *, title):
    """多张留痕图按页序排成 A4 PDF，每页一张，等比缩放居中。"""
    from PIL import Image, ImageDraw

    if not images:
        raise ValueError("没有可导出的已批改图片")
    pages = []
    font = _cjk_font(28)
    margin = 60
    for name, data in images:
        with Image.open(io.BytesIO(data)) as source:
            image = source.convert("RGB")
        page = Image.new("RGB", A4_PX, "white")
        available_w, available_h = A4_PX[0] - margin * 2, A4_PX[1] - margin * 2 - (70 if font else 0)
        scale = min(available_w / image.width, available_h / image.height)
        size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
        page.paste(image.resize(size, Image.LANCZOS), ((A4_PX[0] - size[0]) // 2, margin))
        if font:
            caption = Path(name).stem
            draw = ImageDraw.Draw(page)
            draw.text((margin, A4_PX[1] - margin + 10), caption, fill=(90, 90, 90), font=font)
        pages.append(page)
    output = io.BytesIO()
    pages[0].save(output, format="PDF", title=title[:100], save_all=True,
                  append_images=pages[1:], resolution=150.0)
    return output.getvalue()
