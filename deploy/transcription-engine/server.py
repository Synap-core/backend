"""The pod's dictation engine: faster-whisper (int8, CPU) behind a small HTTP server.

    GET  /health
      200 { ok: true, model }
    POST /transcribe   multipart: file (any audio), language? (ISO-639-1),
                       mode? ("fast" | "best"; absent or empty = "best")
      200 { text, language?, durationMs, model, mode, timingsMs }
                       durationMs = the clip's length
                       mode = what ran: "fast" decodes greedily (beam 1), "best"
                       with a beam of 5 (the library's default: the old behaviour)
                       timingsMs = { decode, voice, language, transcribe }, whole
                       milliseconds: audio decode, voice detection, language
                       detection (0 when a language was given, or no speech), and
                       the segment loop (0 when no speech)
      400 { code: "invalid_request" }         no file, a language Whisper lacks,
                                              or a mode that is not fast or best
      413 { code: "audio_too_large", maxBytes }
      413 { code: "audio_too_long", maxSeconds }  longer than MAX_AUDIO_SECONDS
      415 { code: "unsupported_audio_type" }  not decodable, or no sound track
      500 { code: "engine_failed" }
      503 { code: "busy" }                    one clip at a time, no queue

Every refusal also carries `error`, a sentence for a log. A clip with no speech
in it answers 200 with an empty `text` and no `language`.

It has no auth: only the pod's backend may reach it (its own internal network,
no published port). It stores nothing, and never logs what was said.
Standard library only, so test_server.py runs with no install.
"""

import gc
import io
import itertools
import json
import os
import re
import select
import signal
import socket
import sys
import threading
import time
import traceback
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8080
MODELS_DIR = "/models"
# The pod door's ceiling (MAX_TRANSCRIBE_BYTES, media-transcribe.ts).
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_REQUEST_BYTES = MAX_AUDIO_BYTES + 1024 * 1024  # plus the multipart envelope
SAMPLE_RATE = 16000
# The longest clip decoded. A 25 MB low-bitrate Opus clip can last hours, and
# its samples (16 kHz, 4 bytes each) would not fit the container's memory.
# No product limit exists on dictation length: 30 minutes, overridable.
MAX_AUDIO_SECONDS = int(os.environ.get("MAX_AUDIO_SECONDS") or 30 * 60)


class UnsupportedAudio(Exception):
    """The bytes hold no sound we can decode."""


class AudioTooLong(Exception):
    """The clip lasts longer than the engine will decode."""


class ClientGone(Exception):
    """The caller hung up: nobody will read the answer."""


def _ignore_invalid_frames(av, frames):
    # Mirrors faster-whisper 1.2.1 audio.py: a damaged frame is skipped.
    iterator = iter(frames)
    while True:
        try:
            yield next(iterator)
        except StopIteration:
            break
        except av.error.InvalidDataError:
            continue


def _group_frames(av, frames, num_samples):
    # Mirrors faster-whisper 1.2.1 audio.py: regroup through a FIFO, with the
    # timestamps cleared (the resampler's timestamp check trips on some clips).
    fifo = av.audio.fifo.AudioFifo()
    for frame in frames:
        frame.pts = None
        fifo.write(frame)
        if fifo.samples >= num_samples:
            yield fifo.read()
    if fifo.samples > 0:
        yield fifo.read()


def _resample_frames(frames, resampler):
    # Mirrors faster-whisper 1.2.1 audio.py. None flushes the resampler.
    for frame in itertools.chain(frames, [None]):
        yield from resampler.resample(frame)


def decode_bounded(audio, max_seconds, av):
    """The clip as 16 kHz mono 16-bit samples (bytes), never more than
    `max_seconds` of them in memory.

    The decode is faster-whisper 1.2.1's `decode_audio` (faster_whisper/audio.py:
    decode(audio=0), invalid frames skipped, FIFO regrouping, resampler freed
    then gc.collect()) plus a bound. Refuses by the header's duration BEFORE
    decoding; but the header may lie or be missing, so the decode itself stops
    (AudioTooLong) once the resampled output exceeds `max_seconds`. `av` is
    PyAV (a parameter so test_server.py can pass a fake).
    """
    max_samples = int(max_seconds * SAMPLE_RATE)
    resampler = av.audio.resampler.AudioResampler(
        format="s16", layout="mono", rate=SAMPLE_RATE
    )
    chunks, samples = [], 0
    try:
        with av.open(
            io.BytesIO(audio), mode="r", metadata_errors="ignore"
        ) as container:
            container.streams.audio[0]  # IndexError: no sound track
            header = container.duration  # microseconds, or None
            if header is not None and header > max_seconds * 1_000_000:
                raise AudioTooLong(f"header says {header / 1_000_000:.0f} s")
            frames = container.decode(audio=0)
            frames = _ignore_invalid_frames(av, frames)
            frames = _group_frames(av, frames, 500000)
            for frame in _resample_frames(frames, resampler):
                data = frame.to_ndarray().tobytes()
                samples += len(data) // 2
                if samples > max_samples:
                    raise AudioTooLong(f"more than {max_seconds} s of sound")
                chunks.append(data)
    finally:
        # Some resampler objects are not freed without it (faster-whisper #390).
        del resampler
        gc.collect()
    return b"".join(chunks)


