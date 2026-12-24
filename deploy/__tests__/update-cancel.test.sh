#!/usr/bin/env bash
# Tripwire: a person can always tell what `synap update` is doing, stop it, and
# cannot start one by typo.
#
# 3 Dec 2026, perso: a from-source build ran 34 min and starved the pod. The
# person wanted `synap update --release fast`, typed `synap update help`: `help`
# was read as a release id, a background run was DETACHED, and only then did the
# lock refuse it, with "wait for it to finish" and no way to stop the holder.
#
#   args      a bare word that is no release id, an unknown option, `--release`
#             without a value: refused (rc 2) before anything detaches, locks or
#             builds. `help` prints the usage and never waits for a lock.
#   status    --status says whether an update runs, its phase, and whether it may
#             be stopped; a stale run file or a recycled pid is no run.
#   cancel    --cancel stops a run in a SAFE phase, and refuses once the release
#             is being applied (a stop is then a rollback); it never kills a pid
#             that is not a synap process.
#   replace   --replace = --cancel, then run; refused (and nothing started) while
#             the release is being applied.
#   lock      the lock-busy message names the phase and the way out; without a run
#             file it keeps the old "wait for it" text.
#
# The engine side (the phase the engine reports, --cancel mid-build, the memory
# guard) is update-engine.test.sh's: scenarios cancelbuild, phases, mem*.
#
# Daemon-free: the REAL `synap` script and a fake `docker`. Fake engines are
# `sleep` processes whose argv[0] says synap (`exec -a`), like the real engine's
# command line does.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

REPO="$TMP/repo"; DEPLOY="$REPO/deploy"; STATE="$DEPLOY/state"
mkdir -p "$TMP/bin" "$DEPLOY" "$STATE"
cp "$HERE/synap" "$REPO/synap"
cp "$HERE/deploy/ensure-ory-databases.sh" "$HERE/deploy/pgdata-safety.sh" "$HERE/deploy/update-lock.sh" "$HERE/deploy/env-config.sh" "$HERE/deploy/env.schema" "$DEPLOY/"
printf 'services:\n  postgres:\n    image: x\n' > "$DEPLOY/docker-compose.yml"
cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "${FAKE_LOG:-/dev/null}"
exit 0
D
chmod +x "$TMP/bin/docker"

PIDS=""
cleanup() { for p in $PIDS; do kill "$p" 2>/dev/null; done; rm -rf "$TMP"; }
trap cleanup EXIT

synap() { # <synap args...> — stdout+stderr, rc kept
  ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" COMPOSE_PROJECT_NAME=synap-backend \
      SYNAP_CANCEL_WAIT_SEC=10 FAKE_LOG="$TMP/docker.log" bash "$REPO/synap" "$@" 2>&1 ) </dev/null
}
fake_engine() { # → sets ENGINE_PID: a live process whose command line says `synap update`
  ( exec -a "synap update --from-source" sleep 120 ) &
  ENGINE_PID=$!; PIDS="$PIDS $ENGINE_PID"
  sleep 0.2
}
run_file() { # <pid> <phase> <safe>
  printf 'pid=%s\nmode=source\nphase=%s\nsafe=%s\nsince=2026-12-03T11:25:00Z\nphase_since=2026-12-03T11:26:00Z\nlog=%s/runs/update-x.log\n' \
    "$1" "$2" "$3" "$STATE" > "$STATE/update-run"
}
alive() { kill -0 "$1" 2>/dev/null && [ "$(sed -n 's/^.*) \([A-Za-z]\) .*/\1/p' "/proc/$1/stat" 2>/dev/null)" != Z ]; }
no_run_started() { [ ! -d "$STATE/runs" ] || [ -z "$(ls -A "$STATE/runs" 2>/dev/null)" ]; }

# ── args: the check itself, derived from the real function ───────────────────
# The function is cut out of the real script by name, so the test cannot drift
# from what ships.
eval "$(sed -n '/^_synap_update_check_args()/,/^}/p' "$HERE/synap")"
type _synap_update_check_args >/dev/null 2>&1 && ok "args: the real _synap_update_check_args was extracted" || { bad "args: function not found in synap"; exit 1; }

accepted=0
for argv in "--release fast" "--release stable" "--release main-abcdef1" "--release v1.2.3" "-r fast" "-v v1.2.3" "--version 1.2.3-rc.1" \
            "fast" "stable" "latest" "main-1234567" "v1.2.3" "1.2.3" "--from-source" "--from-source --dev-host" "--unattended" \
            "--release fast --force" "--release main-1234567 --allow-older-or-same-commit" "--follow" "--status" "--cancel" "--replace" "--help" "-h" \
            "--build" "--local" "--insecure-skip-verify" "--from-image" "--release fast --no-smoke"; do
  # shellcheck disable=SC2086  # the words are the point
  _synap_update_check_args $argv >/dev/null 2>&1; rc=$?
  if [ "$rc" = 0 ]; then accepted=$((accepted + 1)); else bad "args: '$argv' is a real way to call synap update and was refused (rc $rc)"; fi
