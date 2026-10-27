import unittest

from app.rich_text import math_assets, math_markdown, markdown_html


class MathMarkdownTests(unittest.TestCase):
    def test_normalizes_tex_delimiters_and_preserves_literal_dollar_math(self):
        source = r"先看 \(x^2\)，再看 \[\frac{1}{2}+1=\frac{3}{2}\]；以及 $\frac{x}{3}=2$."

        rendered_source = math_markdown(source)

        self.assertIn("$x^2$", rendered_source)
        self.assertIn("$$\n\\frac{1}{2}+1=\\frac{3}{2}\n$$", rendered_source)
        self.assertIn(r"$\frac{x}{3}=2$", rendered_source)

    def test_restores_cloud_option_breaks_without_rewriting_latex_commands(self):
        source = r"选项\nA. $x$\nB. $\neq \nu$"

        self.assertEqual(math_markdown(source), "选项  \nA. $x$  \nB. $\\neq \\nu$")

    def test_code_spans_and_fences_are_not_converted(self):
        source = "行内 `\\(x\\)`；\n```latex\n\\[x^2\\]\n```"

        self.assertEqual(math_markdown(source), source)

    def test_markdown_html_keeps_formula_data_and_escapes_markup(self):
        source = r"<script>alert(1)</script> $x < y$ and $\begin{aligned}x&=1\\y&=2\end{aligned}$"

        html = markdown_html(source)

        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", html)
        self.assertIn('class="math-source" data-display="false">x &lt; y</span>', html)
        self.assertIn(r"\begin{aligned}", html)
        self.assertIn(r"\\y", html)
        self.assertIn("&amp;=1", html)

    def test_math_assets_embed_fonts_and_renderer_for_offline_report(self):
        assets = math_assets()

        self.assertIn("data:font/woff2;base64,", assets)
        self.assertNotIn("url(fonts/", assets)
        self.assertIn("__renderToHTMLTree", assets)
        self.assertTrue(assets.startswith("<style>"))
        self.assertIn("</style><script>", assets)


if __name__ == "__main__":
    unittest.main()