def choose_language(detected, probability):
    """French first: a guess Whisper is not sure of (short clips) is French."""
    return detected if probability >= 0.5 else "fr"


def cpu_threads():
    """Threads for the model: TRANSCRIPTION_CPU_THREADS when it is a positive
    integer, else the CPUs this container may use (the library's default is 4
    whatever the container has)."""
    configured = os.environ.get("TRANSCRIPTION_CPU_THREADS", "").strip()
    if configured.isdecimal() and int(configured) > 0:
        return int(configured)
    if hasattr(os, "sched_getaffinity"):
        return len(os.sched_getaffinity(0))
    return os.cpu_count() or 4


def ms_since(started):
    return round((time.monotonic() - started) * 1000)


class WhisperEngine:
    def __init__(self, name):
        path = os.path.join(MODELS_DIR, name)
        if not os.path.isdir(path):
            baked = ", ".join(sorted(os.listdir(MODELS_DIR)))
            sys.exit(f"MODEL={name} is not in this image (it holds: {baked})")
        from faster_whisper import WhisperModel

        self.name = name
        self._model = WhisperModel(
            path, device="cpu", compute_type="int8", cpu_threads=cpu_threads()
        )
        self.languages = frozenset(self._model.supported_languages)

    def transcribe(self, audio, language, client_gone, mode="best"):
        import av
        import numpy as np
        from faster_whisper.vad import collect_chunks, get_speech_timestamps

        timings = {"decode": 0, "voice": 0, "language": 0, "transcribe": 0}
        step = time.monotonic()
        try:
            raw = decode_bounded(audio, MAX_AUDIO_SECONDS, av)
            samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            del raw
        except (av.error.FFmpegError, IndexError) as err:  # IndexError: no sound track
            raise UnsupportedAudio(str(err)) from err
        if len(samples) == 0:
            raise UnsupportedAudio("no sound in the file")
        timings["decode"] = ms_since(step)
        result = {
            "text": "",
            "durationMs": round(len(samples) * 1000 / SAMPLE_RATE),
            "model": self.name,
            "mode": mode,
            "timingsMs": timings,
        }

        # Voice detection: Whisper invents text on silence. Done here rather
        # than with vad_filter=True, whose language detection has nothing to
        # read (and raises) when the whole clip is silent.
        step = time.monotonic()
        speech = get_speech_timestamps(samples)
        timings["voice"] = ms_since(step)
        if not speech:
            return result
        samples = np.concatenate(collect_chunks(samples, speech)[0])

        if language is None:
            step = time.monotonic()
            detected, probability, _ = self._model.detect_language(samples)
            language = choose_language(detected, probability)
            timings["language"] = ms_since(step)
        step = time.monotonic()
        # 5 is the library's default beam: "best" stays what it always was.
        segments, _ = self._model.transcribe(
            samples, language=language, beam_size=1 if mode == "fast" else 5
        )
        texts = []
        for segment in segments:  # lazy: the work happens in this loop
            texts.append(segment.text)
            if client_gone():
                raise ClientGone()
        timings["transcribe"] = ms_since(step)
        result["text"] = "".join(texts).strip()
        result["language"] = language
        return result


