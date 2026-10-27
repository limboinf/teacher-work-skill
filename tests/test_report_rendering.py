import base64
import io
import unittest

from PIL import Image
from playwright.sync_api import sync_playwright

from app.homework_marker import render_report_html
from app.report_exports import export_marked_images


def rendered_page(width, height):
    image = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(image, format="PNG")
    return {"image_name": "同名.png", "width": width, "height": height,
            "image_data_url": "data:image/png;base64," + base64.b64encode(image.getvalue()).decode(),
            "questions": [{"index": "1", "title": "8+7=", "answers": [
                {"handwriting": "15", "is_correct": False, "right_answer": "15",
                 "box": [[50, 50], [100, 50], [100, 80], [50, 80]]}]}]}


class ReportRenderingTests(unittest.TestCase):
    def test_offline_report_renders_math_safely_and_keeps_cards_collapsible(self):
        result = {
            "status": "DONE",
            "stats": {"questions": 3, "answers": 3, "correct": 1, "wrong": 2, "unknown": 0},
            "pages": [{
                **rendered_page(240, 320),
                "questions": [
                    {
                        "index": 1,
                        "title": r"计算 $\frac{3}{4}x_1^2$。",
                        "answers": [{
                            "handwriting": r"$\frac{3}{4}$",
                            "is_correct": False,
                            "right_answer": r"$\frac{3}{4}$",
                            "box": [[50, 50], [100, 50], [100, 80], [50, 80]],
                            "reviewed": True,
                            "teacher_comment": "注意 **先通分**，再检查 `$a_2^3$`。",
                        }],
                    },
                    {
                        "index": 2,
                        "title": "分步计算",
                        "analysis": r"\[\begin{aligned}x_1 &= \frac{1}{2} \\ y^2 &= 4\end{aligned}\]",
                        "answers": [{
                            "handwriting": "答案二",
                            "is_correct": True,
                        }],
                    },
                    {
                        "index": 3,
                        "title": "安全文本检查",
                        "answers": [{
                            "handwriting": "答案三",
                            "is_correct": True,
                            "reviewed": True,
                            "teacher_comment": (
                                "字面内容：<script>window.__teacherPayloadExecuted = true</script>\n\n"
                                "![跟踪图](https://example.invalid/pixel.png)"
                            ),
                        }],
                    },
                ],
            }],
        }
        html = render_report_html(result, "离线公式与安全验收")
        self.assertIn("data:font/woff2;base64,", html)

        playwright = sync_playwright().start()
        self.addCleanup(playwright.stop)
        try:
            browser = playwright.chromium.launch(channel="chromium", headless=True)
        except Exception as exc:
            if "Executable doesn't exist" in str(exc):
                self.skipTest("Chromium 未安装；运行 python -m playwright install chromium")
            raise
        self.addCleanup(browser.close)

        context = browser.new_context(offline=True)
        self.addCleanup(context.close)
        page = context.new_page()
        page_errors = []
        external_requests = []
        page.on("pageerror", lambda error: page_errors.append(str(error)))
        page.on("request", lambda request: external_requests.append(request.url)
                if request.url.startswith(("http://", "https://")) else None)

        def block_external(route):
            if route.request.url.startswith(("http://", "https://")):
                route.abort()
            else:
                route.continue_()

        page.route("**/*", block_external)
        page.set_content(html, wait_until="load")

        self.assertGreater(page.locator(".katex").count(), 0)
        self.assertEqual(page.locator(".katex-error").count(), 0)
        self.assertGreater(page.locator(".katex-display").count(), 0)
        self.assertGreater(page.locator(".katex .mfrac").count(), 0)
        self.assertGreater(page.locator(".katex-html .msupsub").count(), 0)
        self.assertGreater(page.locator(".katex-mathml msubsup").count(), 0)
        self.assertGreater(page.locator(".q-card").count(), 2)
        self.assertEqual(page.locator(".q-card[open]").count(), 0)
        self.assertEqual(page.locator(".rich-text strong").first.text_content(), "先通分")

        cards = page.locator(".q-card")
        mark_path = page.locator("#page-1 .penmark path").first
        path_bounds = mark_path.bounding_box()
        mark_path.click(position={"x": path_bounds["width"] / 2, "y": 1})
        self.assertTrue(cards.nth(0).evaluate("card => card.open"))
        cards.nth(1).locator(":scope > summary").click()
        self.assertTrue(cards.nth(0).evaluate("card => card.open"))
        self.assertTrue(cards.nth(1).evaluate("card => card.open"))
        self.assertEqual(page.locator(".q-card[open]").count(), 2)
        page.evaluate("document.fonts.ready")
        self.assertTrue(page.evaluate("document.fonts.check('16px KaTeX_Main')"))

        unsafe_comment = cards.nth(2).locator(".kv").filter(has_text="老师已复核").locator(".rich-text")
        self.assertIn("<script>window.__teacherPayloadExecuted = true</script>",
                      unsafe_comment.text_content())
        self.assertEqual(page.locator(".rich-text script").count(), 0)
        self.assertEqual(page.locator('.rich-text img[src^="https://"]').count(), 0)
        self.assertIsNone(page.evaluate("window.__teacherPayloadExecuted"))
        self.assertEqual(page_errors, [])
        self.assertEqual(external_requests, [])

    def test_multiple_pages_export_actual_ink_at_original_resolution(self):
        first = rendered_page(240, 320)
        first["width"], first["height"] = 480, 640
        first["questions"][0]["answers"].append({
            "handwriting": "另一题", "is_correct": True,
            "box": [[130, 120], [180, 150]],
        })
        last = rendered_page(300, 400)
        last["width"], last["height"] = 600, 800
        last["teacher_annotations"] = [{
            "id": "teacher-green-path", "type": "path", "d": "M 40 60 L 200 60",
            "fill": "none", "stroke": "#00ff00", "stroke_width": 18,
        }]
        pages = [first, {"image_name": "失败.png", "error": {"message": "失败"}}, last]
        result = {"status": "DONE", "error": None, "pages": pages,
                  "stats": {"questions": 2, "answers": 3, "correct": 1, "wrong": 2, "unknown": 0}}
        try:
            images = export_marked_images(result)
        except Exception as exc:
            if "Executable doesn't exist" in str(exc):
                self.skipTest("Chromium 未安装；运行 python -m playwright install chromium")
            raise
        self.assertEqual([name for name, _ in images], ["001_同名.png", "003_同名.png"])
        for (name, data), expected_size in zip(images, [(240, 320), (300, 400)]):
            with Image.open(io.BytesIO(data)) as exported:
                pixels = list(exported.convert("RGB").get_flattened_data())
                self.assertEqual(exported.size, expected_size, name)
            self.assertGreater(sum(r > 120 and r > g * 1.5 and r > b * 1.4
                                   for r, g, b in pixels), 20,
                               "PNG 中应保留 AI 的红色勾叉")
        with Image.open(io.BytesIO(images[1][1])) as last_image:
            last_pixels = list(last_image.convert("RGB").get_flattened_data())
        self.assertGreater(sum(g > 150 and r < 100 and b < 100
                               for r, g, b in last_pixels), 20,
                           "PNG 中应保留已保存的绿色老师笔迹")


if __name__ == "__main__":
    unittest.main()
