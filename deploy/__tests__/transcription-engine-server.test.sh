#!/usr/bin/env bash
# The dictation engine's HTTP server (deploy/transcription-engine/server.py):
# its contract with the pod, against a fake engine (python3 only, no model).
#
# NOT covered: decoding, voice detection and Whisper itself. The image workflow
# (transcription-engine-image.yml) runs smoke/smoke.py on the built image.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../transcription-engine"
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest -v test_server
