#!/usr/bin/env bash
# Pod admin stays light on the pod's host (founder, 6 Dec 2026: "pod admin …
# taking a lot of the RAM that normally is given to the backend").
#
# Measured on the founder's pod that day: the console's RSS is 141-162 MiB at
# rest, but its Docker health probe hit `/`, which runs the proxy, which asked
# the backend twice (Kratos whoami + sync.getStatus) every 30 s: 240 backend
# calls an hour for a liveness check. And nothing capped its memory: Node sizes
# its heap from the host's RAM, so a leak would grow into the backend's share.
#
# Asserts on the REAL compose file and the REAL console sources:
#   1. the health probe reads /api/health?probe=liveness (always 200, so a
#      render-error 503 never marks the container unhealthy) and only a 200 passes;
#   2. /api/health answers from the process (no pod call) and is outside the proxy's matcher, so the probe
#      never reaches the gate (and so never the backend);
#   3. the console has a memory cap (POD_ADMIN_MEM_LIMIT, default 512m) and a
#      Node heap cap below it.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

python3 - "$HERE/deploy/docker-compose.yml" <<'PY' && ok "compose: pod-admin health probe reads /api/health and needs a 200" || bad "compose: pod-admin health probe does not read /api/health"
import sys, yaml
s = yaml.safe_load(open(sys.argv[1]))["services"]["pod-admin"]
test = s["healthcheck"]["test"]
probe = test[-1]
assert "http://localhost:3000/api/health?probe=liveness'" in probe, probe
assert "statusCode === 200" in probe, probe
PY

python3 - "$HERE/deploy/docker-compose.yml" <<'PY' && ok "compose: pod-admin capped (POD_ADMIN_MEM_LIMIT, default 512m) with a Node heap below the cap" || bad "compose: pod-admin memory or heap cap missing"
import re, sys, yaml
s = yaml.safe_load(open(sys.argv[1]))["services"]["pod-admin"]
assert s.get("mem_limit") == "${POD_ADMIN_MEM_LIMIT:-512m}", s.get("mem_limit")
m = re.search(r"--max-old-space-size=(\d+)", s["environment"].get("NODE_OPTIONS", ""))
assert m, s["environment"].get("NODE_OPTIONS")
assert 128 <= int(m.group(1)) < 512, m.group(1)
PY

ROUTE="$HERE/apps/pod-admin/app/api/health/route.ts"
grep -q '^export const dynamic = "force-dynamic";' "$ROUTE" && grep -q 'export function GET(' "$ROUTE" \
  && grep -q 'probe") === "liveness"' "$ROUTE" && ! grep -qE 'fetch\(|podFetch|trpc' "$ROUTE" \
  && ok "pod-admin: /api/health is a GET that answers from the process (no pod call) and has the liveness door" || bad "pod-admin: /api/health calls the pod, or lost the liveness door ($ROUTE)"

# The proxy's matcher excludes /api, so the probe never reaches the gate.
grep -q '"/((?!api|' "$HERE/apps/pod-admin/proxy.ts" \
  && ok "pod-admin: the proxy's matcher excludes /api" || bad "pod-admin: the proxy's matcher no longer excludes /api (the probe would reach the gate)"

grep -qE '^POD_ADMIN_MEM_LIMIT +size +-$' "$HERE/deploy/env.schema" \
  && ok "env.schema: POD_ADMIN_MEM_LIMIT declared (size)" || bad "env.schema: POD_ADMIN_MEM_LIMIT not declared"

[ "$fail" -eq 0 ] && echo "PASS" || { echo "FAILED"; exit 1; }
