# The pod's dictation engine: faster-whisper (int8, CPU) behind server.py.
# Built and published by .github/workflows/transcription-engine-image.yml
# (manual); a pod runs it pinned by digest. The weights are baked in: the
# running service needs no internet. Licences: LICENSE-NOTES.
#
#   docker build -t transcription-engine deploy/transcription-engine

FROM python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2 AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir --only-binary :all: --require-hashes -r /app/requirements.txt

FROM base AS weights
ARG MODEL=small
# Another model needs its own repo AND commit (and a LICENSE-NOTES entry).
ARG MODEL_REPO=Systran/faster-whisper-small
ARG MODEL_REVISION=536b0662742c02347bc0e980a01041f333bce120
RUN HF_HUB_DISABLE_TELEMETRY=1 python -c "import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], revision=sys.argv[2], local_dir=sys.argv[3], allow_patterns=['*.json', '*.txt', 'model.bin'])" \
      "$MODEL_REPO" "$MODEL_REVISION" "/models/$MODEL" \
  && rm -rf "/models/$MODEL/.cache" \
  && chmod -R a+rX /models \
  && test -s "/models/$MODEL/model.bin" \
  && test -s "/models/$MODEL/tokenizer.json"

FROM base
ARG MODEL=small
# Offline is the default here, not a setting: nothing in this image may call out.
ENV MODEL=$MODEL HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1
COPY --from=weights /models /models
COPY server.py LICENSE-NOTES COPYING-GPL-3.0 COPYING-GPL-2.0 /app/
WORKDIR /app
USER 10001:10001
# Documentation only: never publish it (the server has no auth).
EXPOSE 8080
CMD ["python", "server.py"]
