"""上传预处理：PDF 拆页与图片校验，Web 上传和命令行共用。"""

from __future__ import annotations

import io
import warnings

from PIL import Image, ImageOps

from . import homework_marker as marker

PDF_MAGIC = b"%PDF-"
PDF_RENDER_DPI = 200
MAX_PDF_PAGES = 60
# 一个批次（含补传）一次最多接收的页数，防止误传整本教科书
MAX_BATCH_PAGES = 200
ACCEPTED_FORMATS = {"PNG", "JPEG", "BMP"}
_EXTENSIONS = {"PNG": ".png", "JPEG": ".jpg", "BMP": ".bmp"}
_EXIF_ORIENTATION = 0x0112


def is_pdf(data: bytes) -> bool:
    return data[:5] == PDF_MAGIC


def validate_image(data: bytes) -> tuple[str, bytes, int, int]:
    """真实格式嗅探 + 完整解码；返回 (扩展名, 要保存的字节, 宽, 高)。

    带 EXIF 旋转的手机照片会把方向烘进像素并存成 PNG：云端只看像素，这样坐标与显示一致。
    """
    if not data:
        raise ValueError("图片内容为空")
    if 4 * ((len(data) + 2) // 3) > marker.MAX_BASE64_BYTES:
        raise ValueError("图片经 Base64 编码后超过 10MB，请先压缩图片")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                fmt = image.format
                if fmt not in ACCEPTED_FORMATS:
                    raise ValueError("仅支持真实的 PNG、JPEG 或 BMP 图片")
                image.verify()
            with Image.open(io.BytesIO(data)) as image:
                image.load()
                orientation = image.getexif().get(_EXIF_ORIENTATION)
                if fmt == "JPEG" and orientation in {2, 3, 4, 5, 6, 7, 8}:
                    oriented = ImageOps.exif_transpose(image)
                    output = io.BytesIO()
                    oriented.save(output, format="PNG")
                    return ".png", output.getvalue(), *oriented.size
                return _EXTENSIONS[fmt], data, *image.size
    except ValueError:
        raise
    except Exception:
        raise ValueError("图片损坏、格式不支持或像素过大，请更换图片") from None


def split_pdf(data: bytes, stem: str, *, dpi: int = PDF_RENDER_DPI) -> list[tuple[str, bytes]]:
    """把 PDF 每页渲染成白底 PNG（默认 200 DPI），保持页序。加密或损坏的 PDF 直接报错。"""
    import pypdfium2 as pdfium

    try:
        document = pdfium.PdfDocument(data)
    except Exception:
        raise ValueError("PDF 无法打开：文件可能损坏或设置了打开密码") from None
    try:
        count = len(document)
        if count == 0:
            raise ValueError("PDF 中没有页面")
        if count > MAX_PDF_PAGES:
            raise ValueError(f"单个 PDF 最多 {MAX_PDF_PAGES} 页，当前 {count} 页，请拆分后再上传")
        pages = []
        for index in range(count):
            try:
                rendered = document[index].render(scale=dpi / 72).to_pil()
            except Exception:
                raise ValueError(f"PDF 第 {index + 1} 页渲染失败") from None
            if rendered.mode != "RGB":
                rendered = rendered.convert("RGB")
            output = io.BytesIO()
            rendered.save(output, format="PNG", optimize=True)
            pages.append((f"{stem}-p{index + 1}.png", output.getvalue()))
        return pages
    finally:
        document.close()


def _stem(name: str) -> str:
    return name.replace("\\", "/").rsplit("/", 1)[-1].rsplit(".", 1)[0] or "作业"


def _basename(name: str) -> str:
    return name.replace("\\", "/").rsplit("/", 1)[-1] or "作业"


def normalize_uploads_with_source(
    uploads: list[tuple[str, bytes]], *, limit: int = MAX_BATCH_PAGES
) -> list[tuple[int, str, bytes, str, int, int]]:
    """展开 PDF、校验每张图片，返回 (原上传下标, 文件名, 字节, 扩展名, 宽, 高)。"""
    if not uploads:
        raise ValueError("请至少上传一个文件")
    prepared: list[tuple[int, str, bytes, str, int, int]] = []
    for source_index, (name, data) in enumerate(uploads):
        if is_pdf(data):
            candidates = split_pdf(data, _stem(name))
        else:
            candidates = [(_basename(name), data)]
        for page_name, page_data in candidates:
            ext, stored, width, height = validate_image(page_data)
            prepared.append((source_index, page_name, stored, ext, width, height))
            if len(prepared) > limit:
                raise ValueError(f"一次最多上传 {limit} 页，当前已超过，请分批上传")
    if not prepared:
        raise ValueError("没有可批改的页面")
    return prepared


def normalize_uploads(uploads: list[tuple[str, bytes]], *, limit: int = MAX_BATCH_PAGES) -> list[tuple[str, bytes, str, int, int]]:
    """展开 PDF、校验每张图片，返回 (文件名, 字节, 扩展名, 宽, 高)。

    调用方只拿到真实图片：PDF 已按页拆成 PNG（文件名如 作业-p1.png），伪装扩展名的文件会被格式嗅探拦下。
    """
    return [(page_name, stored, ext, width, height)
            for _, page_name, stored, ext, width, height in normalize_uploads_with_source(uploads, limit=limit)]
