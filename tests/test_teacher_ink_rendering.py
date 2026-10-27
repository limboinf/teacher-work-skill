import base64
import io
import unittest

from PIL import Image
from playwright.sync_api import sync_playwright

from app.homework_marker import render_report_html
from app.report_exports import export_marked_images


PAGE_WIDTH = 400
PAGE_HEIGHT = 300
INJECTION_TEXT = "</script><script>window.__teacherPayloadExecuted = true</script>"


def white_image_data_url(width=PAGE_WIDTH, height=PAGE_HEIGHT):
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return "data:image/png;base64," + encoded


def sample_result():
    blank = white_image_data_url()
    return {
        "status": "DONE",
        "stats": {"questions": 1, "answers": 1, "correct": 1, "wrong": 0, "unknown": 0},
        "pages": [
            {
                "image_name": "页一.png",
                "width": PAGE_WIDTH,
                "height": PAGE_HEIGHT,
                "image_data_url": blank,
                "questions": [{
                    "index": 1,
                    "answers": [{
                        "handwriting": "42",
                        "is_correct": True,
                        "box": [[70, 80], [100, 100]],
                    }],
                }],
                "teacher_annotations": [
                    {
                        "id": "green-path",
                        "type": "path",
                        "d": "M 40 60 L 200 60",
                        "fill": "none",
                        "stroke": "#00ff00",
                        "stroke_width": 18,
                    },
                    {
                        "id": "chinese-note",
                        "type": "text",
                        "x": 80,
                        "y": 150,
                        "text": "注意检查借位\n第二行：必须保留",
                        "color": "#6a1b9a",
                        "font_size": 24,
                    },
                    {
                        "id": "payload-text",
                        "type": "text",
                        "x": 80,
                        "y": 250,
                        "text": INJECTION_TEXT,
                        "color": "#333333",
                        "font_size": 12,
                    },
                ],
            },
            {
                "image_name": "页二.png",
                "width": PAGE_WIDTH,
                "height": PAGE_HEIGHT,
                "image_data_url": blank,
                "questions": [],
            },
        ],
    }


