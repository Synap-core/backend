#!/bin/bash
# ============================================================================
# Postgres data-placement safety for a Synap pod (fail-closed, non-destructive)
# ============================================================================
# WHY THIS EXISTS — 2026-10-02 incident: the compose file mounted the
# `postgres_data` volume at /var/lib/postgresql/data, but the
# `timescale/timescaledb-ha` image keeps its cluster at /home/postgres/pgdata/data.
# The volume stayed EMPTY for eight months while every user, entity, API key
# and Kratos identity lived in the container's writable layer. One routine
# container recreate (`eve update` + `docker system prune`) wiped a whole pod;
# every client key then reported `key_revoked`.
#
# Defence in depth — this file is layer 3 of 4:
#   1. compose: `PGDATA` is pinned and the volume is mounted at its parent.
#   2. compose: the postgres entrypoint REFUSES to start when that parent is
#      not a mount, and refuses to initdb a blank cluster over a pod that
#      already had data (marker in deploy/state/).
#   3. THIS FILE, run by every update/install door BEFORE compose touches
#      postgres: detects a cluster still living in a container layer
#      ("legacy" layout) and moves it into the volume — with a pre-move dump
#      and a `docker commit` rescue image — then verifies row counts match.
#   4. compose: the `postgres-backup` service runs `backup_loop` below: it
#      dumps every database (every 6 h by default, decision D7) to deploy/backups/postgres on the HOST
#      (outside Docker's volume store, so `prune --volumes` / `down -v` cannot
#      reach it) and, once `synap backup init` ran, pushes an ENCRYPTED restic
#      snapshot off the host (see "Off-host backups" further down).
#
# SAFETY CONTRACT:
#   • Never drops a database, never deletes a volume, never runs `down`.
#     Before compose is allowed to recreate the legacy container (which removes
#     it), the cluster exists THREE times: a verified pg_dump in
#     backups/postgres, a `docker commit` rescue image, and the volume copy —
#     and the move only reports success once the row fingerprint matches.
#   • Never writes into a volume that already holds a cluster (PG_VERSION).
#   • Every step's postcondition is checked; any failure returns non-zero and
#     the caller must abort.
#
# Usage — sourced (functions) or executed:
#   deploy/pgdata-safety.sh layout        # ok | legacy | absent
#   deploy/pgdata-safety.sh guard         # migrate legacy if needed, mark, exit 0 when safe
#   deploy/pgdata-safety.sh backup [lbl]  # dump every database to backups/postgres/<ts>-<lbl>
#   deploy/pgdata-safety.sh restore <dir> # restore a backup dir produced by `backup`
#   deploy/pgdata-safety.sh init|run|loop|drill [snap]|status|restore-snapshot <snap>
#                                         # off-host backups — see that section
#   deploy/pgdata-safety.sh integrity     # the daily read check, now
#   deploy/pgdata-safety.sh scan <table> [db]  # read a table row by row, name bad rows
#
# Callers may set COMPOSE_CMD (default `docker compose`) and must run from, or
# set SYNAP_DEPLOY_DIR to, the deploy dir that holds docker-compose.yml.
# ============================================================================
: "${COMPOSE_CMD:=docker compose}"
: "${RED:=\033[0;31m}"
: "${GREEN:=\033[0;32m}"
: "${BLUE:=\033[0;34m}"
: "${YELLOW:=\033[1;33m}"
: "${NC:=\033[0m}"

# The ONE place the in-container layout is named. The compose file must agree;
# deploy/__tests__/pgdata-safety.test.sh fails the build when it does not.
PGDATA_MOUNT_TARGET="/home/postgres/pgdata"
PGDATA_CLUSTER_DIR="/home/postgres/pgdata/data"
# Services that write to postgres; stopped before the cluster is moved.
_PGS_WRITERS="backend backend-worker backend-canary realtime pod-admin pod-agent kratos"

_pgs_deploy_dir() { echo "${SYNAP_DEPLOY_DIR:-$(pwd)}"; }
# Where dumps and the init marker live. The host defaults are the deploy dir's
# backups/postgres and state/; the backup container sets SYNAP_BACKUPS_DIR /
# SYNAP_STATE_DIR / SYNAP_ENV_FILE to its mount points (docker-compose.yml).
_bk_backups_dir() { echo "${SYNAP_BACKUPS_DIR:-$(_pgs_deploy_dir)/backups/postgres}"; }
_bk_state_dir()   { echo "${SYNAP_STATE_DIR:-$(_pgs_deploy_dir)/state}"; }
_bk_env_file()    { echo "${SYNAP_ENV_FILE:-$(_pgs_deploy_dir)/.env}"; }
_pgs_log()  { printf "%b\n" "${BLUE}[pgdata] $*${NC}"; }
_pgs_warn() { printf "%b\n" "${YELLOW}[pgdata] ⚠️  $*${NC}" >&2; }
_pgs_err()  { printf "%b\n" "${RED}[pgdata] ❌ $*${NC}" >&2; }

# The project's postgres container id (running OR stopped), empty when none.
# Inside the backup container (SYNAP_PG_DIRECT=1) there is no docker: the
# client tools talk to postgres over the network (PGHOST) and the "container"
# is the literal `direct`.
_pgs_container() {
    if [ "${SYNAP_PG_DIRECT:-}" = 1 ]; then echo direct; return 0; fi
    (cd "$(_pgs_deploy_dir)" && $COMPOSE_CMD ps -a -q postgres 2>/dev/null | head -1)
}

# Run a postgres client tool against container $1 (or directly when `direct`).
# _pgs_xi also forwards stdin (pg_restore reading a dump).
_pgs_x()  { _pgs_c="$1"; shift; if [ "$_pgs_c" = direct ]; then "$@"; else docker exec "$_pgs_c" "$@"; fi; }
_pgs_xi() { _pgs_c="$1"; shift; if [ "$_pgs_c" = direct ]; then "$@"; else docker exec -i "$_pgs_c" "$@"; fi; }

_pgs_psql() {
    local c="$1" db="$2" sql="$3"
    _pgs_x "$c" psql -U synap -d "$db" -v ON_ERROR_STOP=1 -Atc "$sql"
}

# "users|entities|api_keys" of the synap db — the fingerprint compared across a move.
_pgs_fingerprint() {
    _pgs_psql "$1" synap "select (select count(*) from users)||'|'||(select count(*) from entities)||'|'||(select count(*) from api_keys)" 2>/dev/null
}

# Does the live-or-restored count $2 agree with the dump in directory $1?
# A dump is taken while the pod keeps writing: pg_dump of one database is a
# snapshot at ITS start, so the restored count can be anywhere between the count
# read before the first dump (fingerprint.before) and the one read after the
# last (fingerprint). An exact match always passes; otherwise each of the three
# counts must lie within that range. A dump with no fingerprint.before (written
# by an older script) is held to an exact match, as it always was.
_pgs_fp_accepts() {
    local dir="$1" got="$2" want before
    [ -n "$got" ] || return 1
    want="$(cat "$dir/fingerprint" 2>/dev/null || true)"
    [ "$got" = "$want" ] && return 0
    before="$(cat "$dir/fingerprint.before" 2>/dev/null || true)"
    [ -n "$want" ] && [ -n "$before" ] || return 1
    awk -v a="$want" -v b="$before" -v g="$got" 'BEGIN {
        n = split(a, A, "|"); m = split(b, B, "|"); k = split(g, G, "|")
        if (n != 3 || m != 3 || k != 3) exit 1
        for (i = 1; i <= n; i++) {
            lo = (A[i] + 0 < B[i] + 0) ? A[i] + 0 : B[i] + 0
            hi = (A[i] + 0 < B[i] + 0) ? B[i] + 0 : A[i] + 0
            if (G[i] !~ /^[0-9]+$/ || G[i] + 0 < lo || G[i] + 0 > hi) exit 1
        }
        exit 0 }'
}

_pgs_wait_ready() {
    local c="$1" i
    for i in $(seq 1 60); do
        docker exec "$c" pg_isready -U synap -q 2>/dev/null && return 0
        sleep 2
    done
    return 1
}

# Prints the layout of the CURRENT postgres container:
#   absent — no postgres container exists for this project
#   ok     — its PGDATA lives on a mount (volume or bind)
#   legacy — its PGDATA lives in the container's writable layer (data loss on recreate)
pgdata_layout() {
    # POSIX only: deploy/update-pod.sh (#!/bin/sh — busybox ash in the
    # pod-agent image) sources this file; a bash-only `< <(...)` here was a
    # syntax error that killed every update-pod.sh run at source time.
    local c pgdata dest
    c="$(_pgs_container)"
    if [ -z "$c" ]; then echo absent; return 0; fi
    pgdata="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" | sed -n 's/^PGDATA=//p' | head -1)"
    [ -z "$pgdata" ] && pgdata="/var/lib/postgresql/data"
    while IFS= read -r dest; do
        [ -z "$dest" ] && continue
        if [ "$pgdata" = "$dest" ] || [ "${pgdata#"$dest"/}" != "$pgdata" ]; then
            echo ok; return 0
        fi
    done <<EOF
$(docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$c")
EOF
    echo legacy
}

# Record that this pod owns a real database. The postgres entrypoint refuses to
# initdb a blank cluster while this marker exists (compose layer 2).
pgdata_mark_initialized() {
    local c="$1" users
    users="$(_pgs_psql "$c" synap "select count(*) from users" 2>/dev/null || echo 0)"
    if [ "${users:-0}" -gt 0 ] 2>/dev/null; then
        mkdir -p "$(_bk_state_dir)"
        date -u +%Y-%m-%dT%H:%M:%SZ > "$(_bk_state_dir)/postgres-initialized"
    fi
}

_pgs_running() {
    if [ "$1" = direct ]; then pg_isready -q 2>/dev/null; return; fi
    [ -n "$1" ] && [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]
}

# pg_dump's stderr (file $1) as the operator should see it after a SUCCESSFUL
# dump: every line, except the block pg_dump prints for each TimescaleDB
# catalog table whose foreign keys form a loop. TimescaleDB marks its catalog
# tables as extension config tables, which pg_dump dumps data-only, so a
# FULL -Fc dump of a TimescaleDB database always prints (pg_dump_sort.c):
#   pg_dump: warning: there are circular foreign-key constraints on this table:
#   pg_dump: detail: hypertable
#   pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.
#   pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.
# Harmless here: the restore wraps timescaledb_pre_restore()/post_restore().
# Only a block that is EXACTLY that — one warning line, detail lines naming
# only hypertable / chunk / continuous_agg, both hint lines — is dropped; any
# other line, or a block that differs in any line, is passed through whole.
_pgs_dump_stderr_shown() {
    awk -v W1="pg_dump: warning: there are circular foreign-key constraints on this table:" \
        -v W2="pg_dump: warning: there are circular foreign-key constraints among these tables:" \
        -v D="pg_dump: detail: " \
        -v H1="pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints." \
        -v H2="pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem." '
        function show(  i) { for (i = 1; i <= n; i++) print buf[i]; n = 0; st = 0; odd = 0 }
        function start() { n = 0; buf[++n] = $0; st = 1; odd = 0 }
        BEGIN { known["hypertable"]; known["chunk"]; known["continuous_agg"] }
        st == 1 && index($0, D) == 1 { buf[++n] = $0; if (!(substr($0, length(D) + 1) in known)) odd = 1; next }
        st == 1 && $0 == H1 && n > 1 { buf[++n] = $0; st = 2; next }
        st == 2 && $0 == H2 { buf[++n] = $0; if (odd) show(); else { n = 0; st = 0 }; next }
        st != 0 { show() }
        $0 == W1 || $0 == W2 { start(); next }
        { print }
        END { show() }
    ' "$1"
}

# ── Unreadable rows (finding b5cac3b8, 13 Dec 2026) ─────────────────────────
# One bit flipped in a page of Postgres's shared memory made one events row
# unreadable ("unknown type of jsonb container"); pg_dump failed for 9 hours
# and every run said only "database dump failed". The disk copy was intact: a
# restart fixed it, and an UPDATE of the row would have written the flip to
# disk. So a failed dump now names the row, and a daily read check finds one
# before the dump does.
#
# _pgs_scan_sql is the ONE scan, read by both. Static SQL: the table, the mode
# and the limits arrive as settings (set_config from psql variables), so no
# name is ever spliced into SQL text. It runs inside BEGIN READ ONLY and
# writes nothing. Each row is read whole (`t::text` converts every column, so
# a broken jsonb, text or any other value fails); a row that fails is reported
# with its ctid and its id (read alone, which usually still works), its
# SQLSTATE and message, as one NOTICE line each, sent to the client the moment
# it is found (so a scan stopped by its time limit still reports what it saw).
#   synap.scan_mode   auto: read the whole table in one statement first (one
#                     sequential read, the daily cost) and go row by row only
#                     when that read fails; rows: row by row at once.
#   synap.scan_max_bad      stop after this many bad rows (20).
#   synap.scan_budget_ms    stop the row-by-row pass after this long; the
#                     result then says partial. statement_timeout is the
#                     backstop above it.
# Result line: `synap-scan result table=<t> status=ok|bad|partial|unlocated|missing
# rows=<n> bad=<k> ms=<ms>`. unlocated = the whole read failed and no single
# row did (the error is in the `wholeread` line before it).
# Measured on the founder's pod (14 Dec 2026, host load ~25): the open events
# chunk (151,571 rows, 174 MB) reads whole in 2.8 s; messages (206k, 386 MB)
# 3.7 s; inbound_deliveries (86k, 547 MB) 25 s; automation_runs (181k,
# 1.8 GB) 50 s.
_pgs_scan_sql() {
    cat <<'SQL'
DO $synap_scan$
DECLARE
  name text := current_setting('synap.scan_table', true);
  rel regclass;
  mode text := coalesce(nullif(current_setting('synap.scan_mode', true), ''), 'auto');
  max_bad int := coalesce(nullif(current_setting('synap.scan_max_bad', true), '')::int, 20);
  budget interval := coalesce(nullif(current_setting('synap.scan_budget_ms', true), '')::bigint, 600000) * interval '1 millisecond';
  t0 timestamptz := clock_timestamp();
  whole_failed boolean := false;
  has_id boolean;
  stopped boolean := false;
  r record;
  n bigint := 0;
  bad int := 0;
  rid text;
  st text;
  msg text;
BEGIN
  rel := to_regclass(name);
  IF rel IS NULL THEN
    RAISE NOTICE 'synap-scan result table=% status=missing rows=0 bad=0 ms=0', name;
    RETURN;
  END IF;
  IF mode = 'auto' THEN
    BEGIN
      EXECUTE format('SELECT count(*) FROM %s t WHERE length(t::text) >= 0', rel) INTO n;
      RAISE NOTICE 'synap-scan result table=% status=ok rows=% bad=0 ms=%', rel, n,
        round(extract(epoch FROM clock_timestamp() - t0) * 1000);
      RETURN;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT;
      whole_failed := true;
      RAISE NOTICE 'synap-scan wholeread table=% error=% %', rel, st, msg;
    END;
  END IF;
  has_id := EXISTS (SELECT 1 FROM pg_attribute
                     WHERE attrelid = rel AND attname = 'id' AND attnum > 0 AND NOT attisdropped);
  n := 0;
  FOR r IN EXECUTE format('SELECT ctid AS c FROM %s', rel) LOOP
    n := n + 1;
    BEGIN
      EXECUTE format('SELECT length(t::text) FROM %s t WHERE t.ctid = $1', rel) USING r.c;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT;
      bad := bad + 1;
      rid := '-';
      IF has_id THEN
        BEGIN
          EXECUTE format('SELECT id::text FROM %s WHERE ctid = $1', rel) INTO rid USING r.c;
        EXCEPTION WHEN OTHERS THEN
          rid := '?';
        END;
      END IF;
      RAISE NOTICE 'synap-scan bad table=% ctid=% id=% error=% %', rel, r.c, coalesce(rid, '-'), st, msg;
    END;
    IF bad >= max_bad OR (n % 1000 = 0 AND clock_timestamp() - t0 > budget) THEN
      stopped := true;
      EXIT;
    END IF;
  END LOOP;
  RAISE NOTICE 'synap-scan result table=% status=% rows=% bad=% ms=%', rel,
    CASE WHEN bad > 0 THEN 'bad' WHEN stopped THEN 'partial' WHEN whole_failed THEN 'unlocated' ELSE 'ok' END,
    n, bad, round(extract(epoch FROM clock_timestamp() - t0) * 1000);
END
$synap_scan$;
SQL
}

# Scan table $3 of database $2 (container $1) for unreadable rows; mode $4
# (auto|rows). Prints the scan's lines without their prefix (`bad …`,
# `wholeread …`, `result …`); when psql itself fails (time limit, database
# down) a last line `error <what psql said>`. Never writes: READ ONLY, and the
# name only ever reaches SQL as a setting. Lowest priority in the backup
# container ($_BK_PRIO); the scan's work is in the server, so its real bound
# is the budget (BACKUP_SCAN_BUDGET_SECONDS, default 600) plus a 60 s
# statement_timeout above it.
_pgs_scan() {
    local c="$1" db="$2" tbl="$3" mode="${4:-auto}" budget out rc
    budget="$(_bk_cfg BACKUP_SCAN_BUDGET_SECONDS)"; budget="${budget:-600}"
    case "$budget" in ''|*[!0-9]*) budget=600 ;; esac
    out="$( { printf '%s\n' "BEGIN READ ONLY;" "SET LOCAL statement_timeout = '$(( budget + 60 ))s';" \
                "SELECT set_config('synap.scan_table', :'tbl', true), set_config('synap.scan_mode', :'mode', true), set_config('synap.scan_budget_ms', :'budget_ms', true), set_config('synap.scan_max_bad', '20', true);"
              _pgs_scan_sql
              printf '%s\n' "COMMIT;"; } \
            | _pgs_xi "$c" ${_BK_PRIO:-} psql -X -q -U synap -d "$db" -v ON_ERROR_STOP=1 \
                  -v tbl="$tbl" -v mode="$mode" -v budget_ms="$(( budget * 1000 ))" -f - 2>&1 >/dev/null)"; rc=$?
    printf '%s\n' "$out" | sed -n 's/.*synap-scan //p'
    if [ "$rc" != 0 ]; then
        printf 'error %s\n' "$(printf '%s\n' "$out" | grep -v 'synap-scan ' | grep -m1 -E 'ERROR|FATAL|error' | sed 's/^psql:[^ ]* //')"
    fi
    return 0
}

