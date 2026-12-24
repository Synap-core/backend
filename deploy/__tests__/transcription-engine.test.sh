#!/usr/bin/env bash
# The dictation engine (pod session 12230630), the deploy half: one switch,
# SYNAP_TRANSCRIPTION_ENGINE in deploy/.env, OFF by default.
#
# Proves, on the PARSED compose file and the REAL `synap` functions (fake
# `docker` on PATH, every call logged):
#   R. the switch means the same thing to compose and to `synap`: for every
#      value ("", 1, 0, true) the backend's TRANSCRIPTION_URL resolves to the
#      engine exactly when transcription_engine_enabled is true; off = "" (the dictation
#      verbs then say the engine is off). A TRANSCRIPTION_URL set by hand wins.
#   S. transcription: profile `transcription` only (never started by a plain `up`), a
#      literal image pin, no published port, a memory limit, the sandbox
#      label, alone on `transcription-engine` (internal: no egress), and every service
#      that reads TRANSCRIPTION_URL (the backend-env anchor) is on it.
#   C. transcription_engine_converge: off and no engine → no change; off with a
#      leftover engine → removed; on → started with --no-deps; a failed start
#      is NOT fatal (returns 0: an engine never fails an install or update).
#   W. install, update and apply each call transcription_engine_converge.
#
# NOT covered: what a real Docker does with the profile (the fake logs calls),
# whether the pinned digest resolves (image-pins.test.sh checks its shape;
# the image workflow's smoke test checks the engine), the network rules
# themselves (network-split.test.sh).
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE="${TRANSCRIPTION_ENGINE_COMPOSE_FILE:-$HERE/deploy/docker-compose.yml}"
SYNAP="${TRANSCRIPTION_ENGINE_SYNAP:-$HERE/synap}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

# ── the real functions, extracted from synap ─────────────────────────────────
fn() { awk -v n="$1" '$0 ~ "^"n"\\(\\) *\\{" { p = 1 } p { print } p && /^}$/ { exit }' "$SYNAP"; }
oneline() { grep -E "^$1\(\) *\{.*\}$" "$SYNAP"; }
src="$(fn _pod_agent_setting; oneline transcription_engine_enabled; fn transcription_engine_converge)"
eval "$src" || bad "extract: the functions extracted from synap do not parse"
for f in _pod_agent_setting transcription_engine_enabled transcription_engine_converge; do
  declare -F "$f" >/dev/null && ok "extract: $f loaded from synap" || bad "extract: $f not loaded from synap — the test is blind"
done
BLUE=""; YELLOW=""; NC=""

# ── R. the switch: compose and synap agree ───────────────────────────────────
url_for() { # <engine value or __unset__> [hand-set TRANSCRIPTION_URL] → backend's TRANSCRIPTION_URL
  python3 - "$COMPOSE" "$1" "${2:-}" <<'PY'
import re, sys, yaml
compose, val, hand = sys.argv[1], sys.argv[2], sys.argv[3]
env = {} if val == "__unset__" else {"SYNAP_TRANSCRIPTION_ENGINE": val}
if hand: env["TRANSCRIPTION_URL"] = hand
raw = (yaml.safe_load(open(compose))["services"]["backend"].get("environment") or {}).get("TRANSCRIPTION_URL")
if raw is None: print("<absent>"); sys.exit()
VAR = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:[+-])((?:[^{}]|\$\{[^{}]*\})*))?\}")
def sub(m):
    var, op, arg = m.group(1), m.group(2), m.group(3) or ""
    v = env.get(var, "")
    if op == ":+": return expand(arg) if v else ""
    if op == ":-": return v or expand(arg)
    return v
