#!/usr/bin/env bash
# ============================================================================
# Behaviour of the scheduled backup (compose `postgres-backup`), executed for
# real: the service's entrypoint and environment are EXTRACTED from the
# compose file (never a copy), its container paths (/backups, /synap-state,
# /synap-deploy) are pointed at a temp dir holding the REAL
# deploy/pgdata-safety.sh, and psql / pg_dump / pg_restore / pg_isready / sleep
# are faked on PATH. One loop iteration per run.
#
# Pins the 2026-10-04 retention fix: a dump of an EMPTIED pod must never rotate
# the good dumps out. Scenarios: first dump · normal rotation keeps BACKUP_KEEP ·
# 0 users while initialized → SUSPECT + alarm + nothing pruned · entities halved
# → SUSPECT · a good dump afterwards clears the alarm · every run leaves a
# metadata row for backup_runs.
#
# 2026-10-04 (backup engine): the inline loop moved into pgdata-safety.sh
# `backup_loop` (§7: the inline loop was a second implementation of
# pgdata_backup). Changes to this test, all from that extraction: the script
# is now run through the entrypoint instead of being the entrypoint; the
# fingerprint is the one `_pgs_fingerprint` writes (users|entities|api_keys,
# field 2 still entities, so pre-existing `-daily` dumps still gate); good
# dumps are named `-auto` (the cadence is hourly) and legacy `-daily` ones
# rotate with them. Off-host push/drill are covered in backup-offhost.test.sh.
# 2026-12-06 (finding 8e977380, decision D4 109ff6c8): the dump runs under
# nice/ionice (best-effort level 7; ops review of #1634) and is stopped after
# BACKUP_DUMP_TIMEOUT_SECONDS, a FAILED run with its reason; a scheduled run with an unchanged write signature on the same
# UTC day dumps nothing and says "unchanged since <ts>"; the compose
# healthcheck (extracted, run for real) accepts that run as fresh.
# NOT covered: real pg_dump/pg_restore, whether the kernel honours ionice.
# ============================================================================
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${BACKUP_TEST_COMPOSE_FILE:-$SCRIPT_DIR/../docker-compose.yml}"
SAFETY="${BACKUP_TEST_SAFETY:-$SCRIPT_DIR/../pgdata-safety.sh}"
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  ✓ $*"; }
bad() { FAIL=$((FAIL+1)); echo "  ✗ $*"; }

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/backups" "$T/state" "$T/deploy"
cp "$SAFETY" "$T/deploy/pgdata-safety.sh"
: > "$T/deploy/.env"

# entrypoint script + environment (KEY=VALUE lines, compose defaults resolved)
python3 - "$COMPOSE_FILE" "$T/loop.sh" "$T/env" <<'PY'
import re, sys, yaml
svc = yaml.safe_load(open(sys.argv[1]))["services"]["postgres-backup"]
ep = svc["entrypoint"]; script = ep[-1] if isinstance(ep, list) else ep
open(sys.argv[2], "w").write(script.replace("$$", "$"))
env = svc.get("environment") or {}
with open(sys.argv[3], "w") as f:
    for k, v in env.items():
        v = re.sub(r"\$\{[A-Z_]+:-([^}]*)\}", r"\1", str(v))
        v = re.sub(r"\$\{[A-Z_]+\}", "", v)
        f.write(f"{k}={v}\n")
PY
repoint() { sed -i.bak -e "s#/synap-deploy#$T/deploy#g" -e "s#/synap-state#$T/state#g" -e "s#/backups#$T/backups#g" "$1"; }
repoint "$T/loop.sh"; repoint "$T/env"
grep -q "$T/deploy/pgdata-safety.sh loop" "$T/loop.sh" && grep -q "^SYNAP_BACKUPS_DIR=$T/backups$" "$T/env" \
    && ok "extracted entrypoint runs pgdata-safety.sh loop; env repointed (non-vacuity)" \
    || { bad "could not extract/repoint the entrypoint ($(cat "$T/loop.sh"))"; exit 1; }

cat > "$T/bin/psql" <<'SH'
#!/bin/sh
# The read scan (_pgs_scan): SQL on stdin, the table as `-v tbl=`. Answered as
# psql prints a NOTICE read from stdin (psql:<stdin>:N: NOTICE:  …), on stderr.
case "$*" in *" -f -"*)
  tbl=""; mode=""; for a in "$@"; do case "$a" in tbl=*) tbl="${a#tbl=}" ;; mode=*) mode="${a#mode=}" ;; esac; done
  sql="$(cat)"
  printf '%s\n' "$sql" | grep -q "BEGIN READ ONLY" && printf '%s\n' "$sql" | grep -q 'DO \$synap_scan\$' \
    && printf '%s\n' "$sql" | grep -q "set_config('synap.scan_table', :'tbl', true)" || { echo "scan sql not as expected" >&2; exit 3; }
  echo "scan $tbl $mode" >> "${SCAN_LOG:-/dev/null}"
  if [ -n "${FAKE_SCAN_TIMEOUT:-}" ]; then echo "psql:<stdin>:4: ERROR:  canceling statement due to statement timeout" >&2; exit 3; fi
  if [ "$tbl" = "${FAKE_BAD_TABLE:-}" ]; then
    [ "$mode" = auto ] && echo "psql:<stdin>:4: NOTICE:  synap-scan wholeread table=${tbl#*.} error=XX000 unknown type of jsonb container" >&2
    echo "psql:<stdin>:4: NOTICE:  synap-scan bad table=${tbl#*.} ctid=(5143,7) id=19b62a07-0000-4000-8000-000000000001 error=XX000 unknown type of jsonb container" >&2
    echo "psql:<stdin>:4: NOTICE:  synap-scan result table=${tbl#*.} status=bad rows=151445 bad=1 ms=22673" >&2
  else
    echo "psql:<stdin>:4: NOTICE:  synap-scan result table=${tbl#*.} status=ok rows=1200 bad=0 ms=31" >&2
  fi
  exit 0 ;;