# The table a failed pg_dump names (its stderr, file $1): the schema-qualified
# name from "Command was: COPY <name> (…" when there, else the bare name from
# 'Dumping the contents of table "<name>" failed'. Nothing (return 1) when the
# failure names no table, or a name outside [A-Za-z0-9_."] (it then reaches no
# scan; it would only ever reach SQL as a setting anyway).
_pgs_dump_failed_table() {
    local t
    t="$(sed -n 's/.*Command was: COPY \([^ (]*\).*/\1/p' "$1" | head -n 1)"
    [ -n "$t" ] || t="$(sed -n 's/.*Dumping the contents of table "\([^"]*\)" failed.*/\1/p' "$1" | head -n 1)"
    case "$t" in ''|*[!A-Za-z0-9_.\"]*) return 1 ;; esac
    printf '%s\n' "$t"
}

# One line for backup_runs.detail and the log from a scan's lines ($1):
# "bad rows (2): ctid (5143,7) id 19b6… [XX000 unknown type of jsonb container]; …;
# scan ok|bad|partial… <n> rows <ms> ms". At most 20 rows (the scan stops there).
_pgs_scan_summary() {
    printf '%s\n' "$1" | awk '
        /^bad / { n++; c = $0; sub(/.* ctid=/, "", c); sub(/ .*/, "", c)
                  i = $0; sub(/.* id=/, "", i); sub(/ .*/, "", i)
                  e = $0; sub(/.* error=/, "", e)
                  rows = rows (rows == "" ? "" : "; ") "ctid " c " id " i " [" e "]" }
        /^wholeread / { w = $0; sub(/.* error=/, "", w) }
        /^result / { s = $0; sub(/.* status=/, "", s); sub(/ .*/, "", s)
                     r = $0; sub(/.* rows=/, "", r); sub(/ .*/, "", r)
                     m = $0; sub(/.* ms=/, "", m) }
        /^error / { x = substr($0, 7) }
        END {
            out = ""
            if (n) out = "bad rows (" n "): " rows
            if (s == "unlocated") out = out (out == "" ? "" : "; ") "the whole table fails to read [" w "] but no single row does"
            if (s != "") out = out (out == "" ? "" : "; ") "scan " s ", " r " rows, " m " ms"
            if (x != "") out = out (out == "" ? "" : "; ") "scan stopped: " x
            if (out == "") out = "scan gave no result"
            print out
        }'
}

# Is the scan (lines $1) clean: a result `ok` and nothing else wrong?
_pgs_scan_clean() {
    printf '%s\n' "$1" | grep -q '^result .* status=ok ' && ! printf '%s\n' "$1" | grep -q '^error '
}

# After pg_dump of database $2 failed with stderr file $3: name the table, scan
# it, and print one line saying what is unreadable (for backup_runs.detail and
# the log). Prints nothing when the failure names no table.
_pgs_dump_explain() {
    local c="$1" db="$2" log="$3" t err lines
    t="$(_pgs_dump_failed_table "$log")" || return 0
    err="$(sed -n 's/.*Error message from server: //p' "$log" | head -n 1 | tr -s ' ')"
    _pgs_err "pg_dump of '$db' failed on table $t${err:+ ($err)}: scanning it row by row (read only)"
    lines="$(_pgs_scan "$c" "$db" "$t" rows)"
    printf 'table %s of %s%s: %s\n' "$t" "$db" "${err:+ [$err]}" "$(_pgs_scan_summary "$lines")"
}

# Dump every non-template database of $1 into dir $2 as <db>.dump, read each
# dump's table of contents back (an unreadable dump is a failure), and record
# the users|entities|api_keys fingerprint in $2/fingerprint — the number a
# drill or a restore later compares against — plus the same count read BEFORE
# the first dump in $2/fingerprint.before: the pod keeps writing while the
# dumps run, so a restore is checked against the range (_pgs_fp_accepts). pg_dump's stderr is kept beside
# each dump (<db>.dump.log): all of it is shown when the dump fails, and
# without the known TimescaleDB catalog warnings when it succeeds
# (_pgs_dump_stderr_shown). Non-zero on any failure; the caller removes $2.
# The databases a dump covers, one per line. An aside copy left by an
# interrupted restore is not a database of this pod.
_pgs_dump_dbs() {
    _pgs_psql "$1" postgres "select datname from pg_database where not datistemplate and datname <> 'postgres' and right(datname, 13) <> '__pre_restore' order by 1"
}

# $_BK_PRIO and $_BK_DUMP_TIMEOUT (set by backup_run, empty elsewhere) prefix
# the dump and its read-back: the hourly dump runs at the lowest priority and
# is time-bounded; a pre-update dump (pgdata_backup) runs at the normal
# priority, since an update waits on it. A dump or read-back stopped by the
# time limit returns 124 (the caller names it); any other failure returns 1.
_pgs_dump_into() {
    local c="$1" tmp="$2" db dbs r
    mkdir -p "$tmp" || return 1
    _pgs_fingerprint "$c" > "$tmp/fingerprint.before" 2>/dev/null || : > "$tmp/fingerprint.before"
    dbs="$(_pgs_dump_dbs "$c")" || {
        _pgs_err "cannot list databases"; return 1; }
    [ -n "$dbs" ] || { _pgs_err "no databases to dump"; return 1; }
    for db in $dbs; do
        _pgs_x "$c" ${_BK_PRIO:-} ${_BK_DUMP_TIMEOUT:-} pg_dump -U synap -Fc "$db" > "$tmp/$db.dump" 2> "$tmp/$db.dump.log"; r=$?
        if [ "$r" != 0 ]; then
            cat "$tmp/$db.dump.log" >&2
            case "$r" in 124|137) [ -n "${_BK_DUMP_TIMEOUT:-}" ] && { _pgs_err "pg_dump of '$db' passed its time limit and was stopped"; return 124; } ;; esac
            _pgs_err "pg_dump failed for '$db'"
            # Name the unreadable row (finding b5cac3b8): kept in $tmp/failure
            # for the caller's record, and logged.
            _pgs_dump_explain "$c" "$db" "$tmp/$db.dump.log" > "$tmp/failure"
            [ -s "$tmp/failure" ] && _pgs_err "$(cat "$tmp/failure")"
            return 1
        fi
        _pgs_dump_stderr_shown "$tmp/$db.dump.log" >&2
        _pgs_xi "$c" ${_BK_PRIO:-} ${_BK_DUMP_TIMEOUT:-} pg_restore -l < "$tmp/$db.dump" > /dev/null; r=$?
        if [ "$r" != 0 ]; then
            case "$r" in 124|137) [ -n "${_BK_DUMP_TIMEOUT:-}" ] && { _pgs_err "reading back the dump of '$db' passed its time limit and was stopped"; return 124; } ;; esac
            _pgs_err "dump of '$db' is unreadable"; return 1
        fi
    done
    _pgs_fingerprint "$c" > "$tmp/fingerprint"
}

# Dump every non-template database into backups/postgres/<ts>-<label>/<db>.dump.
# Each dump's table of contents is read back; an unreadable dump is a failure.
pgdata_backup() {
    local label="${1:-manual}" c dir tmp ts
    c="$(_pgs_container)"
    if ! _pgs_running "$c"; then
        _pgs_err "postgres is not running — cannot take a backup"
        return 1
    fi
    ts="$(date -u +%Y%m%dT%H%M%SZ)"
    dir="$(_bk_backups_dir)/${ts}-${label}"
    tmp="${dir}.partial"
    _pgs_dump_into "$c" "$tmp" || { rm -rf "$tmp"; return 1; }
    mv "$tmp" "$dir" || return 1
    _pgs_log "backup written: $dir ($(du -sh "$dir" | cut -f1))" >&2
    # Keep the newest 5 pre-update/manual dumps (and every pinned one); the
    # scheduled ones are pruned by backup_run.
    _bk_prune_label "$label" 5
    echo "$dir"
}

# Dumps an update record still points to — `synap restore <dump>` was printed
# for them, so they are never pruned: the newest rolled-back update whose schema
# moved (state/events.jsonl: the one whose restore command is still the right
# one), the latest outcome (state/last-update.json) and the running release's
# pre-update dump (state/current-release.json). One basename per line. Returns
# 1 when a record exists but cannot be read (no jq): an unreadable keep-list is
# not an empty one, so the caller then prunes nothing.
_bk_pinned_dumps() {
    local s ev
    s="$(_bk_state_dir)"
    [ -s "$s/events.jsonl" ] || [ -s "$s/last-update.json" ] || [ -s "$s/current-release.json" ] || return 0
    command -v jq >/dev/null 2>&1 || return 1
    if [ -s "$s/events.jsonl" ]; then
        # Line by line: one torn line (an interrupted append) never hides the rest.
        ev="$(jq -rR 'fromjson? | select(.kind == "pod.update" and (.status == "rolled_back" or .status == "rollback_failed")
                and (.schema == "migrated" or .schema == "unknown") and (.backup // "") != "") | .backup' "$s/events.jsonl")" || return 1
        printf '%s\n' "$ev" | tail -n 1
    fi
    if [ -s "$s/last-update.json" ]; then jq -r '.backup // empty' "$s/last-update.json" 2>/dev/null || return 1; fi
    if [ -s "$s/current-release.json" ]; then jq -r '.preUpdateBackup // empty' "$s/current-release.json" 2>/dev/null || return 1; fi
}

# Remove all but the newest <keep> <label> dumps — never a pinned one
# (_bk_pinned_dumps). The ONE pruner of labelled dumps: pgdata_backup and the
# update's _ue_prune_images both come here.
_bk_prune_label() { # <label> <keep>
    local pinned d
    pinned="$(_bk_pinned_dumps)" || {
        _pgs_warn "cannot read the update records in $(_bk_state_dir) (jq missing?) — no $1 dump pruned this time"
        return 0
    }
    pinned="$(printf '%s\n' "$pinned" | sed 's#.*/##')"
    ls -1d "$(_bk_backups_dir)/"*-"$1" 2>/dev/null | sort \
        | awk -v n="$2" '{ a[NR] = $0 } END { for (i = 1; i <= NR - n; i++) print a[i] }' \
        | while IFS= read -r d; do
            printf '%s\n' "$pinned" | grep -qxF "${d##*/}" || rm -rf "$d"
        done
}

# Restore a directory written by pgdata_backup (or the postgres-backup service)
# into FRESH databases, all or nothing. Stops writers, restarts nothing.
#
# Never `pg_restore --clean` into the live database: it cannot drop TimescaleDB
# hypertable constraints ("ONLY option not supported on hypertable operations")
# nor pg-boss partitions whose foreign keys depend on the queue key, and it
# keeps every object created after the dump. The 2026-10-20 rollback of
# pod.antoinesrvt reported 199 errors, called them "often harmless" and lost
# the events primary key; the users|entities|api_keys fingerprint still matched.
#
# So each <db>.dump goes into a new database: the live one is renamed aside
# (<db>__pre_restore), a new one is created with its encoding and locale, and a
# dump that carries timescaledb is restored between timescaledb_pre_restore()
# and timescaledb_post_restore() (TimescaleDB's documented procedure). ANY
# pg_restore error fails the restore: every database restored so far is
# dropped and its aside copy renamed back, so a failed restore leaves the
# databases exactly as they were. On success the aside copies are dropped.
_PGS_ASIDE_SUFFIX="__pre_restore"

# Does database $2 exist? Prints yes | no | error. Never folds a failed
# query into "no": the restore renames, creates and drops on this answer, and
# a "no" for a live database once led the revert to drop it.
_pgs_db_state() {
    local n
    n="$(_pgs_psql "$1" postgres "select count(*) from pg_database where datname='$2'" 2>/dev/null)" || { echo error; return 0; }
    case "$n" in 1) echo yes ;; 0) echo no ;; *) echo error ;; esac
}

# Rename database $2 to $3. Writers are stopped, but a client can still be
# attached (hydra, the backup loop): end its sessions first, and retry a few
# times in case one reconnects in between.
_pgs_rename_db() {
    local c="$1" from="$2" to="$3" i
    for i in 1 2 3 4 5; do
        _pgs_psql "$c" postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname='$from' and pid <> pg_backend_pid()" >/dev/null 2>&1
        _pgs_psql "$c" postgres "alter database \"$from\" rename to \"$to\"" >/dev/null 2>&1 && return 0
        sleep 1
    done
    _pgs_err "could not rename database '$from' to '$to' (still in use?)"
    return 1
}

# Undo this run: drop only the databases it CREATED ($2), then rename back only
# the live ones it SET ASIDE ($3). A database this run did not create is never
# dropped. Best effort; says what it could not undo.
_pgs_restore_revert() {
    local c="$1" db
    for db in $2; do
        _pgs_psql "$c" postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname='$db' and pid <> pg_backend_pid()" >/dev/null 2>&1
        _pgs_psql "$c" postgres "drop database if exists \"$db\"" >/dev/null 2>&1 \
            || _pgs_err "could not drop the partly restored '$db'"
    done
    for db in $3; do
        _pgs_rename_db "$c" "${db}${_PGS_ASIDE_SUFFIX}" "$db" \
            || _pgs_err "could not put '$db' back: the pre-restore copy is still '${db}${_PGS_ASIDE_SUFFIX}'"
    done
}

# Restore dump $3 into a new database $2 (the live one is already aside, or
# never existed; $4 = encoding|collate|ctype to create it with, empty = the
# cluster default). Prints pg_restore's first errors and returns 1 on any.
_pgs_restore_into_fresh() {
    local c="$1" db="$2" f="$3" props="$4" opts="" ts=0 errf rc=0
    _PGS_CREATED=""
    if [ -n "$props" ]; then
        opts=" template template0 encoding '$(echo "$props" | cut -d'|' -f1)' lc_collate '$(echo "$props" | cut -d'|' -f2)' lc_ctype '$(echo "$props" | cut -d'|' -f3)'"
    fi
    _pgs_psql "$c" postgres "create database \"$db\"${opts}" >/dev/null || { _pgs_err "could not create database '$db'"; return 1; }
    _PGS_CREATED=1
    if _pgs_xi "$c" pg_restore -l < "$f" 2>/dev/null | grep -q ' EXTENSION - timescaledb'; then
        ts=1
        _pgs_psql "$c" "$db" "create extension if not exists timescaledb" >/dev/null \
            && _pgs_psql "$c" "$db" "select timescaledb_pre_restore()" >/dev/null \
            || { _pgs_err "could not prepare '$db' for a TimescaleDB restore"; return 1; }
    fi
    errf="$(mktemp)"
    _pgs_xi "$c" pg_restore -U synap -d "$db" --no-owner < "$f" 2> "$errf" || rc=$?
    if [ "$ts" = 1 ]; then
        _pgs_psql "$c" "$db" "select timescaledb_post_restore()" >/dev/null || rc=1
    fi
    if [ "$rc" != 0 ] || grep -q 'pg_restore: error:' "$errf"; then
        _pgs_err "restoring '$db' failed ($(grep -c 'pg_restore: error:' "$errf") error(s)); first ones:"
        grep 'pg_restore: error:' "$errf" | head -5 | sed 's/^/    /' >&2
        rm -f "$errf"
        return 1
    fi
    rm -f "$errf"
}

# The backup loop (postgres-backup) must not dump a half-restored database
# and record it as a good backup: the restore holds the backup lock for its
# whole run, WAITING for a running backup to finish (the hourly run is short),
# unlike _bk_lock which skips. Its own fd (9), so it never touches fd 8.
_bk_lock_wait() {
    local b l i
    b="$(_bk_backups_dir)"; mkdir -p "$b" || return 1
    if _bk_lock_flock; then
        l="$b/.backup.flock"
        touch "$l" 2>/dev/null || { _pgs_err "cannot open the backup lock $l"; return 1; }
        exec 9>>"$l"
        flock -w "${SYNAP_RESTORE_LOCK_WAIT:-1800}" 9 && return 0
        exec 9>&-
    else
        l="$b/.backup.lock"
        for i in $(seq 1 "${SYNAP_RESTORE_LOCK_WAIT:-1800}"); do
            mkdir "$l" 2>/dev/null && return 0
            sleep 1
        done
    fi
    _pgs_err "a backup run still holds $l after ${SYNAP_RESTORE_LOCK_WAIT:-1800}s — nothing was restored"
    return 1
}
_bk_unlock_wait() {
    if _bk_lock_flock; then exec 9>&-
    else rmdir "$(_bk_backups_dir)/.backup.lock" 2>/dev/null || true; fi
}

pgdata_restore() {
    local rc=0
    _bk_lock_wait || return 1
    _pgdata_restore_locked "$@" || rc=$?
    _bk_unlock_wait
    return "$rc"
}

