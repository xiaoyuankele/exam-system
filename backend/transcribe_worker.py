"""Run under the user's isolated faster-whisper interpreter, offline."""

import json
import sys

from faster_whisper import WhisperModel


def main():
    model_dir, original = sys.argv[1:3]
    model = WhisperModel(model_dir, device="cpu", compute_type="int8", local_files_only=True)
    options = {}
    if sys.argv[3:] == ["--analysis"]:
        options["initial_prompt"] = "以下是公务员考试资料分析课，涉及基期量、现期量、增长量、增长率、比重、平均数、倍数。"
    segments, _ = model.transcribe(original, language="zh", beam_size=3, **options)
    output = [{"position": segment.start, "text": segment.text.strip()}
              for segment in segments if segment.text.strip()]
    json.dump(output, sys.stdout)


if __name__ == "__main__":
    main()