esac
case "$*" in
  *"timescaledb_information.chunks') is not null"*) echo t ;;
  *"from timescaledb_information.chunks"*) echo "_timescaledb_internal._hyper_1_91_chunk" ;;
  *pg_table_size*) [ -n "${FAKE_NO_TARGETS:-}" ] && exit 1; printf 'public.automation_runs\npublic.messages\n' ;;
  *pg_stat_user_tables*) [ -n "${FAKE_SIG:-}" ] && echo "$FAKE_SIG" || exit 1 ;;
  *pg_database*) printf 'synap\nkratos\n' ;;
  *"from api_keys"*) echo "${FAKE_USERS:-0}|${FAKE_ENTS:-0}|1" ;;
  *"insert into backup_runs"*) printf '%s\n' "$*" >> "$RUNS_LOG" ;;
  *) exit 1 ;;
esac
SH
# FAKE_PG_DUMP_HANG: a stuck dump (no output, no exit), for the time limit.
# FAKE_PG_DUMP_FAIL=<db>: that database's dump fails as pg_dump 15 printed it
# on 13 Dec 2026 (finding b5cac3b8), unless FAKE_PG_DUMP_FAIL_LOG names
# another stderr file to print.
cat > "$T/bin/pg_dump" <<'SH'
#!/bin/sh
[ -n "${FAKE_PG_DUMP_HANG:-}" ] && exec python3 -c "import time; time.sleep(${FAKE_PG_DUMP_HANG})"
for a in "$@"; do db="$a"; done
if [ -n "${FAKE_PG_DUMP_FAIL:-}" ] && [ "$db" = "$FAKE_PG_DUMP_FAIL" ]; then
    if [ -n "${FAKE_PG_DUMP_FAIL_LOG:-}" ]; then cat "$FAKE_PG_DUMP_FAIL_LOG" >&2; else
    echo 'pg_dump: error: Dumping the contents of table "_hyper_1_91_chunk" failed: PQgetResult() failed.' >&2
    echo 'pg_dump: detail: Error message from server: ERROR:  unknown type of jsonb container' >&2
    echo 'pg_dump: detail: Command was: COPY _timescaledb_internal._hyper_1_91_chunk (id, type, subject_id, data, "timestamp") TO stdout;' >&2
    fi
    exit 1
fi
echo dump
SH
printf '#!/bin/sh\ncat >/dev/null; exit 0\n' > "$T/bin/pg_restore"
printf '#!/bin/sh\nexit 0\n' > "$T/bin/pg_isready"
printf '#!/bin/sh\necho "restic must not run without a repository: $*" >> "$RUNS_LOG"; exit 1\n' > "$T/bin/restic"
printf '#!/bin/sh\necho "$*" >> "${SLEEP_LOG:-/dev/null}"; kill -TERM $PPID\n' > "$T/bin/sleep"  # one iteration only (its argument logged)
# nice / ionice log their argv to $PRIO_LOG, then run the rest (the kernel's
# answer is not what is tested here: what the script ASKS for is).
printf '#!/bin/sh\necho "nice $*" >> "$PRIO_LOG"; [ "$1" = -n ] && shift 2; exec "$@"\n' > "$T/bin/nice"
cat > "$T/bin/ionice" <<'SH'
#!/bin/sh
echo "ionice $*" >> "$PRIO_LOG"
[ -n "${FAKE_IONICE_REFUSED:-}" ] && exit 1
while [ "${1#-}" != "$1" ]; do shift 2; done
exec "$@"
SH
# GNU `head -n -K` (drop last K) is used by the loop; BSD head lacks it — shim it.
cat > "$T/bin/head" <<'SH'
#!/usr/bin/env python3
import sys
a = sys.argv[1:]
if len(a) >= 2 and a[0] == "-n" and a[1].startswith("-"):
    lines = sys.stdin.readlines(); k = int(a[1][1:])
    sys.stdout.writelines(lines[:max(0, len(lines) - k)])
else:
    import subprocess; sys.exit(subprocess.call(["/usr/bin/head", *a]))
SH
chmod +x "$T/bin/"*
export RUNS_LOG="$T/runs.log"; : > "$RUNS_LOG"
export PRIO_LOG="$T/prio.log"; : > "$PRIO_LOG"

run() {  # users ents
    sleep 1.1   # distinct timestamps (real sleep; PATH not yet patched)
    ( set -a; . "$T/env"; set +a
      FAKE_USERS="$1" FAKE_ENTS="$2" BACKUP_KEEP=2 BACKUP_KEEP_DAILY="${KD:-1}" PATH="$T/bin:$PATH" exec sh "$T/loop.sh" ) >"$T/out" 2>&1 &
    wait $! 2>/dev/null || true   # the fake `sleep` TERMs the loop after one pass
}
dailies() { ls -1d "$T/backups/"*-auto 2>/dev/null | wc -l | tr -d ' '; }
newest() { ls -1d "$T/backups/"*-auto 2>/dev/null | tail -n 1; }
suspects() { ls -1d "$T/backups/"*-SUSPECT 2>/dev/null | wc -l | tr -d ' '; }

