#!/usr/bin/env bash
# ============================================================================
# Typesense's compose healthcheck tests READINESS, not an open port.
# ============================================================================
# The defect (1 Dec 2026, finding 31554d20): a full disk failed a raft
# snapshot, the node went to braft STATE_ERROR and stayed there. Its port kept
# accepting connections and GET /health answered 503 {"ok":false}, so the old
# check (`cat < /dev/null > /dev/tcp/localhost/8108`) kept the container
# "healthy" for two days while every search failed, and `synap heal`, which
# restarts what Docker marks unhealthy, never acted.
#
# Runs the healthcheck command AS WRITTEN in the parsed compose file (its port
# rewritten to a free one) against a fake Typesense:
#   R1 /health 200 {"ok":true}             -> exit 0
#   R2 /health 503 {"ok":false}            -> non-zero (the 1 Dec state)
#   R3 nothing listening                   -> non-zero
#   R4 accepts, never answers              -> non-zero within the check's timeout
#   R5 it is a CMD list (no /bin/sh: the image's sh may not do /dev/tcp)
#   R6 start_period >= 5m and interval x retries >= 2m (a large index loads
#      after a restart; one slow answer is not an outage)
# Needs bash, python3 + PyYAML, coreutils `timeout`. Daemon-free.
# NOT covered: the real image (that it still ships bash + timeout), what
# Typesense answers on /health in every state (read from its source, v0.25.2
# get_health -> is_alive() -> read_caught_up).
# ============================================================================
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${TYPESENSE_TEST_COMPOSE_FILE:-$SCRIPT_DIR/../docker-compose.yml}"

python3 - "$COMPOSE_FILE" <<'PY'
import http.server, re, socket, subprocess, sys, threading, time, yaml

svc = (yaml.safe_load(open(sys.argv[1])) or {}).get("services", {}).get("typesense")
fails = []
def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        fails.append(what)

if not svc:
    print("FAIL no typesense service in the compose file"); sys.exit(1)
hc = svc.get("healthcheck") or {}
test = hc.get("test")
check(isinstance(test, list) and test[:1] == ["CMD"], "R5 the healthcheck is a CMD list")
if not (isinstance(test, list) and test[:1] == ["CMD"]):
    sys.exit(1)
argv = [str(a) for a in test[1:]]
check(any("8108" in a for a in argv), "the command names Typesense's port 8108")

def dur(v):
    if v is None:
        return 0
    total = 0
    for n, u in re.findall(r"(\d+)(ms|h|m|s)", str(v)):
        total += int(n) * {"h": 3600, "m": 60, "s": 1, "ms": 0.001}[u]
    return total
check(dur(hc.get("start_period")) >= 300, "R6 start_period >= 5m")
check(dur(hc.get("interval")) * int(hc.get("retries") or 3) >= 120, "R6 interval x retries >= 2m")

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def run(port, limit=15):
    cmd = [a.replace("8108", str(port)) for a in argv]
    t = time.time()
    try:
        r = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=limit)
        return r.returncode, time.time() - t
    except subprocess.TimeoutExpired:
        return "hung", time.time() - t

def serve(code, body):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            b = body.encode() if self.path == "/health" else b'{"message":"Not Found"}'
            self.send_response(code if self.path == "/health" else 404)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers(); self.wfile.write(b)
        def log_message(self, *a):
            pass
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv

srv = serve(200, '{"ok":true}')
rc, _ = run(srv.server_address[1]); srv.shutdown()
check(rc == 0, f"R1 ready ({{\"ok\":true}}) -> healthy (exit {rc})")

srv = serve(503, '{"ok":false}')
rc, _ = run(srv.server_address[1]); srv.shutdown()
check(rc not in (0, "hung"), f"R2 not ready (503 {{\"ok\":false}}) -> unhealthy (exit {rc})")

rc, _ = run(free_port())
check(rc not in (0, "hung"), f"R3 nothing listening -> unhealthy (exit {rc})")

mute = socket.socket(); mute.bind(("127.0.0.1", 0)); mute.listen(4)
rc, took = run(mute.getsockname()[1])
mute.close()
check(rc not in (0, "hung") and took < dur(hc.get("timeout") or "30s") + 2,
      f"R4 accepts and never answers -> unhealthy, bounded (exit {rc}, {took:.1f}s)")

print(f"{'FAIL' if fails else 'PASS'}: {len(fails)} failing check(s)")
sys.exit(1 if fails else 0)
PY
