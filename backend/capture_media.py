"""Bounded capture attachments. Original bytes live in the SQLite backup."""

import base64
import os
import subprocess
import tempfile
import wave
from io import BytesIO
from pathlib import Path
from threading import BoundedSemaphore

import av

from . import paper, transcription
from .exam_store import StoreError
from .offline import offline_env


MAX_BYTES = 10 * 1024**2
MAX_SECONDS = 300
_DECODE = BoundedSemaphore(1)
ANALYSIS_SLOT = BoundedSemaphore(1)
_AUDIO = {"audio/wav": "wav", "audio/webm": "matroska", "audio/mp4": "mov", "audio/ogg": "ogg",
          "audio/mpeg": "mp3", "audio/aac": "aac"}
_ALIASES = {"audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/mp3": "audio/mpeg",
            "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "image/jpg": "image/jpeg"}


def _invalid():
    return StoreError(422, "invalid_attachment", "附件不完整、格式不符或无法解码，请重新选择。")


def _audio(raw, mime, output=None):
    """Constrain demuxing to one known container, then count actual decoded samples."""
    fmt = _AUDIO.get(mime)
    if not fmt:
        raise _invalid()
    if fmt == "wav" and (raw[:4] != b"RIFF" or raw[8:12] != b"WAVE"
                         or int.from_bytes(raw[4:8], "little") + 8 > len(raw)):
        raise _invalid()
    if fmt == "matroska" and (raw[:4] != b"\x1aE\xdf\xa3" or b"webm" not in raw[:4096]):
        raise _invalid()
    if fmt == "mov" and raw[4:8] != b"ftyp":
        raise _invalid()
    if fmt == "mp3" and not (raw.startswith(b"ID3") or raw.startswith(b"\xff")):
        raise _invalid()
    try:
        with av.open(BytesIO(raw), format=fmt, options={"protocol_whitelist": "pipe"}) as audio:
            if len(audio.streams) != 1 or audio.streams[0].type != "audio":
                raise _invalid()
            stream = audio.streams[0]
            if not 1 <= stream.codec_context.channels <= 2 or not 8000 <= stream.codec_context.sample_rate <= 96000:
                raise _invalid()
            seconds = 0
            if output:
                resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            for frame in audio.decode(stream):
                if not 8000 <= frame.sample_rate <= 96000 or len(frame.layout.channels) > 2:
                    raise _invalid()
                seconds += frame.samples / frame.sample_rate
                if seconds > MAX_SECONDS + 0.001:
                    raise StoreError(413, "recording_too_long", "速记录音最长 5 分钟。")
                if output:
                    frame.pts = None
                    for part in resampler.resample(frame):
                        output.writeframesraw(bytes(part.planes[0])[:part.samples * 2])
            if not seconds:
                raise _invalid()
            if output:
                for part in resampler.resample(None):
                    output.writeframesraw(bytes(part.planes[0])[:part.samples * 2])
    except (av.FFmpegError, ValueError, OverflowError, EOFError, TypeError) as exc:
        raise _invalid() from exc


def decode(attachment):
    encoded = attachment["data_base64"]
    if len(encoded) > ((MAX_BYTES + 2) // 3) * 4:
        raise StoreError(413, "attachment_too_large", "每份速记附件最多 10 MiB。")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except ValueError as exc:
        raise _invalid() from exc
    if not raw:
        raise _invalid()
    if len(raw) > MAX_BYTES:
        raise StoreError(413, "attachment_too_large", "每份速记附件最多 10 MiB。")
    mime = attachment["mime"].partition(";")[0].lower().strip()
    mime = _ALIASES.get(mime, mime)
    with _DECODE:
        if attachment["kind"] == "image":
            if paper._validate_image(raw) != mime:
                raise _invalid()
        else:
            _audio(raw, mime)
    return raw, mime


def extract(raw, mime, module):
    if mime.startswith("image/"):
        return paper.recognize_text(raw)
    python = Path(os.getenv("EXAM_AI_PYTHON") or transcription.LOCAL / "ai-runtime/bin/python")
    model = Path(os.getenv("EXAM_WHISPER_MODEL") or transcription.LOCAL / "models/whisper-small")
    if not python.is_file() or not model.is_dir():
        raise OSError("no local speech recognition")
    with tempfile.TemporaryDirectory() as folder:
        # Whisper gets a bounded PCM file, never a user-controlled URL or container.
        original = Path(folder) / "recording.wav"
        with wave.open(str(original), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            _audio(raw, mime, wav)
        cmd = [str(python), "-I", str(Path(__file__).with_name("transcribe_worker.py")),
               str(model.resolve()), str(original)]
        if module == "资料分析":
            cmd.append("--analysis")
        result = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, check=True, timeout=240, env=offline_env())
        return "\n".join(text for _, text in transcription._segments(result.stdout))