def expand(s): return VAR.sub(sub, s)
print(expand(str(raw)) or "<empty>")
PY
}
cd "$TMP"
for v in __unset__ "" 1 0 true; do
  rm -f .env; unset SYNAP_TRANSCRIPTION_ENGINE
  [ "$v" = __unset__ ] || printf 'SYNAP_TRANSCRIPTION_ENGINE=%s\n' "$v" > .env
  u="$(url_for "$v")"
  if transcription_engine_enabled; then on=1; else on=0; fi
  if { [ "$on" = 1 ] && [ "$u" = http://transcription:8080 ]; } || { [ "$on" = 0 ] && [ "$u" = "<empty>" ]; }; then
    ok "R: SYNAP_TRANSCRIPTION_ENGINE=${v} → TRANSCRIPTION_URL '${u}', synap starts the engine: ${on}"
  else
    bad "R: SYNAP_TRANSCRIPTION_ENGINE=${v} → TRANSCRIPTION_URL '${u}' but transcription_engine_enabled=${on}"
  fi
done
u="$(url_for 1 http://mac.lan:8080)"
[ "$u" = http://mac.lan:8080 ] && ok "R: a TRANSCRIPTION_URL set by hand wins over the pod's engine" || bad "R: hand-set TRANSCRIPTION_URL → '${u}'"
rm -f .env

# ── S. the transcription service ──────────────────────────────────────────────
python3 - "$COMPOSE" <<'PY' && ok "S: transcription = profile transcription, pinned, own image, read-only, no port, mem limit, sandbox, alone on internal transcription-engine with every TRANSCRIPTION_URL reader" || fail=1
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1])); svcs = doc["services"]; errs = []
s = svcs.get("transcription")
if not s: print("FAIL - S: no transcription service"); sys.exit(1)
if s.get("profiles") != ["transcription"]: errs.append(f"profiles {s.get('profiles')} (want ['transcription'] only)")
if "@sha256:" not in str(s.get("image", "")): errs.append("image is not pinned by digest")
if not str(s.get("image", "")).startswith("ghcr.io/synap-core/transcription-engine:"): errs.append(f"image {s.get('image')} is not the pod's own engine image")
if s.get("read_only") is not True: errs.append("not read_only: true (the image smoke test ran read-only)")
if "/tmp" not in (s.get("tmpfs") or []): errs.append("no tmpfs /tmp (the engine writes uploads there)")
if s.get("ports"): errs.append(f"publishes ports {s.get('ports')} (it has no auth)")
if not s.get("mem_limit"): errs.append("no mem_limit")
if (s.get("labels") or {}).get("synap.network.zone") != "sandbox": errs.append("not labelled synap.network.zone=sandbox")
if (s.get("networks") or []) != ["transcription-engine"]: errs.append(f"networks {s.get('networks')} (want ['transcription-engine'] only)")
net = (doc.get("networks") or {}).get("transcription-engine") or {}
if net.get("internal") is not True: errs.append("network transcription-engine is not internal: true")
readers = [n for n, v in svcs.items() if "TRANSCRIPTION_URL" in (v.get("environment") or {})]
if not {"backend", "backend-worker", "backend-canary"} <= set(readers):
    errs.append(f"TRANSCRIPTION_URL readers {sorted(readers)} miss backend/backend-worker/backend-canary")
for n in readers:
    if "transcription-engine" not in (svcs[n].get("networks") or []): errs.append(f"{n} reads TRANSCRIPTION_URL but is not on transcription-engine")
for e in errs: print("FAIL - S: " + e)
sys.exit(1 if errs else 0)
PY

# ── C. transcription_engine_converge ───────────────────────────────────────────────────
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$FAKE_LOG"
case "$*" in
  *"ps -a -q transcription"*) [ -n "${FAKE_ENGINE:-}" ] && echo cid-engine ;;
  *" up "*) [ -n "${FAKE_UP_FAILS:-}" ] && exit 1 ;;
esac
exit 0
D
chmod +x "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH" FAKE_LOG="$TMP/log"
converge() { : > "$FAKE_LOG"; transcription_engine_converge >/dev/null 2>&1; }
rm -f .env
FAKE_ENGINE="" converge
! grep -qE " up | rm " "$FAKE_LOG" && ok "C: off, no engine → nothing started or removed" || bad "C: off, no engine → $(cat "$FAKE_LOG")"
FAKE_ENGINE=1 converge
grep -qx "compose --profile transcription rm -sf transcription" "$FAKE_LOG" && ! grep -q " up " "$FAKE_LOG" \
  && ok "C: off, a leftover engine → removed" || bad "C: off with an engine → $(cat "$FAKE_LOG")"
echo SYNAP_TRANSCRIPTION_ENGINE=1 > .env
FAKE_ENGINE="" converge
grep -qx "compose --profile transcription up -d --no-deps transcription" "$FAKE_LOG" && ! grep -q " rm " "$FAKE_LOG" \
  && ok "C: on → transcription started (--no-deps)" || bad "C: on → $(cat "$FAKE_LOG")"
FAKE_UP_FAILS=1 converge && ok "C: on, the engine fails to start → not fatal (returns 0)" || bad "C: a failed engine start returned non-zero (it would fail an install or update)"
rm -f .env

# ── W. install, update and apply converge the engine ─────────────────────────
# Each caller is the function that already converges the job workers: the
# engine follows the same moments (install's bring-up, update's
# _ue_bring_up_rest, apply's recreate).
for caller in cmd_install _ue_bring_up_rest cmd_apply; do
  body="$(fn "$caller")"
  [ -n "$body" ] || { bad "W: $caller not found in synap — the test is blind"; continue; }
  grep -q "transcription_engine_converge" <<<"$body" && ok "W: $caller calls transcription_engine_converge" || bad "W: $caller never converges the engine"
done

exit "$fail"
