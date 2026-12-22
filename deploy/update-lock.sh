#!/bin/sh
# ============================================================================
# Update lock — ONE pod-mutating operation at a time (POSIX sh, sourced)
# ============================================================================
# WHY: `synap update`, eve, the update unit and an operator could all
# run an install/update/rebuild/reset/restore against the same deploy dir at
# the same time — two migrations, two canary swaps, a reset racing an update.
# Nothing serialised them (update-door plan 2026-10-04, §1 contradiction 7).
#
# Sourced by `synap` (install/update/rebuild/reset/restore). The lock lives
# at <deploy_dir>/state/update.lock; a
# second invocation fails FAST with the holder's identity — it never waits,
# so an automation retry cannot queue a stale update behind a live one.
# The one exception waits a BOUNDED time: a compose request (pod-agent's
# `host_compose`) has already been taken from its queue and a person or the CP
# is waiting on its outcome, so failing it because an update is mid-way would
# only make them send it again (the pgdata_restore backup lock waits the same way).
#
#   synap_update_lock <deploy_dir> <operation> [wait-seconds]   # 0 = held, 1 = busy/failed
#
# Implementation: `flock -n` on fd 9 (util-linux; every pod host). The kernel
# releases it when the process — and every child holding fd 9 — exits, so it
# can never go stale. Hosts without flock (macOS dev installs) fall back to an
# atomic `mkdir` lock whose owner pid is checked for liveness.
# SYNAP_LOCK_IMPL=mkdir forces the fallback (tests exercise both on Linux).
# ============================================================================

_synap_lock_busy() { # <operation> <owner text> [mkdir lock dir] [flock file]
    # A flock is held by every process that inherited fd 9, not only the one
    # that took it: a `synap update` stopped mid-build leaves its `docker build`
    # holding the lock, and the owner text names a pid that is gone (27 Oct:
    # the person could not tell what to stop). When that pid is gone, name the
    # processes still holding the lock, with the command that stops them.
    _slb_pid="$(printf '%s' "${2:-}" | sed -n 's/.* pid=\([0-9][0-9]*\).*/\1/p')"
    if [ -n "${4:-}" ] && [ -n "$_slb_pid" ] && ! _synap_pid_alive "$_slb_pid"; then
        _slb_left="$(_synap_lock_holders "$4")"
        if [ -n "$_slb_left" ]; then
            echo "❌ The update lock is held by processes left over from a stopped operation." >&2
            echo "   The operation that took it (${2}) is gone; what it started still holds the lock:" >&2
            printf '%s\n' "$_slb_left" | sed 's/^/     /' >&2
            echo "   Stop them, then re-run '${1}':  kill $(printf '%s\n' "$_slb_left" | cut -d' ' -f1 | tr '\n' ' ')" >&2
            return 0
        fi
    fi
    # A live holder blocked writing to a terminal that stopped reading never
    # finishes; "wait for it" would be wrong (finding 454a7fc9: 5 h 30 on 30 Nov).
    _slb_stuck=""
    for _slb_p in $_slb_pid $( [ -n "${4:-}" ] && _synap_lock_holders "$4" | cut -d' ' -f1 ); do
        _slb_tty="$(_synap_pid_tty_stall "$_slb_p")" && { _slb_stuck="$_slb_p"; break; }
    done
    if [ -n "$_slb_stuck" ]; then
        echo "❌ The update lock is held by a pod operation that is stuck writing to its terminal." >&2
        echo "   Holder: ${2:-unknown}" >&2
        echo "   pid ${_slb_stuck} is blocked writing to ${_slb_tty}, a terminal that stopped reading (an SSH session whose computer went to sleep, or output paused with Ctrl-S). It will not finish on its own." >&2
        echo "   Resume that terminal (wake it, or press Ctrl-Q in it); if it is gone, stop the operation, then re-run '${1}':  kill ${_slb_stuck}" >&2
        return 0
    fi
    echo "❌ Another Synap pod operation is already running against this deploy dir." >&2
    echo "   Holder: ${2:-unknown}" >&2
    # The holder is an update that says what it is doing: name the phase and the
    # ways out, instead of only "wait" (3 Dec 2026).
    _slb_sd="$(dirname "${4:-${3:-}}")"
    if [ -n "${4:-}${3:-}" ] && _synap_update_run_read "$_slb_sd" && [ "$_sur_pid" = "$_slb_pid" ]; then
        echo "   It is ${_sur_mode:-an} update, in its '${_sur_phase}' phase since ${_sur_phase_since:-?} (started ${_sur_since:-?})." >&2
        echo "   Refusing to start '${1}' concurrently." >&2
        if [ "$_sur_safe" = 1 ]; then
            echo "   Stop it (nothing has been changed on the pod yet):  synap update --cancel" >&2
            echo "   Or replace it with what you meant to run:           synap update <your options> --replace" >&2
        else
            echo "   It is applying the release, so it cannot be stopped safely: it rolls back by itself if it fails." >&2
        fi
        echo "   Watch it:  synap update --follow${_sur_log:+   (log: ${_sur_log})}" >&2
    else
        echo "   Refusing to start '${1}' concurrently — wait for it to finish, then re-run." >&2
    fi
    [ -n "${3:-}" ] && echo "   If no synap / eve process is running, remove ${3} and re-run." >&2
    return 0
}