echo "── first dumps / rotation"
run 5 100; [ "$(dailies)" = 1 ] && [ -e "$T/state/postgres-initialized" ] && ok "first dump published, pod marked initialized" || { bad "first dump: dailies=$(dailies) marker=$(ls "$T/state")"; cat "$T/out"; }
fp="$(cat "$(ls -1d "$T/backups/"*-auto | tail -1)/fingerprint")"; [ "$fp" = "5|100|1" ] && ok "fingerprint recorded ($fp)" || bad "fingerprint=$fp"
fb="$(cat "$(ls -1d "$T/backups/"*-auto | tail -1)/fingerprint.before" 2>/dev/null)"; [ "$fb" = "5|100|1" ] && ok "the count read before the dump is kept beside it (fingerprint.before)" || bad "fingerprint.before=$fb"
grep -q "'backup', 'ok'" "$RUNS_LOG" && grep -q "5|100|1" "$RUNS_LOG" && ok "run recorded in backup_runs (ok, fingerprint)" || bad "no backup_runs row: $(cat "$RUNS_LOG")"
# A legacy `-daily` dump (pre-extraction name) rotates with the new ones.
mkdir -p "$T/backups/20000101T000000Z-daily"; echo "5|90" > "$T/backups/20000101T000000Z-daily/fingerprint"
run 5 110; run 6 120; [ "$(dailies)" = 2 ] && [ ! -e "$T/backups/20000101T000000Z-daily" ] && ok "rotation keeps BACKUP_KEEP=2 good dumps (legacy -daily rotated out)" || bad "rotation: dailies=$(dailies) legacy=$(ls "$T/backups")"
# Daily tier: besides the newest BACKUP_KEEP, the newest dump of each of the
# last BACKUP_KEEP_DAILY days survives (hourly must not shrink a week of local
# history to hours). Days 1-3 of 2001 get two dumps each.
for d in 20010101 20010102 20010103; do for h in 01 02; do
    mkdir -p "$T/backups/${d}T${h}0000Z-auto"; echo "6|120|1" > "$T/backups/${d}T${h}0000Z-auto/fingerprint"
done; done
KD=3 run 6 121
kept="$(ls -1d "$T/backups/"*-auto | xargs -n1 basename | tr '\n' ' ')"
case "$kept" in
  "20010102T020000Z-auto 20010103T020000Z-auto "*) [ "$(dailies)" = 4 ] && ok "daily tier: newest per day for 3 days + 2 recent ($kept)" || bad "daily tier count: $kept" ;;
  *) bad "daily tier kept: $kept" ;;
esac
run 6 122; [ "$(dailies)" = 2 ] && ok "KEEP_DAILY=1 → back to the 2 recent" || bad "after tier: $(dailies)"
! grep -q "restic must not run" "$RUNS_LOG" && ok "no repository configured → restic never invoked" || bad "restic ran without a repository"

echo "── emptied pod"
before="$(ls -1d "$T/backups/"*-auto | xargs -n1 basename | tr '\n' ' ')"
run 0 0
after="$(ls -1d "$T/backups/"*-auto | xargs -n1 basename | tr '\n' ' ')"
# Compare the SET of good dumps, not a count: the pre-fix loop kept the count at
# BACKUP_KEEP while swapping a good dump for an empty one.
[ -n "$before" ] && [ "$before" = "$after" ] && ok "0 users: the same good dumps survive (none pruned or replaced)" || bad "0 users changed the good dumps: [$before] -> [$after]"
[ "$(suspects)" = 1 ] && [ -e "$T/backups/.alarm" ] && ok "0 users: kept as SUSPECT + alarm raised" || bad "0 users: suspects=$(suspects) alarm=$([ -e "$T/backups/.alarm" ] && echo y || echo n)"
grep -q "'backup', 'suspect'" "$RUNS_LOG" && ok "SUSPECT run recorded in backup_runs" || bad "no suspect row"
run 6 50
[ "$(suspects)" = 2 ] && [ "$(dailies)" = 2 ] && ok "entities 120→50: SUSPECT, nothing pruned" || bad "halved: suspects=$(suspects) dailies=$(dailies)"
# Discriminating row: users wiped while entities stay — only the 0-users rule
# catches it (`run 0 0` above is also caught by the entities rule).
run 0 130
[ "$(suspects)" = 3 ] && [ "$(dailies)" = 2 ] && ok "0 users, entities intact: SUSPECT (0-users rule on its own)" || bad "users-only wipe: suspects=$(suspects) dailies=$(dailies)"

echo "── recovery"
run 6 125
[ ! -e "$T/backups/.alarm" ] && [ "$(dailies)" = 2 ] && ok "good dump clears the alarm and resumes rotation" || bad "recovery: alarm=$([ -e "$T/backups/.alarm" ] && echo y || echo n) dailies=$(dailies)"