def parse_form(content_type, body):
    """The multipart fields as {name: bytes}, or None when it is not a form."""
    header = Message()
    header["Content-Type"] = content_type
    boundary = header.get_boundary()
    if header.get_content_type() != "multipart/form-data" or not boundary:
        return None
    fields = {}
    delimiter = b"\r\n--" + boundary.encode("latin-1", "replace")
    for part in (b"\r\n" + body).split(delimiter)[1:]:
        if part.startswith(b"--"):
            break
        head, _, value = part.partition(b"\r\n\r\n")
        name = re.search(
            rb'^content-disposition:[^\r\n]*?;\s*name="?([^";\r\n]+)',
            head,
            re.IGNORECASE | re.MULTILINE,
        )
        if name:
            fields[name.group(1).decode("utf-8", "replace")] = value
    return fields


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60  # seconds a stalled upload may hold a thread

    def log_message(self, *args):
        pass  # one line per clip instead (do_POST); health checks are noise

    def reply(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            if self.close_connection:
                self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(data)
        except ConnectionError:
            self.close_connection = True

    def refuse(self, status, code, error, **extra):
        self.reply(status, {"code": code, "error": error, **extra})

    def client_gone(self):
        readable, _, _ = select.select([self.connection], [], [], 0)
        if not readable:
            return False
        try:
            return self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError:
            return True

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"ok": True, "model": self.server.engine.name})
        else:
            self.refuse(404, "not_found", "No such route")

    def do_POST(self):
        length = self.headers.get("Content-Length", "")
        if not length.isdecimal():
            self.close_connection = True  # the body, if any, was not read
            return self.refuse(400, "invalid_request", "Content-Length is required")
        length = int(length)
        if length > MAX_REQUEST_BYTES:
            self.close_connection = True
            # Read some of it first: hanging up mid-upload would hide the answer.
            left = min(length, 4 * MAX_REQUEST_BYTES)
            while left > 0 and (chunk := self.rfile.read(min(left, 1 << 16))):
                left -= len(chunk)
            return self.refuse_too_large()
        body = self.rfile.read(length)
        if len(body) < length:
            self.close_connection = True
            return None
        if self.path != "/transcribe":
            return self.refuse(404, "not_found", "No such route")

        form = parse_form(self.headers.get("Content-Type", ""), body)
        del body
        audio = (form or {}).get("file")
        if not audio:
            return self.refuse(400, "invalid_request", "A `file` part is required")
        if len(audio) > MAX_AUDIO_BYTES:
            return self.refuse_too_large()
        language = form.get("language", b"").decode("utf-8", "replace").strip().lower()
        if language in ("", "auto"):
            language = None
        elif language not in self.server.engine.languages:
            return self.refuse(400, "invalid_request", "Unknown `language`")
        mode = form.get("mode", b"").decode("utf-8", "replace").strip().lower()
        if mode == "":
            mode = "best"
        elif mode not in ("fast", "best"):
            return self.refuse(400, "invalid_request", "Unknown `mode`")

        if not self.server.one_clip.acquire(blocking=False):
            return self.refuse(503, "busy", "Another clip is being written down")
        started = time.monotonic()
        try:
            status, payload = 200, self.server.engine.transcribe(
                audio, language, self.client_gone, mode
            )
        except AudioTooLong:
            status, payload = 413, {
                "code": "audio_too_long",
                "error": f"Audio lasts more than {MAX_AUDIO_SECONDS} seconds",
                "maxSeconds": MAX_AUDIO_SECONDS,
            }
        except UnsupportedAudio as err:
            status, payload = 415, {"code": "unsupported_audio_type", "error": str(err)}
        except ClientGone:
            status, payload = None, {}
        except Exception:
            traceback.print_exc()
            status, payload = 500, {
                "code": "engine_failed",
                "error": "The engine failed on this clip",
            }
        finally:
            self.server.one_clip.release()
        print(
            f"clip bytes={len(audio)} durationMs={payload.get('durationMs')}"
            f" language={payload.get('language')} mode={payload.get('mode')}"
            f" timingsMs={payload.get('timingsMs')} status={status or 'client gone'}"
            f" took={time.monotonic() - started:.1f}s",
            flush=True,
        )
        if status is None:
            self.close_connection = True
            return None
        return self.reply(status, payload)

    def refuse_too_large(self):
        self.refuse(
            413,
            "audio_too_large",
            f"Audio exceeds {MAX_AUDIO_BYTES} bytes",
            maxBytes=MAX_AUDIO_BYTES,
        )


def make_server(engine, address=("", PORT)):
    server = ThreadingHTTPServer(address, Handler)
    server.engine = engine
    server.one_clip = threading.Lock()
    return server


def main():
    # PID 1 ignores SIGTERM unless told otherwise; nothing here needs saving.
    signal.signal(signal.SIGTERM, lambda *_: os._exit(0))
    # Loaded before listening: a /health that answers means ready.
    engine = WhisperEngine(os.environ.get("MODEL") or "small")
    print(f"dictation engine ready: model={engine.name} port={PORT}", flush=True)
    make_server(engine).serve_forever()


if __name__ == "__main__":
    main()