class TeacherInkRenderingTests(unittest.TestCase):
    def start_browser(self):
        playwright = sync_playwright().start()
        self.addCleanup(playwright.stop)
        browser = playwright.chromium.launch(channel="chromium", headless=True)
        self.addCleanup(browser.close)
        return browser

    def render_sample(self):
        page = self.start_browser().new_page(viewport={"width": 1100, "height": 850})
        page.set_default_timeout(5000)
        page.set_content(render_report_html(sample_result(), "本地标注测试"), wait_until="load")
        page.locator(".img-wrap img").first.evaluate("image => image.decode()")
        return page

    def test_html_renders_annotations_on_their_own_page_and_treats_text_as_text(self):
        page = self.render_sample()
        self.addCleanup(page.close)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.wait_for_timeout(50)

        first = page.locator("#page-1 .img-wrap")
        second = page.locator("#page-2 .img-wrap")
        self.assertEqual(first.locator(".teacher-annotation").count(), 3)
        self.assertEqual(second.locator(".teacher-annotation").count(), 0)
        self.assertEqual(first.locator(".penmark").count(), 1)
        self.assertEqual(second.locator(".penmark").count(), 0)

        lines = first.locator('[data-annotation-id="chinese-note"] tspan')
        self.assertEqual([lines.nth(i).text_content() for i in range(lines.count())],
                         ["注意检查借位", "第二行：必须保留"])
        payload_lines = first.locator('[data-annotation-id="payload-text"] tspan')
        self.assertEqual(payload_lines.first.text_content(), INJECTION_TEXT)
        self.assertIsNone(page.evaluate("window.__teacherPayloadExecuted"))
        # HTML has one bundled KaTeX script and the report renderer script; payload adds none.
        self.assertEqual(page.locator("script").count(), 2)
        self.assertEqual(errors, [])

    def test_original_toggle_hides_and_restores_ai_and_teacher_marks(self):
        page = self.render_sample()
        self.addCleanup(page.close)
        first = page.locator("#page-1 .img-wrap")
        second_layer = page.locator("#page-2 .ink-layer")
        first_layer = first.locator(".ink-layer")

        self.assertEqual(first_layer.evaluate("svg => getComputedStyle(svg).opacity"), "1")
        self.assertEqual(first_layer.locator(".penmark").count(), 1)
        self.assertEqual(first_layer.locator(".teacher-annotation").count(), 3)
        page.locator("#page-1 .view-toggle").get_by_role("button", name="原图").click()
        page.wait_for_function("""() =>
          getComputedStyle(document.querySelector('#page-1 .ink-layer')).opacity === '0'
        """)
        self.assertEqual(first_layer.evaluate("svg => getComputedStyle(svg).opacity"), "0")
        self.assertEqual(second_layer.evaluate("svg => getComputedStyle(svg).opacity"), "1")

        page.locator("#page-1 .view-toggle").get_by_role("button", name="批改后").click()
        page.wait_for_function("""() =>
          getComputedStyle(document.querySelector('#page-1 .ink-layer')).opacity === '1'
        """)
        self.assertEqual(first_layer.evaluate("svg => getComputedStyle(svg).opacity"), "1")
        self.assertEqual(first_layer.locator(".penmark").count(), 1)
        self.assertEqual(first_layer.locator(".teacher-annotation").count(), 3)

    def test_teacher_path_uses_original_coordinates_at_different_viewports(self):
        page = self.render_sample()

        def measure(viewport_width):
            page.set_viewport_size({"width": viewport_width, "height": 850})
            return page.locator("#page-1 .teacher-annotation path").evaluate("""path => {
              const svg = path.ownerSVGElement;
              const point = svg.createSVGPoint();
              point.x = 40;
              point.y = 60;
              const screen = point.matrixTransform(path.getScreenCTM());
              const rect = svg.getBoundingClientRect();
              return {
                xRatio: (screen.x - rect.x) / rect.width,
                yRatio: (screen.y - rect.y) / rect.height,
                width: rect.width,
              };
            }""")

        narrow = measure(450)
        wide = measure(1400)
        self.addCleanup(page.close)
        self.assertGreater(wide["width"] - narrow["width"], 100)
        for rendered in (narrow, wide):
            self.assertAlmostEqual(rendered["xRatio"], 40 / PAGE_WIDTH, delta=0.005)
            self.assertAlmostEqual(rendered["yRatio"], 60 / PAGE_HEIGHT, delta=0.005)

    def test_export_png_contains_saved_teacher_ink_and_original_dimensions(self):
        result = sample_result()
        try:
            images = export_marked_images(result)
        except Exception as exc:
            if "Executable doesn't exist" in str(exc):
                self.skipTest("Chromium 未安装；运行 python -m playwright install chromium")
            raise

        self.assertEqual([name for name, _ in images], ["001_页一.png", "002_页二.png"])
        with Image.open(io.BytesIO(images[0][1])) as exported:
            self.assertEqual(exported.size, (PAGE_WIDTH, PAGE_HEIGHT))
            pixels = list(exported.convert("RGB").get_flattened_data())
        green_pixels = sum(g > 150 and r < 100 and b < 100 for r, g, b in pixels)
        purple_pixels = sum(r > 30 and r < 150 and b > 70 and b > g * 1.3 for r, g, b in pixels)
        red_pixels = sum(r > 120 and r > g * 1.5 and r > b * 1.4 for r, g, b in pixels)
        self.assertGreater(green_pixels, 20, "PNG 中应保留新增的绿色老师线条")
        self.assertGreater(purple_pixels, 5, "PNG 中应保留新增的紫色老师文字")
        self.assertGreater(red_pixels, 20, "PNG 中应保留 AI 红笔勾叉")


if __name__ == "__main__":
    unittest.main()