# 0 when <pid> runs. A zombie has exited (only its parent has not reaped it),
# so it does not count; kill -0 alone says it lives.
_synap_pid_alive() {
    if [ -r "/proc/$1/stat" ]; then
        [ "$(sed -n 's/^.*) \([A-Za-z]\) .*/\1/p' "/proc/$1/stat" 2>/dev/null)" != Z ]
        return
    fi
    [ -d /proc/self ] && return 1
    kill -0 "$1" 2>/dev/null || ps -p "$1" >/dev/null 2>&1
}

# The run of the ONE update engine, so a person who meets its lock can tell what
# holds it and whether it may be stopped (3 Dec 2026: `synap update help` hit a
# from-source build's lock and nothing said how to stop it). The engine writes
# <state>/update-run (key=value, `synap` _ue_phase) at every phase and removes it
# when it records an outcome. Sets _sur_pid _sur_mode _sur_phase _sur_safe
# _sur_since _sur_phase_since _sur_log. 0 = a live run; 1 = none (a file whose
# pid is gone is stale, never a run). safe=1 means nothing has been changed on the
# pod yet: stopping the run changes nothing. Once the release is being applied it
# is 0, and the engine rolls back by itself on a failure.
_synap_update_run_read() { # <state dir>
    _sur_f="$1/update-run"
    _sur_pid=""; _sur_mode=""; _sur_phase=""; _sur_safe=0; _sur_since=""; _sur_phase_since=""; _sur_log=""
    [ -r "$_sur_f" ] || return 1
    while IFS='=' read -r _sur_k _sur_v; do
        case "$_sur_k" in
            pid) _sur_pid="$_sur_v" ;;
            mode) _sur_mode="$_sur_v" ;;
            phase) _sur_phase="$_sur_v" ;;
            safe) _sur_safe="$_sur_v" ;;
            since) _sur_since="$_sur_v" ;;
            phase_since) _sur_phase_since="$_sur_v" ;;
            log) _sur_log="$_sur_v" ;;
        esac
    done < "$_sur_f"
    case "$_sur_pid" in ""|*[!0-9]*) return 1 ;; esac
    _synap_pid_alive "$_sur_pid" || return 1
    # A recycled pid is not the engine: where /proc says, it must be a synap process.
    if [ -r "/proc/$_sur_pid/cmdline" ] && ! tr '\0' ' ' < "/proc/$_sur_pid/cmdline" 2>/dev/null | grep -q synap; then
        return 1
    fi
    return 0
}