echo "── lowest priority (finding 8e977380)"
: > "$PRIO_LOG"; run 6 130
# The time limit sits between the priority and the tool when timeout(1) exists.
TL='(timeout -k 60 1800 )?'
grep -qxE "nice -n 19 ionice -c 2 -n 7 ${TL}pg_dump -U synap -Fc synap" "$PRIO_LOG" && grep -qxE "nice -n 19 ionice -c 2 -n 7 ${TL}pg_dump -U synap -Fc kratos" "$PRIO_LOG" \
    && grep -qxE "nice -n 19 ionice -c 2 -n 7 ${TL}pg_restore -l" "$PRIO_LOG" \
    && ok "the hourly dump and its read-back run under nice -n 19 + ionice best-effort level 7 (never idle)" || bad "dump priority: $(cat "$PRIO_LOG")"
: > "$PRIO_LOG"; n0="$(newest)"; FAKE_IONICE_REFUSED=1 run 6 131
grep -qxE "nice -n 19 ${TL}pg_dump -U synap -Fc synap" "$PRIO_LOG" && [ "$(newest)" != "$n0" ] \
    && ok "ionice refused (or missing) → left out, nice only, the dump still runs" || bad "ionice fallback: $(cat "$PRIO_LOG")"

echo "── a stuck dump is stopped and is a FAILED backup (ops review of #1634)"
if ! command -v timeout >/dev/null 2>&1; then
    echo "  - SKIP: no timeout(1) on this host (macOS); CI and the devbox run it"
else
    : > "$RUNS_LOG"; n0="$(newest)"; t0=$(date +%s)
    BACKUP_DUMP_TIMEOUT_SECONDS=2 FAKE_PG_DUMP_HANG=40 run 6 132; el=$(( $(date +%s) - t0 ))
    [ "$el" -lt 20 ] && [ "$(newest)" = "$n0" ] && [ -z "$(ls -d "$T/backups/"*.partial 2>/dev/null)" ] \
        && grep -q "'backup', 'failed'.*'database dump timed out after 2s and was stopped'" "$RUNS_LOG" && ! grep -q "'backup', 'ok'" "$RUNS_LOG" \
        && grep -q "passed its time limit" "$T/out" \
        && ok "a dump stuck past BACKUP_DUMP_TIMEOUT_SECONDS is stopped (${el}s): a failed row 'timed out after 2s', no dump published, no partial left" \
        || bad "stuck dump: ${el}s newest=$(newest) runs=$(cat "$RUNS_LOG") $(tail -5 "$T/out")"
    grep -q "BACKUP_DUMP_TIMEOUT_SECONDS" "$SCRIPT_DIR/../env.schema" && ok "BACKUP_DUMP_TIMEOUT_SECONDS is a declared .env key" || bad "BACKUP_DUMP_TIMEOUT_SECONDS missing from env.schema"
    : > "$RUNS_LOG"; run 6 133
    grep -q "'backup', 'ok'" "$RUNS_LOG" && [ "$(newest)" != "$n0" ] && ok "the next run is not held by the stopped one: it dumps" || bad "after a stopped dump: $(cat "$RUNS_LOG")"
fi

echo "── unchanged since the last dump (decision D4 109ff6c8)"
FAKE_SIG="a/3/100" run 6 132; ref="$(newest)"
[ "$(cat "$ref/writes" 2>/dev/null)" = "synap=a/3/100;kratos=a/3/100;" ] \
    && ok "a dump records the write signature read before it (writes)" || bad "writes file: $(cat "$ref/writes" 2>&1)"
: > "$RUNS_LOG"; FAKE_SIG="a/3/100" run 6 133
since="$(basename "$ref" | sed 's/^\(....\)\(..\)\(..\)T\(..\)\(..\)\(..\)Z.*/\1-\2-\3T\4:\5:\6Z/')"
[ "$(newest)" = "$ref" ] && [ "$(cat "$T/backups/.unchanged" 2>/dev/null)" = "unchanged since $since" ] \
    && grep -q "'backup', 'ok'.*'6|132|1'.*'unchanged since $since'" "$RUNS_LOG" && grep -q "unchanged since $since" "$T/out" \
    && ok "same signature, same day: no dump; an ok run 'unchanged since $since' (the dump's fingerprint), .unchanged touched" \
    || bad "unchanged run: newest=$(newest) ref=$ref marker=$(cat "$T/backups/.unchanged" 2>&1) runs=$(cat "$RUNS_LOG") $(cat "$T/out")"
FAKE_SIG="a/3/101" run 6 134
[ "$(newest)" != "$ref" ] && [ ! -e "$T/backups/.unchanged" ] && ok "one more row written → the next run dumps (and clears .unchanged)" || bad "changed signature: newest=$(newest)"
ref="$(newest)"; run 6 135
[ "$(newest)" != "$ref" ] && ok "signature unreadable → dumps (a failed read is never 'unchanged')" || bad "unreadable signature skipped the dump"
FAKE_SIG="c/3/1" run 6 136; ref="$(newest)"; echo "test alarm" > "$T/backups/.alarm"
FAKE_SIG="c/3/1" run 6 137
[ "$(newest)" != "$ref" ] && ok "an alarm pending → dumps even when unchanged" || bad "skipped with an alarm pending"
ref="$(newest)"; sleep 1.1
( set -a; . "$T/env"; set +a; FAKE_SIG="c/3/1" FAKE_USERS=6 FAKE_ENTS=138 PATH="$T/bin:$PATH" sh "$T/deploy/pgdata-safety.sh" run ) >"$T/out" 2>&1
[ "$(newest)" != "$ref" ] && ok "a manual run (synap backup push) always dumps" || bad "manual run skipped: $(cat "$T/out")"
# One dump a day whatever happens: the newest dump is from yesterday.
mkdir -p "$T/aside"; mv "$T/backups/"*-auto "$T/aside/"
y="$(python3 -c 'import datetime as d; print((d.datetime.now(d.timezone.utc) - d.timedelta(days=1)).strftime("%Y%m%d"))')"
mkdir -p "$T/backups/${y}T230000Z-auto"; echo "6|139|1" > "$T/backups/${y}T230000Z-auto/fingerprint"
echo "synap=c/3/1;kratos=c/3/1;" > "$T/backups/${y}T230000Z-auto/writes"
FAKE_SIG="c/3/1" run 6 139
case "$(basename "$(newest)")" in "$(date -u +%Y%m%d)"T*) ok "unchanged, but the newest dump is yesterday's → today's daily dump is taken" ;; *) bad "no daily dump: newest=$(newest)" ;; esac

