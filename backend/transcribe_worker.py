"""Run under the user's isolated faster-whisper interpreter, offline."""

import json
import sys

from faster_whisper import WhisperModel


def main():
    model_dir, original = sys.argv[1:]
    model = WhisperModel(model_dir, device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(original, language="zh", beam_size=3)
    output = [{"position": segment.start, "text": segment.text.strip()}
              for segment in segments if segment.text.strip()]
    json.dump(output, sys.stdout)


if __name__ == "__main__":
    main()
