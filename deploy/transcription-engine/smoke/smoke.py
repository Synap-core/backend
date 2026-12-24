"""The proof that a built image works, run INSIDE it (docker exec) by
.github/workflows/transcription-engine-image.yml, with no network:

  - a French clip (WAV, then the WebM/Opus a browser records) comes back as
    text, detected as French;
  - silence comes back as no text (Whisper invents some without voice detection);
  - bytes that are not audio are refused as such.

Exits non-zero on the first failure. It does not judge the words: it prints
them for the person who publishes the image.
"""

import json
import pathlib
import sys
import time
import urllib.error
import urllib.request

ENGINE = "http://127.0.0.1:8080"
HERE = pathlib.Path(__file__).parent


def call(path, data=None, headers=None):
    request = urllib.request.Request(ENGINE + path, data, headers or {})
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as err:
        return err.code, json.load(err)


def transcribe(audio):
    body = (
        b'--smoke\r\nContent-Disposition: form-data; name="file"; filename="clip"\r\n\r\n'
        + audio
        + b"\r\n--smoke--\r\n"
    )
    started = time.monotonic()
    status, payload = call(
        "/transcribe", body, {"Content-Type": "multipart/form-data; boundary=smoke"}
    )
    print(f"{status} in {time.monotonic() - started:.1f}s: {payload}", flush=True)
    return status, payload


def check(ok, what):
    if not ok:
        sys.exit(f"SMOKE FAILED: {what}")
    print(f"ok - {what}", flush=True)


def wait_until_ready():
    for _ in range(120):
        try:
            return call("/health")
        except OSError:
            time.sleep(1)
    sys.exit("SMOKE FAILED: /health never answered")


status, payload = wait_until_ready()
check(status == 200 and payload["ok"] is True and payload["model"], "/health")

for clip in ("french.wav", "french.webm"):
    status, payload = transcribe((HERE / clip).read_bytes())
    check(status == 200, f"{clip} is transcribed")
    check(len(payload["text"].split()) >= 5, f"{clip} gives a sentence, not nothing")
    check(payload["language"] == "fr", f"{clip} is detected as French")
    check(12_000 < payload["durationMs"] < 13_500, f"{clip} has its length")

# The same WAV header, its sound replaced by zeros.
wav = (HERE / "french.wav").read_bytes()
start = wav.index(b"data") + 8
status, payload = transcribe(wav[:start] + bytes(len(wav) - start))
check(status == 200 and payload["text"] == "", "silence gives no text")

status, payload = transcribe(b"this is not audio " * 100)
check(
    status == 415 and payload["code"] == "unsupported_audio_type",
    "bytes that are not audio are refused",
)