done
[ "$accepted" -ge 28 ] && ok "args: all $accepted real forms (callers, usage, channels, ids) are accepted" || bad "args: only $accepted accepted (the sample shrank?)"

refused=0
for argv in "bogus" "hepl" "--bogus" "--release" "--release --force" "-r" "fast-now" "main-xyz" "v1.2" "latest!" "--release=fast"; do
  # shellcheck disable=SC2086
  _synap_update_check_args $argv >/dev/null 2>&1; rc=$?
  if [ "$rc" = 2 ]; then refused=$((refused + 1)); else bad "args: '$argv' should be refused (rc 2), got rc $rc"; fi
done
[ "$refused" = 11 ] && ok "args: $refused typos and half-options are refused with rc 2" || bad "args: $refused/11 refused"
_synap_update_check_args help >/dev/null 2>&1; [ "$?" = 3 ] && ok "args: the bare word help answers 3 (print the usage)" || bad "args: help did not answer 3"
_synap_update_check_args --from-source help >/dev/null 2>&1; [ "$?" = 3 ] && ok "args: help is the usage wherever it stands" || bad "args: --from-source help did not answer 3"

# ── args: the real script, end to end ────────────────────────────────────────
out="$(synap update help)"; rc=$?
[ "$rc" = 0 ] && grep -q "synap update \[--release" <<<"$out" && grep -q -- "--cancel" <<<"$out" && no_run_started \
  && ok "help: 'synap update help' prints the usage (with --cancel), starts nothing" || { bad "help: rc=$rc out=$out"; }
out="$(synap update bogus)"; rc=$?
[ "$rc" = 2 ] && grep -q "'bogus' is not a release id" <<<"$out" && grep -q "Nothing was started" <<<"$out" && no_run_started && [ ! -e "$STATE/update.lock" ] && [ ! -d "$STATE/update.lock.d" ] \
  && ok "bogus: refused with rc 2, nothing detached, no lock taken" || { bad "bogus: rc=$rc out=$out"; }
out="$(synap update --release)"; rc=$?
[ "$rc" = 2 ] && grep -q -- "--release needs a release id" <<<"$out" && ok "release: '--release' alone is refused" || bad "release: rc=$rc out=$out"

# `help` must never wait for the lock: that was half of the bug (the other half was
# the detach). Hold the lock (mkdir implementation, a live holder) and ask for help.
fake_engine; HOLD="$ENGINE_PID"
mkdir -p "$STATE/update.lock.d"; echo "synap update pid=$HOLD since=2026-12-03T11:25:00Z" > "$STATE/update.lock.d/owner"
out="$(SYNAP_LOCK_IMPL=mkdir synap update help)"; rc=$?
[ "$rc" = 0 ] && grep -q "synap update \[--release" <<<"$out" && ! grep -q "Another Synap pod operation" <<<"$out" \
  && ok "help: the usage prints while another update holds the lock" || bad "help: with the lock held rc=$rc out=$out"
out="$(SYNAP_LOCK_IMPL=mkdir synap update --help)"; rc=$?
[ "$rc" = 0 ] && ! grep -q "Another Synap pod operation" <<<"$out" && ok "help: --help does not wait for the lock either" || bad "help: --help with the lock held rc=$rc"

# ── lock: the busy message says what holds it and the way out ────────────────
rm -f "$STATE/update-run"
out="$(SYNAP_LOCK_IMPL=mkdir synap update --release fast)"; rc=$?
[ "$rc" = 1 ] && grep -q "wait for it to finish" <<<"$out" && ! grep -q -- "--cancel" <<<"$out" \
  && ok "lock: with no run file the old message stays (wait for it)" || bad "lock: no run file rc=$rc out=$out"
run_file "$HOLD" build 1
out="$(SYNAP_LOCK_IMPL=mkdir synap update --release fast)"; rc=$?
[ "$rc" = 1 ] && grep -q "'build' phase since 2026-12-03T11:26:00Z" <<<"$out" && grep -q "synap update --cancel" <<<"$out" \
  && grep -q -- "--replace" <<<"$out" && grep -q "synap update --follow" <<<"$out" && ! grep -q "wait for it to finish" <<<"$out" \
  && ok "lock: a safe run is named by phase, with --cancel, --replace and --follow" || bad "lock: safe run rc=$rc out=$out"
