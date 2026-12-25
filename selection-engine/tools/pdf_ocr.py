"""扫描版 PDF 的 OCR 兜底（2026-12-15）。

只给没有文字层的专利 PDF 用。输出纯文本到 stdout。
双栏页面按左右两栏分别 OCR，避免两栏文字互相穿插。
用法：python selection-engine/tools/pdf_ocr.py <pdf> [起始页比例=0.5]
"""
import sys
import time

import fitz
from rapidocr_onnxruntime import RapidOCR

path = sys.argv[1]
ratio = float(sys.argv[2]) if len(sys.argv) > 2 else 0.5

doc = fitz.open(path)
n = len(doc)
start = max(1, int(n * ratio))
ocr = RapidOCR()
parts = []
t0 = time.time()
for i in range(start, n):
    page = doc[i]
    rect = page.rect
    mid = rect.width / 2
    # 双栏：先左栏再右栏；窄页/单栏整页一次
    clips = [fitz.Rect(0, 0, mid, rect.height), fitz.Rect(mid, 0, rect.width, rect.height)] if rect.width > 400 else [rect]
    page_parts = []
    for clip in clips:
        pix = page.get_pixmap(dpi=150, clip=clip)
        img = pix.tobytes("png")
        res, _ = ocr(img)
        text = "\n".join((x[1] if len(x) > 1 else "") for x in (res or []))
        if text.strip():
            page_parts.append(text.strip())
    if page_parts:
        parts.append("\n".join(page_parts))
    if time.time() - t0 > 240:  # 安全上限，别把命令行拖死
        break
sys.stderr.write(f"ocr pages {start + 1}-{min(n, start + len(parts))} of {n}\n")
sys.stdout.write("\n".join(parts))