# The terminal <pid> is blocked writing to, or non-zero. Linux only:
# /proc/<pid>/syscall names the call a sleeping process is in ("running" when
# it runs). A write to a healthy terminal blocks for a moment too, so it must
# still be blocked in the same write a second later.
_synap_pid_tty_stall() {
    case "$(uname -m 2>/dev/null)" in x86_64|amd64) _sts_nr=1 ;; aarch64|arm64) _sts_nr=64 ;; *) return 1 ;; esac
    _sts_a="$(cat "/proc/$1/syscall" 2>/dev/null)" || return 1
    case "$_sts_a" in "$_sts_nr "*) ;; *) return 1 ;; esac
    sleep 1
    [ "$(cat "/proc/$1/syscall" 2>/dev/null)" = "$_sts_a" ] || return 1
    _sts_fd="$(printf '%s' "$_sts_a" | cut -d' ' -f2)"
    _sts_fd=$(( $_sts_fd ))
    _sts_tty="$(readlink "/proc/$1/fd/$_sts_fd" 2>/dev/null)" || return 1
    case "$_sts_tty" in /dev/pts/*|/dev/tty*|/dev/console) printf '%s\n' "$_sts_tty" ;; *) return 1 ;; esac
}

# The processes that hold <file> open (Linux /proc), one "pid command" line
# each. This shell and everything it forked are left out: they hold fd 9 too
# (the open that failed to lock), and the scan itself runs in subshells.
# Prints nothing where /proc has no fd links (macOS dev installs).
_synap_lock_holders() {
    [ -d /proc/self/fd ] || return 0
    _slh_target="$(readlink -f "$1" 2>/dev/null)" || return 0
    find /proc/[0-9]*/fd -maxdepth 1 -lname "$_slh_target" 2>/dev/null | cut -d/ -f3 | sort -n -u |
        while read -r _slh_pid; do
            _synap_pid_is_ours "$_slh_pid" && continue
            # Gone since the scan (the scan's own short-lived pipeline): skip.
            _slh_cmd="$( (tr '\0' ' ' < "/proc/$_slh_pid/cmdline") 2>/dev/null | cut -c1-160)"
            [ -n "$_slh_cmd" ] || continue
            printf '%s %s\n' "$_slh_pid" "$_slh_cmd"
        done
}

# 0 when <pid> is this shell or one of its descendants (a few levels up).
_synap_pid_is_ours() {
    _spo_p="$1"; _spo_i=0
    while [ -n "$_spo_p" ] && [ "$_spo_p" -gt 1 ] && [ "$_spo_i" -lt 8 ]; do
        [ "$_spo_p" = "$$" ] && return 0
        _spo_p="$(sed -n 's/^PPid:[[:space:]]*//p' "/proc/$_spo_p/status" 2>/dev/null)"
        _spo_i=$((_spo_i + 1))
    done
    return 1
}

