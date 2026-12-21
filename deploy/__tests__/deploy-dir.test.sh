#!/usr/bin/env bash
# `synap` finds the pod installed on this host from ANY directory (founder,
# 21 Dec 2026: menteo-fresh answered "Error: Not in Synap installation
# directory" to `synap units install` run outside /opt/synap/deploy).
#
# Daemon-free: the REAL `synap` unpacked the way install.sh lays a host out
# (<dir>/synap + <dir>/deploy, /usr/local/bin/synap a link to <dir>/synap),
# run from / with no SYNAP_DEPLOY_DIR. `synap units install` on a host with no
# systemd prints the heal cron line, which names the deploy dir it resolved.
#   A. through the PATH link, from /: the dir beside the real engine.
#   B. an engine with no installed pod beside it: the dir synap-heal.service
#      recorded (Environment=SYNAP_DEPLOY_DIR=…).
#   C. neither: install.sh's default (/opt/synap/deploy; SYNAP_DEFAULT_DEPLOY_DIR).
#   D. none of them installed (no .env): still "Not in Synap installation
#      directory" — a bare checkout is never picked.
#   E. the cwd still wins over every fallback.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(cd "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }

mkdir -p "$TMP/bin"   # no $TMP/no-systemd: a missing run dir = a host without systemd
printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/bin/docker"
printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/bin/systemctl"
chmod +x "$TMP/bin/docker" "$TMP/bin/systemctl"

# <dir> [installed] — a bundle as install.sh unpacks it; "installed" adds the .env
bundle() {
  mkdir -p "$1/deploy"
  cp "$HERE/synap" "$1/synap"; chmod +x "$1/synap"
  cp "$HERE/deploy/"*.sh "$HERE/deploy/docker-compose.yml" "$HERE/deploy/env.schema" "$1/deploy/"
  cp -R "$HERE/deploy/systemd" "$1/deploy/systemd"
  [ "${2:-}" = installed ] && printf 'DOMAIN=pod.example.com\nCOMPOSE_PROJECT_NAME=synap-backend\n' > "$1/deploy/.env"
  return 0
}
# <engine> [env…] — `synap units install` from /, as a person at a shell would
run_from_root() {
  local engine="$1"; shift
  ( cd / && env -u SYNAP_DEPLOY_DIR PATH="$TMP/bin:$PATH" SYNAP_SYSTEMD_RUN_DIR="$TMP/no-systemd" \
      SYNAP_SYSTEMD_DIR="${UNITS:-$TMP/units-none}" SYNAP_DEFAULT_DEPLOY_DIR="${DEFAULT_DIR:-$TMP/nowhere}" "$@" \
      bash "$engine" units install ) >"$TMP/out" 2>&1 </dev/null
}
cron_dir() { sed -n 's/^.*root SYNAP_DEPLOY_DIR=\([^ ]*\) .* heal.*$/\1/p' "$TMP/out" | head -1; }

# A. /usr/local/bin/synap → <dir>/synap, run from /
bundle "$TMP/opt/synap" installed
ln -s "$TMP/opt/synap/synap" "$TMP/bin/synap"
( cd / && env -u SYNAP_DEPLOY_DIR PATH="$TMP/bin:$PATH" SYNAP_SYSTEMD_RUN_DIR="$TMP/no-systemd" \
    SYNAP_SYSTEMD_DIR="$TMP/units-none" SYNAP_DEFAULT_DEPLOY_DIR="$TMP/nowhere" synap units install ) >"$TMP/out" 2>&1 </dev/null; rc=$?
[ "$rc" = 0 ] && ! grep -q "Not in Synap installation directory" "$TMP/out" && [ "$(cron_dir)" = "$TMP/opt/synap/deploy" ] \
  && ok "A: from /, through the PATH link: the deploy dir beside the real engine ($(cron_dir))" \
  || { bad "A: rc=$rc dir=$(cron_dir) — $(tail -3 "$TMP/out")"; }

# B. an engine with no installed pod beside it: the dir the heal unit recorded
bundle "$TMP/elsewhere"
bundle "$TMP/srv/pod" installed
mkdir -p "$TMP/units-rec"
printf '[Service]\nType=oneshot\nEnvironment=SYNAP_DEPLOY_DIR=%s\nExecStart=/x heal\n' "$TMP/srv/pod/deploy" > "$TMP/units-rec/synap-heal.service"
UNITS="$TMP/units-rec" run_from_root "$TMP/elsewhere/synap"; rc=$?
[ "$rc" = 0 ] && [ "$(cron_dir)" = "$TMP/srv/pod/deploy" ] \
  && ok "B: no installed pod beside the engine: the dir synap-heal.service recorded" || bad "B: rc=$rc dir=$(cron_dir) — $(tail -3 "$TMP/out")"

# C. nothing beside it, nothing recorded: install.sh's default dir
bundle "$TMP/default/synap" installed
DEFAULT_DIR="$TMP/default/synap/deploy" run_from_root "$TMP/elsewhere/synap"; rc=$?
[ "$rc" = 0 ] && [ "$(cron_dir)" = "$TMP/default/synap/deploy" ] \
  && ok "C: nothing beside it or recorded: the default /opt/synap/deploy" || bad "C: rc=$rc dir=$(cron_dir) — $(tail -3 "$TMP/out")"

# D. no installed pod anywhere (the bare bundle has no .env): still refused
run_from_root "$TMP/elsewhere/synap"; rc=$?
[ "$rc" != 0 ] && grep -q "Not in Synap installation directory" "$TMP/out" && [ -z "$(cron_dir)" ] && [ ! -d "$TMP/elsewhere/deploy/state" ] \
  && ok "D: no installed pod: 'Not in Synap installation directory', nothing written (a bare checkout is never picked)" || bad "D: rc=$rc — $(tail -3 "$TMP/out")"

# E. the cwd still decides first
( cd "$TMP/srv/pod/deploy" && env -u SYNAP_DEPLOY_DIR PATH="$TMP/bin:$PATH" SYNAP_SYSTEMD_RUN_DIR="$TMP/no-systemd" \
    SYNAP_SYSTEMD_DIR="$TMP/units-none" SYNAP_DEFAULT_DEPLOY_DIR="$TMP/default/synap/deploy" synap units install ) >"$TMP/out" 2>&1 </dev/null; rc=$?
[ "$rc" = 0 ] && [ "$(cron_dir)" = "$TMP/srv/pod/deploy" ] \
  && ok "E: run inside a deploy dir, that dir wins over the fallbacks" || bad "E: rc=$rc dir=$(cron_dir) — $(tail -3 "$TMP/out")"

exit $fail
