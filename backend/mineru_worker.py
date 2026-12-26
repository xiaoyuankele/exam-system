"""Single-page offline MinerU pipeline. Run with the isolated OCR interpreter."""

import io
import json
import os
import sys
from contextlib import redirect_stdout
from pathlib import Path


def extract(path, page_number):
    import cv2
    import torch
    from pypdf import PdfReader, PdfWriter
    from mineru.backend.pipeline.pipeline_analyze import ModelSingleton, doc_analyze_streaming
    from mineru.backend.pipeline.pipeline_middle_json_mkcontent import union_make
    from mineru.data.data_reader_writer.dummy import DummyDataWriter
    from mineru.utils.enum_class import MakeMode

    torch.set_num_threads(3)
    cv2.setNumThreads(1)
    with path.open("rb") as stream:
        reader = PdfReader(stream, strict=True)
        if not 1 <= page_number <= len(reader.pages):
            raise ValueError("invalid page")
        writer = PdfWriter()
        writer.add_page(reader.pages[page_number - 1])
        data = io.BytesIO()
        writer.write(data)

    result = {}
    def ready(index, raw, middle, ocr_enabled):
        pages = middle["pdf_info"]
        if len(pages) != 1:
            raise ValueError("expected a single page")
        result["text"] = union_make(pages, MakeMode.MM_MD)
        result["figure"] = any(b.get("type") in {"image", "table", "interline_equation", "chart"}
                               for b in pages[0].get("para_blocks", []))

    ModelSingleton().get_model(lang=None, formula_enable=False, table_enable=True)
    doc_analyze_streaming([data.getvalue()], [DummyDataWriter()], ["ch"], ready,
                          parse_method="ocr", formula_enable=False, table_enable=True)
    return result


if __name__ == "__main__":
    os.environ.update(MINERU_MODEL_SOURCE="local", MINERU_DEVICE_MODE="cpu",
                      MINERU_FORMULA_ENABLE="false", MINERU_TABLE_ENABLE="true",
                      MINERU_PROCESSING_WINDOW_SIZE="2", HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", DO_NOT_TRACK="1")
    with redirect_stdout(sys.stderr):
        result = extract(Path(sys.argv[1]), int(sys.argv[2]))
    json.dump(result, sys.stdout)