synap_update_lock() {
    _sul_dir="$1"; _sul_op="${2:-operation}"; _sul_wait="${3:-0}"
    [ -n "$_sul_dir" ] || return 0
    mkdir -p "$_sul_dir/state" || { echo "❌ cannot create $_sul_dir/state for the update lock" >&2; return 1; }
    _sul_file="$_sul_dir/state/update.lock"
    _sul_owner="$_sul_op pid=$$ since=$(date -u +%Y-%m-%dT%H:%M:%SZ)"

    # `synap update --from-source` re-execs itself after syncing the checkout:
    # same pid, and it already holds the lock (the flock fd is inherited; the
    # mkdir lock's owner is this pid). Re-arm the mkdir cleanup the exec dropped.
    if [ -n "${SYNAP_LOCK_HELD_BY:-}" ] && [ "$SYNAP_LOCK_HELD_BY" = "$$" ]; then
        if [ -d "$_sul_file.d" ]; then
            _SYNAP_LOCK_DIR="$_sul_file.d"
            trap 'rm -rf "$_SYNAP_LOCK_DIR"' EXIT
        fi
        return 0
    fi

    # An update that takes a hop first (synap _ue_take_hop) runs it as a CHILD of
    # the engine that holds the lock: let it in when that engine, named by the
    # engine itself, is one of our ancestors. The parent keeps the lock.
    if [ -n "${SYNAP_LOCK_HOP_PARENT:-}" ] && [ "$SYNAP_LOCK_HOP_PARENT" != "$$" ]; then
        _sul_p="$PPID"; _sul_i=0
        while [ "${_sul_p:-0}" -gt 1 ] 2>/dev/null && [ "$_sul_i" -lt 8 ]; do
            [ "$_sul_p" = "$SYNAP_LOCK_HOP_PARENT" ] && return 0
            _sul_p="$(ps -o ppid= -p "$_sul_p" 2>/dev/null | tr -d ' ')"
            _sul_i=$((_sul_i + 1))
        done
    fi

    if [ "${SYNAP_LOCK_IMPL:-}" != mkdir ] && command -v flock >/dev/null 2>&1; then
        exec 9>>"$_sul_file" || { echo "❌ cannot open $_sul_file" >&2; return 1; }
        if [ "$_sul_wait" -gt 0 ]; then flock -w "$_sul_wait" 9; else flock -n 9; fi || {
            _synap_lock_busy "$_sul_op" "$(cat "$_sul_file" 2>/dev/null)" "" "$_sul_file"
            return 1
        }
        printf '%s\n' "$_sul_owner" > "$_sul_file"
        return 0
    fi

    if [ "${SYNAP_LOCK_IMPL:-}" != mkdir ] && [ "$(uname -s 2>/dev/null)" = Linux ]; then
        echo "⚠️  flock not found — using a mkdir lock, which does NOT exclude a flock holder (install util-linux)." >&2
    fi
    _sul_d="$_sul_file.d"
    _sul_held=0; _sul_i=0
    while :; do
        mkdir "$_sul_d" 2>/dev/null && { _sul_held=1; break; }
        [ "$_sul_i" -lt "$_sul_wait" ] || break
        _sul_pid="$(sed -n 's/.* pid=\([0-9][0-9]*\).*/\1/p' "$_sul_d/owner" 2>/dev/null)"
        [ -n "$_sul_pid" ] && ! kill -0 "$_sul_pid" 2>/dev/null && ! ps -p "$_sul_pid" >/dev/null 2>&1 && break
        sleep 1; _sul_i=$((_sul_i + 1))
    done
    if [ "$_sul_held" = 0 ]; then
        _sul_pid="$(sed -n 's/.* pid=\([0-9][0-9]*\).*/\1/p' "$_sul_d/owner" 2>/dev/null)"
        # No owner yet = the holder is between mkdir and its write: busy, not stale.
        # kill -0 first (busybox ps has no -p); ps -p covers another user's pid.
        if [ -z "$_sul_pid" ] || kill -0 "$_sul_pid" 2>/dev/null || ps -p "$_sul_pid" >/dev/null 2>&1; then
            _synap_lock_busy "$_sul_op" "$(cat "$_sul_d/owner" 2>/dev/null)" "$_sul_d"
            return 1
        fi
        echo "⚠️  Removing a stale update lock (holder pid $_sul_pid is gone)." >&2
        rm -rf "$_sul_d"
        mkdir "$_sul_d" 2>/dev/null || { _synap_lock_busy "$_sul_op" "(raced)" "$_sul_d"; return 1; }
    fi
    printf '%s\n' "$_sul_owner" > "$_sul_d/owner"
    _SYNAP_LOCK_DIR="$_sul_d"
    trap 'rm -rf "$_SYNAP_LOCK_DIR"' EXIT
    return 0
}

# Release the lock this process holds — for an agent script that hands the
# rest of its work to the host engine (host-request.sh), which takes the lock
# itself. flock: closing fd 9 drops it (no child keeps fd 9 open past here);
# mkdir: remove the dir and its EXIT trap.
synap_update_unlock() {
    if [ -n "${_SYNAP_LOCK_DIR:-}" ]; then
        rm -rf "$_SYNAP_LOCK_DIR"; _SYNAP_LOCK_DIR=""; trap - EXIT
    else
        exec 9>&- 2>/dev/null || true
    fi
    return 0
}
