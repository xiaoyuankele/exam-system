"""Rasterize just one physical page in a short-lived process, without PDF metadata."""

import math
import sys

import pypdfium2 as pdfium


def render(filename, number):
    with pdfium.PdfDocument(filename) as document:
        if not 1 <= number <= len(document):
            raise ValueError("invalid page")
        page = document[number - 1]
        try:
            w, h = page.get_size()
            if not 0 < w <= 20000 or not 0 < h <= 20000:
                raise ValueError("invalid page dimensions")
            scale = min(4, 2560 / max(w, h), math.sqrt(4_000_000 / (w*h)))
            bitmap = page.render(scale=scale)
            try:
                bitmap.to_pil().convert("RGB").save(sys.stdout.buffer, format="PNG")
            finally:
                bitmap.close()
        finally:
            page.close()


if __name__ == "__main__":
    render(sys.argv[1], int(sys.argv[2]))