run_file "$HOLD" apply 0
out="$(SYNAP_LOCK_IMPL=mkdir synap update --release fast)"; rc=$?
[ "$rc" = 1 ] && grep -q "'apply' phase" <<<"$out" && grep -q "cannot be stopped safely" <<<"$out" && ! grep -q "synap update --cancel" <<<"$out" \
  && ok "lock: a run that is applying says it cannot be stopped, and offers no --cancel" || bad "lock: applying run rc=$rc out=$out"
rm -rf "$STATE/update.lock.d"

# ── status ───────────────────────────────────────────────────────────────────
rm -f "$STATE/update-run"
out="$(synap update --status)"; rc=$?
[ "$rc" = 0 ] && grep -q "No update is running" <<<"$out" && ok "status: no run file → no update is running" || bad "status: rc=$rc out=$out"
run_file "$HOLD" build 1
out="$(synap update --status)"
grep -q "An update is running (pid $HOLD): source" <<<"$out" && grep -q "Phase: build, since 2026-12-03T11:26:00Z" <<<"$out" && grep -q "Stoppable: yes" <<<"$out" \
  && ok "status: a safe run reports pid, phase and 'Stoppable: yes'" || bad "status: out=$out"
run_file "$HOLD" apply 0
out="$(synap update --status)"
grep -q "Phase: apply" <<<"$out" && grep -q "Stoppable: no" <<<"$out" && ok "status: an applying run reports 'Stoppable: no'" || bad "status: apply out=$out"
# stale: a run file whose pid is gone is no run
( exec sleep 0 ) & GONE=$!; wait "$GONE" 2>/dev/null
run_file "$GONE" build 1
out="$(synap update --status)"; grep -q "No update is running" <<<"$out" && ok "status: a stale run file (pid gone) is no run" || bad "status: stale out=$out"

# ── cancel ───────────────────────────────────────────────────────────────────
# applying → refused, the process lives. (The control for the safe case below:
# the same call, the same process, only `safe` differs.)
run_file "$HOLD" apply 0
out="$(synap update --cancel)"; rc=$?
[ "$rc" = 1 ] && grep -q "applying the release" <<<"$out" && alive "$HOLD" \
  && ok "cancel: refused while the release is being applied, and the engine still runs" || bad "cancel: apply rc=$rc alive=$(alive "$HOLD" && echo y || echo n) out=$out"
# recycled pid: alive, but not a synap process → no run, and it is NOT killed
( exec -a unrelated-daemon sleep 120 ) & OTHER=$!; PIDS="$PIDS $OTHER"; sleep 0.2
run_file "$OTHER" build 1
out="$(synap update --cancel)"; rc=$?
[ "$rc" = 0 ] && grep -q "No update is running" <<<"$out" && alive "$OTHER" \
  && ok "cancel: a recycled pid that is no synap process is never killed" || bad "cancel: recycled pid rc=$rc alive=$(alive "$OTHER" && echo y || echo n) out=$out"
# safe → the engine is stopped
run_file "$HOLD" build 1
out="$(synap update --cancel)"; rc=$?
[ "$rc" = 0 ] && grep -q "The update stopped" <<<"$out" && ! alive "$HOLD" \
  && ok "cancel: a run in a safe phase is stopped" || bad "cancel: safe rc=$rc alive=$(alive "$HOLD" && echo y || echo n) out=$out"

# ── replace ──────────────────────────────────────────────────────────────────
fake_engine; HOLD="$ENGINE_PID"
run_file "$HOLD" apply 0
out="$(synap update --release fast --replace)"; rc=$?
[ "$rc" = 1 ] && alive "$HOLD" && no_run_started && grep -q "applying the release" <<<"$out" \
  && ok "replace: refused while applying; the engine lives and nothing new was started" || bad "replace: apply rc=$rc out=$out"
run_file "$HOLD" pull 1
out="$(synap update --release fast --replace)"; rc=$?
# The replacement itself fails here (no pod, no .env): what matters is that the old
# run was stopped first, that the new engine ran far enough to record an outcome,
# and that --replace was not handed to it as if it were a release id.
! alive "$HOLD" && grep -q "Stopping the update (pid $HOLD, 'pull' phase)" <<<"$out" && ! grep -q "'--replace'" <<<"$out" \
  && ok "replace: a run in a safe phase is stopped first, and --replace is not passed on as a release id" || bad "replace: safe rc=$rc alive=$(alive "$HOLD" && echo y || echo n) out=$out"
if command -v jq >/dev/null 2>&1; then
  [ -s "$STATE/last-update.json" ] && ok "replace: the new run started and recorded an outcome (last-update.json)" || bad "replace: the replacement never ran: out=$out"
fi

echo
[ "$fail" = 0 ] && echo "update-cancel: all passed" || echo "update-cancel: FAILED"
exit "$fail"
