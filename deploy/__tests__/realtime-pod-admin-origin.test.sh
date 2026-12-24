#!/usr/bin/env bash
# The realtime service trusts pod admin's origin (decision 9e1e17fb).
#
# Pod admin opens `/presence` (its needs-you stream: the badge refreshes when
# what it counts changes, a 5-minute poll as the fallback) and `/yjs` (a
# frame's live room) on the pod's public URL, from its OWN origin. The realtime
# origin check (packages/realtime/src/realtime-origin.ts) trusts POD_ADMIN_URL,
# but the compose file never passed it to the `realtime` service: on a pod whose
# console is not under SYNAP_BASE_DOMAIN the socket was refused at the CORS
# check, and the badge fell back to polling.
#
# Asserts, on the REAL compose file, the REAL origin check and the REAL schema:
#   1. the realtime service receives POD_ADMIN_URL, from the operator's value
#      (`${POD_ADMIN_URL:-}`: empty when unset, never a made-up default);
#   2. the realtime origin check reads POD_ADMIN_URL (so 1. is not a dead env);
#   3. deploy/env.schema declares POD_ADMIN_URL as an origin.
# NOT covered: that the value is pod admin's real public origin (the installer
# writes it; the `:?` on the shared env block refuses an empty one for the api)
# and the check's behaviour (realtime-origin.test.ts).
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

python3 - "$HERE/deploy/docker-compose.yml" <<'PY' && ok "compose: realtime receives POD_ADMIN_URL (\${POD_ADMIN_URL:-})" || bad "compose: realtime does not receive POD_ADMIN_URL"
import sys, yaml
env = yaml.safe_load(open(sys.argv[1]))["services"]["realtime"]["environment"]
# Non-vacuity: this is the realtime service's env block (its port and origins).
assert env.get("REALTIME_PORT") == 4001, env.get("REALTIME_PORT")
assert "ALLOWED_ORIGINS" in env, sorted(env)
assert env.get("POD_ADMIN_URL") == "${POD_ADMIN_URL:-}", env.get("POD_ADMIN_URL")
PY

grep -q 'process\.env\.POD_ADMIN_URL' "$HERE/packages/realtime/src/realtime-origin.ts" \
  && ok "realtime-origin.ts reads POD_ADMIN_URL" || bad "realtime-origin.ts no longer reads POD_ADMIN_URL (the compose env would be dead)"

grep -qE '^POD_ADMIN_URL +origin ' "$HERE/deploy/env.schema" \
  && ok "env.schema: POD_ADMIN_URL declared (origin)" || bad "env.schema: POD_ADMIN_URL not declared as an origin"

[ "$fail" -eq 0 ] && echo "PASS" || { echo "FAILED"; exit 1; }