_pgdata_restore_locked() {
    local dir="$1" c f db props created="" aside="" need avail state
    if [ ! -d "$dir" ] || ! ls "$dir"/*.dump >/dev/null 2>&1; then
        _pgs_err "no *.dump files in '$dir'"; return 1
    fi
    c="$(_pgs_container)"
    [ -z "$c" ] && { _pgs_err "no postgres container"; return 1; }
    for f in "$dir"/*.dump; do
        db="$(basename "$f" .dump)"
        case "$(_pgs_db_state "$c" "${db}${_PGS_ASIDE_SUFFIX}")" in
            no) ;;
            yes) _pgs_err "a previous restore left '${db}${_PGS_ASIDE_SUFFIX}' (it may hold the only good copy) — inspect it, then drop or rename it, and restore again"; return 1 ;;
            *) _pgs_err "cannot read the database list — nothing was changed"; return 1 ;;
        esac
    done
    # The fresh copies sit beside the live ones until the restore is proven:
    # refuse up front (nothing stopped yet) when the volume cannot hold both.
    # sum(bigint) is numeric in postgres: cast, and only ever do shell
    # arithmetic on what is digits (a decimal aborted the restore under bash).
    need="$(_pgs_psql "$c" postgres "select (coalesce(sum(pg_database_size(datname)),0)/1024)::bigint from pg_database where not datistemplate and datname <> 'postgres'" 2>/dev/null)"
    avail="$(_pgs_x "$c" df -Pk "$PGDATA_MOUNT_TARGET" 2>/dev/null | awk 'NR==2{print $4}')"
    case "${need}:${avail}" in *[!0-9:]*|:*|*:) need=""; avail="" ;; esac
    if [ -z "$need" ]; then
        _pgs_warn "could not measure the room on the postgres volume; restoring anyway (the fresh copies need about as much again as the live databases)"
    elif [ "$avail" -lt $(( need + need / 10 )) ]; then
        _pgs_err "not enough room to restore beside the live databases: need ~$(( need / 1024 )) MB free on the postgres volume, have $(( avail / 1024 )) MB — nothing was changed"
        return 1
    fi
    (cd "$(_pgs_deploy_dir)" && $COMPOSE_CMD stop $_PGS_WRITERS 2>/dev/null)
    for f in "$dir"/*.dump; do
        db="$(basename "$f" .dump)"
        _pgs_log "restoring $db into a fresh database ..."
        props=""
        state="$(_pgs_db_state "$c" "$db")"
        case "$state" in
            yes)
                props="$(_pgs_psql "$c" postgres "select pg_encoding_to_char(encoding)||'|'||datcollate||'|'||datctype from pg_database where datname='$db'")" \
                    && _pgs_rename_db "$c" "$db" "${db}${_PGS_ASIDE_SUFFIX}" \
                    || { _pgs_restore_revert "$c" "$created" "$aside"; return 1; }
                aside="${aside} ${db}" ;;
            no) ;;
            *) _pgs_err "cannot tell whether '$db' exists — putting every database back as it was"
               _pgs_restore_revert "$c" "$created" "$aside"; return 1 ;;
        esac
        if ! _pgs_restore_into_fresh "$c" "$db" "$f" "$props"; then
            _pgs_err "the restore of '$dir' failed — putting every database back as it was"
            [ -n "$_PGS_CREATED" ] && created="${created} ${db}"
            _pgs_restore_revert "$c" "$created" "$aside"
            return 1
        fi
        created="${created} ${db}"
    done
    for db in $aside; do
        _pgs_psql "$c" postgres "drop database \"${db}${_PGS_ASIDE_SUFFIX}\"" >/dev/null \
            || _pgs_warn "restored, but could not drop the pre-restore copy '${db}${_PGS_ASIDE_SUFFIX}' — drop it by hand"
    done
    _pgs_log "restored fingerprint (users|entities|api_keys): $(_pgs_fingerprint "$c")"
    pgdata_mark_initialized "$c"
}

# Move a cluster out of a legacy container layer into the project's
# postgres_data volume, then bring postgres up on the volume and prove the data
# came across. A rescue image of the legacy container is committed first.
pgdata_migrate_legacy() {
    local c project volume image pgdata before after running rescue ts
    c="$(_pgs_container)"
    [ -z "$c" ] && { _pgs_err "no postgres container to migrate"; return 1; }
    project="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$c")"
    image="$(docker inspect -f '{{.Config.Image}}' "$c")"
    pgdata="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" | sed -n 's/^PGDATA=//p' | head -1)"
    [ -z "$pgdata" ] && pgdata="/var/lib/postgresql/data"
    volume="${project}_postgres_data"
    ts="$(date -u +%Y%m%d%H%M%S)"

    _pgs_warn "postgres cluster at ${pgdata} lives in the container layer of $(printf %.12s "$c") — moving it into volume '${volume}'"

    running="$(docker inspect -f '{{.State.Running}}' "$c")"
    if [ "$running" != "true" ]; then
        docker start "$c" >/dev/null && _pgs_wait_ready "$c" || { _pgs_err "cannot start legacy postgres to dump it"; return 1; }
    fi
    before="$(_pgs_fingerprint "$c")"
    _pgs_log "fingerprint before move (users|entities|api_keys): ${before:-<none>}"
    pgdata_backup "pre-pgdata-move" >/dev/null || { _pgs_err "pre-move backup failed — not moving anything"; return 1; }

    (cd "$(_pgs_deploy_dir)" && $COMPOSE_CMD stop $_PGS_WRITERS 2>/dev/null)
    docker stop -t 120 "$c" >/dev/null || { _pgs_err "cannot stop postgres cleanly"; return 1; }

    rescue="pgdata-rescue/${project}-postgres:${ts}"
    docker commit "$c" "$rescue" >/dev/null || { _pgs_err "docker commit of the legacy container failed"; return 1; }
    _pgs_log "rescue image: ${rescue} (delete it once you are satisfied)"

    docker volume inspect "$volume" >/dev/null 2>&1 || docker volume create \
        --label com.docker.compose.project="$project" \
        --label com.docker.compose.volume=postgres_data "$volume" >/dev/null || return 1
    if docker run --rm --user 0 --entrypoint sh -v "$volume":/v "$image" -c 'test -s /v/data/PG_VERSION'; then
        _pgs_err "volume '${volume}' already holds a cluster — refusing to overwrite it. Inspect both by hand."
        return 1
    fi
    if ! docker cp "$c:$pgdata/." - | docker run --rm -i --user 0 --entrypoint sh -v "$volume":/v "$image" -c \
        'mkdir -p /v/data && tar -x -p --numeric-owner -f - -C /v/data && chown -R postgres:postgres /v && chmod 700 /v/data && test -s /v/data/PG_VERSION'; then
        _pgs_err "copying the cluster into '${volume}' failed — legacy container $(printf %.12s "$c") is untouched"
        return 1
    fi

    # Bring postgres up on the volume (the new compose mounts it at
    # PGDATA_MOUNT_TARGET) and prove the same data is there.
    (cd "$(_pgs_deploy_dir)" && $COMPOSE_CMD up -d --no-deps postgres) || return 1
    c="$(_pgs_container)"
    _pgs_wait_ready "$c" || { _pgs_err "postgres did not come up on the volume — restore with: docker run ${rescue}"; return 1; }
    after="$(_pgs_fingerprint "$c")"
    if [ "$(pgdata_layout)" != "ok" ] || [ "$after" != "$before" ]; then
        _pgs_err "post-move check failed: layout=$(pgdata_layout) before=${before} after=${after}. Data is safe in ${rescue} and backups/postgres."
        return 1
    fi
    _pgs_log "✓ cluster moved; fingerprint matches (${after})"
    pgdata_mark_initialized "$c"
}

# The ONE call every door makes before compose may recreate postgres.
pgdata_guard() {
    local layout c
    layout="$(pgdata_layout)"
    case "$layout" in
        absent) return 0 ;;
        legacy) pgdata_migrate_legacy || return 1 ;;
        ok) ;;
        *) _pgs_err "unknown layout '$layout'"; return 1 ;;
    esac
    c="$(_pgs_container)"
    if [ -n "$c" ] && [ "$(docker inspect -f '{{.State.Running}}' "$c")" = "true" ]; then
        pgdata_mark_initialized "$c"
    fi
    return 0
}

# ============================================================================
# Off-host backups — the ONE backup door (docs: backups-dr plan, Option B)
# ============================================================================
# A pod's backup is a restic snapshot of {every database dump, the MinIO
# objects, .env, state/}, encrypted ON THE POD with a password generated here
# (`synap backup init`) that only the owner holds (recovery kit) — the storage
# target and the control plane never can read it.
#
# The target is configured by .env only, storage-agnostic (restic URL syntax):
#   BACKUP_REPOSITORY=rest:https://host:8000/pod  |  s3:https://…/bucket/pod
#                     b2:bucket:pod               |  /mnt/backups/pod (tests)
#   credentials, mapped to restic's own names by stripping BACKUP_:
#   BACKUP_AWS_ACCESS_KEY_ID BACKUP_AWS_SECRET_ACCESS_KEY BACKUP_AWS_DEFAULT_REGION
#   BACKUP_B2_ACCOUNT_ID BACKUP_B2_ACCOUNT_KEY
#   BACKUP_RESTIC_REST_USERNAME BACKUP_RESTIC_REST_PASSWORD
#   BACKUP_HEARTBEAT_URL   optional dead-man URL, pinged after a successful push
#
# Doors (the `synap` CLI and the compose `postgres-backup` service call these;
# nothing else implements a backup):
#   backup_init               create the repo, password → state/backup (0600),
#                             kit → state/kit (0600, "pending" until the owner
#                             types back its last 6; printed too when interactive)
#   backup_run                dump → fingerprint gate → publish/rotate → push
#   backup_loop               backup_run every BACKUP_INTERVAL_SECONDS (+ drill)
#   backup_drill [snap]       restore a snapshot into a THROWAWAY postgres and
#                             compare the fingerprint recorded at backup time
#   backup_retention [--dry-run]  forget + prune per the ladder below (off unless
#                             BACKUP_RETENTION=true; `synap backup retention`)
#   backup_status             what is configured, last runs, alarms
#   backup_restore_snapshot   fresh-host restore: secrets → DBs → MinIO → compare
#
# RETENTION RUNS HERE, ON THE POD (founder, 2026-10-27): the repository
# password never leaves the pod, so nothing else can forget/prune it. The pod's
# B2 key has NO deleteFiles: restic then only HIDES what it prunes and the
# bucket lifecycle deletes it 30 days later, so a compromised pod — or a
# confused agent — can still only hide history, recoverable for 30 days.
# backup_retention is the ONE call site of forget/prune, and it never removes a
# snapshot unless a NEWER, COMPLETE one is kept (founder's rules 2a/2b):
#   * every push is tagged trigger:scheduled (the hourly loop) or
#     trigger:manual (`synap backup push`); untagged (older) snapshots count
#     as scheduled;
#   * scheduled snapshots keep a ladder, one per level, the older dropped when
#     a newer exists: restic's --keep-last 1 --keep-hourly 2 --keep-daily 2
#     --keep-weekly 2 --keep-monthly 2 (at most 5);
#   * manual snapshots never take a ladder slot; they keep their own newest
#     BACKUP_RETENTION_MANUAL_KEEP (3);
#   * nothing is removed when the last backup run failed (.push-failed,
#     .alarm) or the newest scheduled snapshot is not complete.
# deploy/__tests__/backup-offhost.test.sh holds every rule, and fails if any
# other function names forget/prune.
#
# Every run writes a metadata-only row into the `backup_runs` table (time,
# ok/failed/suspect, size, snapshot id, fingerprint, drill result) — never a
# secret. GET /status/backup reads it.
# ============================================================================
RESTIC_VERSION="0.19.1"
# sha256 of restic_${RESTIC_VERSION}_linux_<arch>.bz2 from the release's
# SHA256SUMS. A download that does not match is refused.
RESTIC_SHA256_AMD64="f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c"
RESTIC_SHA256_ARM64="a5f64aaab53d51e311fa3829124c5b703f2d14cf187d8640b6be3b2b49376465"
# The backup container's mount points. A snapshot always stores these paths
# (push runs in that container), so a restore knows where to find each part.
# docker-compose.yml must agree; backup-loop.test.sh checks it.
_BK_CT_BACKUPS="/backups"
_BK_CT_STATE="/synap-state"
_BK_CT_DEPLOY="/synap-deploy"
# The one restic host name, so `latest` is stable across container recreates.
_BK_HOST="synap-pod"

_bk_password_file() { echo "$(_bk_state_dir)/backup/restic-password"; }

# A config value: the process environment wins, else the pod's .env. Only the
# fixed keys this file names are ever read.
_bk_cfg() {
    local k="$1" v=""
    eval "v=\${$k:-}"
    if [ -z "$v" ] && [ -r "$(_bk_env_file)" ]; then
        v="$(sed -n "s/^$k=//p" "$(_bk_env_file)" | tail -n 1)"
        v="${v#\"}"; v="${v%\"}"; v="${v#\'}"; v="${v%\'}"
    fi
    printf '%s' "$v"
}

# The repository URL with any user:password@ removed, for display.
_bk_repo_display() { _bk_cfg BACKUP_REPOSITORY | sed 's#://[^/@]*@#://***@#'; }

_bk_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
    else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

_bk_bin() {  # restic|mc — the pinned copy in state/bin first, else PATH
    if [ -x "$(_bk_state_dir)/bin/$1" ]; then echo "$(_bk_state_dir)/bin/$1"
    else command -v "$1" 2>/dev/null || true; fi
}

# restic against the configured repository. Runs in a subshell so the
# credentials never leak into the caller's environment. A first argument
# --timeout=<seconds> bounds the run: TERM at the limit, KILL 60 s later
# (coreutils timeout, exit 124/137), so one stuck connection cannot hold the
# backup lock for ever (perso pod, 2026-10-27: a push hung 2 h, every later
# backup queued behind it, the service still "healthy").
_bk_restic() {
    local bin t=""
    case "${1:-}" in --timeout=*) t="${1#--timeout=}"; shift ;; esac
    bin="$(_bk_bin restic)"
    [ -n "$bin" ] || { _pgs_err "restic is not installed — run: synap backup init"; return 127; }
    (
        RESTIC_REPOSITORY="$(_bk_cfg BACKUP_REPOSITORY)"
        RESTIC_PASSWORD_FILE="${BACKUP_PASSWORD_FILE:-$(_bk_password_file)}"
        RESTIC_CACHE_DIR="$(_bk_backups_dir)/.restic-cache"
        export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE RESTIC_CACHE_DIR
        if [ -n "${_BK_TO_ID:-}" ]; then
            # An added destination (W2b): its repository and credentials come
            # from plan.json, never from .env; only restic's own names
            # (_bk_plan_repo_env filters them).
            RESTIC_REPOSITORY="$_BK_TO_REPO"
            while IFS= read -r _bk_kv; do
                [ -n "$_bk_kv" ] && export "${_bk_kv%%=*}=${_bk_kv#*=}"
            done <<EOF
$(_bk_plan_repo_env "$_BK_TO_ID")
EOF
        else
            for _bk_v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION \
                         B2_ACCOUNT_ID B2_ACCOUNT_KEY RESTIC_REST_USERNAME RESTIC_REST_PASSWORD; do
                _bk_x="$(_bk_cfg "BACKUP_$_bk_v")"
                [ -n "$_bk_x" ] && export "$_bk_v=$_bk_x"
            done
        fi
        if [ -n "$t" ]; then
            command -v timeout >/dev/null 2>&1 && exec ${_BK_PRIO:-} timeout -k 60 "$t" "$bin" "$@"
            _pgs_warn "no timeout(1) here: this restic run is not time-bounded"
        fi
        exec ${_BK_PRIO:-} "$bin" "$@"
    )
}

# Fetch the pinned restic into state/bin (shared with the backup container
# through the ./state mount), verified against the pinned checksum.
_bk_ensure_restic() {
    local dest arch sum url tmp
    dest="$(_bk_state_dir)/bin/restic"
    [ -x "$dest" ] && return 0
    case "$(uname -m)" in
        x86_64|amd64) arch=amd64; sum="$RESTIC_SHA256_AMD64" ;;
        aarch64|arm64) arch=arm64; sum="$RESTIC_SHA256_ARM64" ;;
        *) _pgs_err "no pinned restic build for $(uname -m)"; return 1 ;;
    esac
    url="https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${arch}.bz2"
    mkdir -p "$(dirname "$dest")" || return 1
    tmp="$dest.download"
    _pgs_log "fetching restic ${RESTIC_VERSION} (${arch})"
    if ! curl -fsSL --retry 3 -o "$tmp.bz2" "$url"; then
        _pgs_err "could not download $url"; rm -f "$tmp.bz2"; return 1
    fi
    if [ "$(_bk_sha256 "$tmp.bz2")" != "$sum" ]; then
        _pgs_err "checksum mismatch for $url — refusing to install it"; rm -f "$tmp.bz2"; return 1
    fi
    if command -v bunzip2 >/dev/null 2>&1; then bunzip2 -c "$tmp.bz2" > "$tmp"
    else python3 -c 'import bz2,sys; sys.stdout.buffer.write(bz2.decompress(open(sys.argv[1],"rb").read()))' "$tmp.bz2" > "$tmp"
    fi || { _pgs_err "could not decompress restic"; rm -f "$tmp" "$tmp.bz2"; return 1; }
    rm -f "$tmp.bz2"
    chmod 755 "$tmp" && mv "$tmp" "$dest"
}

# The MinIO client the backup container mirrors buckets with, in state/bin
# (the container mounts ./state). It is copied out of this pod's OWN running
# minio container (its image ships /usr/bin/mc and is pinned by digest in the
# release: nothing new is downloaded or trusted, and the client matches the
# server). That needs docker, which only the HOST has: the backup container
# has no docker CLI and no socket, so its auto-init used to die here and CP
# pods never initialised off-host backups (lab, 2026-10-19). The host now
# provides it on `synap install` and on every `synap update` (and `synap
# backup init`); the copy is refreshed when the minio image changes
# (state/bin/mc.image). Without docker this only checks the copy is there.
_bk_ensure_mc() {
    local dest c img
    dest="$(_bk_state_dir)/bin/mc"
    if ! command -v docker >/dev/null 2>&1; then
        [ -x "$dest" ] && return 0
        _pgs_err "mc is not in $(dirname "$dest") yet — the pod host provides it: run synap update (or synap backup init) there"
        return 1
    fi
    c="$(cd "$(_pgs_deploy_dir)" && $COMPOSE_CMD ps -q minio 2>/dev/null | head -1)"
    if [ -z "$c" ]; then
        [ -x "$dest" ] && return 0
        _pgs_err "minio is not running — cannot copy its mc client"; return 1
    fi
    img="$(docker inspect -f '{{.Image}}' "$c" 2>/dev/null)"
    [ -x "$dest" ] && [ -n "$img" ] && [ "$img" = "$(cat "$dest.image" 2>/dev/null)" ] && return 0
    mkdir -p "$(dirname "$dest")" || return 1
    docker cp "$c:/usr/bin/mc" "$dest.tmp" && chmod 755 "$dest.tmp" && mv "$dest.tmp" "$dest" \
        || { _pgs_err "could not copy mc out of the minio container"; rm -f "$dest.tmp"; return 1; }
    printf '%s\n' "$img" > "$dest.image"
}

# mc with a throwaway config dir and the pod's MinIO as alias `synapbk`.
# `read` (the export) uses the read-only backup user when the pod has one
# (deploy/storage-keys.sh); `write` (a restore) needs root.
_bk_mc_setup() { # [read|write]
    local bin user pass i
    bin="$(_bk_bin mc)"
    [ -n "$bin" ] || { _pgs_err "mc is not installed — run: synap backup init"; return 1; }
    user="$(_bk_cfg MINIO_ACCESS_KEY)"; pass="$(_bk_cfg MINIO_SECRET_KEY)"
    if [ "${1:-write}" = read ] && [ -n "$(_bk_cfg MINIO_BACKUP_ACCESS_KEY)" ] && [ -n "$(_bk_cfg MINIO_BACKUP_SECRET_KEY)" ]; then
        user="$(_bk_cfg MINIO_BACKUP_ACCESS_KEY)"; pass="$(_bk_cfg MINIO_BACKUP_SECRET_KEY)"
    fi
    _BK_MC_CFG="$(mktemp -d "${TMPDIR:-/tmp}/synap-mc.XXXXXX")" || return 1
    _BK_MC="$bin"
    for i in 1 2 3 4 5 6 7 8 9 10; do
        "$bin" --config-dir "$_BK_MC_CFG" alias set synapbk "${BACKUP_MINIO_URL:-http://minio:9000}" "$user" "$pass" >/dev/null 2>&1 \
            && "$bin" --config-dir "$_BK_MC_CFG" ls synapbk >/dev/null 2>&1 && return 0
        sleep 3
    done
    _pgs_err "cannot reach MinIO at ${BACKUP_MINIO_URL:-http://minio:9000}"
    rm -rf "$_BK_MC_CFG"; return 1
}
_bk_mc() { ${_BK_PRIO:-} "$_BK_MC" --config-dir "$_BK_MC_CFG" "$@"; }

# Consistent export of every bucket into $1/<bucket> through the S3 API (never
# a copy of MinIO's live on-disk format). Incremental: unchanged objects are
# not re-copied, deleted ones are removed from the export.
_bk_minio_export() {
    local stage="$1" b
    _bk_mc_setup read || return 1
    mkdir -p "$stage" || return 1
    for b in $(_bk_mc ls synapbk | awk '{print $NF}' | sed 's#/$##'); do
        _bk_mc mirror --overwrite --remove --quiet "synapbk/$b" "$stage/$b" >/dev/null \
            || { _pgs_err "mc mirror of bucket '$b' failed"; rm -rf "$_BK_MC_CFG"; return 1; }
    done
    rm -rf "$_BK_MC_CFG"
}

# The reverse, for a restore: every $1/<bucket> back into MinIO.
_bk_minio_import() {
    local stage="$1" d b
    [ -d "$stage" ] || { _pgs_err "no MinIO export at $stage"; return 1; }
    _bk_mc_setup write || return 1
    for d in "$stage"/*/; do
        [ -d "$d" ] || continue
        b="$(basename "$d")"
        _bk_mc mb --ignore-existing "synapbk/$b" >/dev/null \
            && _bk_mc mirror --overwrite --quiet "$d" "synapbk/$b" >/dev/null \
            || { _pgs_err "restoring bucket '$b' failed"; rm -rf "$_BK_MC_CFG"; return 1; }
        _pgs_log "restored bucket $b"
    done
    rm -rf "$_BK_MC_CFG"
}