echo "── the healthcheck's freshness (compose postgres-backup)"
python3 - "$COMPOSE_FILE" "$T/hc.sh" <<'PY'
import sys, yaml
t = yaml.safe_load(open(sys.argv[1]))["services"]["postgres-backup"]["healthcheck"]["test"]
open(sys.argv[2], "w").write(t[1].replace("$$", "$"))
PY
mkdir -p "$T/hc/20000101T000000Z-auto"; touch -t 200001010000 "$T/hc/20000101T000000Z-auto"
sed -i.bak "s#/backups#$T/hc#g" "$T/hc.sh"
hc() { BACKUP_INTERVAL_SECONDS=3600 sh "$T/hc.sh"; }
! hc && ok "only an old dump → unhealthy (non-vacuity)" || bad "an old dump alone reads healthy"
echo "unchanged since 2000-01-01T00:00:00Z" > "$T/hc/.unchanged"
hc && ok "a fresh 'unchanged' run → healthy (no new -auto dump needed)" || bad "a fresh .unchanged reads unhealthy: $(cat "$T/hc.sh")"
touch -t 200001010000 "$T/hc/.unchanged"
! hc && ok "an old 'unchanged' marker → unhealthy" || bad "an old .unchanged reads healthy"
: > "$T/hc/.paused"
hc && ok "a fresh .paused (the backup plan turned copies off, decision D2) → healthy" || bad "a fresh .paused reads unhealthy"
touch -t 200001010000 "$T/hc/.paused"
! hc && ok "an old .paused → unhealthy" || bad "an old .paused reads healthy"
# The plan's interval: a daily plan's dump 3 h old is fresh; under the
# .env hour it is not.
touch -t "$(python3 -c 'import datetime as d; print((d.datetime.now() - d.timedelta(hours=3)).strftime("%Y%m%d%H%M"))')" "$T/hc/20000101T000000Z-auto"
! hc && ok "a 3 h old dump, no .interval (hourly) → unhealthy" || bad "a 3 h old dump reads healthy on the hourly clock"
echo 86400 > "$T/hc/.interval"
hc && ok "a 3 h old dump with the plan's daily .interval → healthy" || bad "the healthcheck ignores .interval: $(cat "$T/hc.sh")"
rm -f "$T/hc/.interval"

echo "── run lock (flock — a dead holder releases it; mkdir fallback cleared at startup)"
# flock(1) shim: flock(2) on the INHERITED fd, exactly what util-linux does, so
# the shell keeps the lock after the shim exits (macOS has no flock binary).
cat > "$T/bin/flock" <<'PY'
#!/usr/bin/env python3
import fcntl, sys
a = sys.argv[1:]; fd = int(a[-1])
op = fcntl.LOCK_UN if "-u" in a else fcntl.LOCK_EX | (fcntl.LOCK_NB if "-n" in a else 0)
try: fcntl.flock(fd, op)
except OSError: sys.exit(1)
PY
chmod +x "$T/bin/flock"
hold() {  # a live holder of the backup flock, in its own process
    rm -f "$T/held"
    python3 -c 'import fcntl,sys,time; f=open(sys.argv[1],"a"); fcntl.flock(f, fcntl.LOCK_EX); open(sys.argv[2],"w").close(); time.sleep(120)' \
        "$T/backups/.backup.flock" "$T/held" & HOLDER=$!
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -e "$T/held" ] && break; /bin/sleep 0.1; done
}
n_before="$(dailies)"; : > "$RUNS_LOG"
hold; run 6 126
[ "$(dailies)" = "$n_before" ] && grep -q "'backup', 'failed'" "$RUNS_LOG" && grep -q "held the lock" "$RUNS_LOG" \
    && ok "flock held by another run: no dump, a 'failed' backup_runs row (not a silent skip)" || bad "held lock: dailies=$(dailies) runs=$(cat "$RUNS_LOG")"
kill -9 "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; : > "$RUNS_LOG"
run 6 127
grep -q "'backup', 'ok'" "$RUNS_LOG" && ok "holder killed: the kernel released the flock, the next run backs up" || { bad "after holder died: $(cat "$RUNS_LOG")"; cat "$T/out"; }
[ ! -e "$T/backups/.backup.lock" ] && ok "flock path leaves no mkdir lock behind" || bad "a .backup.lock dir exists on the flock path"

# mkdir fallback: a lock left by the service's previous life (fresh — far
# younger than the 6 h staleness) must not block the restarted loop.
mkdir "$T/backups/.backup.lock"; : > "$RUNS_LOG"
SYNAP_LOCK_IMPL=mkdir run 6 128
grep -q "'backup', 'ok'" "$RUNS_LOG" && [ ! -e "$T/backups/.backup.lock" ] \
    && ok "mkdir fallback: backup_loop clears its own stale lock at startup" || { bad "mkdir fallback blocked: $(cat "$RUNS_LOG")"; cat "$T/out"; }

