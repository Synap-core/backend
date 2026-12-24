#!/usr/bin/env bash
# A person's `synap update` survives the terminal that started it (finding
# 454a7fc9). On 30 Nov 2026 an update started over SSH held the update lock for
# 5 h 30: the computer at the other end stopped reading, so the update blocked
# writing to its terminal and never ended (17 Nov: the same). Now an update
# started from a terminal runs in its own session with its output in
# deploy/state/runs/update-*.log, and the terminal only follows that log.
#
#   stall   a terminal nobody reads: the update still ends, its output is in the
#           log, the lock is free
#   ctrl-c  Ctrl-C on a read terminal stops the watching, not the update
#   follow  `synap update --follow` shows the ended update and its exit code
#   pipe    output that is not a terminal (an agent, the unit) runs in the
#           foreground as before: no run log
#   stuck   the lock message names a holder stuck writing to its terminal
#           (an operation still run in the foreground, `synap rebuild`)
#
# Daemon-free: the REAL `synap`, a fake `docker` and `curl` on PATH, and a
# pseudo-terminal from python3's pty module. The fake docker or curl prints
# 2 MB once the update lock is held, on output that reaches the person, far more
# than a terminal buffers: an update writing to the stalled terminal blocks
# where the real one did (there, a `docker build` on 30 Nov). Needs
# Linux (util-linux setsid -w and flock, GNU tail --pid, /proc): skipped elsewhere.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

if ! { setsid -w true && tail --pid=1 -n 0 /dev/null && command -v flock && command -v python3 && [ -r /proc/self/syscall ]; } >/dev/null 2>&1; then
  echo "skip - needs Linux: setsid -w, GNU tail --pid, flock, python3, /proc (CI runs it)"
  rm -rf "$TMP"; exit 0
fi

REPO="$TMP/repo"; DEPLOY="$REPO/deploy"
mkdir -p "$TMP/bin" "$DEPLOY"
cp "$HERE/synap" "$REPO/synap"
cp "$HERE/deploy/"*.sh "$HERE/deploy/env.schema" "$DEPLOY/"
printf 'services:\n  postgres:\n    image: x\n' > "$DEPLOY/docker-compose.yml"

# loud: what a step that writes a lot does (a docker build, a download that
# fails loudly). While the update lock is held (taken by `synap update` or
# `synap rebuild`, never before), once, on the first call whose stderr reaches
# a person (a terminal or a log file; not /dev/null, not a pipe the engine
# captures): sleep FAKE_SLEEP seconds, then print 2 MB to stderr.
cat > "$TMP/bin/loud" <<'L'
#!/usr/bin/env bash
grep -qE '^synap (update|rebuild)' "$FAKE_DEPLOY/state/update.lock" 2>/dev/null || exit 0
flock -n "$FAKE_DEPLOY/state/update.lock" true 2>/dev/null && exit 0
err="$(readlink "/proc/$$/fd/2" 2>/dev/null)"
case "$err" in /dev/null|pipe:*|socket:*|"") exit 0 ;; esac
[ -e "$FAKE_LOG.spammed" ] && exit 0
: > "$FAKE_LOG.spammed"
[ -n "${FAKE_SLEEP:-}" ] && sleep "$FAKE_SLEEP"
head -c 2097152 /dev/zero | tr '\0' x >&2   # tr inherits the lock's fd 9: a holder too
echo >&2
L
# Fake docker and curl: log each call, then `loud`. The engine runs `curl -fsSL`
# for the release manifest with its stderr on the person's output (_ue_fetch),
# while it holds the lock; `synap rebuild` runs `docker compose build` likewise.
cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
"$(dirname "$0")/loud"
exit 0
D
cat > "$TMP/bin/curl" <<'C'
#!/usr/bin/env bash
echo "curl $*" >> "$FAKE_LOG"
"$(dirname "$0")/loud"
echo "curl: (22) The requested URL returned error: 404 (fake)" >&2
exit 22
C
chmod +x "$TMP/bin/loud" "$TMP/bin/docker" "$TMP/bin/curl"

# pty-run.py <stall|drain> <out> <sigint-after-s> <hold-s> <pidfile> <cmd...>
# Runs <cmd> on a new pseudo-terminal. stall: nobody ever reads it (a computer
# gone to sleep). drain: its output is read into <out>. sigint-after > 0 sends
# SIGINT to the terminal's foreground process group, as Ctrl-C does.
cat > "$TMP/pty-run.py" <<'P'
import os, pty, select, signal, sys, time
mode, out, sigint_after, hold, pidfile = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
pid, fd = pty.fork()
if pid == 0:
    # A terminal session starts with default signal handling. A shell runs
    # its background commands (`&`, no job control) with SIGINT/SIGQUIT
    # ignored, and a signal ignored at a shell's start cannot be trapped.
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGQUIT, signal.SIG_DFL)
    os.execvp(sys.argv[6], sys.argv[6:])