# One run at a time (the hourly loop vs. a manual `synap backup push|drill`,
# which runs in its own `compose run` container on the same /backups mount).
# flock(1) on fd 8 (util-linux, Essential in the Ubuntu-based timescaledb-ha
# image and on every pod host): the kernel drops it when the holder dies, so a
# crashed run never leaves it behind. Without flock (SYNAP_LOCK_IMPL=mkdir or a
# macOS dev host): an atomic mkdir lock — stale after 6 h, and cleared by
# backup_loop at startup (a restarted service holds nothing). A refusal is a
# `failed` row in backup_runs, never a silent skip. <kind: backup|drill>
_bk_lock_flock() { [ "${SYNAP_LOCK_IMPL:-}" != mkdir ] && command -v flock >/dev/null 2>&1; }
_bk_lock() {
    local b l
    b="$(_bk_backups_dir)"
    mkdir -p "$b"
    if _bk_lock_flock; then
        l="$b/.backup.flock"
        # `exec` with a failing redirection exits a POSIX shell: prove it opens first.
        if touch "$l" 2>/dev/null; then
            exec 8>>"$l"
            flock -n 8 && return 0
            exec 8>&-
        fi
    else
        l="$b/.backup.lock"
        mkdir "$l" 2>/dev/null && return 0
        if [ -n "$(find "$l" -maxdepth 0 -mmin +360 2>/dev/null)" ]; then
            rm -rf "$l"; mkdir "$l" 2>/dev/null && return 0
        fi
    fi
    _pgs_err "another backup run holds $l — this ${1:-backup} run is skipped"
    # A skipped retention or read check simply runs when next due.
    case "${1:-backup}" in retention|integrity) return 1 ;; esac
    _bk_record "$(_pgs_container)" "${1:-backup}" failed "$(_bk_now)" "" "" "" "" "skipped: another backup or drill run held the lock"
    return 1
}
_bk_unlock() {
    if _bk_lock_flock; then exec 8>&-
    else rmdir "$(_bk_backups_dir)/.backup.lock" 2>/dev/null || true; fi
}

_bk_sql_str() {
    if [ -z "$1" ]; then echo NULL; else printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; fi
}
# Metadata row in backup_runs: kind status started_at size snapshot fp drill_fp detail.
# A failed insert is reported (the run's outcome is still on stderr and in the
# markers), never silently dropped.
_bk_record() {
    local c="$1" size="$5"
    case "$size" in ''|*[!0-9]*) size=NULL ;; esac
    _pgs_psql "$c" synap "insert into backup_runs (kind, status, started_at, finished_at, size_bytes, snapshot_id, fingerprint, drill_fingerprint, detail) values ($(_bk_sql_str "$2"), $(_bk_sql_str "$3"), $(_bk_sql_str "$4")::timestamptz, now(), $size, $(_bk_sql_str "$6"), $(_bk_sql_str "$7"), $(_bk_sql_str "$8"), $(_bk_sql_str "$9"))" >/dev/null 2>&1 \
        || _pgs_warn "could not record this $2 run ($3) in backup_runs — is migration 0295 applied?"
}

_bk_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
# Scheduled dumps, oldest first. `-daily` is the pre-2026-10-04 name; those
# rotate out with the rest.
_bk_good_dumps() { ls -1d "$(_bk_backups_dir)"/*-auto "$(_bk_backups_dir)"/*-daily 2>/dev/null | sort; }

# Local retention of the scheduled dumps: the newest BACKUP_KEEP (hourly
# buffer) PLUS the newest dump of each of the last BACKUP_KEEP_DAILY days, so
# going hourly did not shrink the local history from a week to hours. Disk on
# a 2026-10 pod: ~95 MB a set, so 6 + 7 ≈ 1.2 GB. The off-host repository is
# the long history. Never called for a SUSPECT run.
_bk_prune_good() {
    local all keep d
    all="$(_bk_good_dumps)"
    [ -n "$all" ] || return 0
    keep="$( { printf '%s\n' "$all" | tail -n "${BACKUP_KEEP:-6}"
               printf '%s\n' "$all" | awk -F/ '{ last[substr($NF, 1, 8)] = $0 } END { for (k in last) print last[k] }' \
                   | sort | tail -n "${BACKUP_KEEP_DAILY:-7}"; } | sort -u)"
    for d in $all; do
        printf '%s\n' "$keep" | grep -qxF "$d" || rm -rf "$d"
    done
}

# The prefix that runs a command at the lowest CPU and disk priority this
# container may set (finding 8e977380: the hourly full dump kept the 4-core
# host at load 15+): `nice -n 19` (raising one's own niceness needs no
# privilege) and `ionice -c 2 -n 7`, the lowest best-effort I/O level (left
# out when ionice is missing or refused). Not the idle class: under BFQ an
# idle-class reader can wait for ever on a busy disk, and the dump is now
# time-bounded, so idle would turn a busy hour into a failed backup (ops
# review of backend#1634). Words for an unquoted prefix; empty when neither
# tool works.
# Limits, said plainly: an I/O class is honoured only by the BFQ scheduler (the
# founder's pod runs mq-deadline and none: accepted, ignored), and the reads
# that serve pg_dump happen in the postgres server process, which no client
# can lower. nice is what bites (pg_dump's -Fc compression, restic's hashing
# and encryption); the skip below is what spares the server.
_bk_prio() {
    local p=""
    nice -n 19 true 2>/dev/null && p="nice -n 19"
    ionice -c 2 -n 7 true 2>/dev/null && p="${p:+$p }ionice -c 2 -n 7"
    printf '%s' "$p"
}

# What a dump would differ by, read without dumping: per database, when its
# statistics were last reset, how many user tables it has, and the rows ever
# inserted, updated or deleted in them (pg_stat_user_tables), outside the
# pgboss schema. Two equal signatures = nothing was written in between.
# Why this signal (decision D4 109ff6c8, design ca8931c8):
#   - the WAL position never stands still on a pod: pg-boss writes its queue
#     every minute (MEASURED 6 Dec 2026 on the founder's pod: 1,000+ pgboss
#     row writes in 5 minutes), so "WAL moved" would mean "always dump";
#   - xact_commit counts read-only transactions too;
#   - pgboss is the job queue: transient by design, and a restore never wants
#     its old jobs. Every other schema counts, the pod's data and history alike.
#   - a statistics reset (or a crash, which discards them) changes stats_reset
#     or lowers the counters: the signature differs and the run dumps.
# Blind spots, covered by the daily dump: DDL that adds or drops no table, and
# TRUNCATE (not counted in n_tup_del). Prints nothing and fails on any read
# error: a failed read is never "unchanged".
_bk_write_signature() {
    local c="$1" dbs db s out=""
    dbs="$(_pgs_dump_dbs "$c" 2>/dev/null)" && [ -n "$dbs" ] || return 1
    for db in $dbs; do
        s="$(_pgs_psql "$c" "$db" "select coalesce((select stats_reset::text from pg_stat_database where datname = current_database()), '-') || '/' || count(*) || '/' || coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) from pg_stat_user_tables where schemaname <> 'pgboss'" 2>/dev/null)" && [ -n "$s" ] || return 1
        out="$out$db=$s;"
    done
    printf '%s\n' "$out"
}

# Is this scheduled run needless? Only when ALL hold: the newest good dump
# carries the same write signature ($1); it was taken today (UTC), so one dump
# a day is kept whatever happens; no alarm and no failed push is pending; and,
# with an off-host repository, that dump reached it (its `snapshot` file).
# Prints that dump's directory.
_bk_unchanged() {
    local b last
    b="$(_bk_backups_dir)"; last="$(_bk_good_dumps | tail -n 1)"
    [ -n "$1" ] && [ -n "$last" ] || return 1
    [ "$(cat "$last/writes" 2>/dev/null)" = "$1" ] || return 1
    case "${last##*/}" in "$(date -u +%Y%m%d)"T*) ;; *) return 1 ;; esac
    [ ! -e "$b/.alarm" ] && [ ! -e "$b/.push-failed" ] || return 1
    [ -z "$(_bk_cfg BACKUP_REPOSITORY)" ] || [ -s "$last/snapshot" ] || return 1
    printf '%s\n' "$last"
}

_bk_heartbeat() {
    local url
    url="$(_bk_cfg BACKUP_HEARTBEAT_URL)"
    if [ -n "$url" ]; then
        curl -fsS -m 10 --retry 2 -o /dev/null "$url" || _pgs_warn "heartbeat ping failed"
    fi
}