echo "── the backup plan (W2a: state/backup-plan/plan.json, design 427051bd §1.3)"
PLAN="$T/state/backup-plan/plan.json"; mkdir -p "$T/state/backup-plan"
plan() {  # enabled db_enabled every_s db_offsite files_enabled
    printf '{"version":1,"writtenAt":"2026-12-08T12:00:00Z","enabled":%s,"database":{"enabled":%s,"everySeconds":%s,"offsite":%s},"files":{"enabled":%s,"offsite":true},"drill":{"everySeconds":604800}}\n' "$@" > "$PLAN"
}
export SLEEP_LOG="$T/sleep.log"
n_before="$(dailies)"; : > "$RUNS_LOG"; : > "$SLEEP_LOG"; rm -f "$T/backups/.paused"
plan false true 3600 true true; run 6 140
[ "$(dailies)" = "$n_before" ] && [ -e "$T/backups/.paused" ] && ! grep -q "'backup'" "$RUNS_LOG" \
    && grep -q "paused by the backup plan: backups are off" "$T/out" \
    && ok "plan: backups off → no dump, no run row, .paused for the healthcheck, said in the log" \
    || { bad "plan off: dailies=$(dailies) paused=$(ls -a "$T/backups" | grep -c paused) runs=$(cat "$RUNS_LOG")"; cat "$T/out"; }
plan true false 3600 true false; run 6 141
[ "$(dailies)" = "$n_before" ] && grep -q "paused by the backup plan: database copies are off" "$T/out" \
    && ok "plan: database off → no dump (files ride the database run)" || { bad "db off dumped"; cat "$T/out"; }
: > "$SLEEP_LOG"; plan true true 21600 true true; run 6 142
grep -q "'backup', 'ok'" "$RUNS_LOG" && [ ! -e "$T/backups/.paused" ] \
    && [ "$(tail -n 1 "$SLEEP_LOG")" = 30 ] && [ "$(cat "$T/backups/.interval")" = 21600 ] \
    && ok "plan: on, every 6 h → a dump, .paused cleared, the loop waits 21600 (in 30 s steps, W2b) and the healthcheck's .interval says so" \
    || { bad "plan 6 h: sleep=$(cat "$SLEEP_LOG") interval=$(cat "$T/backups/.interval" 2>&1) runs=$(cat "$RUNS_LOG")"; cat "$T/out"; }
: > "$SLEEP_LOG"; echo '{"version":1,"enabled":"yes"}' > "$PLAN"; run 6 143
[ "$(cat "$T/backups/.interval")" = 21600 ] && grep -q "'backup', 'ok'" "$RUNS_LOG" \
    && ok "plan: not a valid version 1 → .env rules: compose's default, every 6 h (decision D7), a dump" || bad "invalid plan: sleep=$(cat "$SLEEP_LOG")"
# base.json: what this host can copy to. No repository → no places.
[ "$(python3 -c 'import json,sys; b=json.load(open(sys.argv[1])); print(b["version"], b["destinations"])' "$T/state/backup-plan/base.json" 2>&1)" = "1 []" ] \
    && ok "base.json: no repository in .env → no off-host places" || bad "base.json: $(cat "$T/state/backup-plan/base.json" 2>&1)"
# A registered pod's b2 repository is Synap's vault; the plan keeps copies on
# this server → a dump, recorded local only, restic never called.
echo "BACKUP_REPOSITORY=b2:synap-vault:pods/p1" > "$T/deploy/.env"; echo '{}' > "$T/state/registration.json"
plan true true 3600 false true; : > "$RUNS_LOG"; run 6 144
[ "$(python3 -c 'import json,sys; b=json.load(open(sys.argv[1])); d=b["destinations"][0]; print(d["id"], d["kind"], d["display"])' "$T/state/backup-plan/base.json" 2>&1)" = "offsite synap b2:synap-vault:pods/p1" ] \
    && ok "base.json: a registered pod's b2 repository is Synap's vault (id offsite)" || bad "base.json vault: $(cat "$T/state/backup-plan/base.json" 2>&1)"
# A pod the control plane provisioned has no registration.json: its vault is
# known by the vault's own layout, b2:<bucket>:pods/<pod uuid> (finding
# af6237e1: it read "Your backup repository"). A person's own b2 path is theirs.
rm -f "$T/state/registration.json"
kind_of() { echo "BACKUP_REPOSITORY=$1" > "$T/deploy/.env"; : > "$RUNS_LOG"; run 6 "$2"
    python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["destinations"][0]["kind"])' "$T/state/backup-plan/base.json" 2>&1; }
[ "$(kind_of b2:synap-live-pod-vault:pods/808939d1-86b3-4c52-a153-ae06ece2c54e 144)" = synap ] \
    && [ "$(kind_of b2:my-bucket:backups/pod 144)" = repository ] \
    && ok "base.json: the vault's layout (b2:<bucket>:pods/<uuid>) is Synap's vault with no registration file; another b2 path is yours" \
    || bad "base.json vault layout: $(cat "$T/state/backup-plan/base.json" 2>&1)"