with open(pidfile, "w") as f:
    f.write(str(pid))
start = time.time(); sent = False
with open(out, "ab", buffering=0) as o:
    while time.time() - start < hold:
        if sigint_after > 0 and not sent and time.time() - start >= sigint_after:
            os.killpg(os.tcgetpgrp(fd), signal.SIGINT); sent = True
        if mode == "drain":
            r, _, _ = select.select([fd], [], [], 0.1)
            if r:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                o.write(data)
        else:
            time.sleep(0.1)
P

PTY_PID=""
kill_tree() { # every process left by a scenario: its pty session and a run's engine
  [ -n "$PTY_PID" ] && kill "$PTY_PID" 2>/dev/null
  # a run's engine leads its own session: kill its whole process group
  local p; for p in "$DEPLOY"/state/runs/*.pid; do [ -f "$p" ] && kill -- -"$(cat "$p")" 2>/dev/null; done
  [ -s "$TMP/child.pid" ] && kill -- -"$(cat "$TMP/child.pid")" 2>/dev/null
  PTY_PID=""; sleep 0.3
}
cleanup() { kill_tree; rm -rf "$TMP"; }
trap cleanup EXIT

reset_deploy() {
  kill_tree
  rm -rf "$DEPLOY/state" "$TMP/child.pid" "$TMP/fake.log" "$TMP/fake.log.spammed" "$TMP/tty.out"
  cat > "$DEPLOY/.env" <<E
POSTGRES_PASSWORD=p
JWT_SECRET=j
KRATOS_SECRETS_COOKIE=k
SYNAP_SERVICE_ENCRYPTION_KEY=$(printf 'e%.0s' $(seq 1 64))
COMPOSE_PROJECT_NAME=synap-backend
E
  : > "$TMP/fake.log"
}
on_pty() { # <stall|drain> <sigint-after> <hold> <synap args...>  (background; PTY_PID)
  local mode="$1" sig="$2" hold="$3"; shift 3
  ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" FAKE_LOG="$TMP/fake.log" FAKE_DEPLOY="$DEPLOY" \
      python3 -I "$TMP/pty-run.py" "$mode" "$TMP/tty.out" "$sig" "$hold" "$TMP/child.pid" bash "$REPO/synap" "$@" ) </dev/null &
  PTY_PID=$!
}
piped() { # <out> <synap args...>  — output to a file, as an agent or the unit runs it
  local out="$1"; shift
  ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" FAKE_LOG="$TMP/fake.log" FAKE_DEPLOY="$DEPLOY" timeout -k 5 60 bash "$REPO/synap" "$@" ) </dev/null >"$out" 2>&1
}
lock_free() { flock -n "$DEPLOY/state/update.lock" true 2>/dev/null; }
run_log() { readlink -f "$DEPLOY/state/runs/update-latest.log" 2>/dev/null; }
wait_for() { # <seconds> <command...>
  local i; for i in $(seq 1 $(($1 * 10))); do "${@:2}" && return 0; sleep 0.1; done; return 1
}
rc_written() { local l; l="$(run_log)"; [ -n "$l" ] && [ -s "$l.rc" ]; }

# ── stall: a terminal nobody reads ───────────────────────────────────────────
reset_deploy
on_pty stall 0 40 update
if wait_for 25 rc_written; then
  ok "stall: the update ended although its terminal never read a byte"
else
  bad "stall: no ended update after 25 s (lock: $(cat "$DEPLOY/state/update.lock" 2>/dev/null); spammed: $([ -e "$TMP/fake.log.spammed" ] && echo yes || echo no))"
fi
grep -q '^synap update pid=' "$DEPLOY/state/update.lock" 2>/dev/null && [ -e "$TMP/fake.log.spammed" ] \
  && ok "stall: the update took the lock and wrote its 2 MB while holding it" \
  || bad "stall: the scenario did not reach the locked write (lock: $(cat "$DEPLOY/state/update.lock" 2>/dev/null))"
lock_free && ok "stall: the update lock is free" || bad "stall: the update lock is still held"
log="$(run_log)"
[ -n "$log" ] && [ "$(wc -c < "$log")" -gt 2000000 ] \
  && ok "stall: the update's output is in its run log ($(basename "$log"))" \
  || bad "stall: run log missing or short: ${log:-none}"

# ── ctrl-c: stops the watching, never the update ─────────────────────────────
reset_deploy
FAKE_SLEEP=6 on_pty drain 2 30 update
if wait_for 5 grep -qs "Stopped watching" "$TMP/tty.out"; then
  ok "ctrl-c: the terminal says it stopped watching"
else
  bad "ctrl-c: no 'Stopped watching' on the terminal: $(tr -d '\r' < "$TMP/tty.out" | tail -3)"
fi
epid="$(cat "$(run_log).pid" 2>/dev/null || true)"
[ -n "$epid" ] && kill -0 "$epid" 2>/dev/null && ! lock_free \
  && ok "ctrl-c: the update still runs and holds the lock after Ctrl-C" \
  || bad "ctrl-c: the update did not survive Ctrl-C (pid ${epid:-none})"
wait_for 20 rc_written && lock_free && [ -e "$TMP/fake.log.spammed" ] \
  && ok "ctrl-c: the update then ends on its own and frees the lock" \
  || bad "ctrl-c: the update never ended after Ctrl-C"

# ── follow: the ended update and its exit code ───────────────────────────────
piped "$TMP/follow.out" update --follow; rc=$?
erc="$(cat "$(run_log).rc" 2>/dev/null)"
[ "$rc" = 0 ] && grep -q "That update has ended (exit ${erc})" "$TMP/follow.out" && grep -q xxxxxxxx "$TMP/follow.out" \
  && ok "follow: --follow prints the ended update's log and exit code ($erc)" \
  || bad "follow: rc=$rc out=$(tail -2 "$TMP/follow.out")"

# ── pipe: output that is not a terminal runs in the foreground, as before ────
reset_deploy
piped "$TMP/pipe.out" update
[ ! -e "$DEPLOY/state/runs" ] && grep -q xxxxxxxx "$TMP/pipe.out" \
  && ok "pipe: an update whose output is not a terminal runs in the foreground (no run log)" \
  || bad "pipe: runs=$(ls "$DEPLOY/state/runs" 2>/dev/null | tr '\n' ' ')"

# ── stuck: the lock names a holder stuck writing to its terminal ─────────────
# `synap rebuild` still runs in the foreground: its docker child blocks writing
# to the unread terminal and holds the lock (fd 9) with its waiting parent.
reset_deploy
on_pty stall 0 40 rebuild pod-agent
wait_for 10 test -e "$TMP/fake.log.spammed" || bad "stuck: the rebuild never reached its locked write"
sleep 1
# The detector reads /proc/<pid>/syscall of a process that is not its own
# child. With kernel.yama.ptrace_scope >= 1 (Ubuntu, GitHub's runners) only
# root may (on a pod, synap runs as root): measure it from here, as synap would.
lockf="$(readlink -f "$DEPLOY/state/update.lock")"; readable=0
for fdl in /proc/[0-9]*/fd/9; do
  [ "$(readlink -f "$fdl" 2>/dev/null)" = "$lockf" ] || continue
  p="${fdl#/proc/}"; p="${p%%/*}"
  cat "/proc/$p/syscall" >/dev/null 2>&1 && { readable=1; break; }
done
if [ "$readable" = 1 ]; then
  piped "$TMP/stuck.out" update; rc=$?
  holder="$(sed -n 's/.*kill \([0-9][0-9]*\).*/\1/p' "$TMP/stuck.out" | head -1)"
  [ "$rc" != 0 ] && grep -q "stuck writing to its terminal" "$TMP/stuck.out" && grep -q "blocked writing to /dev/pts/" "$TMP/stuck.out" \
    && [ -n "$holder" ] && [ "$(readlink -f "/proc/$holder/fd/9" 2>/dev/null)" = "$lockf" ] \
    && ok "stuck: the refusal names the stalled terminal and a process that holds the lock (pid $holder)" \
    || bad "stuck: rc=$rc: $(head -4 "$TMP/stuck.out")"
  grep -q "wait for it to finish" "$TMP/stuck.out" && bad "stuck: still tells the person to wait" || ok "stuck: does not say to wait for it"
else
  echo "skip - stuck: /proc/<pid>/syscall of the lock holders is unreadable here (kernel.yama.ptrace_scope; not root): the message falls back to the generic one (the devbox runs this check)"
fi

exit $fail