# One backup cycle: dump every database, gate it on the fingerprint, publish
# and rotate, then push it off-host when a repository is configured.
# A SCHEDULED run whose data is unchanged since the newest good dump of today
# (_bk_unchanged) dumps and pushes nothing: it records an `ok` run "unchanged
# since <ts>" carrying that dump's snapshot and fingerprint, touches
# .unchanged (the healthcheck's freshness accepts it) and pings the heartbeat.
# A manual run (`synap backup push`) always dumps.
# Exit: 0 ok · 1 failed · 3 SUSPECT (data drop: kept aside, nothing pruned,
# nothing pushed, .alarm raised — a dump of an emptied pod must never rotate
# good copies out locally NOR become the newest off-host snapshot).
# Intentional wipe? remove state/postgres-initialized and backups/postgres/.alarm.
backup_run() {
    local trigger="${1:-manual}" c b ts tmp d fp users rest ents last prev suspect started rc sig="" ref since _BK_PRIO="" _BK_DUMP_TIMEOUT="" dlimit why
    c="$(_pgs_container)"; b="$(_bk_backups_dir)"
    _bk_lock backup || return 1
    started="$(_bk_now)"; ts="$(date -u +%Y%m%dT%H%M%SZ)"; tmp="$b/$ts.partial"
    # Inside the backup container only: a host-side docker exec is not ours to lower.
    [ "$c" = direct ] && _BK_PRIO="$(_bk_prio)"
    # Each database's dump and its read-back are stopped after
    # BACKUP_DUMP_TIMEOUT_SECONDS (default 1800 = 30 min; a dump of the
    # founder's 1.1 GB pod takes about 5): TERM at the limit, KILL 60 s
    # later. A stuck dump must not hold the backup lock and the disk for ever;
    # it is a FAILED run with its reason, never a success.
    dlimit="$(_bk_cfg BACKUP_DUMP_TIMEOUT_SECONDS)"; dlimit="${dlimit:-1800}"
    if [ "$c" = direct ]; then
        if command -v timeout >/dev/null 2>&1; then _BK_DUMP_TIMEOUT="timeout -k 60 $dlimit"
        else _pgs_warn "no timeout(1) here: this dump is not time-bounded"; fi
    fi
    if _pgs_running "$c"; then sig="$(_bk_write_signature "$c")" || sig=""; fi
    if [ "$trigger" = scheduled ] && ref="$(_bk_unchanged "$sig")"; then
        since="$(printf '%s' "${ref##*/}" | sed -n 's/^\([0-9]\{4\}\)\([0-9]\{2\}\)\([0-9]\{2\}\)T\([0-9]\{2\}\)\([0-9]\{2\}\)\([0-9]\{2\}\)Z.*/\1-\2-\3T\4:\5:\6Z/p')"
        printf 'unchanged since %s\n' "$since" > "$b/.unchanged"
        _pgs_log "[backup] unchanged since $since (nothing written) — no dump, no push"
        _bk_record "$c" backup ok "$started" "" "$(cat "$ref/snapshot" 2>/dev/null)" "$(cat "$ref/fingerprint" 2>/dev/null)" "" "unchanged since $since"
        [ -n "$(_bk_cfg BACKUP_REPOSITORY)" ] && _bk_heartbeat
        _bk_unlock; return 0
    fi
    rc=1
    if _pgs_running "$c"; then _pgs_dump_into "$c" "$tmp"; rc=$?; fi
    if [ "$rc" != 0 ]; then
        why="database dump failed"
        [ -s "$tmp/failure" ] && why="$why: $(cat "$tmp/failure")"
        rm -rf "$tmp"
        [ "$rc" = 124 ] && why="database dump timed out after ${dlimit}s and was stopped"
        _pgs_err "[backup] FAILED — $why; previous dumps kept"
        _bk_record "$c" backup failed "$started" "" "" "" "" "$why"
        _bk_unlock; return 1
    fi
    fp="$(cat "$tmp/fingerprint")"
    users="${fp%%|*}"; rest="${fp#*|}"; ents="${rest%%|*}"
    [ "$rest" = "$fp" ] && ents=""
    last="$(_bk_good_dumps | tail -n 1)"
    prev="$(cut -d'|' -f2 "$last/fingerprint" 2>/dev/null || true)"
    suspect=""
    if [ -e "$(_bk_state_dir)/postgres-initialized" ]; then
        [ "${users:-0}" -eq 0 ] 2>/dev/null && suspect="0 users"
        [ -z "$users" ] && suspect="no fingerprint (users unreadable)"
        [ -n "$prev" ] && [ "$prev" -gt 0 ] 2>/dev/null && [ $(( ${ents:-0} * 2 )) -lt "$prev" ] && suspect="entities $prev -> ${ents:-0}"
    fi
    if [ -n "$suspect" ]; then
        mv "$tmp" "$b/$ts-SUSPECT"
        echo "$suspect" > "$b/.alarm"
        _pgs_err "[backup] ALARM: $suspect — kept as SUSPECT, previous dumps NOT pruned, NOTHING pushed"
        ls -1d "$b"/*-SUSPECT 2>/dev/null | sort | head -n -3 | xargs -r rm -rf
        _bk_record "$c" backup suspect "$started" "" "" "$fp" "" "$suspect"
        _bk_unlock; return 3
    fi
    # The signature read BEFORE the dump: a write during it counts next time.
    [ -n "$sig" ] && printf '%s\n' "$sig" > "$tmp/writes"
    d="$b/$ts-auto"
    mv "$tmp" "$d" || { _bk_unlock; return 1; }
    rm -f "$b/.unchanged"
    _pgs_log "[backup] ok $d ($(du -sh "$d" | cut -f1), users|entities|api_keys $fp)"
    [ "${users:-0}" -gt 0 ] 2>/dev/null && { mkdir -p "$(_bk_state_dir)"; _bk_now > "$(_bk_state_dir)/postgres-initialized"; }
    rm -f "$b/.alarm"
    _bk_prune_good
    rc=0
    if [ -z "$(_bk_cfg BACKUP_REPOSITORY)" ]; then
        _bk_record "$c" backup ok "$started" "$(( $(du -sk "$d" | cut -f1) * 1024 ))" "" "$fp" "" "local only — no off-host repository configured"
    elif [ "$(_bk_plan database.offsite)" = false ]; then
        _bk_record "$c" backup ok "$started" "$(( $(du -sk "$d" | cut -f1) * 1024 ))" "" "$fp" "" "local only — the backup plan keeps copies on this server"
    else
        _bk_push "$c" "$d" "$fp" "$started" "$trigger"; rc=$?
    fi
    # The added destinations (W2b) get the same dump, which passed the
    # fingerprint gate above; each one's result goes to results.json.
    _bk_push_destinations "$d" "$fp" "$trigger" || true
    _bk_unlock; return $rc
}

# Snapshot {dump dir, MinIO export, .env, state/} into the repository. Only
# ever called by backup_run with a dump that passed the fingerprint gate.
# <trigger: scheduled|manual> becomes the snapshot's trigger: tag (retention).
_bk_push() {
    local c="$1" d="$2" fp="$3" started="$4" trigger="${5:-manual}" b stage out sid size limit rc
    b="$(_bk_backups_dir)"
    case "$d" in *-SUSPECT|*.partial) _pgs_err "refusing to push $d"; return 1 ;; esac
    if [ ! -s "${BACKUP_PASSWORD_FILE:-$(_bk_password_file)}" ]; then
        _bk_push_failed "$c" "$started" "$fp" "repository not initialised — run: synap backup init"; return 1
    fi
    stage="$b/.minio-mirror"
    set -- "$d" "$(_bk_env_file)" "$(_bk_state_dir)"
    if [ -n "$(_bk_cfg MINIO_ACCESS_KEY)" ] && _bk_files_offsite; then
        _bk_minio_export "$stage" || { _bk_push_failed "$c" "$started" "$fp" "MinIO export failed"; return 1; }
        _BK_STAGED=1
        set -- "$@" "$stage"
    fi
    limit="$(_bk_cfg BACKUP_PUSH_TIMEOUT_SECONDS)"; limit="${limit:-1800}"
    out="$(_bk_restic --timeout="$limit" backup --json --host "$_BK_HOST" --tag synap --tag "trigger:$trigger" --tag "fp:$fp" --tag "dump:$(basename "$d")" \
        --exclude "$(_bk_state_dir)/bin" --exclude "$(_bk_state_dir)/backup" --exclude "$(_bk_kit_dir)" --exclude "$(_bk_state_dir)/update.lock" \
        --exclude "$(_bk_plan_dir)" "$@")" || {
        rc=$?
        case "$rc" in
            124|137) _bk_push_failed "$c" "$started" "$fp" "restic backup timed out after ${limit}s (stuck connection?) and was stopped" ;;
            *) _bk_push_failed "$c" "$started" "$fp" "restic backup failed" ;;
        esac
        return 1
    }
    sid="$(printf '%s\n' "$out" | sed -n 's/.*"message_type": *"summary".*"snapshot_id": *"\([0-9a-f]*\)".*/\1/p' | tail -n 1)"
    size="$(printf '%s\n' "$out" | sed -n 's/.*"message_type": *"summary".*"total_bytes_processed": *\([0-9]*\).*/\1/p' | tail -n 1)"
    [ -n "$sid" ] || { _bk_push_failed "$c" "$started" "$fp" "restic reported no snapshot id"; return 1; }
    rm -f "$b/.push-failed"
    # What an unchanged run later reports as still off-host (_bk_unchanged).
    printf '%s\n' "$sid" > "$d/snapshot" 2>/dev/null || true
    _pgs_log "[backup] pushed snapshot $sid ($(_bk_repo_display))"
    _bk_record "$c" backup ok "$started" "$size" "$sid" "$fp" "" ""
    _bk_heartbeat
    return 0
}
_bk_push_failed() {
    _pgs_err "[backup] PUSH FAILED: $4 (the local dump is kept)"
    echo "$4" > "$(_bk_backups_dir)/.push-failed"
    _bk_record "$1" backup failed "$2" "" "" "$3" "" "$4"
}

# ── Added destinations (W2b; design 427051bd §1.2) ───────────────────────────
# plan.json's `repositories`: the places a pod admin added, each a restic
# repository with its credentials (resolved by the backend, design §1.3). Each
# gets the same snapshot as the .env repository, by its own `restic backup`
# (one code path per repository), after the dump passed the fingerprint gate.
# Nothing is ever pruned on an added destination yet, so "never prune without a
# newer complete copy" holds there trivially.

# One line per added repository of a valid plan: id<TAB>files<TAB>repository.
_bk_plan_repos() {
    local f; f="$(_bk_plan_dir)/plan.json"
    [ -r "$f" ] && [ -n "$(_bk_plan enabled)" ] || return 0
    python3 - "$f" <<'PY' 2>/dev/null || true
import json, re, sys
p = json.load(open(sys.argv[1]))
for r in p.get("repositories") or []:
    i, repo = r.get("id"), r.get("repository")
    if not (isinstance(i, str) and re.fullmatch(r"d-[0-9a-f]{8}", i)):
        continue
    if not (isinstance(repo, str) and re.fullmatch(r"(s3|rest):\S+", repo)):
        continue
    print("%s\t%s\t%s" % (i, "1" if r.get("files") is True else "0", repo))
PY
}

# The credentials of one added repository, KEY=VALUE lines, restic's own
# names only: a plan can never set anything else in restic's environment.
_bk_plan_repo_env() {
    python3 - "$(_bk_plan_dir)/plan.json" "$1" <<'PY' 2>/dev/null || true
import json, sys
keys = {"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_DEFAULT_REGION",
        "RESTIC_REST_USERNAME", "RESTIC_REST_PASSWORD"}
p = json.load(open(sys.argv[1]))
for r in p.get("repositories") or []:
    if r.get("id") != sys.argv[2]:
        continue
    for k, v in (r.get("env") or {}).items():
        if k in keys and isinstance(v, str) and v and "\n" not in v:
            print("%s=%s" % (k, v))
PY
}

# One destination's last push into results.json, for Backups to say per
# destination. state/backup-plan/ is the backend's (finding d40fbb18): the file
# is made by mktemp in state/backup/ (root's, the same filesystem) and renamed
# into place, never written through a link planted there.
_bk_dest_result() { # <id> <ok|failed> <snapshot> <detail>
    local d own tmp
    d="$(_bk_plan_dir)"; own="$(_bk_state_dir)/backup"
    (umask 077 && mkdir -p "$own") 2>/dev/null || return 0
    [ -d "$own" ] && [ ! -L "$own" ] || return 0
    tmp="$(mktemp "$own/.results.json.XXXXXX" 2>/dev/null)" || return 0
    python3 - "$d/results.json" "$1" "$2" "$3" "$4" "$(_bk_now)" > "$tmp" 2>/dev/null <<'PY'
import json, os, sys
path, i, st, snap, detail, at = sys.argv[1:7]
cur = {}
try:
    if not os.path.islink(path):
        o = json.load(open(path))
        if o.get("version") == 1 and isinstance(o.get("destinations"), dict):
            cur = o["destinations"]
except Exception:
    pass
cur[i] = {"at": at, "status": st, "snapshot": snap or None, "detail": detail or None}
print(json.dumps({"version": 1, "destinations": cur}))
PY
    if [ -s "$tmp" ] && chmod 644 "$tmp" && mv -f -T "$tmp" "$d/results.json" 2>/dev/null; then :; else rm -f "$tmp"; fi
}

# What the recovery kit says (founder, 10 Dec 2026: "The kit lists every
# destination with its credentials"): the password, the .env repository with
# its BACKUP_* credentials when there is one, and every added destination with
# its repository and its credentials, as plan.json carries them (resolved from
# the vault by the backend, design §1.3). Written only into the kit.
_bk_kit_for_destinations() { # <password file>
    local repo v kv
    printf '\n%s\n' "═══════════════════════ SYNAP BACKUP RECOVERY KIT ═══════════════════════"
    printf '%s\n' "Password   : $(cat "$1")"
    repo="$(_bk_cfg BACKUP_REPOSITORY)"
    if [ -n "$repo" ]; then
        printf '%s\n' "Repository : $repo"
        for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION B2_ACCOUNT_ID B2_ACCOUNT_KEY RESTIC_REST_USERNAME RESTIC_REST_PASSWORD; do
            kv="$(_bk_cfg "BACKUP_$v")"; [ -n "$kv" ] && printf '%s\n' "BACKUP_$v=$kv"
        done
    fi
    _bk_plan_repos | while IFS="$(printf '\t')" read -r _id _files _repo; do
        printf '%s\n' "Repository : $_repo"
        _bk_plan_repo_env "$_id" | while IFS= read -r _kv; do
            [ -n "$_kv" ] && printf '%s\n' "  $_kv"
        done
    done
    printf '%s\n' "Restore on a fresh host: put the password in a file (umask 077), then"
    printf '%s\n' "  RESTIC_REPOSITORY=<a repository above> <its credentials above> \\"
    printf '%s\n' "  ./synap restore --from-snapshot latest --password-file <that file>"
    printf '%s\n' "SAVE THIS IN TWO PLACES YOU CONTROL. It is not in the snapshots and not in"
    printf '%s\n' "any log. Without it the backups cannot be read."
    printf '%s\n\n' "═════════════════════════════════════════════════════════════════════════"
}

# The added destinations as the kit lists them, as one digest ("none" for
# none): when it changes, the kit is written again and waits to be saved.
_bk_kit_destinations_sig() {
    python3 - "$(_bk_plan_dir)/plan.json" <<'PY' 2>/dev/null || true
import hashlib, json, sys
try:
    p = json.load(open(sys.argv[1]))
except Exception:
    p = {}
rs = sorted([[r.get("id"), r.get("repository"), sorted((r.get("env") or {}).items())]
             for r in p.get("repositories") or []], key=str)
print(hashlib.sha256(json.dumps(rs, sort_keys=True).encode()).hexdigest() if rs else "none")
PY
}

# The whole kit, made by mktemp in state/backup/ (root's) and renamed into
# state/kit/ (the backend's: never written through a link planted there,
# finding d40fbb18), then given to the backend's uid like _bk_kit_layout does.
_bk_kit_write() { # <password file>
    local own tmp kit
    own="$(_bk_state_dir)/backup"; kit="$(_bk_kit_file)"
    _bk_kit_layout || return 1
    (umask 077 && mkdir -p "$own") 2>/dev/null || return 1
    [ -d "$own" ] && [ ! -L "$own" ] || return 1
    tmp="$(mktemp "$own/.kit.XXXXXX" 2>/dev/null)" || return 1
    if _bk_kit_for_destinations "$1" > "$tmp" && chmod 600 "$tmp" && mv -f -T "$tmp" "$kit" 2>/dev/null; then
        if [ "$(id -u)" = 0 ]; then chown "$_BK_BACKEND_UID" "$kit" 2>/dev/null || true; fi
        return 0
    fi
    rm -f "$tmp"; return 1
}

# Adding or removing a destination changes what the kit must say: written
# again, and marked pending so Backups asks to save it again. A kit already
# saying this set of destinations is left alone (no churn).
_bk_kit_sync() {
    local pw stamp sig
    pw="$(_bk_password_file)"
    [ -s "$pw" ] && [ -n "$(_bk_plan enabled)" ] || return 0
    stamp="$(_bk_state_dir)/backup/.kit-destinations"
    sig="$(_bk_kit_destinations_sig)"
    [ -n "$sig" ] || return 0
    [ "$(cat "$stamp" 2>/dev/null || echo none)" = "$sig" ] && return 0
    _bk_kit_write "$pw" || { _pgs_err "[backup] could not write the recovery kit for the added destinations"; return 1; }
    printf '%s\n' "$sig" > "$stamp"
    _bk_kit_mark pending
    _pgs_log "[backup] the destinations changed: the recovery kit was written again and waits to be saved"
}

# A pod with no backup password yet (self-hosted, nothing off-site): the first
# added destination creates it, and the recovery kit, marked pending so
# Backups asks the owner to save it (W2b default A, named in the PR).
_bk_dest_ensure_password() {
    local pw
    pw="$(_bk_password_file)"
    [ -s "$pw" ] && return 0
    _bk_ensure_restic || return 1
    (umask 077 && mkdir -p "$(dirname "$pw")" && chmod 700 "$(dirname "$pw")" \
        && od -An -tx1 -N32 /dev/urandom | tr -d ' \n' > "$pw.new" && chmod 600 "$pw.new") \
        || { rm -f "$pw.new"; return 1; }
    mv "$pw.new" "$pw" || return 1
    _bk_kit_sync
    _pgs_log "[backup] backup password created for the added destinations; the recovery kit waits to be saved"
}

# The same snapshot to every added destination: init its repository with the
# pod's password when it has none yet, then back up; each result recorded.
_bk_push_destinations() { # <dump dir> <fingerprint> <trigger>
    local d="$1" fp="$2" trigger="${3:-manual}" repos limit stage out sid
    repos="$(_bk_plan_repos)"
    [ -n "$repos" ] || { _bk_kit_sync || true; return 0; }
    if ! _bk_dest_ensure_password; then
        printf '%s\n' "$repos" | while IFS="$(printf '\t')" read -r id _f _r; do
            _bk_dest_result "$id" failed "" "no backup password: it could not be created"
        done
        return 1
    fi
    _bk_kit_sync || true
    limit="$(_bk_cfg BACKUP_PUSH_TIMEOUT_SECONDS)"; limit="${limit:-1800}"
    stage="$(_bk_backups_dir)/.minio-mirror"
    printf '%s\n' "$repos" | while IFS="$(printf '\t')" read -r id files repo; do
        [ -n "$id" ] || continue
        set -- "$d" "$(_bk_env_file)" "$(_bk_state_dir)"
        if [ "$files" = 1 ] && [ -n "$(_bk_cfg MINIO_ACCESS_KEY)" ]; then
            if [ "${_BK_STAGED:-}" != 1 ]; then
                _bk_minio_export "$stage" || { _bk_dest_result "$id" failed "" "MinIO export failed"; continue; }
                _BK_STAGED=1
            fi
            set -- "$@" "$stage"
        fi
        if ! (_BK_TO_ID="$id"; _BK_TO_REPO="$repo"; _bk_restic cat config >/dev/null 2>&1) \
            && ! (_BK_TO_ID="$id"; _BK_TO_REPO="$repo"; _bk_restic init >/dev/null 2>&1); then
            _pgs_err "[backup] $id: could not open or create its repository"
            _bk_dest_result "$id" failed "" "could not open or create the repository"
            continue
        fi
        out="$(_BK_TO_ID="$id"; _BK_TO_REPO="$repo"; _bk_restic --timeout="$limit" backup --json --host "$_BK_HOST" \
            --tag synap --tag "trigger:$trigger" --tag "fp:$fp" --tag "dump:$(basename "$d")" \
            --exclude "$(_bk_state_dir)/bin" --exclude "$(_bk_state_dir)/backup" --exclude "$(_bk_kit_dir)" \
            --exclude "$(_bk_state_dir)/update.lock" --exclude "$(_bk_plan_dir)" "$@")" || {
            _pgs_err "[backup] $id: restic backup failed"
            _bk_dest_result "$id" failed "" "restic backup failed"
            continue
        }
        sid="$(printf '%s\n' "$out" | sed -n 's/.*"message_type": *"summary".*"snapshot_id": *"\([0-9a-f]*\)".*/\1/p' | tail -n 1)"
        if [ -n "$sid" ]; then
            _pgs_log "[backup] $id: pushed snapshot $sid"
            _bk_dest_result "$id" ok "$sid" ""
        else
            _bk_dest_result "$id" failed "" "restic reported no snapshot id"
        fi
    done
    return 0
}

# The wait between two cycles, in steps of at most 30 s: returns 0 at once when
# the backend asked for a copy now (run-now.json, "Make the first copy", W2b),
# which it removes (never reads: the backend owns that dir), 1 when the time
# is up.
_bk_wait() { # <seconds>
    local left="$1" step f
    f="$(_bk_plan_dir)/run-now.json"
    while [ "$left" -gt 0 ]; do
        if [ -e "$f" ] || [ -L "$f" ]; then rm -f "$f"; return 0; fi
        step=30; [ "$left" -lt 30 ] && step="$left"
        sleep "$step"; left=$((left - step))
    done
    return 1
}

# Run a command as the postgres OS user (postgres refuses to run as root; the
# backup container is root and ships python3 but no su/runuser/gosu).
_bk_as_pg() {
    if [ "$(id -u)" = 0 ]; then
        python3 -c 'import os,pwd,sys; p=pwd.getpwnam("postgres"); os.setgroups([]); os.setgid(p.pw_gid); os.setuid(p.pw_uid); os.execvp(sys.argv[1], sys.argv[1:])' "$@"
    else "$@"; fi
}

# The files half of the drill (finding f3bc4d22: the drill restored the
# database and never one stored file). A bounded random sample of the objects
# in snapshot <sid>'s MinIO export is restored ONE AT A TIME into <scratch>,
# its size checked against the snapshot's listing, its sha256 compared with
# the bytes live MinIO serves for the same key, then deleted. Read-only on
# MinIO: alias, ls, cat and stat only — the drill never writes to a bucket.
# Bounded: BACKUP_DRILL_FILE_SAMPLE objects (20, at most 200; 0 = skip), each
# at most BACKUP_DRILL_FILE_MAX_BYTES (16 MiB; larger ones are never picked),
# each restore and read stopped after BACKUP_DRILL_FILE_TIMEOUT_SECONDS (300).
# An object deleted since the snapshot is "gone", one rewritten after it is
# "changed": neither is red, but a sample with nothing left to compare is.
# Prints one line (what was checked, or why it is red). 0 green · 1 red.
# <sid> <scratch dir> <snapshot time>
_bk_drill_files() {
    local sid="$1" dir="$2" stime="$3" n max limit tab total size path rel got mod
    local checked=0 ok=0 gone=0 changed=0 bytes=0 red="" bounded=""
    n="$(_bk_cfg BACKUP_DRILL_FILE_SAMPLE)"; n="${n:-20}"
    max="$(_bk_cfg BACKUP_DRILL_FILE_MAX_BYTES)"; max="${max:-16777216}"
    limit="$(_bk_cfg BACKUP_DRILL_FILE_TIMEOUT_SECONDS)"; limit="${limit:-300}"
    [ "$n" -ge 0 ] 2>/dev/null || n=20
    [ "$n" -le 200 ] || n=200
    [ "$n" -gt 0 ] || { echo "files: not checked (BACKUP_DRILL_FILE_SAMPLE=0)"; return 0; }
    command -v timeout >/dev/null 2>&1 && bounded="timeout -k 10 $limit"
    mkdir -p "$dir" || { echo "files: no scratch dir"; return 1; }
    if ! _bk_restic --timeout="$limit" ls --json --recursive "$sid" "$_BK_CT_BACKUPS/.minio-mirror" > "$dir/ls.json" 2>/dev/null; then
        echo "files: could not list the snapshot's MinIO export"; return 1
    fi
    # One "total <n>" line, then "<size><TAB><path>" for the sample. A path
    # with a control character is never picked (one record per line).
    python3 -c '
import json, random, sys
n, mx = int(sys.argv[1]), int(sys.argv[2])
total, cands = 0, []
for line in open(sys.argv[3], encoding="utf-8", errors="replace"):
    try:
        o = json.loads(line)
    except ValueError:
        continue
    if not isinstance(o, dict) or o.get("type") != "file":
        continue
    p = o.get("path")
    if not isinstance(p, str) or "/.minio-mirror/" not in p:
        continue
    total += 1
    s = o.get("size", 0)
    if isinstance(s, int) and 0 <= s <= mx and all(" " <= c != "\x7f" for c in p):
        cands.append((s, p))
print("total %d" % total)
for s, p in random.sample(cands, min(n, len(cands))):
    print("%d\t%s" % (s, p))
' "$n" "$max" "$dir/ls.json" > "$dir/sample" 2>/dev/null || { echo "files: could not read the snapshot's listing"; return 1; }
    rm -f "$dir/ls.json"
    total="$(sed -n 's/^total //p' "$dir/sample")"
    _bk_mc_setup >/dev/null 2>&1 || { echo "files: cannot reach MinIO to compare the restored files"; return 1; }
    if [ "${total:-0}" -eq 0 ]; then
        # An empty export is fine only when MinIO is empty too.
        if [ -n "$(_bk_mc ls --recursive synapbk 2>/dev/null | head -n 1)" ]; then
            red="files: the snapshot holds no MinIO export, yet MinIO has objects"
        fi
        rm -rf "$_BK_MC_CFG"
        [ -n "$red" ] && { echo "$red"; return 1; }
        echo "files: none to check (MinIO is empty)"; return 0
    fi
    tab="$(printf '\t')"
    while IFS="$tab" read -r size path; do
        case "$size" in total*|'') continue ;; esac
        rel="${path#*/.minio-mirror/}"
        checked=$((checked + 1))
        if ! _bk_restic --timeout="$limit" dump "$sid" "$path" > "$dir/one" 2>/dev/null </dev/null; then
            red="files: $rel could not be restored from snapshot $sid"; break
        fi
        got="$(wc -c < "$dir/one" | tr -d ' ')"
        if [ "$got" != "$size" ]; then
            red="files: $rel restored as $got bytes, the snapshot lists $size"; break
        fi
        if ! $bounded "$_BK_MC" --config-dir "$_BK_MC_CFG" cat "synapbk/$rel" > "$dir/live" 2>/dev/null </dev/null; then
            gone=$((gone + 1))
        elif [ "$(_bk_sha256 "$dir/one")" = "$(_bk_sha256 "$dir/live")" ]; then
            ok=$((ok + 1)); bytes=$((bytes + got))
        else
            mod="$(_bk_mc stat --json "synapbk/$rel" 2>/dev/null </dev/null | sed -n 's/.*"lastModified": *"\([^"]*\)".*/\1/p' | head -n 1)"
            if [ -n "$mod" ] && [ -n "$stime" ] && _bk_iso_after "$mod" "$stime"; then
                changed=$((changed + 1))
            else
                red="files: $rel restored from snapshot $sid differs from MinIO's copy"; break
            fi
        fi
        rm -f "$dir/one" "$dir/live"
    done < "$dir/sample"
    rm -f "$dir/one" "$dir/live" "$dir/sample"
    rm -rf "$_BK_MC_CFG"
    [ -n "$red" ] && { echo "$red"; return 1; }
    if [ "$checked" -gt 0 ] && [ "$ok" -eq 0 ]; then
        echo "files: none of the $checked sampled objects could be compared with MinIO ($gone gone, $changed changed)"; return 1
    fi
    echo "files: $ok of $checked sampled objects restored and match MinIO ($bytes bytes; $gone gone, $changed changed since; $total in the export)"
}

# <a> <b>: is ISO time a later than b? (fractions dropped; Z or an offset).
_bk_iso_after() {
    python3 -c '
import datetime, re, sys
def t(s):
    return datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", s.strip()).replace("Z", "+00:00"))
sys.exit(0 if t(sys.argv[1]) > t(sys.argv[2]) else 1)
' "$1" "$2" 2>/dev/null
}

# Restore snapshot $1 (default latest) into a THROWAWAY cluster — a scratch
# data dir in a temp path with its own socket and port, never the live
# postgres — and compare its users|entities|api_keys with the fingerprint
# recorded in the snapshot when it was taken; then restore a sample of its
# stored files and compare them with live MinIO (_bk_drill_files). RED (exit
# 1) on: snapshot unreadable, restore failure (a corrupt pack fails restic's
# hash check), no dump or fingerprint inside, scratch postgres not starting,
# a mismatch, or a sampled file that does not restore or does not match.
backup_drill() {
    local snap="${1:-latest}" c started work meta sid dname d expected got detail pgbin f db port=55432 stime files=""
    c="$(_pgs_container)"; started="$(_bk_now)"
    work="$(mktemp -d "${TMPDIR:-/tmp}/synap-drill.XXXXXX")" || return 1
    detail=""; expected=""; got=""; sid=""
    meta="$(_bk_restic snapshots --json "$snap" 2>/dev/null)"
    sid="$(printf '%s\n' "$meta" | sed -n 's/^\[\{0,1\}{.*"id": *"\([0-9a-f]*\)".*/\1/p' | head -n 1)"
    # The dump this snapshot carries is named in its `dump:` tag (set by
    # _bk_push) — located by name, so the check does not depend on paths.
    dname="$(printf '%s\n' "$meta" | sed -n 's/.*"dump:\([^"]*\)".*/\1/p' | head -n 1)"
    stime="$(printf '%s\n' "$meta" | sed -n 's/.*"time": *"\([^"]*\)".*/\1/p' | head -n 1)"
    if [ -z "$sid" ]; then
        detail="snapshot '$snap' not found or repository unreadable"
    elif ! _bk_restic restore "$sid" --target "$work/r" --exclude .minio-mirror >/dev/null; then
        detail="restore of $sid failed (corrupt or missing data)"
    else
        d="$( [ -n "$dname" ] && find "$work/r" -type d -name "$dname" 2>/dev/null | head -n 1)"
        expected="$(cat "$d/fingerprint" 2>/dev/null || true)"
        if [ -z "$d" ] || [ -z "$expected" ] || ! ls "$d"/*.dump >/dev/null 2>&1; then
            detail="snapshot $sid holds no dump with a recorded fingerprint"
        else
            # SYNAP_PG_LIB_DIR: tests point it at an empty dir so a host
            # postgres (an Ubuntu CI runner has one) never shadows their fakes.
            pgbin="$(ls -d "${SYNAP_PG_LIB_DIR:-/usr/lib/postgresql}"/*/bin 2>/dev/null | tail -n 1)"
            [ -n "$pgbin" ] && PATH="$pgbin:$PATH"
            mkdir -p "$work/pg" "$work/sock"
            [ "$(id -u)" = 0 ] && chown postgres:postgres "$work" "$work/pg" "$work/sock"
            # 8>&-: the scratch postgres daemon must not inherit the backup flock.
            if ! _bk_as_pg initdb -D "$work/pg" -U synap --auth=trust -E UTF8 >/dev/null 2>&1 \
               || ! _bk_as_pg pg_ctl -D "$work/pg" -w -t 120 -l "$work/pg.log" \
                    -o "-p $port -k $work/sock -c listen_addresses='' -c shared_preload_libraries=timescaledb" start >/dev/null 8>&-; then
                detail="the throwaway postgres did not start"
            else
                for f in "$d"/*.dump; do
                    db="$(basename "$f" .dump)"
                    PGHOST="$work/sock" PGPORT=$port psql -U synap -d postgres -v ON_ERROR_STOP=1 -qAtc "create database \"$db\"" >/dev/null 2>&1
                    PGHOST="$work/sock" PGPORT=$port pg_restore -U synap -d "$db" --no-owner < "$f" >/dev/null 2>&1 || true
                done
                got="$(PGHOST="$work/sock"; PGPORT=$port; export PGHOST PGPORT; _pgs_fingerprint direct)"
                _pgs_fp_accepts "$d" "$got" || detail="fingerprint mismatch: recorded $expected$([ -s "$d/fingerprint.before" ] && printf ' (before the dump %s)' "$(cat "$d/fingerprint.before")"), restored ${got:-<unreadable>}"
                _bk_as_pg pg_ctl -D "$work/pg" -m immediate stop >/dev/null 2>&1 || true
            fi
        fi
    fi
    # The stored files, when this pod backs MinIO up (as _bk_push does).
    if [ -z "$detail" ] && [ -n "$(_bk_cfg MINIO_ACCESS_KEY)" ]; then
        rm -rf "$work/r"
        files="$(_bk_drill_files "$sid" "$work/files" "$stime")" || detail="$files"
    fi
    rm -rf "$work"
    _bk_now > "$(_bk_backups_dir)/.last-drill" 2>/dev/null || true
    if [ -n "$detail" ]; then
        _pgs_err "[drill] RED: $detail"
        echo "$detail" > "$(_bk_backups_dir)/.drill-failed"
        _bk_record "$c" drill failed "$started" "" "$sid" "$expected" "$got" "$detail"
        return 1
    fi
    rm -f "$(_bk_backups_dir)/.drill-failed"
    _pgs_log "[drill] GREEN: snapshot $sid restores to $got (as recorded)${files:+; $files}"
    _bk_record "$c" drill ok "$started" "" "$sid" "$expected" "$got" "$files"
    return 0
}

_bk_drill_due() {
    local f i
    f="$(_bk_backups_dir)/.last-drill"
    i="$(_bk_plan drill.everySeconds)"; i="${i:-${BACKUP_DRILL_INTERVAL_SECONDS:-604800}}"
    [ ! -e "$f" ] || [ -n "$(find "$f" -mmin +$(( i / 60 )) 2>/dev/null)" ]
}

# Retention is opt-in per pod (BACKUP_RETENTION=true in .env) and runs at most
# once per BACKUP_RETENTION_INTERVAL_SECONDS (a day), after a good scheduled push.
_bk_retention_due() {
    local f s
    case "$(_bk_cfg BACKUP_RETENTION)" in true|1) ;; *) return 1 ;; esac
    s="$(_bk_cfg BACKUP_RETENTION_INTERVAL_SECONDS)"
    f="$(_bk_backups_dir)/.last-retention"
    [ ! -e "$f" ] || [ -n "$(find "$f" -mmin +$(( ${s:-86400} / 60 )) 2>/dev/null)" ]
}

_bk_retention_refused() {
    _pgs_err "[retention] REFUSED, nothing removed: $1"
    [ -n "$2" ] || echo "$1" > "$(_bk_backups_dir)/.retention-failed"
    return 1
}

# The ONE call site of forget/prune (rules in the header: "RETENTION RUNS HERE").
# The plan is computed here, not by restic's own policy, because restic cannot
# leave the manual snapshots out of the ladder; for scheduled snapshots it
# keeps exactly what `restic forget --keep-last 1 --keep-hourly 2 --keep-daily 2
# --keep-weekly 2 --keep-monthly 2 --group-by host` keeps (verified on the
# perso pod's 252 snapshots, 2026-10-27). Twin: restic-retention.sh in the
# infra repo (ops repositories), same rules.
# --dry-run: reads only (no lock, no marker), prints the plan and what prune frees.
backup_retention() {
    local dry="${1:-}" b work keep ids rc
    case "$dry" in ''|--dry-run) ;; *) _pgs_err "usage: retention [--dry-run]"; return 2 ;; esac
    b="$(_bk_backups_dir)"
    [ -n "$(_bk_cfg BACKUP_REPOSITORY)" ] || { _pgs_err "[retention] no off-host repository configured"; return 1; }
    # Rule 2a, the last run's own markers: a failed or SUSPECT last run removes nothing.
    [ -e "$b/.push-failed" ] && { _bk_retention_refused "the last push failed: $(cat "$b/.push-failed")" "$dry"; return 1; }
    [ -e "$b/.alarm" ] && { _bk_retention_refused "the last dump is SUSPECT: $(cat "$b/.alarm")" "$dry"; return 1; }
    work="$(mktemp -d "${TMPDIR:-/tmp}/synap-retention.XXXXXX")" || return 1
    if ! _bk_restic --no-lock snapshots --json > "$work/snaps.json"; then
        rm -rf "$work"; _bk_retention_refused "cannot list the repository's snapshots" "$dry"; return 1
    fi
    keep="$(_bk_cfg BACKUP_RETENTION_MANUAL_KEEP)"
    python3 - "$work/snaps.json" "${keep:-3}" "$work/remove" <<'PY'
import json, re, sys, datetime as dt
snaps = json.load(open(sys.argv[1])) or []
manual_keep = int(sys.argv[2])
LADDER = [("last", 1), ("hourly", 2), ("daily", 2), ("weekly", 2), ("monthly", 2)]
def when(s):  # restic RFC3339: up to 9 fraction digits, the writer's offset
    m = re.match(r"(.{19})(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$", s["time"])
    return dt.datetime.fromisoformat(m.group(1) + "." + (m.group(2) or "0")[:6].ljust(6, "0") + ("+00:00" if m.group(3) == "Z" else m.group(3)))
BUCKET = {"last": lambda t, nr: nr, "hourly": lambda t, nr: (t.year, t.month, t.day, t.hour),
          "daily": lambda t, nr: (t.year, t.month, t.day), "weekly": lambda t, nr: tuple(t.isocalendar()[:2]),
          "monthly": lambda t, nr: (t.year, t.month)}
def ladder(lst):  # restic's ApplyPolicy: same buckets, same "keep the oldest while counts remain"
    lst = sorted(lst, key=when, reverse=True); keep = {}
    count = dict(LADDER); last = {k: None for k, _ in LADDER}
    for nr, s in enumerate(lst):
        why = []
        for k, _ in LADDER:
            if count[k] > 0:
                v = BUCKET[k](when(s), nr)
                if v != last[k] or nr == len(lst) - 1:
                    last[k] = v; count[k] -= 1; why.append(k)
        if why: keep[s["id"]] = "scheduled " + "+".join(why)
    return keep
complete = lambda s: bool((s.get("summary") or {}).get("backup_end"))
manual = lambda s: "trigger:manual" in (s.get("tags") or [])
refuse = None; remove = []; lines = []
groups = {}
for s in snaps: groups.setdefault(s.get("hostname", ""), []).append(s)
for g, lst in sorted(groups.items()):
    sched = [s for s in lst if not manual(s)]; man = [s for s in lst if manual(s)]
    if sched and not complete(max(sched, key=when)):
        n = max(sched, key=when); refuse = "newest scheduled snapshot %s (%s) is not complete" % (n["short_id"], n["time"][:16])
    keep = ladder(sched)
    for s in sorted(man, key=when, reverse=True)[:manual_keep]: keep[s["id"]] = "manual last %d" % manual_keep
    for s in sorted(lst, key=when, reverse=True):
        cls = "manual" if manual(s) else "scheduled"
        if s["id"] in keep:
            lines.append("keep   %s %s %-9s %s" % (s["short_id"], when(s).isoformat(timespec="minutes"), cls, keep[s["id"]])); continue
        same = man if manual(s) else sched
        if not any(o["id"] in keep and complete(o) and when(o) > when(s) for o in same):
            refuse = refuse or "%s has no newer complete kept %s snapshot" % (s["short_id"], cls)
        remove.append(s["id"])
print("\n".join(lines))
print("%d kept, %d to remove" % (len(lines), len(remove)))
if refuse:
    print("REFUSE " + refuse); sys.exit(3)
open(sys.argv[3], "w").write("".join(i + "\n" for i in remove))
PY
    rc=$?
    if [ "$rc" != 0 ]; then
        rm -rf "$work"; _bk_retention_refused "$( [ "$rc" = 3 ] && echo "rule 2a (see REFUSE above)" || echo "the plan could not be computed (python3 exit $rc)")" "$dry"; return 1
    fi
    ids="$(cat "$work/remove")"; rm -rf "$work"
    if [ -z "$ids" ]; then
        _pgs_log "[retention] nothing to remove"
    elif [ -n "$dry" ]; then
        # shellcheck disable=SC2086  # one snapshot id per word
        _bk_restic --no-lock forget --dry-run --prune $ids | grep -E '^(to repack|this removes|to delete|total prune|remaining|unused size)' || true
        return 0
    else
        # shellcheck disable=SC2086
        if ! _bk_restic --retry-lock 30m forget --prune $ids >/dev/null; then
            _bk_retention_refused "restic forget/prune failed (the repository is unchanged or partly pruned; re-run)"; return 1
        fi
        _pgs_log "[retention] removed $(printf '%s\n' "$ids" | wc -l | tr -d ' ') snapshots and pruned"
    fi
    [ -n "$dry" ] && return 0
    rm -f "$b/.retention-failed"
    _bk_now > "$b/.last-retention"
}

# The compose `postgres-backup` service runs this.
# ── The backup plan (W2a; design 427051bd §1.3) ──────────────────────────────
# state/backup-plan/ is shared with the backend (a nested rw mount there, our
# ./state mount here, owned by the backend's uid):
#   base.json  written HERE every cycle: the off-host places .env gives (never
#              a secret: the repository URL without user:password);
#   plan.json  written by the backend when a pod admin saves Backups › Settings:
#              on/off, how often, off-host or not (null: not known, .env
#              rules; finding cfb51850), how often to drill.
# A backup must run when the backend is down, so this loop reads the file, never
# the backend. No plan.json, or one that is not a valid version 1: .env rules,
# exactly as before.
_bk_plan_dir() { echo "$(_bk_state_dir)/backup-plan"; }

# One value of a valid plan.json (<dotted.key>), booleans as true/false, or
# nothing when there is no valid plan.
_bk_plan() {
    local f; f="$(_bk_plan_dir)/plan.json"
    [ -r "$f" ] || return 0
    python3 - "$f" "$1" <<'PY' 2>/dev/null || true
import json, sys
try:
    p = json.load(open(sys.argv[1]))
    b = lambda v: isinstance(v, bool)
    bn = lambda v: v is None or isinstance(v, bool)
    n = lambda v, lo: isinstance(v, int) and not isinstance(v, bool) and v >= lo
    d, f, r = p["database"], p["files"], p["drill"]
    if not (p.get("version") == 1 and b(p["enabled"]) and b(d["enabled"]) and bn(d["offsite"])
            and n(d["everySeconds"], 60) and b(f["enabled"]) and bn(f["offsite"])
            and n(r["everySeconds"], 3600)):
        sys.exit(0)
    v = p
    for k in sys.argv[2].split("."):
        v = v[k]
except Exception:
    sys.exit(0)
if v is not None:
    print(("true" if v else "false") if isinstance(v, bool) else v)
PY
}

# The plan stops scheduled backups: backups off, or the database off (files
# ride the database run). Prints why.
_bk_plan_paused() {
    [ "$(_bk_plan enabled)" = false ] && { echo "backups are off"; return 0; }
    [ "$(_bk_plan database.enabled)" = false ] && { echo "database copies are off"; return 0; }
    return 1
}

# The plan keeps copies on this server only (no push), or the repository is
# not configured at all.
_bk_offsite_off() {
    [ -z "$(_bk_cfg BACKUP_REPOSITORY)" ] || [ "$(_bk_plan database.offsite)" = false ]
}

# Files go off-host with the push unless the plan turned them off.
_bk_files_offsite() {
    [ "$(_bk_plan files.enabled)" != false ] && [ "$(_bk_plan files.offsite)" != false ]
}

# base.json: what this host can copy to. `synap` is Synap's vault: the control
# plane's b2 delivery, known by a registered pod (_bk_auto_init_due's rule) OR
# by the vault's own layout, b2:<bucket>:pods/<pod uuid> (ensureBackupVault's
# per-pod prefix). A pod the control plane provisioned has no
# state/registration.json, and its vault read as "your repository" (finding
# af6237e1). Any other repository is the person's own.
#
# This runs as root, and the backend owns state/backup-plan/ (finding
# d40fbb18): a temp file there could be swapped for a symlink and written
# through. So the file is made in state/backup/ (root's, 0700, the same
# filesystem: the ./state mount), by mktemp (O_EXCL, a fresh name), and
# renamed into place: rename(2) replaces whatever stands at base.json, a
# planted symlink included, and never writes through it.
_bk_plan_base_write() {
    local d own tmp repo kind=repository
    d="$(_bk_plan_dir)"; own="$(_bk_state_dir)/backup"
    mkdir -p "$d" 2>/dev/null || return 0
    chmod 755 "$d" 2>/dev/null || true
    if [ "$(id -u)" = 0 ]; then chown "$_BK_BACKEND_UID" "$d" 2>/dev/null || true; fi
    (umask 077 && mkdir -p "$own") 2>/dev/null || return 0
    [ -d "$own" ] && [ ! -L "$own" ] || return 0
    tmp="$(mktemp "$own/.base.json.XXXXXX" 2>/dev/null)" || return 0
    repo="$(_bk_cfg BACKUP_REPOSITORY)"
    if printf '%s' "$repo" | grep -Eq '^b2:[^:]+:pods/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/?$'; then
        kind=synap
    else
        case "$repo" in b2:*) [ -e "$(_bk_state_dir)/registration.json" ] && kind=synap ;; esac
    fi
    python3 -c '
import json, sys
dest = [{"id": "offsite", "kind": sys.argv[2], "display": sys.argv[3]}] if sys.argv[4] else []
print(json.dumps({"version": 1, "sampledAt": sys.argv[1], "destinations": dest}))
' "$(_bk_now)" "$kind" "$(_bk_repo_display)" "$repo" > "$tmp" 2>/dev/null \
        && chmod 644 "$tmp" && mv -f -T "$tmp" "$d/base.json" 2>/dev/null \
        || rm -f "$tmp"
}

# What the local backup copies take on disk, for pod admin's Storage page
# (design 427051bd, ui-design 2b7e9075): the dumps, the files' staging copy
# (.minio-mirror) and restic's cache, measured once a cycle by the loop that
# writes them (the heal sampler never walks a directory), at idle priority.
# Written whole (tmp + rename) to backups/postgres/.usage.json, which the
# backend reads through its read-only deploy mount. A dump size it cannot
# measure leaves the last file as it was: never a 0 for "not measured".
_bk_du() { # <dir> [du options…] → its bytes; an absent dir is 0; nothing when du fails
    _bk_du_d="$1"; shift
    [ -d "$_bk_du_d" ] || { echo 0; return 0; }
    nice -n 19 du -sb "$@" "$_bk_du_d" 2>/dev/null | awk 'NR == 1 && $1 ~ /^[0-9]+$/ { print $1 }'
}
_bk_write_usage() {
    local b dumps mirror cache tmp
    b="$(_bk_backups_dir)"
    [ -d "$b" ] || return 0
    dumps="$(_bk_du "$b" --exclude=.minio-mirror --exclude=.restic-cache)"
    [ -n "$dumps" ] || return 0
    mirror="$(_bk_du "$b/.minio-mirror")"
    cache="$(_bk_du "$b/.restic-cache")"
    tmp="$b/.usage.json.tmp"
    printf '{"version":1,"sampledAt":"%s","dumpsBytes":%s,"mirrorBytes":%s,"cacheBytes":%s}\n' \
        "$(_bk_now)" "$dumps" "${mirror:-null}" "${cache:-null}" > "$tmp" && mv -f "$tmp" "$b/.usage.json"
}

# ── The daily read check (finding b5cac3b8) ─────────────────────────────────
# A page that goes bad in memory is found by the next read of it: the hourly
# dump found the 13 Dec flip six hours later, and then only said it failed.
# Once a day (BACKUP_INTEGRITY_INTERVAL_SECONDS, default 86400) this reads,
# whole, the tables a flip is most likely to hit and most costly to lose: the
# open (uncompressed) chunk of the events hypertable, the newest one, and the
# 3 largest tables with a json or jsonb column (pgboss, the transient job
# queue, and TimescaleDB's own tables left out). Each is one sequential read;
# only a table that fails is scanned row by row (_pgs_scan_sql). Measured on
# the founder's pod, 14 Dec 2026, host load ~25: about 82 s for the four
# tables (automation_runs 50 s, inbound_deliveries 25 s, messages 3.7 s,
# events chunk 2.8 s), so once a day, never hourly.
# Records a backup_runs row, kind `integrity`: ok, or failed with the bad rows
# (table, ctid, id, error) in detail. A failed check makes the pod's backup
# status `failed` (readBackupStatus), the reading pod health marks critical,
# until a later check passes. A check that could not finish is failed too: an
# unread table is not a clean one.
# What to do with a bad row: compare the page on disk with what Postgres
# returns BEFORE any UPDATE; if the disk copy is intact, restart Postgres (an
# UPDATE writes the flipped in-memory page to disk).
_bk_integrity_targets() {
    local c="$1"
    if [ "$(_pgs_psql "$c" synap "select to_regclass('timescaledb_information.chunks') is not null and to_regclass('public.events') is not null" 2>/dev/null)" = t ]; then
        _pgs_psql "$c" synap "select format('%I.%I', chunk_schema, chunk_name) from timescaledb_information.chunks where hypertable_schema = 'public' and hypertable_name = 'events' and not is_compressed order by range_end desc limit 1" || return 1
    fi
    _pgs_psql "$c" synap "select format('%I.%I', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema', 'pgboss') and n.nspname not like '\_timescaledb%' and n.nspname not like 'timescaledb%' and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.atttypid in ('jsonb'::regtype, 'json'::regtype)) order by pg_table_size(c.oid) desc limit 3"
}

_bk_integrity_due() {
    local f s
    s="$(_bk_cfg BACKUP_INTEGRITY_INTERVAL_SECONDS)"
    case "$s" in ''|*[!0-9]*) s=86400 ;; esac
    f="$(_bk_backups_dir)/.last-integrity"
    [ ! -e "$f" ] || [ -n "$(find "$f" -mmin +$(( s / 60 )) 2>/dev/null)" ]
}

backup_integrity() {
    local c started targets t lines bad="" good="" st=ok _BK_PRIO=""
    c="$(_pgs_container)"; started="$(_bk_now)"
    touch "$(_bk_backups_dir)/.last-integrity" 2>/dev/null || true
    if ! _pgs_running "$c"; then
        _pgs_err "[integrity] postgres is not running — no read check"
        _bk_record "$c" integrity failed "$started" "" "" "" "" "read check could not run: postgres is not running"
        return 1
    fi
    [ "$c" = direct ] && _BK_PRIO="$(_bk_prio)"
    if ! targets="$(_bk_integrity_targets "$c")" || [ -z "$targets" ]; then
        _pgs_err "[integrity] could not list the tables to read"
        _bk_record "$c" integrity failed "$started" "" "" "" "" "read check could not run: the tables to read could not be listed"
        return 1
    fi
    for t in $targets; do
        lines="$(_pgs_scan "$c" synap "$t" auto)"
        if _pgs_scan_clean "$lines"; then
            good="$good${good:+, }$t ($(printf '%s\n' "$lines" | sed -n 's/^result .* rows=\([0-9]*\) .* ms=\([0-9]*\)$/\1 rows, \2 ms/p'))"
        else
            st=failed; bad="$bad${bad:+ | }table $t: $(_pgs_scan_summary "$lines")"
        fi
    done
    if [ "$st" = ok ]; then
        _pgs_log "[integrity] every row reads: $good"
        _bk_record "$c" integrity ok "$started" "" "" "" "" "every row reads: $good"
        return 0
    fi
    _pgs_err "[integrity] UNREADABLE ROWS — $bad. Before any UPDATE, compare the page on disk with what Postgres returns; if the disk copy is intact, restart Postgres, then read again: pgdata-safety.sh integrity."
    _bk_record "$c" integrity failed "$started" "" "" "" "" "unreadable rows: $bad"
    return 1
}

backup_loop() {
    mkdir -p "$(_bk_backups_dir)" "$(_bk_state_dir)"
    # A mkdir lock left by this service's previous life (killed mid-run) is
    # not held by anyone now; flock needs no such cleanup.
    _bk_lock_flock || rm -rf "$(_bk_backups_dir)/.backup.lock"
    local every why cycle=scheduled
    while :; do
        _bk_kit_layout || true
        _bk_plan_base_write || true
        if _bk_auto_init_due; then backup_init --non-interactive || true; fi
        every="$(_bk_plan database.everySeconds)"; every="${every:-${BACKUP_INTERVAL_SECONDS:-21600}}"
        # The healthcheck's clock: two of these without a dump is unhealthy.
        printf '%s\n' "$every" > "$(_bk_backups_dir)/.interval" 2>/dev/null || true
        if why="$(_bk_plan_paused)"; then
            # The person's choice (decision D2), not a failure: no dump, and a
            # marker the healthcheck accepts as fresh.
            _pgs_log "[backup] paused by the backup plan: $why"
            : > "$(_bk_backups_dir)/.paused"
        else
            rm -f "$(_bk_backups_dir)/.paused"
            # A copy asked for now (run-now) always dumps (`manual`), so a new
            # destination gets its first copy even when nothing changed.
            if backup_run "$cycle" && ! _bk_offsite_off; then
                if _bk_drill_due; then _bk_lock drill && { backup_drill latest; _bk_unlock; }; fi
                if _bk_retention_due; then _bk_lock retention && { backup_retention; _bk_unlock; }; fi
            fi
        fi
        # The daily read check runs whatever the plan says: it copies nothing.
        if _bk_integrity_due; then _bk_lock integrity && { backup_integrity; _bk_unlock; }; fi
        _bk_write_usage || true
        if _bk_wait "$every"; then cycle=manual; else cycle=scheduled; fi
    done
}

# The recovery kit as text (stdout). Contains the password: callers send it to a
# terminal once, or to a 0600 file — never to a log.
_bk_kit_print() {
    local repo="$1" pw="$2" v kv
    printf '\n%s\n' "═══════════════════════ SYNAP BACKUP RECOVERY KIT ═══════════════════════"
    printf '%s\n' "Repository : $repo"
    printf '%s\n' "Password   : $(cat "$pw")"
    for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION B2_ACCOUNT_ID B2_ACCOUNT_KEY RESTIC_REST_USERNAME RESTIC_REST_PASSWORD; do
        kv="$(_bk_cfg "BACKUP_$v")"; [ -n "$kv" ] && printf '%s\n' "BACKUP_$v=$kv"
    done
    printf '%s\n' "Restore on a fresh host (synap-backend checked out, nothing running):"
    printf '%s\n' "  1. put the password above in a file:  umask 077; cat > /root/synap-kit-password"
    printf '%s\n' "  2. BACKUP_REPOSITORY='$repo' [BACKUP_* credentials above] \\"
    printf '%s\n' "     ./synap restore --from-snapshot latest --password-file /root/synap-kit-password"
    printf '%s\n' "SAVE THIS IN TWO PLACES YOU CONTROL (e.g. your password manager AND a second"
    printf '%s\n' "device or a printed copy). It is not in the snapshots, not at the control plane"
    printf '%s\n' "and not in any log. This pod keeps one copy so its owner can download it again"
    printf '%s\n' "after a fresh sign-in. Without it the backups cannot be read."
    printf '%s\n\n' "═════════════════════════════════════════════════════════════════════════"
}

# The recovery kit lives in state/kit/, the ONE place the backend may touch
# (compose mounts it read-write at /opt/synap/deploy/state/kit, nested over the
# read-only deploy mount):
#   state/kit/recovery-kit.txt  the kit (0600). The owner downloads it again
#                               through POST /api/backup/recovery-kit (owner,
#                               fresh sign-in) — re-downloadable by design.
#   state/kit/status            "pending" (generated, not yet saved) or "saved"
#                               (the owner typed back the password's last 6
#                               characters, in the app or at `synap backup init`).
# The dir is 0700 and owned by the backend's uid (deploy/Dockerfile: adduser
# nodejs -u 10001; backup-offhost.test.sh pins the two). Never in a snapshot:
# the kit holds the password that opens the snapshots.
_BK_BACKEND_UID=10001
_bk_kit_dir()    { echo "$(_bk_state_dir)/kit"; }
_bk_kit_file()   { echo "$(_bk_kit_dir)/recovery-kit.txt"; }
_bk_kit_marker() { echo "$(_bk_kit_dir)/status"; }

# Create state/kit with its owner and modes, and move the W7 layout into it
# (state/backup/recovery-kit.txt + state/recovery-kit). Idempotent: every
# backup-loop pass and every init runs it, so an updated pod converges on its
# next pass. chown only as root (a test, or the operator's own shell, is not).
_bk_kit_layout() {
    local d f legacy
    d="$(_bk_kit_dir)"; f="$(_bk_kit_file)"
    (umask 077 && mkdir -p "$d") 2>/dev/null || { _pgs_err "could not create $d"; return 1; }
    chmod 700 "$d" 2>/dev/null
    legacy="$(_bk_state_dir)/backup/recovery-kit.txt"
    if [ -f "$legacy" ]; then
        if [ -e "$f" ]; then rm -f "$legacy"; else mv -f "$legacy" "$f" || return 1; fi
    fi
    legacy="$(_bk_state_dir)/recovery-kit"
    if [ -f "$legacy" ]; then
        if [ -e "$(_bk_kit_marker)" ]; then rm -f "$legacy"; else mv -f "$legacy" "$(_bk_kit_marker)" || return 1; fi
    fi
    [ -e "$f" ] && chmod 600 "$f" 2>/dev/null
    if [ "$(id -u)" = 0 ]; then
        chown -R "$_BK_BACKEND_UID" "$d" 2>/dev/null || _pgs_err "could not give $d to uid $_BK_BACKEND_UID — the app cannot offer the recovery kit"
    fi
    return 0
}

_bk_kit_mark() {  # pending|saved
    local f; f="$(_bk_kit_marker)"
    _bk_kit_layout || return 1
    (umask 022 && printf '%s\n' "$1" > "$f.new" && mv -f "$f.new" "$f") 2>/dev/null \
        || { _pgs_err "could not write $f"; return 1; }
    [ "$(id -u)" = 0 ] && chown "$_BK_BACKEND_UID" "$f" 2>/dev/null
    return 0
}

# The read-back: does <typed> equal the last 6 characters of the password in
# <password file>? Case and surrounding blanks are ignored (the password is hex).
_bk_kit_readback_ok() {
    local typed pw
    typed="$(printf '%s' "$1" | tr -d ' \t\r\n' | tr 'A-F' 'a-f')"
    pw="$(tr -d ' \t\r\n' < "$2" 2>/dev/null)"
    [ "${#typed}" = 6 ] && [ "${#pw}" -ge 6 ] && [ "$typed" = "${pw#"${pw%??????}"}" ]
}

# Create the repository and its password. Either way the kit is written to
# state/kit/recovery-kit.txt (0600) and marked "pending": printing a kit is not
# saving it. Only the read-back (the password's last 6 characters, typed by the
# owner) marks it "saved".
#   interactive (default): also print the kit to the terminal, then ask for the
#     read-back when stdin is a terminal (Enter skips: it stays pending, and the
#     app keeps asking).
#   --non-interactive (or SYNAP_BACKUP_NONINTERACTIVE=1): for the hourly loop and
#     the Control Plane's vault delivery — no TTY needed. The kit never reaches
#     stdout or any log, and a re-run once initialised is a no-op (exit 0).
backup_init() {
    local repo pw dir auto="" kit typed
    case "${1:-}" in --non-interactive) auto=1 ;; esac
    [ "${SYNAP_BACKUP_NONINTERACTIVE:-}" = 1 ] && auto=1
    repo="$(_bk_cfg BACKUP_REPOSITORY)"
    if [ -z "$repo" ]; then
        _pgs_err "set BACKUP_REPOSITORY in $(_bk_env_file) first (rest:https://…, s3:…, b2:…, or a path), plus its credentials (BACKUP_AWS_* / BACKUP_B2_* / BACKUP_RESTIC_REST_*)"
        return 2
    fi
    pw="$(_bk_password_file)"
    if [ -e "$pw" ]; then
        if [ -n "$auto" ]; then _pgs_log "backup repository already initialised — nothing to do"; return 0; fi
        _pgs_err "already initialised: $pw exists. The recovery kit is $(_bk_kit_file); the owner downloads it again in the app (Settings → Pod → Backups)."
        return 1
    fi
    if [ -z "$auto" ] && [ ! -t 1 ] && [ "${SYNAP_BACKUP_KIT_STDOUT:-}" != 1 ]; then
        _pgs_err "the recovery kit is printed to a terminal — run this interactively (or set SYNAP_BACKUP_KIT_STDOUT=1 if stdout is somewhere private, or use --non-interactive to write a 0600 kit file)"
        return 1
    fi
    _bk_ensure_restic || return 1
    # mc is needed by a PUSH (the MinIO export), not by creating the repository:
    # without it the repository and the kit still come to exist, and each push
    # fails loudly (.push-failed) until the host provides mc.
    if [ -n "$(_bk_cfg MINIO_ACCESS_KEY)" ]; then
        _bk_ensure_mc || _pgs_warn "continuing without mc: snapshots need it for MinIO files, and each push fails until the host provides it"
    fi
    dir="$(dirname "$pw")"
    (umask 077 && mkdir -p "$dir" && chmod 700 "$dir" \
        && od -An -tx1 -N32 /dev/urandom | tr -d ' \n' > "$pw.new" && chmod 600 "$pw.new") \
        || { _pgs_err "cannot write $pw"; rm -f "$pw.new"; return 1; }
    if ! BACKUP_PASSWORD_FILE="$pw.new" _bk_restic init >/dev/null; then
        rm -f "$pw.new"
        _pgs_err "restic init failed (see above). Nothing was kept. An existing repository needs its own password: restore with --password-file, not init."
        return 1
    fi
    # The kit file first: a password that exists nowhere but the pod's own
    # password file is the state we are avoiding.
    kit="$(_bk_kit_file)"
    (_bk_kit_layout && umask 077 && _bk_kit_print "$repo" "$pw.new" > "$kit.new" && chmod 600 "$kit.new" && mv -f "$kit.new" "$kit") \
        || { rm -f "$pw.new" "$kit.new"; _pgs_err "cannot write the recovery kit file — nothing was kept"; return 1; }
    mv "$pw.new" "$pw" || return 1
    _bk_kit_mark pending
    if [ -n "$auto" ]; then
        _pgs_log "repository initialised; recovery kit written to $kit (0600) — the owner must save it" >&2
        return 0
    fi
    _bk_kit_print "$repo" "$pw"
    if [ -t 0 ]; then
        printf '%s' "Saved it? Type the last 6 characters of the password to confirm (Enter to do it later): " >&2
        read -r typed || typed=""
        if [ -n "$typed" ] && _bk_kit_readback_ok "$typed" "$pw"; then
            _bk_kit_mark saved
            _pgs_log "recovery kit confirmed" >&2
        elif [ -n "$typed" ]; then
            _pgs_err "those are not the last 6 characters — the kit stays NOT SAVED. Confirm it in the app (Settings → Pod → Backups)."
        fi
    fi
    _pgs_log "repository initialised; the hourly backup service pushes from its next run (or: synap backup push)" >&2
}

# The Control Plane's vault delivery (pod-agent `configure`) puts a b2: repository
# + B2 keys into .env on a CP-registered pod. This is the pod-side trigger: the
# backup loop (which has restic and the state mount) initialises that repository
# by itself, once. Deliberately narrow — only b2 + B2 credentials + a registered
# pod — so an operator who points BACKUP_REPOSITORY somewhere by hand still gets
# the interactive kit.
_bk_auto_init_due() {
    [ ! -e "$(_bk_password_file)" ] || return 1
    [ -e "$(_bk_state_dir)/registration.json" ] || return 1
    case "$(_bk_cfg BACKUP_REPOSITORY)" in b2:*) ;; *) return 1 ;; esac
    [ -n "$(_bk_cfg BACKUP_B2_ACCOUNT_ID)" ] && [ -n "$(_bk_cfg BACKUP_B2_ACCOUNT_KEY)" ]
}

backup_status() {
    local b repo last m c runs
    b="$(_bk_backups_dir)"; repo="$(_bk_cfg BACKUP_REPOSITORY)"
    if [ -n "$repo" ]; then printf '%s\n' "Off-host repository : $(_bk_repo_display)"
    else printf '%s\n' "Off-host repository : not configured (set BACKUP_REPOSITORY in .env)"; fi
    if [ -s "$(_bk_password_file)" ]; then printf '%s\n' "Initialised         : yes (password in $(_bk_password_file))"
    else printf '%s\n' "Initialised         : no — run: synap backup init"; fi
    case "$(cat "$(_bk_kit_marker)" 2>/dev/null)" in
        saved)   printf '%s\n' "Recovery kit        : saved by the owner" ;;
        pending) printf '%s\n' "Recovery kit        : NOT SAVED — Settings → Pod → Backups in the app, or $(_bk_kit_file)" ;;
    esac
    printf '%s\n' "Tools               : restic ${RESTIC_VERSION} $([ -n "$(_bk_bin restic)" ] && echo present || echo missing), mc $([ -n "$(_bk_bin mc)" ] && echo present || echo missing)"
    last="$(_bk_good_dumps | tail -n 1)"
    if [ -n "$last" ]; then printf '%s\n' "Latest local dump   : $(basename "$last") ($(cat "$last/fingerprint" 2>/dev/null))"
    else printf '%s\n' "Latest local dump   : none"; fi
    [ -e "$b/.unchanged" ] && printf '%s\n' "Last scheduled run  : $(cat "$b/.unchanged") (no dump needed)"
    for m in alarm push-failed drill-failed retention-failed; do
        [ -e "$b/.$m" ] && printf '%s\n' "ALERT $m : $(cat "$b/.$m")"
    done
    c="$(_pgs_container)"
    printf '%s\n' "Recent runs (backup_runs):"
    if [ -n "$c" ] && runs="$(_pgs_psql "$c" synap "select kind, status, to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || 'Z', coalesce(snapshot_id, '-'), coalesce(fingerprint, '-'), coalesce(detail, '') from backup_runs order by finished_at desc limit 8" 2>/dev/null)"; then
        printf '%s\n' "${runs:-(none yet)}" | sed 's/^/  /; s/|/  /g'
    else
        printf '%s\n' "  could not read backup_runs (postgres down, or migration 0295 not applied)"
    fi
}

# Fresh-host restore: secrets → databases → MinIO → fingerprint compare.
# Host side (needs docker). The stack is NOT started on a mismatch.
backup_restore_snapshot() {
    local snap="$1" deploy b ts pwf stage d pin c expected got pgpw f
    deploy="$(_pgs_deploy_dir)"; b="$(_bk_backups_dir)"; ts="$(date -u +%Y%m%dT%H%M%SZ)"
    [ -n "$snap" ] || { _pgs_err "usage: restore-snapshot <snapshot-id|latest>"; return 2; }
    [ -n "$(_bk_cfg BACKUP_REPOSITORY)" ] || { _pgs_err "BACKUP_REPOSITORY is not set (environment or .env)"; return 2; }
    pwf="${BACKUP_PASSWORD_FILE:-$(_bk_password_file)}"
    [ -s "$pwf" ] || { _pgs_err "no repository password — pass the one from your recovery kit (--password-file)"; return 2; }
    _bk_ensure_restic || return 1
    stage="$b/.restore-$ts"
    mkdir -p "$stage" || return 1
    _pgs_log "1/5 fetching snapshot $snap from $(_bk_repo_display)"
    BACKUP_PASSWORD_FILE="$pwf" _bk_restic restore "$snap" --target "$stage" >/dev/null \
        || { _pgs_err "restic restore failed — nothing on this host was changed"; rm -rf "$stage"; return 1; }
    f="$(find "$stage$_BK_CT_BACKUPS" -mindepth 2 -maxdepth 2 -type f -name fingerprint 2>/dev/null | head -n 1)"
    d="$(dirname "${f:-/nonexistent/x}")"
    expected="$(cat "$f" 2>/dev/null || true)"
    if [ ! -f "$stage$_BK_CT_DEPLOY/.env" ] || [ -z "$expected" ]; then
        _pgs_err "snapshot $snap is missing its .env or its database dump — nothing on this host was changed (staging: $stage)"
        return 1
    fi

    _pgs_log "2/5 secrets: .env and state/"
    if [ -f "$deploy/.env" ] && ! cmp -s "$deploy/.env" "$stage$_BK_CT_DEPLOY/.env"; then
        (umask 077 && cp "$deploy/.env" "$deploy/.env.pre-restore-$ts")
        _pgs_log "   previous .env kept as .env.pre-restore-$ts"
    fi
    (umask 077 && cp "$stage$_BK_CT_DEPLOY/.env" "$deploy/.env") || return 1
    mkdir -p "$(_bk_state_dir)"
    if [ -d "$stage$_BK_CT_STATE" ]; then
        for f in "$stage$_BK_CT_STATE"/* "$stage$_BK_CT_STATE"/.[!.]*; do
            [ -e "$f" ] || continue
            # The init marker is written by pgdata_restore once the data is
            # back — writing it first would make postgres refuse to initdb.
            [ "$(basename "$f")" = postgres-initialized ] && continue
            cp -Rp "$f" "$(_bk_state_dir)/" || return 1
        done
    fi
    # The restored .env may pin a compose project; use it from here on.
    pin="$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$deploy/.env" | tail -n 1 | tr -d "\"'")"
    if [ -n "$pin" ]; then COMPOSE_PROJECT_NAME="$pin"; export COMPOSE_PROJECT_NAME; fi

    _pgs_log "3/5 databases"
    (cd "$deploy" && $COMPOSE_CMD up -d postgres) || { _pgs_err "postgres did not start"; return 1; }
    c="$(_pgs_container)"
    _pgs_wait_ready "$c" || { _pgs_err "postgres is not ready"; return 1; }
    pgdata_restore "$d" || return 1
    # Roles are cluster-level, not in pg_dump: align the synap role with the
    # restored POSTGRES_PASSWORD in case this volume was initialised with another.
    pgpw="$(sed -n 's/^POSTGRES_PASSWORD=//p' "$deploy/.env" | tail -n 1)"
    pgpw="${pgpw#\"}"; pgpw="${pgpw%\"}"; pgpw="${pgpw#\'}"; pgpw="${pgpw%\'}"
    if [ -n "$pgpw" ]; then
        printf "alter role synap with password %s;\n" "$(_bk_sql_str "$pgpw")" \
            | docker exec -i "$c" psql -U synap -d postgres -v ON_ERROR_STOP=1 -q >/dev/null \
            || _pgs_warn "could not align the synap role password with the restored .env"
    fi

    _pgs_log "4/5 files (MinIO)"
    if [ -d "$stage$_BK_CT_BACKUPS/.minio-mirror" ]; then
        (cd "$deploy" && $COMPOSE_CMD up -d minio) || { _pgs_err "minio did not start"; return 1; }
        _bk_ensure_mc || return 1
        (cd "$deploy" && $COMPOSE_CMD run --rm --no-deps -T --entrypoint sh postgres-backup \
            "$_BK_CT_DEPLOY/pgdata-safety.sh" minio-import "$_BK_CT_BACKUPS/.restore-$ts$_BK_CT_BACKUPS/.minio-mirror") \
            || { _pgs_err "restoring MinIO objects failed (staging kept: $stage)"; return 1; }
    else
        _pgs_log "   snapshot holds no MinIO export (pod had none)"
    fi

    _pgs_log "5/5 fingerprint"
    got="$(_pgs_fingerprint "$c")"
    if ! _pgs_fp_accepts "$d" "$got"; then
        _pgs_err "MISMATCH: the snapshot recorded users|entities|api_keys=$expected, this pod now has ${got:-<unreadable>}. The stack was NOT started; staging kept at $stage."
        return 1
    fi
    if [ "$pwf" != "$(_bk_password_file)" ]; then
        (umask 077 && mkdir -p "$(dirname "$(_bk_password_file)")" && cp "$pwf" "$(_bk_password_file)" && chmod 600 "$(_bk_password_file)")
    fi
    rm -rf "$stage"
    _pgs_log "✓ restored snapshot $snap — fingerprint matches ($got)"
}

# Executed directly (not sourced)? POSIX: no BASH_SOURCE in dash, so match $0 —
# when sourced by `synap` / update-pod.sh, $0 is THEIR name.
case "${0##*/}" in pgdata-safety.sh) _pgs_main=1 ;; *) _pgs_main= ;; esac
if [ -n "$_pgs_main" ]; then
    set -u
    (set -o pipefail) 2>/dev/null && set -o pipefail
    case "${1:-}" in
        layout)  pgdata_layout ;;
        guard)   pgdata_guard ;;
        backup)  pgdata_backup "${2:-manual}" ;;
        restore) pgdata_restore "${2:?usage: pgdata-safety.sh restore <dir>}" ;;
        init)    backup_init "${2:-}" ;;
        run|push) backup_run manual ;;
        loop)    backup_loop ;;
        drill)   _bk_lock drill || exit 1; backup_drill "${2:-latest}"; _r=$?; _bk_unlock; exit $_r ;;
        retention) _bk_lock retention || exit 1; backup_retention "${2:-}"; _r=$?; _bk_unlock; exit $_r ;;
        integrity) _bk_lock integrity || exit 1; backup_integrity; _r=$?; _bk_unlock; exit $_r ;;
        scan)    _pgs_scan "$(_pgs_container)" "${3:-synap}" "${2:?usage: pgdata-safety.sh scan <table> [db]}" rows ;;
        status)  backup_status ;;
        minio-import) _bk_minio_import "${2:?usage: pgdata-safety.sh minio-import <dir>}" ;;
        restore-snapshot) backup_restore_snapshot "${2:-}" ;;
        *) echo "usage: $0 layout|guard|backup [label]|restore <dir>|init [--non-interactive]|run|loop|drill [snap]|retention [--dry-run]|integrity|scan <table> [db]|status|restore-snapshot <snap>" >&2; exit 2 ;;
    esac
fi