echo "BACKUP_REPOSITORY=b2:synap-vault:pods/p1" > "$T/deploy/.env"; echo '{}' > "$T/state/registration.json"
grep -q "local only — the backup plan keeps copies on this server" "$RUNS_LOG" && ! grep -q "restic must not run" "$RUNS_LOG" \
    && ok "plan: database off-host off → recorded local only, nothing pushed" || { bad "offsite off: $(cat "$RUNS_LOG")"; cat "$T/out"; }
# offsite unknown (null: the backend did not know the places, finding
# cfb51850) is never "off": the plan stays valid and .env decides (a push is
# tried here: the repository is set, so not "local only").
plan true true 3600 null true; : > "$RUNS_LOG"; : > "$SLEEP_LOG"; run 6 145
! grep -q "the backup plan keeps copies on this server" "$RUNS_LOG" && grep -q "'backup'" "$RUNS_LOG" && [ "$(cat "$T/backups/.interval")" = 3600 ] \
    && ok "plan: off-host unknown (null) → the plan holds and .env decides, never local only" || { bad "offsite null: $(cat "$RUNS_LOG")"; cat "$T/out"; }
# The backend owns state/backup-plan/ (finding d40fbb18): a symlink it plants
# at the old temp path, or at base.json itself, is never written through.
echo canary > "$T/canary"; rm -f "$T/state/backup-plan/base.json"
ln -s "$T/canary" "$T/state/backup-plan/.base.json.tmp"; run 6 146
[ "$(cat "$T/canary")" = canary ] && [ -f "$T/state/backup-plan/base.json" ] && [ ! -L "$T/state/backup-plan/base.json" ] \
    && ok "base.json: a symlink planted at the temp path is not written through; base.json is a regular file" \
    || bad "symlink at tmp: canary=$(cat "$T/canary") base=$(ls -l "$T/state/backup-plan/")"
rm -f "$T/state/backup-plan/base.json" "$T/state/backup-plan/.base.json.tmp"; ln -s "$T/canary" "$T/state/backup-plan/base.json"; run 6 147
[ "$(cat "$T/canary")" = canary ] && [ -f "$T/state/backup-plan/base.json" ] && [ ! -L "$T/state/backup-plan/base.json" ] \
    && ok "base.json: a symlink planted at base.json is replaced, the canary untouched" \
    || bad "symlink at base.json: canary=$(cat "$T/canary") base=$(ls -l "$T/state/backup-plan/")"
: > "$T/deploy/.env"; rm -f "$T/state/registration.json" "$PLAN"

echo "── a failed dump names the unreadable row (finding b5cac3b8)"
export SCAN_LOG="$T/scan.log"
touch "$T/backups/.last-integrity"   # the daily check is not due here
: > "$RUNS_LOG"; : > "$SCAN_LOG"; n0="$(newest)"
FAKE_PG_DUMP_FAIL=synap FAKE_BAD_TABLE=_timescaledb_internal._hyper_1_91_chunk run 6 150
row="$(grep "'backup', 'failed'" "$RUNS_LOG")"
[ "$(cat "$SCAN_LOG")" = "scan _timescaledb_internal._hyper_1_91_chunk rows" ] \
    && ok "the failing table is read from pg_dump's COPY line (schema-qualified) and scanned row by row, once" \
    || bad "scan asked for: $(cat "$SCAN_LOG") $(tail -5 "$T/out")"
case "$row" in *"database dump failed: table _timescaledb_internal._hyper_1_91_chunk of synap [ERROR: unknown type of jsonb container]: bad rows (1): ctid (5143,7) id 19b62a07-0000-4000-8000-000000000001 [XX000 unknown type of jsonb container]; scan bad, 151445 rows, 22673 ms"*)
    ok "backup_runs.detail names the table, the server's error, the row's ctid and id, and the scan" ;;
  *) bad "failed row detail: $row" ;;
esac
grep -q "bad rows (1): ctid (5143,7)" "$T/out" && [ "$(newest)" = "$n0" ] && [ -z "$(ls -d "$T/backups/"*.partial 2>/dev/null)" ] \
    && ok "the same line is in the log; no dump published, no partial left" || bad "log/dump after a failed dump: $(tail -5 "$T/out")"
# The bare name (no COPY line) is used when that is all pg_dump said.
printf '%s\n' 'pg_dump: error: Dumping the contents of table "inbound_deliveries" failed: PQgetCopyData() failed.' 'pg_dump: detail: Error message from server: ERROR:  invalid memory alloc request size 18446744073709551613' > "$T/dump-bare.log"
: > "$RUNS_LOG"; : > "$SCAN_LOG"
FAKE_PG_DUMP_FAIL=synap FAKE_PG_DUMP_FAIL_LOG="$T/dump-bare.log" run 6 151
[ "$(cat "$SCAN_LOG")" = "scan inbound_deliveries rows" ] && grep -q "'backup', 'failed'.*table inbound_deliveries of synap \[ERROR: invalid memory alloc request size 18446744073709551613\]: scan ok, 1200 rows, 31 ms" "$RUNS_LOG" \
    && ok "no COPY line: the bare table name is scanned; a scan that finds nothing says so (scan ok, n rows)" || bad "bare name: scan=$(cat "$SCAN_LOG") runs=$(cat "$RUNS_LOG")"
# A failure that names no table: no scan, the old reason.
printf '%s\n' 'pg_dump: error: connection to server failed: FATAL:  the database system is shutting down' > "$T/dump-conn.log"
: > "$RUNS_LOG"; : > "$SCAN_LOG"
FAKE_PG_DUMP_FAIL=kratos FAKE_PG_DUMP_FAIL_LOG="$T/dump-conn.log" run 6 152
[ ! -s "$SCAN_LOG" ] && grep -q "'backup', 'failed'.*'database dump failed')" "$RUNS_LOG" \
    && ok "a dump failure naming no table: no scan, 'database dump failed' as before" || bad "no-table failure: scan=$(cat "$SCAN_LOG") runs=$(cat "$RUNS_LOG")"
# A name pg_dump printed with SQL in it is never scanned.
printf '%s\n' 'pg_dump: error: Dumping the contents of table "x; drop table users" failed: PQgetResult() failed.' > "$T/dump-evil.log"
: > "$SCAN_LOG"; FAKE_PG_DUMP_FAIL=synap FAKE_PG_DUMP_FAIL_LOG="$T/dump-evil.log" run 6 153
[ ! -s "$SCAN_LOG" ] && ok "a table name outside [A-Za-z0-9_.\"] is not scanned" || bad "evil name scanned: $(cat "$SCAN_LOG")"
# The scan stopped by its time limit: what psql said is kept.
: > "$RUNS_LOG"; FAKE_PG_DUMP_FAIL=synap FAKE_SCAN_TIMEOUT=1 run 6 154
grep -q "'backup', 'failed'.*scan stopped: ERROR:  canceling statement due to statement timeout" "$RUNS_LOG" \
    && ok "a scan stopped by its time limit says so in detail" || bad "scan timeout: $(cat "$RUNS_LOG")"

echo "── the daily read check (finding b5cac3b8)"
rm -f "$T/backups/.last-integrity"; : > "$RUNS_LOG"; : > "$SCAN_LOG"
run 6 155
[ "$(cat "$SCAN_LOG")" = "scan _timescaledb_internal._hyper_1_91_chunk auto
scan public.automation_runs auto
scan public.messages auto" ] && ok "due: reads the open events chunk and the largest json tables, one whole read each (auto)" || bad "integrity targets: $(cat "$SCAN_LOG")"
grep -q "'integrity', 'ok'.*'every row reads: _timescaledb_internal._hyper_1_91_chunk (1200 rows, 31 ms), public.automation_runs (1200 rows, 31 ms), public.messages (1200 rows, 31 ms)'" "$RUNS_LOG" \
    && [ -e "$T/backups/.last-integrity" ] && ok "an ok integrity row lists what was read; .last-integrity written" || bad "integrity ok row: $(cat "$RUNS_LOG")"
: > "$RUNS_LOG"; : > "$SCAN_LOG"; run 6 156
[ ! -s "$SCAN_LOG" ] && ! grep -q "'integrity'" "$RUNS_LOG" && ok "not due again within BACKUP_INTEGRITY_INTERVAL_SECONDS: no read" || bad "re-ran: $(cat "$SCAN_LOG")"
touch -t 200001010000 "$T/backups/.last-integrity"; : > "$RUNS_LOG"
FAKE_BAD_TABLE=public.messages run 6 157
row="$(grep "'integrity', 'failed'" "$RUNS_LOG")"
case "$row" in *"unreadable rows: table public.messages: bad rows (1): ctid (5143,7) id 19b62a07-0000-4000-8000-000000000001 [XX000 unknown type of jsonb container]; scan bad, 151445 rows, 22673 ms"*)
    grep -q "restart Postgres" "$T/out" && ok "a bad row: a failed integrity row with table, ctid, id, error; the log says what to do before any UPDATE" || bad "no runbook line in the log" ;;
  *) bad "integrity failed row: $row $(tail -5 "$T/out")" ;;
esac
grep -q "'backup', 'ok'" "$RUNS_LOG" && ok "the backup itself still ran (the read check is a separate row)" || bad "backup did not run beside the check"
rm -f "$T/backups/.last-integrity"; : > "$RUNS_LOG"; FAKE_NO_TARGETS=1 run 6 158
grep -q "'integrity', 'failed'.*'read check could not run: the tables to read could not be listed'" "$RUNS_LOG" \
    && ok "tables not listable: a failed check, never a silent ok" || bad "no targets: $(cat "$RUNS_LOG")"
rm -f "$T/backups/.last-integrity"; : > "$RUNS_LOG"; FAKE_SCAN_TIMEOUT=1 run 6 159
grep -q "'integrity', 'failed'.*scan stopped: ERROR:  canceling statement due to statement timeout" "$RUNS_LOG" \
    && ok "a read stopped by its time limit is a failed check (an unread table is not a clean one)" || bad "scan timeout check: $(cat "$RUNS_LOG")"
plan false true 3600 true true; rm -f "$T/backups/.last-integrity"; : > "$SCAN_LOG"; run 6 160
[ -s "$SCAN_LOG" ] && ok "backups paused by the plan: the read check still runs (it copies nothing)" || bad "paused plan skipped the check"
rm -f "$PLAN"
grep -q "^BACKUP_SCAN_BUDGET_SECONDS " "$SCRIPT_DIR/../env.schema" && grep -q "^BACKUP_INTEGRITY_INTERVAL_SECONDS " "$SCRIPT_DIR/../env.schema" \
    && ok "BACKUP_SCAN_BUDGET_SECONDS and BACKUP_INTEGRITY_INTERVAL_SECONDS are declared .env keys" || bad "scan keys missing from env.schema"

echo; echo "RESULTS PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
