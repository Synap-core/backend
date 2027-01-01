#!/usr/bin/env bash
# Update DRILL for the one update engine (`synap update`, update-door plan P2).
#
# Daemon-free: the REAL `synap` (engine, canary, pgdata_backup/pgdata_restore,
# verify-deploy.sh, the real docker-compose.yml for the image-key contract)
# against a fake `docker` and `curl` on PATH. The fake docker plays a pod:
# postgres with a migration level that pg_dump/pg_restore carry, a production
# backend whose image is whatever deploy/.env pins at recreate time, a canary,
# and a /status/release that reports that image's buildStamp.
#
# Scenarios (each asserts the release record AND a notification record):
#   happy       adopted legacy pod → release R2 (bundle installed, verified)
#   canary      R1 → R2, new image fails health  → previous digests, schema unchanged
#   pgup        R1 → R2, postgres fails on the release's definition (recreated
#               after the backup, before migrations, #664) → rolled back, no migration
#   migrate     R1 → R2, backend-migrate throws  → previous digests, data KEPT migrated,
#                                                  the dump + `synap restore` command offered
#   restore-*   the operator's `synap restore <dump>`: confirm, fresh-db restore,
#               failed/drifted/full/unreadable/locked restores change nothing
#   prod        R1 → R2, canary ok, prod fails   → rollback, schema stays migrated
#   split*      SYNAP_SPLIT_WORKERS: backend-worker stops before the swap and runs
#               again on every way out (success, rollback, a failing service)
#   hup         SIGHUP mid-migration             → rolled back like INT/TERM
#   bk*         a running backup holds its lock  → the migrations wait for it, at most
#               the limit, hold the lock while they run, and free it on every way out
#   ledger*     unreadable ledger → refused before anything; lost after → schema:unknown
#   minfrom*    minFrom compares the newest migration by NAME (byte order), of the
#               database AND of the running release; the refusal names minFromRelease
#   pull        a pull fails                     → nothing changes at all
#   source      --from-source --dev-host         → synap-dev/* only, never ghcr
#   sourcepod   --from-source typed on a pod (no --dev-host) → builds, with one warning
#   sourcepull* --from-source of a commit CI released → pulls that release, never builds;
#               SYNAP_SOURCE_PULL_FIRST=0 → builds (decision ce5fb987); an untracked
#               file is named and ignored; an unreachable registry is named as such
#   sourceslow  a build past SYNAP_BUILD_TIMEOUT_SEC is stopped, the update aborted
#   sourcedisk  a build that leaves under SYNAP_BUILD_MIN_FREE_MB free is stopped
#   host*       a release whose commit the running host build holds (git ancestry):
#               the nightly skips it (noop), --release refuses it (a dirty build
#               too), also when git calls the checkout another user's; a
#               descendant, an unknown commit, or --from-source's own released
#               checkout installs; --allow-older-or-same-commit overrides
#   traefik     SYNAP_EDGE=traefik               → caddy never touched, every service up
#   eve-unpinned / port80 / skip-edge             → edge refusals + eve pin
#   kprefer/kgood  rollback kratos.yml: valid .before wins; a broken one → kratos.yml.good (W6-HEAL N5)
#   kratosdown  rollback, Kratos never ready     → rollback_failed (N1)
#   unhealthy/starting  Docker health not healthy after the swap → rollback (N2);
#   slowstart/unhealthybefore  long start_period / already unhealthy → warned, not rolled back
#   smoke*      the release's console renders (H2), after the pull, before anything changes:
#               a failed page refuses the release (the previous console keeps serving,
#               re-checked); a smoke that did not run refuses it as unknown; --no-smoke;
#               an unchanged console image is not smoked
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }

D64() { printf "$1%.0s" $(seq 1 64); }
OLD_SHA="$(printf 'a%.0s' $(seq 1 40))"
NEW_SHA="$(printf 'b%.0s' $(seq 1 40))"
KEYS="$(grep -oE '\$\{SYNAP_IMAGE_[A-Z0-9_]+' "$HERE/deploy/docker-compose.yml" | sed 's/^\${//' | sort -u)"
[ "$(echo "$KEYS" | grep -c .)" -ge 8 ] && ok "compose consumes $(echo "$KEYS" | grep -c .) SYNAP_IMAGE_* pins" || bad "compose image keys not derivable: '$KEYS'"

# images_json <digest-char-for-first-party> — every compose key pinned by digest
images_json() {
  local k out="{}" repo d
  for k in $KEYS; do
    repo="$(echo "${k#SYNAP_IMAGE_}" | tr 'A-Z_' 'a-z-')"; d="$(D64 c)"
    case "$k" in SYNAP_IMAGE_BACKEND|SYNAP_IMAGE_POD_ADMIN) repo="ghcr.io/synap-core/$repo"; d="$(D64 "$1")" ;; esac
    [ "$k" = SYNAP_IMAGE_POSTGRES ] && [ -n "${PG_DIGEST:-}" ] && d="$(D64 "$PG_DIGEST")"   # a release that moves postgres
    out="$(jq -c --arg k "$k" --arg v "$repo@sha256:$d" '. + {($k): $v}' <<<"$out")"
  done
  echo "$out"
}
manifest() { # <id> <sha> <digest-char> <last-migration> [bundle-asset bundle-sha]
  jq -n --arg id "$1" --arg sha "$2" --argjson images "$(images_json "$3")" --arg last "$4" \
    --arg asset "${5:-}" --arg bsha "${6:-}" --arg compose "sha256:$(D64 e)" \
    '{schema:1, id:$id, channel:"fast", gitSha:$sha, createdAt:"2026-10-04T00:00:00Z", images:$images,
      migrations:{last:$last, count:12}, composeSha:$compose, envSchemaVersion:"sha256:x", minFrom:null,
      bundle: (if $asset == "" then null else {asset:$asset, sha256:$bsha} end)}'
}

mkdir -p "$TMP/bin" "$TMP/rel"
# ── fake df: the real one, unless FAKE_DF_AVAIL_KB says how much is free ──────
REAL_DF="$(command -v df)"
cat > "$TMP/bin/df" <<D
#!/usr/bin/env bash
if [ -n "\${FAKE_DF_AVAIL_KB:-}" ]; then
  echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
  for a in "\$@"; do case "\$a" in -*) ;; *) echo "fakefs 100000000 1 \$FAKE_DF_AVAIL_KB 99% /" ;; esac; done
  exit 0
fi
exec "$REAL_DF" "\$@"
D
chmod +x "$TMP/bin/df"
# ── fake curl: serves $TMP/rel/<path> for https://rel.test/<path> ──────────────
# Edge probes (…/health through 127.0.0.1): FAKE_EDGE=down → nothing answers,
# http-only → only :80 answers (a tunnelled pod); default → https answers.
cat > "$TMP/bin/curl" <<'C'
#!/usr/bin/env bash
out=""; url=""; w=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -w) w="$2"; shift 2;; -H|--max-time|--retry|--resolve) shift 2;; -*) shift;; *) url="$1"; shift;; esac; done
case "$url" in */health)
  [ -n "${FAKE:-}" ] && echo "edge $url" >> "$FAKE/curl_edge"
  code=200
  case "${FAKE_EDGE:-ok}" in down) code=000 ;; http-only) case "$url" in https:*) code=000 ;; esac ;; esac
  [ -n "$w" ] && printf '%s' "$code"; [ "$code" = 200 ]; exit $? ;;
esac
# Every registry URL asked for, per pod (section 9g reads which channel was fetched).
[ -n "${FAKE:-}" ] && echo "$url" >> "$FAKE/curl_urls"
# FAKE_REL_DOWN=1: the release registry cannot be reached (DNS), as curl says it.
[ -n "${FAKE_REL_DOWN:-}" ] && { echo "curl: (6) Could not resolve host: rel.test" >&2; exit 6; }
src="$FAKE_REL/${url#https://rel.test/}"
[ -f "$src" ] || exit 22
cp "$src" "$out"
C
# ── fake docker ───────────────────────────────────────────────────────────────
cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
F="$FAKE"; echo "$*" >> "$F/log"
# The engine's run phase at this very call (state/update-run, cwd = deploy dir):
# the drill reads it to see WHERE the point of no return sits.
[ -r state/update-run ] && echo "$* :: $(grep -E '^(phase|safe)=' state/update-run | tr '\n' ' ')" >> "$F/phase-log"
# Whether the backup's lock is held at this very call (cwd = deploy dir).
L=backups/postgres/.backup.flock
if [ -e "$L" ] && command -v flock >/dev/null 2>&1; then
  flock -n "$L" true && held=free || held=held
  [ -e "$F/holder_done" ] && held="$held after-backup"
  echo "$* :: $held" >> "$F/lock-log"
fi
envget() { grep "^$1=" "$FAKE_ENV" | tail -1 | cut -d= -f2-; }
cur_image() { local v; v="$(envget SYNAP_IMAGE_BACKEND)"; [ -n "$v" ] && echo "$v" || echo "ghcr.io/synap-core/backend:$(envget BACKEND_VERSION)"; }
stamp_of() { case "$1" in *"$NEW_DIGEST"*) [ -n "${FAKE_STAMP_WRONG:-}" ] && echo "$OLD_SHA" || echo "$NEW_SHA";; synap-dev/*) echo "$LOCAL_SHA";; *) echo "$OLD_SHA";; esac; }
is_new() { case "$1" in *"$NEW_DIGEST"*|synap-dev/*) return 0;; esac; return 1; }
case "$*" in
  "compose config --services"*|"compose --profile pod-agent config --services"*)
    printf '%s\n' postgres postgres-backup redis minio typesense kratos-migrate kratos backend-migrate backend realtime pod-admin caddy; exit 0 ;;
  # The job workers' own container (SYNAP_SPLIT_WORKERS): $F/worker is "up <image>"
  # or "down <image>", absent when the pod runs none.
  "compose --profile workers config --services"*)
    printf '%s\n' postgres redis minio typesense kratos-migrate kratos backend-migrate backend realtime backend-worker pod-admin caddy; exit 0 ;;
  "compose --profile workers ps -a -q backend-worker"*) [ -s "$F/worker" ] && echo worker1; exit 0 ;;
  "compose --profile workers stop backend-worker") sed -i.bak 's/^up/down/' "$F/worker"; exit 0 ;;
  "compose --profile workers start backend-worker") sed -i.bak 's/^down/up/' "$F/worker"; exit 0 ;;
  "compose ps --status running --services"*)
    grep -qs '^up' "$F/worker" && echo backend-worker
    printf '%s\n' postgres postgres-backup redis minio typesense kratos backend realtime pod-admin; [ -s "$F/caddy_up" ] && echo caddy; exit 0 ;;
  "compose ps -q backend"*) echo be1; exit 0 ;;
  "compose ps -q caddy"*) [ -s "$F/caddy_up" ] && echo caddy1; exit 0 ;;
  "exec caddy1 sha256sum /etc/caddy/Caddyfile") printf '%s  /etc/caddy/Caddyfile\n' "$(cat "$F/caddy_loaded" 2>/dev/null)"; exit 0 ;;
  "compose run --rm --no-deps caddy caddy validate"*)
    [ -n "${FAKE_CADDY_INVALID:-}" ] && { echo "Error: adapting config using caddyfile: unrecognized directive: reverse_prox" >&2; exit 1; }; exit 0 ;;
  "compose ps -q pod-admin"*) echo pa1; exit 0 ;;
  "compose ps"*postgres*) echo pg1; exit 0 ;;
  "compose ps -q") [ -n "${FAKE_HEALTH:-}" ] && printf '%s\n' c-backend c-kratos c-postgres-backup; exit 0 ;;
  "compose ps"*) exit 0 ;;
  "compose run --rm backend-migrate"*)
    : > "$F/migrated"
    # $F/migrate_seq: one level per migrate run (a chain of hops), first line first.
    if [ -s "$F/migrate_seq" ]; then FAKE_NEW_LEVEL="$(head -1 "$F/migrate_seq")"; tail -n +2 "$F/migrate_seq" > "$F/migrate_seq.t"; mv "$F/migrate_seq.t" "$F/migrate_seq"; fi
    if [ -n "${FAKE_HUP_AT_MIGRATE:-}" ]; then echo "$FAKE_NEW_LEVEL" > "$F/level"; kill -HUP "$PPID"; exit 0; fi
    if [ -n "${FAKE_MIGRATE_FAIL:-}" ]; then echo "$FAKE_NEW_LEVEL" > "$F/level"; echo "migration 0012 threw" >&2; exit 1; fi
    echo "$FAKE_NEW_LEVEL" > "$F/level"; exit 0 ;;
  "compose run --rm "*) exit 0 ;;
  "compose --profile canary up -d backend-canary"*) cur_image > "$F/canary_image"; exit 0 ;;
  "compose up -d --force-recreate --remove-orphans backend realtime"*) cur_image > "$F/backend_image"; exit 0 ;;
  "compose up -d --no-deps postgres")
    [ -n "${FAKE_PG_UP_FAIL:-}" ] && { echo "postgres exited (1): invalid value for parameter" >&2; exit 1; }; exit 0 ;;
  "compose"*" up "*)
    # caddy (re)creation, the way Compose does it: a new container mounts the
    # Caddyfile on disk now; a plain `up` recreates only when the service's
    # definition changed (modelled as: docker-compose.yml changed).
    case " $* " in *" caddy "*)
      [ -n "${FAKE_CADDY_FAIL:-}" ] && { echo "Bind for 0.0.0.0:80 failed: port is already allocated" >&2; exit 1; }
      dd="$(dirname "$FAKE_ENV")"; cs="$(cksum < "$dd/docker-compose.yml")"
      if [ ! -s "$F/caddy_up" ] || [[ " $* " == *" --force-recreate "* ]] || [ "$cs" != "$(cat "$F/caddy_def" 2>/dev/null)" ]; then
        echo up > "$F/caddy_up"; echo "$cs" > "$F/caddy_def"; echo create >> "$F/caddy_creates"
        cf="$(grep '^CADDYFILE_PATH=' "$FAKE_ENV" | tail -1 | cut -d= -f2-)"; cf="${cf:-$dd/Caddyfile}"
        { shasum -a 256 "$cf" 2>/dev/null || sha256sum "$cf"; } | cut -d' ' -f1 > "$F/caddy_loaded"
      fi;;
    esac
    case " $* " in *" backend-worker "*) echo "up $(cur_image)" > "$F/worker" ;; esac
    exit 0 ;;
  "compose exec -T postgres psql"*) cat >/dev/null 2>&1; echo 1; exit 0 ;;
  "compose exec -T kratos wget"*) [ -n "${FAKE_KRATOS_DOWN:-}" ] && exit 1; exit 0 ;;
  "compose stop"*|"compose"*" stop "*) echo armed > "$F/restores_armed"; exit 0 ;;
  "compose"*) exit 0 ;;
  "exec synap-backend-canary node -e"*)
    [ -n "${FAKE_CANARY_BAD:-}" ] && is_new "$(cat "$F/canary_image")" && exit 1; exit 0 ;;
  "exec be1 node -e"*status/release*)
    printf '{"migrations":{"lastApplied":"%s"},"buildStamp":"%s"}' "$(cut -d'|' -f2 "$F/level")" "$(stamp_of "$(cat "$F/backend_image")")"; exit 0 ;;
  "exec be1 node -e"*)
    [ -n "${FAKE_PROD_BAD:-}" ] && is_new "$(cat "$F/backend_image")" && exit 1; exit 0 ;;
  "exec pg1 psql"*pg_encoding_to_char*) echo "UTF8|C.UTF-8|C.UTF-8"; exit 0 ;;
  "exec pg1 psql"*"pg_database_size"*) case "$*" in *::bigint*) echo 100 ;; *) echo 21422.701171875000 ;; esac; exit 0 ;;  # numeric unless cast, as postgres answers
  # The synap _migrations ledger. $F/level is the newest BY NAME; a ledger
  # where a late-merged migration was applied last also has $F/level_by_time.
  # Only the two query shapes are modelled; any other ledger query is refused,
  # so a reader that changes its SQL cannot pass on a canned answer.
  # FAKE_LEDGER_FAIL=1 → every ledger read fails; =after-migrate → only once
  # backend-migrate ran.
  "exec pg1 psql"*_migrations*)
    case "${FAKE_LEDGER_FAIL:-}" in 1) echo "psql: connection refused" >&2; exit 2 ;;
      after-migrate) [ -e "$F/migrated" ] && { echo "psql: connection refused" >&2; exit 2; } ;; esac
    case "$*" in
      *"to_regclass('public._migrations')"*) [ -n "${FAKE_NO_LEDGER:-}" ] && echo f || echo t ;;
      *'max(filename collate "C")'*) [ -n "${FAKE_NO_LEDGER:-}" ] && { echo 'ERROR: relation "_migrations" does not exist' >&2; exit 1; }; cat "$F/level" ;;
      *"order by applied_at desc"*) cat "$F/level_by_time" 2>/dev/null || cat "$F/level" ;;
      *) echo "fake psql: unmodelled ledger query: $*" >&2; exit 1 ;;
    esac; exit 0 ;;
  "exec pg1 psql"*"from pg_database where not datistemplate"*) echo synap; exit 0 ;;
  "exec pg1 psql"*"from pg_config where name = 'PKGLIBDIR'"*) echo /usr/lib/postgresql/15/lib; exit 0 ;;
  "exec pg1 psql"*"where datallowconn and not datistemplate"*) printf '%s\n' postgres synap; exit 0 ;;
  # SYNAP_UPDATE_TSDB_EXTENSION=update: the runbook's ALTER, in a fresh -X
  # session; it moves the database to FAKE_TSDB_ALTER_TO ($F/tsdb_ext).
  "exec pg1 psql -X -U synap -d synap -v ON_ERROR_STOP=1 -c ALTER EXTENSION timescaledb UPDATE")
    [ -n "${FAKE_TSDB_ALTER_FAIL:-}" ] && { echo "ERROR: extension timescaledb is in use" >&2; exit 1; }
    echo "${FAKE_TSDB_ALTER_TO:-2.28.3}" > "$F/tsdb_ext"; exit 0 ;;
  "exec pg1 psql -U synap -d synap "*"extname = 'timescaledb'"*)
    [ -n "${FAKE_TSDB_READ_FAIL:-}" ] && { echo "psql: connection refused" >&2; exit 2; }
    cat "$F/tsdb_ext" 2>/dev/null || echo "${FAKE_TSDB_EXT:-2.26.4}"; exit 0 ;;
  "exec pg1 psql"*"extname = 'timescaledb'"*) exit 0 ;;   # no extension in the other databases
  # A model of the cluster's database list ($F/dbs), so a restore that renames
  # the live database aside and creates a fresh one is observable.
  "exec pg1 psql"*"from pg_database where datname="*)
    [ -f "$F/dbs" ] || echo synap > "$F/dbs"
    n="$(sed -n "s/.*datname='\([^']*\)'.*/\1/p" <<<"$*")"
    [ -n "${FAKE_DB_STATE_FAIL:-}" ] && [ "$n" = "$FAKE_DB_STATE_FAIL" ] && [ -s "$F/restores_armed" ] && { echo "connection lost" >&2; exit 2; }
    grep -qx "$n" "$F/dbs" && echo 1 || echo 0; exit 0 ;;
  "exec pg1 psql"*"alter database "*" rename to "*)
    [ -f "$F/dbs" ] || echo synap > "$F/dbs"
    a="$(sed -n 's/.*alter database "\([^"]*\)" rename to.*/\1/p' <<<"$*")"; b="$(sed -n 's/.*rename to "\([^"]*\)".*/\1/p' <<<"$*")"
    grep -qx "$a" "$F/dbs" || exit 1
    { grep -vx "$a" "$F/dbs"; echo "$b"; } > "$F/dbs.n"; mv "$F/dbs.n" "$F/dbs"; exit 0 ;;
  "exec pg1 psql"*"create database "*)
    n="$(sed -n 's/.*create database "\([^"]*\)".*/\1/p' <<<"$*")"; grep -qx "$n" "$F/dbs" 2>/dev/null && exit 1; echo "$n" >> "$F/dbs"; exit 0 ;;
  "exec pg1 psql"*"drop database "*)
    n="$(sed -n 's/.*drop database \(if exists \)\{0,1\}"\([^"]*\)".*/\2/p' <<<"$*")"; grep -vx "$n" "$F/dbs" > "$F/dbs.n"; mv "$F/dbs.n" "$F/dbs"; exit 0 ;;
  "exec pg1 psql"*pg_terminate_backend*) exit 0 ;;
  "exec pg1 df "*) printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/x 1 1 %s 1%% /\n' "${FAKE_PG_FREE_KB:-999999}"; exit 0 ;;
  "exec pg1 psql"*"from users)||"*)  # fingerprint follows the data
    if [ -n "${FAKE_FP_DRIFT:-}" ] && [ -s "$F/restores" ]; then echo "1|999|1"; else echo "1|$(cut -d'|' -f1 "$F/level")|1"; fi; exit 0 ;;
  "exec pg1 psql"*) echo 1; exit 0 ;;
  "exec pg1 pg_isready"*) exit 0 ;;
  "exec pg1 pg_dump"*)
    [ -n "${FAKE_PG_DUMP_STDERR:-}" ] && cat "$FAKE_PG_DUMP_STDERR" >&2
    [ -n "${FAKE_PG_DUMP_FAIL:-}" ] && exit 1
    echo "LEVEL $(cat "$F/level")"; exit 0 ;;
  "exec -i pg1 pg_restore -l"*) cat >/dev/null; exit 0 ;;
  "exec -i pg1 pg_restore"*)
    if [ -n "${FAKE_PG_RESTORE_FAIL:-}" ]; then cat >/dev/null; echo "pg_restore: error: could not execute query" >&2; exit 1; fi
    sed -n 's/^LEVEL //p' > "$F/level"; echo RESTORED >> "$F/restores"; exit 0 ;;
  "inspect -f {{index .Config.Labels"*)
    # FAKE_HEALTH="<svc>=<health>[:<startPeriodNs>] ..." while the NEW release
    # runs (FAKE_HEALTH_ALWAYS=1: before the update too); healthy otherwise.
    # The start period is answered the way REAL docker answers it: the field is
    # a Go time.Duration, which a text/template prints as "30m0s" — only a
    # template that asks for `json` gets the nanoseconds. (This fake once printed
    # nanoseconds regardless, so the slowstart test passed for months while a
    # real pod never got the exemption it tests: 12 Nov 2026, postgres-backup.)
    case "$*" in *"json .Config.Healthcheck.StartPeriod"*) period_json=1 ;; *) period_json="" ;; esac
    go_duration() {   # nanoseconds -> Go's Duration.String(), whole seconds
      local n=$(( $1 / 1000000000 )) h m s out=""
      h=$(( n / 3600 )); m=$(( n % 3600 / 60 )); s=$(( n % 60 ))
      [ "$h" -gt 0 ] && out="${h}h"
      { [ "$h" -gt 0 ] || [ "$m" -gt 0 ]; } && out="${out}${m}m"
      echo "${out}${s}s"
    }
    for svc in backend kratos postgres-backup; do
      st=healthy; sp=0
      if [ -n "${FAKE_HEALTH_ALWAYS:-}" ] || is_new "$(cat "$F/backend_image")"; then
        for kv in $FAKE_HEALTH; do [ "${kv%%=*}" = "$svc" ] && { v="${kv#*=}"; st="${v%%:*}"; [ "$v" != "$st" ] && sp="${v#*:}"; }; done
      fi
      [ -n "$period_json" ] || [ "$sp" = 0 ] || sp="$(go_duration "$sp")"
      echo "$svc $st $sp"
    done; exit 0 ;;
  "inspect -f {{.State.Running}} pg1") echo true; exit 0 ;;
  "inspect -f {{range .Config.Env}}"*) echo "PGDATA=/home/postgres/pgdata/data"; exit 0 ;;
  "inspect -f {{range .Mounts}}"*) echo "/home/postgres/pgdata"; exit 0 ;;
  "inspect -f {{.Image}} "*) echo "sha256:$(printf 'f%.0s' $(seq 1 64))"; exit 0 ;;
  "inspect -f {{.Config.Image}} pa1") envget SYNAP_IMAGE_POD_ADMIN; exit 0 ;;   # the running console
  "inspect -f {{if .State.Health}}"*" pa1") echo healthy; exit 0 ;;
  "inspect"*) exit 0 ;;
  "image inspect -f"*) echo "sha256:x"; exit 0 ;;
  "image inspect --format {{range .RepoDigests}}"*)   # what a pull by tag recorded
    [ -n "${FAKE_RESOLVE_FAIL:-}" ] && exit 1
    r="${*: -1}"; echo "${r%:*}@sha256:$(printf '7%.0s' $(seq 1 64))"; exit 0 ;;
  "image inspect "*) grep -qxF "${*: -1}" "$F/images" 2>/dev/null; exit $? ;;
  "pull "*)
    ref="${*: -1}"; [ -n "${FAKE_PULL_FAIL:-}" ] && [[ "$ref" == *"$FAKE_PULL_FAIL"* ]] && { echo "manifest unknown" >&2; exit 1; }
    echo "$ref" >> "$F/images"; exit 0 ;;
  "build "*)
    t=""; prev=""; for a in "$@"; do [ "$prev" = -t ] && t="$a"; prev="$a"; done
    [ -n "${FAKE_BUILD_FAIL:-}" ] && { echo "build failed (injected)" >&2; exit 1; }
    # A hung build client. Its command line carries THIS scenario's fake dir, so a
    # test can find (and stop) its own sleeper without ever touching another run's.
    [ -n "${FAKE_BUILD_SLEEP:-}" ] && exec -a "fake-build $FAKE" sleep "$FAKE_BUILD_SLEEP"
    echo "$t" >> "$F/images"; exit 0 ;;
  "run --rm --name synap-console-smoke "*)
    # The console render smoke, run from INSIDE the release's console image
    # ($5). FAKE_SMOKE plays its verdicts by the smoke's exit codes
    # (scripts/ci/pod-admin-smoke.mjs EXIT): pass 0 · fail 3 (a page failed) ·
    # and four ways of NOT running: nostart 2, nomodule 1 (node: an image
    # without the script), daemon 125 (docker), hang (killed by the timeout).
    echo "$5" >> "$F/smoke_runs"
    case "${FAKE_SMOKE:-pass}" in
      pass) echo "Console ready after 900 ms"; echo "✓ GET /home (signed in): 200"; echo "All 6 pages as expected in 1200 ms"; exit 0 ;;
      fail) echo "Console ready after 900 ms"; echo "✓ GET /login (signed out): 200"
        echo "✗ GET /home (signed in): status 500, expected 200; Next's empty error shell: the server render threw (read the console log below)"
        echo "    status 500"; echo '    body: "<!DOCTYPE html><html><head>"'
        echo "── console log (last 60 lines) ──"; echo "ReferenceError: Cannot access 'l' before initialization"; exit 3 ;;
      nostart) echo "the console exited before it answered (code 1, signal null)" >&2; exit 2 ;;
      nomodule) printf '%s\n' "node:internal/modules/cjs/loader:1228" "  throw err;" "  ^" "" "Error: Cannot find module '/app/scripts/ci/pod-admin-smoke.mjs'" "    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)" >&2; exit 1 ;;
      daemon) echo "docker: Cannot connect to the Docker daemon at unix:///var/run/docker.sock." >&2; exit 125 ;;
      hang) exec sleep 30 ;;
    esac; exit 0 ;;
  "run --rm --entrypoint sh "*" -c "*)
    # The postgres image's TimescaleDB libraries: FAKE_TSDB_LIBS_NEW for a
    # release's moved postgres image (PG_DIGEST=b), FAKE_TSDB_LIBS otherwise —
    # in its DEFAULT major's pkglibdir. FAKE_TSDB_OTHER_MAJOR: versions only
    # another postgres major of the image ships (a glob over every major sees them).
    libs="${FAKE_TSDB_LIBS:-2.26.4}"; case "$*" in *"@sha256:$(printf 'b%.0s' $(seq 1 64))"*) libs="${FAKE_TSDB_LIBS_NEW:-$libs}" ;; esac
    case "$*" in *"pg_config --pkglibdir"*) ;; *"/usr/lib/postgresql/*/lib"*) libs="$libs ${FAKE_TSDB_OTHER_MAJOR:-}" ;; *) exit 1 ;; esac
    echo plpgsql.so; for v in $libs; do echo "timescaledb-$v.so"; done; echo timescaledb.so; exit 0 ;;
  "exec pg1 sh -c ls '/usr/lib/postgresql/15/lib'")   # the running postgres: the image .env pins
    libs="${FAKE_TSDB_LIBS:-2.26.4}"; grep -q "^SYNAP_IMAGE_POSTGRES=.*@sha256:$(printf 'b%.0s' $(seq 1 64))" "$FAKE_ENV" && libs="${FAKE_TSDB_LIBS_NEW:-$libs}"
    for v in $libs; do echo "timescaledb-$v.so"; done; exit 0 ;;
  "buildx imagetools inspect "*)   # the registry's index digest of a compose default tag
    [ -n "${FAKE_NO_BUILDX:-}" ] && { echo "docker: 'buildx' is not a docker command." >&2; exit 1; }
    [ -n "${FAKE_RESOLVE_FAIL:-}" ] && { echo "ERROR: failed to authorize" >&2; exit 1; }
    echo "{\"mediaType\":\"application/vnd.oci.image.index.v1+json\",\"digest\":\"sha256:$(printf '9%.0s' $(seq 1 64))\"}"; exit 0 ;;
  "ps --filter publish"*) [ -n "${FAKE_PORT_HOLDER:-}" ] && echo "$FAKE_PORT_HOLDER"; exit 0 ;;
esac
exit 0
D
chmod +x "$TMP/bin/docker" "$TMP/bin/curl"

OLD_LEVEL="11|0011_old.sql"
NEW_LEVEL="12|0012_new.sql"
R1="main-1111111"; R2="main-2222222"
NEW_DIGEST="$(D64 d)"
export NEW_DIGEST OLD_SHA NEW_SHA FAKE_REL="$TMP/rel"

base_env() { # legacy|r1
  printf 'DOMAIN=pod.example.com\nCOMPOSE_PROJECT_NAME=synap-backend\nPOSTGRES_PASSWORD=x\nJWT_SECRET=x\nKRATOS_SECRETS_COOKIE=x\nSYNAP_SERVICE_ENCRYPTION_KEY=x\nPROVISIONING_TOKEN=x\nBRIDGE_SECRET=x\nGRAFANA_PASSWORD=x\nADMIN_BOOTSTRAP_MODE=token\nPUBLIC_URL=https://pod.example.com\nPOD_ADMIN_URL=https://pod-admin.example.com\nPOD_ADMIN_DOMAIN=pod-admin.example.com\n'
  [ "$1" = legacy ] && echo "BACKEND_VERSION=local"
  [ "$1" = r1 ] && { echo "# >>> synap release — managed by \`synap update\`; do not edit by hand >>>"; echo "SYNAP_RELEASE_ID=$R1"; echo "BACKEND_VERSION=$R1"
    jq -r 'to_entries[] | "\(.key)=\(.value)"' <<<"$(images_json a)"; echo "# <<< synap release <<<"; }
  return 0
}

# setup <name> <legacy|r1> — a fresh pod: repo with synap + deploy/, fake state
setup() {
  S="$TMP/$1"; REPO="$S/repo"; DEPLOY="$REPO/deploy"; FAKE="$S/fake"
  mkdir -p "$DEPLOY" "$FAKE"
  cp "$HERE/synap" "$REPO/synap"
  cp "$HERE/deploy/"*.sh "$HERE/deploy/docker-compose.yml" "$HERE/deploy/Caddyfile" "$DEPLOY/"
  base_env "$2" > "$DEPLOY/.env"
  echo "$OLD_LEVEL" > "$FAKE/level"
  echo "ghcr.io/synap-core/backend:local" > "$FAKE/backend_image"
  : > "$FAKE/log"; : > "$FAKE/images"
  if [ "$2" = r1 ]; then
    jq -r '.[]' <<<"$(images_json a)" >> "$FAKE/images"
    jq -r '.[]' <<<"$(images_json c)" >> "$FAKE/images"   # third-party already cached
    mkdir -p "$DEPLOY/state"
    manifest "$R1" "$OLD_SHA" a 0011_old.sql > "$DEPLOY/state/current-release.json"
    grep '^SYNAP_IMAGE_BACKEND=' "$DEPLOY/.env" | cut -d= -f2- > "$FAKE/backend_image"
    # caddy runs, created from this compose file and this Caddyfile
    echo up > "$FAKE/caddy_up"; cksum < "$DEPLOY/docker-compose.yml" > "$FAKE/caddy_def"
    { shasum -a 256 "$DEPLOY/Caddyfile" 2>/dev/null || sha256sum "$DEPLOY/Caddyfile"; } | cut -d' ' -f1 > "$FAKE/caddy_loaded"
  fi
  cp "$DEPLOY/.env" "$S/env.orig"
  export FAKE FAKE_ENV="$DEPLOY/.env" FAKE_NEW_LEVEL="$NEW_LEVEL" LOCAL_SHA="${LOCAL_SHA:-x}"
}
# bundle = new compose AND a new Caddyfile; bundle-caddy = only the Caddyfile
# changes; bundle-same = neither does.
publish() { # <id> <last-migration> [bundle|bundle-caddy|bundle-same]
  local asset="" bsha=""
  mkdir -p "$TMP/rel/$1"
  if [ -n "${3:-}" ]; then
    local b="$TMP/bundle-$1"; rm -rf "$b"; mkdir -p "$b/deploy"
    cp "$HERE/synap" "$b/synap"; cp "$HERE/deploy/"*.sh "$HERE/deploy/Caddyfile" "$HERE/deploy/docker-compose.yml" "$b/deploy/"
    cp -R "$HERE/deploy/systemd" "$b/deploy/systemd"
    # PUBLISH_MARK_ENGINE=1: the release's engine marks the step that installs
    # its own files, so a test can see WHICH engine ran the post-bundle steps.
    if [ -n "${PUBLISH_MARK_ENGINE:-}" ]; then
      awk '{print} /^_ue_install_bundle\(\) \{$/{print "    echo \"engine=$0 handoff=${SYNAP_UE_HANDOFF:-} pid=$$\" >> \"$FAKE/engine_marks\""}' "$HERE/synap" > "$b/synap"
      grep -q 'engine_marks' "$b/synap" || { echo "FAIL - could not mark the release engine"; exit 1; }
    fi
    # PUBLISH_PRE_FLAG_ENGINE=1: the release's engine predates
    # --allow-older-or-same-commit (it would read the flag as the release id).
    if [ -n "${PUBLISH_PRE_FLAG_ENGINE:-}" ]; then
      awk '/^ *--allow-older-or-same-commit\)$/{skip=2} skip{skip--; next} {print}' "$HERE/synap" > "$b/synap"
      ! grep -q -- '--allow-older-or-same-commit)$' "$b/synap" && bash -n "$b/synap" \
        || { echo "FAIL - could not build a release engine without the flag"; exit 1; }
    fi
    [ "$3" = bundle ] && echo "# release-marker $1" >> "$b/deploy/docker-compose.yml"
    [ "$3" != bundle-same ] && echo "# caddy-marker $1" >> "$b/deploy/Caddyfile"
    echo "new in $1" > "$b/deploy/added-by-$1.txt"
    asset="synap-deploy-$1.tar.gz"
    tar -czf "$TMP/rel/$1/$asset" -C "$b" .
    bsha="$(shasum -a 256 "$TMP/rel/$1/$asset" 2>/dev/null | cut -d' ' -f1 || sha256sum "$TMP/rel/$1/$asset" | cut -d' ' -f1)"
  fi
  manifest "$1" "$NEW_SHA" d "$2" "$asset" "$bsha" > "$TMP/rel/$1/release.json"
}
# Signatures are release-signature.test.sh's question: an UNSET mode runs as warn
# here (no bundle is published), a caller's explicit mode (even empty) wins.
run_update() { # <args...>
  ( cd "$S"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_RELEASE_BASE_URL=https://rel.test \
    SYNAP_HEALTH_INTERVAL=0 SYNAP_UPDATE_HEALTH_TRIES=2 SYNAP_UPDATE_MIN_FREE_MB=1 SYNAP_UPDATE_MIN_FREE_SOURCE_MB=1 SYNAP_ASSUME_YES=1 \
    SYNAP_BUILD_MIN_FREE_MB="${SYNAP_BUILD_MIN_FREE_MB:-1}" SYNAP_BUILD_DISK_POLL_SEC="${SYNAP_BUILD_DISK_POLL_SEC:-1}" \
    SYNAP_UPDATE_HEALTHY_WAIT=0 SYNAP_UPDATE_HEALTHY_INTERVAL=0 SYNAP_KRATOS_READY_TRIES=2 SYNAP_KRATOS_READY_INTERVAL=0 \
    SYNAP_UPDATE_EDGE_TRIES=2 SYNAP_UPDATE_EDGE_INTERVAL=0 SYNAP_RELEASE_VERIFY="${SYNAP_RELEASE_VERIFY-warn}" \
    SYNAP_BUILD_MIN_AVAIL_MB="${SYNAP_BUILD_MIN_AVAIL_MB-0}" SYNAP_BUILD_MAX_MEM_PRESSURE="${SYNAP_BUILD_MAX_MEM_PRESSURE-0}" \
    SYNAP_UPDATE_NOTIFY_CMD="touch '$S/hook-ran'" bash "$REPO/synap" update "$@" ) >"$S/out" 2>&1 </dev/null
}
cur_id()  { jq -r .id "$DEPLOY/state/current-release.json" 2>/dev/null; }
last()    { jq -r ".$1" "$DEPLOY/state/last-update.json" 2>/dev/null; }
envpin()  { grep "^$1=" "$DEPLOY/.env" | tail -1 | cut -d= -f2-; }
# The outcome reaches state/events.jsonl. No hook runs: SYNAP_UPDATE_NOTIFY_CMD
# (set above, as an old .env or a configure could) ran through `sh -c` as root
# and was retired (audit 2026-10-28) — `hook-ran` must never appear.
notified(){ [ ! -e "$S/hook-ran" ] && [ -s "$DEPLOY/state/events.jsonl" ] && jq -e --arg s "$1" 'select(.kind == "pod.update" and .status == $s)' "$DEPLOY/state/events.jsonl" >/dev/null 2>&1; }
restores(){ [ -f "$FAKE/restores" ] && wc -l < "$FAKE/restores" | tr -d ' ' || echo 0; }
show()    { echo "      --- tail of output ---"; tail -15 "$S/out" | sed 's/^/      /'; }

# ── 1. happy path: adopted legacy pod → R2 with a deploy bundle ───────────────
setup happy legacy; publish "$R2" 0012_new.sql bundle
mkdir -p "$REPO/kratos"   # generate_kratos_config renders only into an existing dir
echo "SYNAP_LAB_POD=1" >> "$DEPLOY/.env"   # the lab marker is not the release block: an update keeps it
run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && ok "happy: update to $R2 succeeded" || { bad "happy: rc=$rc"; show; }
[ "$(cur_id)" = "$R2" ] && ok "happy: current-release is $R2" || bad "happy: current-release=$(cur_id)"
[ "$(jq -r .id "$DEPLOY/state/previous-release.json" 2>/dev/null)" = "adopted-ffffffffffff" ] \
  && ok "happy: the legacy pod was adopted as the previous release" || bad "happy: previous-release=$(cat "$DEPLOY/state/previous-release.json" 2>/dev/null)"
grep -q "^tag sha256:f* synap-adopted/backend:ffffffffffff" "$FAKE/log" && ok "happy: the running image is kept as synap-adopted/backend" || bad "happy: adopted image not tagged"
[ "$(envpin SYNAP_IMAGE_BACKEND)" = "ghcr.io/synap-core/backend@sha256:$NEW_DIGEST" ] && [ "$(envpin BACKEND_VERSION)" = "$R2" ] \
  && ok "happy: .env pins the release's backend digest + id" || bad "happy: .env pins: $(grep -E 'SYNAP_IMAGE_BACKEND|BACKEND_VERSION' "$DEPLOY/.env")"
[ "$(grep -c '^SYNAP_LAB_POD=1$' "$DEPLOY/.env")" = 1 ] && ok "happy: an update keeps SYNAP_LAB_POD=1" || bad "happy: SYNAP_LAB_POD dropped by update"
[ "$(grep -c '^BACKEND_VERSION=' "$DEPLOY/.env")" = 1 ] && ok "happy: one BACKEND_VERSION line (legacy line replaced)" || bad "happy: duplicate BACKEND_VERSION"
grep -q "release-marker $R2" "$DEPLOY/docker-compose.yml" && [ -f "$DEPLOY/added-by-$R2.txt" ] && ok "happy: the release's deploy bundle was installed" || bad "happy: bundle not installed"
grep -q "caddy-marker $R2" "$DEPLOY/Caddyfile" && [ "$(cat "$FAKE/caddy_loaded")" = "$(shasum -a 256 "$DEPLOY/Caddyfile" | cut -d' ' -f1)" ] \
  && ok "happy: caddy serves the release's Caddyfile" || bad "happy: caddy does not serve the release's Caddyfile"
grep -q "edge https://pod.example.com/health" "$FAKE/curl_edge" 2>/dev/null && ok "happy: verified through the edge (https on 127.0.0.1:443)" || bad "happy: no edge probe"
ls -d "$DEPLOY"/backups/postgres/*-pre-update >/dev/null 2>&1 && ok "happy: verified pre-update dump taken" || bad "happy: no pre-update dump"
b=$(grep -n "pg_dump" "$FAKE/log" | head -1 | cut -d: -f1); m=$(grep -n "run --rm backend-migrate" "$FAKE/log" | head -1 | cut -d: -f1)
p=$(grep -n "^pull " "$FAKE/log" | tail -1 | cut -d: -f1)
[ -n "$p" ] && [ -n "$b" ] && [ -n "$m" ] && [ "$p" -lt "$b" ] && [ "$b" -lt "$m" ] && ok "happy: order is pull → backup → migrate" || bad "happy: order pull=$p backup=$b migrate=$m"
u=$(grep -n "^compose up -d --no-deps postgres$" "$FAKE/log" | head -1 | cut -d: -f1)
[ -n "$u" ] && [ -n "$b" ] && [ -n "$m" ] && [ "$b" -lt "$u" ] && [ "$u" -lt "$m" ] \
  && ok "happy: postgres takes the release's definition after the backup, before the migrations (#664)" || bad "happy: order backup=$b postgres-up=$u migrate=$m"
grep -q "pull .*@sha256:$NEW_DIGEST" "$FAKE/log" && ! grep -qE "^pull [^@]*$" "$FAKE/log" && ok "happy: every pull is by digest" || bad "happy: a pull was not by digest: $(grep '^pull' "$FAKE/log")"
[ "$(last status)" = succeeded ] && notified succeeded && ok "happy: success recorded + notified" || bad "happy: record=$(last status)"
grep -q '^SYNAP_EVENT {' "$S/out" && ok "happy: SYNAP_EVENT line emitted" || bad "happy: no SYNAP_EVENT line"
[ ! -e "$S/hook-ran" ] && ok "happy: SYNAP_UPDATE_NOTIFY_CMD is never run (retired)" || bad "happy: the retired notify hook ran"
[ "$(restores)" = 0 ] && ok "happy: no DB restore" || bad "happy: DB restored on success"
[ -s "$REPO/kratos/kratos.yml.good" ] && cmp -s "$REPO/kratos/kratos.yml" "$REPO/kratos/kratos.yml.good" \
  && ok "happy: the verified kratos.yml is kept as kratos.yml.good" || bad "happy: no kratos.yml.good after a verified update"

# second run on the same release is a no-op
: > "$FAKE/log"; run_update --release "$R2"
grep -q "Already on release $R2" "$S/out" && ! grep -q "run --rm" "$FAKE/log" && ok "happy: re-running the same release is a no-op" || { bad "happy: same-release re-run did work"; show; }
[ "$(last status)" = noop ] && [ "$(last to)" = "$R2" ] && notified noop \
  && ok "happy: the no-op is RECORDED (status noop), so a waiting pod-agent hears back" || bad "happy: no-op not recorded: $(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"

# ── 1b. caddy: recreated only when its loaded Caddyfile differs, validated
#        first, verified through the edge (review should-fix 3) ───────────────
creates() { [ -f "$FAKE/caddy_creates" ] && wc -l < "$FAKE/caddy_creates" | tr -d ' ' || echo 0; }
sha() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1 || sha256sum "$1" | cut -d' ' -f1; }
setup caddyonly r1; publish "$R2" 0011_old.sql bundle-caddy
FAKE_NEW_LEVEL="$OLD_LEVEL" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(creates)" = 1 ] && grep -q "up -d --force-recreate caddy" "$FAKE/log" && [ "$(cat "$FAKE/caddy_loaded")" = "$(sha "$DEPLOY/Caddyfile")" ] \
  && ok "caddyonly: a new Caddyfile alone recreates caddy once, and it serves it" || { bad "caddyonly: rc=$rc creates=$(creates)"; show; }
grep -q "run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile" "$FAKE/log" && ok "caddyonly: the Caddyfile is validated by caddy" || bad "caddyonly: no caddy validate"
v=$(grep -n "caddy caddy validate" "$FAKE/log" | head -1 | cut -d: -f1); m=$(grep -n "run --rm backend-migrate" "$FAKE/log" | head -1 | cut -d: -f1)
[ -n "$v" ] && [ -n "$m" ] && [ "$v" -lt "$m" ] && ok "caddyonly: validated before any migration" || bad "caddyonly: validate=$v migrate=$m"
setup caddyboth r1; publish "$R2" 0011_old.sql bundle
FAKE_NEW_LEVEL="$OLD_LEVEL" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(creates)" = 1 ] && ! grep -q "force-recreate caddy" "$FAKE/log" \
  && ok "caddyboth: compose definition + Caddyfile changed → caddy recreated ONCE (by compose), never twice" || { bad "caddyboth: rc=$rc creates=$(creates) forced=$(grep -c 'force-recreate caddy' "$FAKE/log")"; show; }
setup caddysame r1; publish "$R2" 0011_old.sql bundle-same
FAKE_NEW_LEVEL="$OLD_LEVEL" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(creates)" = 0 ] && grep -q "caddy already serves this Caddyfile" "$S/out" \
  && ok "caddysame: nothing changed for caddy → not recreated (no TLS/connection blip)" || { bad "caddysame: rc=$rc creates=$(creates)"; show; }
setup caddybad r1; publish "$R2" 0012_new.sql bundle-caddy
FAKE_CADDY_INVALID=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(last reason)" = "the Caddyfile does not validate" ] && [ "$(last dbRestored)" = false ] \
  && ! grep -q "run --rm backend-migrate" "$FAKE/log" && [ "$(creates)" = 0 ] && ! grep -q "caddy-marker" "$DEPLOY/Caddyfile" \
  && grep -q "unrecognized directive" "$S/out" \
  && ok "caddybad: an invalid Caddyfile rolls back before migrating; caddy never loads it; caddy's reason is shown" || { bad "caddybad: rc=$rc record=$(last status)/$(last reason) creates=$(creates)"; show; }
setup edgedown r1; publish "$R2" 0011_old.sql bundle-caddy
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_EDGE=down run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(last reason)" = "post-update verification failed" ] && grep -q "does not serve pod.example.com/health" "$S/out" \
  && [ "$(cat "$FAKE/caddy_loaded")" = "$(sha "$DEPLOY/Caddyfile")" ] && ! grep -q "caddy-marker" "$DEPLOY/Caddyfile" \
  && ok "edgedown: an edge that does not answer /health rolls back, and caddy is back on the previous Caddyfile" || { bad "edgedown: rc=$rc record=$(last status)/$(last reason)"; show; }
setup edgehttp r1; publish "$R2" 0011_old.sql bundle-caddy
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_EDGE=http-only run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && grep -q "answers over :80" "$S/out" && ok "edgehttp: a pod served only on :80 (tunnel, or no certificate yet) passes, and says so" || { bad "edgehttp: rc=$rc"; show; }
# H6: a hand-edited deploy/Caddyfile is named before the release replaces it;
# CADDYFILE_PATH is the escape hatch, and updates leave it alone.
setup caddyedit r1; publish "$R2" 0011_old.sql bundle-caddy
mkdir -p "$DEPLOY/state"; sha "$DEPLOY/Caddyfile" > "$DEPLOY/state/caddyfile.release.sha256"
echo "# my own rule" >> "$DEPLOY/Caddyfile"
FAKE_NEW_LEVEL="$OLD_LEVEL" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && grep -q "deploy/Caddyfile was edited by hand" "$S/out" && grep -q "CADDYFILE_PATH" "$S/out" \
  && [ "$(cat "$DEPLOY/state/caddyfile.release.sha256")" = "$(sha "$DEPLOY/Caddyfile")" ] \
  && ok "caddyedit: a hand edit is warned about (with the CADDYFILE_PATH escape hatch); the marker follows the new release copy" || { bad "caddyedit: rc=$rc"; show; }
setup caddycustom r1; publish "$R2" 0011_old.sql bundle-caddy
printf '{$DOMAIN} {\n  respond "mine"\n}\n' > "$S/custom.Caddyfile"; echo "CADDYFILE_PATH=$S/custom.Caddyfile" >> "$DEPLOY/.env"
sha "$S/custom.Caddyfile" > "$FAKE/caddy_loaded"; cp "$S/custom.Caddyfile" "$S/custom.orig"
FAKE_NEW_LEVEL="$OLD_LEVEL" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && grep -q "caddy serves CADDYFILE_PATH=" "$S/out" && [ "$(creates)" = 0 ] && cmp -s "$S/custom.Caddyfile" "$S/custom.orig" \
  && ok "caddycustom: a CADDYFILE_PATH file is left alone, not reloaded, and the operator is told release rules miss it" || { bad "caddycustom: rc=$rc creates=$(creates)"; show; }

# ── 1c. update the updater first (H1) ─────────────────────────────────────────
# The release's bundle carries a `synap` that marks _ue_install_bundle; the
# host runs the plain (unmarked) one. A mark proves the release's OWN engine
# ran the post-bundle steps; units are re-rendered from the INSTALLED synap.
setup handoff r1; PUBLISH_MARK_ENGINE=1 publish "$R2" 0012_new.sql bundle
mkdir -p "$S/fakesys" "$S/run" "$S/units"
printf '#!/usr/bin/env bash\necho "$*" >> "%s/systemctl.log"\n' "$S" > "$S/fakesys/systemctl"; chmod +x "$S/fakesys/systemctl"
PATH="$S/fakesys:$PATH" SYNAP_SYSTEMD_RUN_DIR="$S/run" SYNAP_SYSTEMD_DIR="$S/units" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && ok "handoff: update to $R2 succeeded" || { bad "handoff: rc=$rc"; show; }
grep -q "engine=.*state/update/bundle/synap handoff=$R2 " "$FAKE/engine_marks" 2>/dev/null \
  && ok "handoff: the release's OWN synap (staged bundle) ran the post-bundle steps" || { bad "handoff: the host's old engine ran them: $(cat "$FAKE/engine_marks" 2>/dev/null)"; show; }
[ "$(grep -c 'Handing the rest of the update' "$S/out")" = 1 ] && ok "handoff: exactly one handoff (the new engine never hands off again)" || bad "handoff: $(grep -c 'Handing the rest' "$S/out") handoffs"
! grep -q "already running" "$S/out" && ok "handoff: the new engine keeps the update lock (same pid)" || bad "handoff: lock refused after the exec"
[ -s "$S/units/synap-update.service" ] && grep -qE "^ExecStart=/.*/handoff/repo/synap update --unattended$" "$S/units/synap-update.service" \
  && ! grep -rq "state/update/bundle" "$S/units" && grep -q "daemon-reload" "$S/systemctl.log" \
  && ok "handoff: systemd units re-rendered from the INSTALLED synap after the verified update" || { bad "handoff: units not refreshed: $(ls "$S/units" 2>/dev/null | tr '\n' ' ') $(grep ExecStart "$S/units/synap-update.service" 2>/dev/null)"; show; }
# rollback through the handed-off engine: still a clean rollback, units untouched
setup handoffrb r1; PUBLISH_MARK_ENGINE=1 publish "$R2" 0012_new.sql bundle
mkdir -p "$S/fakesys" "$S/run" "$S/units"
printf '#!/usr/bin/env bash\necho "$*" >> "%s/systemctl.log"\n' "$S" > "$S/fakesys/systemctl"; chmod +x "$S/fakesys/systemctl"
FAKE_PROD_BAD=1 PATH="$S/fakesys:$PATH" SYNAP_SYSTEMD_RUN_DIR="$S/run" SYNAP_SYSTEMD_DIR="$S/units" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && grep -q "handoff=$R2" "$FAKE/engine_marks" 2>/dev/null && [ -z "$(ls "$S/units")" ] \
  && ok "handoffrb: the release's engine rolls back cleanly; units are only refreshed after a verified update" || { bad "handoffrb: rc=$rc status=$(last status) units=$(ls "$S/units")"; show; }
# A stale or foreign handoff never runs: the manifest on disk must be that release.
setup handoffbad r1; publish "$R2" 0012_new.sql bundle
mkdir -p "$DEPLOY/state/update"; manifest "$R2" "$NEW_SHA" d 0012_new.sql > "$DEPLOY/state/update/manifest.json"
SYNAP_UE_HANDOFF="main-9999999" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [[ "$(last reason)" == *"handoff manifest"* ]] && ! grep -qE '^pull |compose (run|up)' "$FAKE/log" \
  && ok "handoffbad: a handoff naming another release is refused before anything changes" || { bad "handoffbad: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# ── 2. image fails health (canary) → previous digests, schema unchanged ──────
setup canary r1; publish "$R2" 0011_old.sql bundle
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_CANARY_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && ok "canary: failed update exits non-zero" || bad "canary: rc=0"
[ "$(cur_id)" = "$R1" ] && ok "canary: current-release is back to $R1" || bad "canary: current-release=$(cur_id)"
cmp -s "$DEPLOY/.env" "$S/env.orig" && ok "canary: .env restored byte-identical (previous digests)" || bad "canary: .env differs: $(diff "$S/env.orig" "$DEPLOY/.env" | head -4)"
[ "$(cat "$FAKE/backend_image")" = "$(grep '^SYNAP_IMAGE_BACKEND=' "$S/env.orig" | cut -d= -f2-)" ] && ok "canary: backend runs the previous digest" || bad "canary: backend runs $(cat "$FAKE/backend_image")"
[ "$(restores)" = 0 ] && [ "$(last dbRestored)" = false ] && [ "$(last schema)" = unchanged ] && ! grep -q "synap restore" "$S/out" \
  && ok "canary: no DB restore, schema unchanged, no restore command offered" || bad "canary: restores=$(restores) dbRestored=$(last dbRestored) schema=$(last schema)"
! grep -q "release-marker" "$DEPLOY/docker-compose.yml" && [ ! -e "$DEPLOY/added-by-$R2.txt" ] && ok "canary: deploy files restored, bundle-added file removed" || bad "canary: bundle not rolled back"
[ "$(last status)" = rolled_back ] && notified rolled_back && ok "canary: rollback recorded + notified" || { bad "canary: record=$(last status)"; show; }

# ── 3. migration throws → images roll back, the DATA IS KEPT ─────────────────
# A rollback swaps images only (founder, 2026-10-20): the schema stays where the
# migration left it, the pre-update dump is kept and offered to the operator.
setup migrate r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && ok "migrate: failed update exits non-zero" || bad "migrate: rc=0"
# (the backup's own `pg_restore -l` lists the dump it wrote; it restores nothing)
[ "$(restores)" = 0 ] && ! grep -q "pg_restore -U" "$FAKE/log" && ! grep -qE 'rename to|create database|drop database' "$FAKE/log" \
  && [ "$(cat "$FAKE/level")" = "$NEW_LEVEL" ] \
  && ok "migrate: no restore of any kind — the database stays migrated ($NEW_LEVEL)" || bad "migrate: restores=$(restores) level=$(cat "$FAKE/level") restore-calls=$(grep -E 'pg_restore -U|rename to|create database|drop database' "$FAKE/log")"
grep -qE "compose stop|compose .* stop " "$FAKE/log" && bad "migrate: writers were stopped (a maintenance window for a restore that no longer happens)" || ok "migrate: writers never stopped"
cmp -s "$DEPLOY/.env" "$S/env.orig" && [ "$(cur_id)" = "$R1" ] && ok "migrate: previous digests + current-release $R1" || bad "migrate: env/current-release not restored ($(cur_id))"
BK="$(last backup)"
[ "$(last status)" = rolled_back ] && [ "$(last dbRestored)" = false ] && [ "$(last schema)" = migrated ] && [ -d "$BK" ] && [ -s "$BK/synap.dump" ] && notified rolled_back \
  && ok "migrate: rolled_back recorded + notified: dbRestored:false, schema:migrated, backup = the kept pre-update dump" || { bad "migrate: record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
[[ "$(last reason)" == "backend migration failed; the database schema stays migrated"* ]] \
  && ok "migrate: the reason says the schema stayed migrated" || bad "migrate: reason=$(last reason)"
grep -qF "synap restore $BK" "$S/out" && grep -q "DISCARDS everything written since" "$S/out" && grep -q "data was not touched" "$S/out" \
  && ok "migrate: the operator is given the exact restore command and what it costs" || { bad "migrate: no restore command printed"; show; }
grep -q "profile canary up" "$FAKE/log" && bad "migrate: the canary ran after a failed migration" || ok "migrate: no canary / swap after the throw"

# ── 3z. a running backup: the migrations wait for it ─────────────────────────
if command -v flock >/dev/null 2>&1; then
# lock_at <docker call>: who held the backup's lock at the first such call.
lock_at() { grep -F -- "$1" "$FAKE/lock-log" 2>/dev/null | head -1 | sed 's/.* :: //'; }
MIG="compose run --rm backend-migrate"; KMIG="compose run --rm kratos-migrate"
CAN="compose --profile canary up -d backend-canary"; SWAP="compose up -d --force-recreate --remove-orphans backend realtime"
# bk_pod <name>: a pod whose backup lock file exists, readable and not writable,
# as the container's root leaves it to another user.
bk_pod() {
  setup "$1" r1; publish "$R2" 0012_new.sql
  BKL="$DEPLOY/backups/postgres/.backup.flock"; mkdir -p "${BKL%/*}"; : > "$BKL"; chmod 444 "$BKL"
}
# bk_holder <command...>: run it in the background, holding the lock as a backup.
bk_holder() {
  rm -f "$S/held"
  ( exec 8<"$BKL"; flock 8; : > "$S/held"; "$@" ) & BK_PID=$!
  for _i in $(seq 1 100); do [ -e "$S/held" ] && break; sleep 0.1; done
  [ -e "$S/held" ] || bad "bk: the test's backup never took the lock"
}
# A backup that ends one second after the engine says it waits for it (60 s at most).
until_waited_for() {
  local i
  for i in $(seq 1 300); do grep -q "A backup is running" "$S/out" 2>/dev/null && break; sleep 0.2; done
  sleep 1; : > "$FAKE/holder_done"
}

bk_pod bkwait; : > "$S/out"; bk_holder until_waited_for
SYNAP_MIGRATE_BACKUP_WAIT_SEC=90 run_update --release "$R2"; rc=$?; wait "$BK_PID"
[ "$rc" = 0 ] && [ "$(last status)" = succeeded ] && grep -q "A backup is running" "$S/out" \
  && ok "bkwait: the update says it waits for the backup, then lands" || { bad "bkwait: rc=$rc record=$(last status)"; show; }
[ "$(lock_at "$MIG")" = "held after-backup" ] && [ "$(lock_at "$KMIG")" = "held after-backup" ] \
  && ok "bkwait: both migrations run after the backup, with its lock held" || bad "bkwait: lock at migrate '$(lock_at "$MIG")', kratos '$(lock_at "$KMIG")'"
[ "$(lock_at "$CAN")" = "free after-backup" ] && ok "bkwait: the lock is free again from the canary on" || bad "bkwait: lock at canary '$(lock_at "$CAN")'"

bk_pod bklimit; bk_holder exec sleep 300
SYNAP_MIGRATE_BACKUP_WAIT_SEC=1 run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(last status)" = succeeded ] && grep -q "still running after 1s: migrating beside it" "$S/out" \
  && ok "bklimit: past the limit it warns and migrates anyway" || { bad "bklimit: rc=$rc record=$(last status)"; show; }
kill "$BK_PID" 2>/dev/null; wait "$BK_PID" 2>/dev/null

bk_pod bkfail
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(lock_at "$MIG")" = held ] && [ "$(lock_at "$SWAP")" = free ] \
  && ok "bkfail: a failed migration frees the lock before the rollback" || { bad "bkfail: rc=$rc migrate '$(lock_at "$MIG")' rollback '$(lock_at "$SWAP")'"; show; }
! grep -q "A backup is running" "$S/out" && ok "bkfail: no backup running, no wait said" || bad "bkfail: it said it waited"

bk_pod bkhup
FAKE_HUP_AT_MIGRATE=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(lock_at "$MIG")" = held ] && [ "$(lock_at "$SWAP")" = free ] \
  && ok "bkhup: an interrupted migration frees the lock before the rollback" || { bad "bkhup: rc=$rc migrate '$(lock_at "$MIG")' rollback '$(lock_at "$SWAP")'"; show; }

# SYNAP_LOCK_IMPL=mkdir is the door a host without flock takes (_bk_lock_flock).
bk_pod bknoflock; bk_holder exec sleep 300
SYNAP_LOCK_IMPL=mkdir SYNAP_MIGRATE_BACKUP_WAIT_SEC=90 run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(last status)" = succeeded ] && ! grep -qE "A backup is running|migrating beside it" "$S/out" \
  && ok "bknoflock: without flock it migrates at once" || { bad "bknoflock: rc=$rc record=$(last status)"; show; }
kill "$BK_PID" 2>/dev/null; wait "$BK_PID" 2>/dev/null
else
  echo "skip - no flock here: the wait for a running backup runs on Linux CI"
fi

# ── 3a. postgres fails on the release's definition → rolled back before any
# migration ran, previous pins (#664: it is now recreated before the migrations)
setup pgup r1; publish "$R2" 0012_new.sql bundle
FAKE_PG_UP_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [[ "$(last reason)" == "postgres did not start on the release's definition"* ]] \
  && ! grep -q "run --rm backend-migrate" "$FAKE/log" && [ "$(cat "$FAKE/level")" = "$OLD_LEVEL" ] \
  && cmp -s "$DEPLOY/.env" "$S/env.orig" && [ "$(cur_id)" = "$R1" ] && notified rolled_back \
  && ok "pgup: postgres refused the release's definition → rolled back before any migration, previous pins" || { bad "pgup: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
grep -q "profile canary up" "$FAKE/log" && bad "pgup: the canary ran after postgres failed" || ok "pgup: no canary / swap after postgres failed"

# ── 3b. restoring the kept dump is the operator's door: `synap restore <dir>` ─
# These were the rollback's restore checks; they now guard the door it offers.
# restore_from <answer> [env...] — runs `synap restore $BK` against this pod.
restore_from() {
  local answer="$1"; shift
  : > "$FAKE/log"
  ( cd "$S"; env "$@" PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" bash "$REPO/synap" restore "$BK" ) >"$S/rout" 2>&1 <<<"$answer"
}
started() { grep -q "^compose up -d --remove-orphans$" "$FAKE/log"; }
rshow()   { echo "      --- tail of restore output ---"; tail -10 "$S/rout" | sed 's/^/      /'; }

restore_from no; rc=$?
[ "$rc" = 0 ] && grep -q "Restore cancelled" "$S/rout" && ! grep -qE "pg_restore|rename to|compose stop" "$FAKE/log" \
  && ok "restore-no: answering anything but yes restores nothing" || { bad "restore-no: rc=$rc"; rshow; }

restore_from yes; rc=$?
[ "$rc" = 0 ] && [ "$(restores)" = 1 ] && [ "$(cat "$FAKE/level")" = "$OLD_LEVEL" ] && started \
  && ok "restore-ok: the pre-update dump is restored (level back to $OLD_LEVEL), then the stack starts" || { bad "restore-ok: rc=$rc restores=$(restores) level=$(cat "$FAKE/level")"; rshow; }
s=$(grep -n "compose stop" "$FAKE/log" | head -1 | cut -d: -f1); r=$(grep -n "pg_restore -U" "$FAKE/log" | head -1 | cut -d: -f1)
[ -n "$s" ] && [ -n "$r" ] && [ "$s" -lt "$r" ] && ok "restore-ok: writers stopped before the restore" || bad "restore-ok: stop=$s restore=$r"
a=$(grep -n 'rename to "synap__pre_restore"' "$FAKE/log" | head -1 | cut -d: -f1); cr=$(grep -n 'create database "synap"' "$FAKE/log" | head -1 | cut -d: -f1); dr=$(grep -n 'drop database "synap__pre_restore"' "$FAKE/log" | head -1 | cut -d: -f1)
[ -n "$a" ] && [ -n "$cr" ] && [ -n "$dr" ] && [ "$a" -lt "$cr" ] && [ "$cr" -lt "$r" ] && [ "$r" -lt "$dr" ] && ! grep -q "pg_restore .*--clean" "$FAKE/log" && [ "$(cat "$FAKE/dbs")" = synap ] \
  && ok "restore-ok: restored into a FRESH database (live renamed aside, new created, no --clean, aside dropped after)" || bad "restore-ok: rename=$a create=$cr restore=$r drop=$dr clean=$(grep -c 'pg_restore .*--clean' "$FAKE/log") dbs=$(tr '\n' ' ' < "$FAKE/dbs" 2>/dev/null)"
grep -q "fingerprint matches the dump" "$S/rout" && ok "restore-ok: the dump's fingerprint is checked" || { bad "restore-ok: no fingerprint check"; rshow; }

# Any pg_restore error puts the live database back (fresh copy dropped, aside renamed back).
setup restorebad r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; BK="$(last backup)"
restore_from yes FAKE_PG_RESTORE_FAIL=1; rc=$?
[ "$rc" != 0 ] && grep -q "putting every database back" "$S/rout" && [ "$(cat "$FAKE/dbs")" = synap ] && ! started && ! grep -q "Restore complete" "$S/rout" \
  && ok "restore-bad: a failed pg_restore puts the live database back, claims nothing, starts nothing" || { bad "restore-bad: rc=$rc dbs=$(tr '\n' ' ' < "$FAKE/dbs" 2>/dev/null)"; rshow; }

# The restore succeeds but the data is not the dump's → refused, stack not started.
setup restoredrift r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; BK="$(last backup)"
restore_from yes FAKE_FP_DRIFT=1; rc=$?
[ "$rc" != 0 ] && grep -q "did not bring the data back" "$S/rout" && ! started \
  && ok "restore-drift: a fingerprint that differs from the dump's is refused, the stack is not started" || { bad "restore-drift: rc=$rc"; rshow; }

# No room for the fresh copy → refused before anything is stopped.
setup restorefull r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; BK="$(last backup)"
restore_from yes FAKE_PG_FREE_KB=1; rc=$?
[ "$rc" != 0 ] && grep -q "not enough room to restore" "$S/rout" && ! grep -q "compose stop" "$FAKE/log" && [ "$(cat "$FAKE/dbs" 2>/dev/null || echo synap)" = synap ] \
  && ok "restore-full: a full volume refuses the restore and leaves the database alone" || { bad "restore-full: rc=$rc"; rshow; }

# The existence check FAILS during the restore → the live database is never
# dropped (a failed read once read as "absent", and the revert then dropped it).
setup restoreread r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; BK="$(last backup)"
restore_from yes FAKE_DB_STATE_FAIL=synap; rc=$?
[ "$rc" != 0 ] && grep -q "cannot tell whether 'synap' exists" "$S/rout" \
  && ! grep -q 'drop database if exists "synap"' "$FAKE/log" && ! grep -q 'drop database "synap"' "$FAKE/log" && [ "$(cat "$FAKE/dbs" 2>/dev/null || echo synap)" = synap ] \
  && ok "restore-read: a failed existence check stops the restore and never drops the live database" || { bad "restore-read: rc=$rc drops=$(grep -c 'drop database' "$FAKE/log")"; rshow; }

# A backup run holds the backup lock → the restore waits, then gives up untouched.
setup restorelock r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; BK="$(last backup)"
LK="$DEPLOY/backups/postgres"; mkdir -p "$LK"; HOLD=""
if command -v flock >/dev/null 2>&1; then touch "$LK/.backup.flock"; flock "$LK/.backup.flock" sleep 60 & HOLD=$!; sleep 0.3; else mkdir "$LK/.backup.lock"; fi
restore_from yes SYNAP_RESTORE_LOCK_WAIT=2; rc=$?
[ -n "$HOLD" ] && kill "$HOLD" 2>/dev/null; rmdir "$LK/.backup.lock" 2>/dev/null
[ "$rc" != 0 ] && grep -q "a backup run still holds" "$S/rout" && ! grep -q 'rename to "synap__pre_restore"' "$FAKE/log" && [ "$(cat "$FAKE/dbs" 2>/dev/null || echo synap)" = synap ] \
  && ok "restore-lock: a held backup lock makes the restore wait, then refuse untouched" || { bad "restore-lock: rc=$rc"; rshow; }

# ── 3b'. the dump a rollback offers survives later updates' dump pruning ─────
# Both prunes (pgdata_backup: newest 5; _ue_prune_images: newest 2) skip the
# dump of the newest rolled-back update whose schema moved, read from
# state/events.jsonl — here the ONLY record still naming it: an aborted update
# has since replaced last-update.json, and the pod still runs R1.
setup dumpkeep r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 run_update --release "$R2"; BK="$(last backup)"
grep -q "kept until another failed update offers a newer one" "$S/out" \
  && ok "dumpkeep: the restore hint says how long the dump is kept" || { bad "dumpkeep: no retention in the hint"; show; }
R3="main-3333333"; publish "$R3" 0013_x.sql; jq '.minFrom = "0099_z.sql"' "$TMP/rel/$R3/release.json" > "$TMP/x" && mv "$TMP/x" "$TMP/rel/$R3/release.json"
run_update --release "$R3"
# Six newer dumps, then R4's own dump stamped newest of all (a fake `date`).
for i in 1 2 3 4 5 6; do mkdir -p "$DEPLOY/backups/postgres/2099010100000${i}Z-pre-update"; done
mkdir -p "$S/datebin"; printf '#!/usr/bin/env bash\ncase "$*" in *%%Y%%m%%dT%%H%%M%%SZ*) echo 20991231T000000Z ;; *) exec %s "$@" ;; esac\n' "$(command -v date)" > "$S/datebin/date"; chmod +x "$S/datebin/date"
R4="main-4444444"; publish "$R4" 0013_x.sql
PATH="$S/datebin:$PATH" FAKE_NEW_LEVEL="13|0013_x.sql" run_update --release "$R4"; rc=$?
P="$DEPLOY/backups/postgres"; kept="$(ls "$P" | grep -c -- '-pre-update$')"
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R4" ] && [ -d "$BK" ] && [ -s "$BK/synap.dump" ] && [ "$kept" = 3 ] \
  && [ -d "$P/20991231T000000Z-pre-update" ] && [ -d "$P/20990101000006Z-pre-update" ] && [ ! -d "$P/20990101000005Z-pre-update" ] \
  && ok "dumpkeep: a later update prunes to the newest 2 dumps and keeps the one the rollback offered (named only by events.jsonl)" \
  || { bad "dumpkeep: rc=$rc cur=$(cur_id) BK=$BK kept=$kept: $(ls "$DEPLOY/backups/postgres" | tr '\n' ' ')"; show; }

# ── 3c. SIGHUP (ssh drop) mid-update → rolled back like INT/TERM ─────────────
# A shell started with SIGHUP ignored (under nohup) cannot trap it: the scenario
# then cannot run, and says so rather than reporting the engine broken.
if [ "$(bash -c 'trap "echo trapped" HUP; kill -HUP $$; :' 2>/dev/null)" != trapped ]; then
  echo "skip - hup: SIGHUP is ignored in this environment (nohup?), so no shell here can trap it"
else
setup hup r1; publish "$R2" 0012_new.sql
FAKE_HUP_AT_MIGRATE=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [[ "$(last reason)" == "interrupted;"* ]] && [ "$(last dbRestored)" = false ] && [ "$(last schema)" = migrated ] \
  && [ "$(restores)" = 0 ] && [ "$(cat "$FAKE/level")" = "$NEW_LEVEL" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && ok "hup: SIGHUP mid-migration rolls the images back, keeps the migrated data" || { bad "hup: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null) level=$(cat "$FAKE/level")"; show; }
fi

# ── 3d. the migration ledger is unreadable → refused before anything changes ─
setup ledgerfail r1; publish "$R2" 0012_new.sql bundle
cp "$DEPLOY/docker-compose.yml" "$S/compose.orig"
FAKE_LEDGER_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "migration ledger unreadable" ] \
  && cmp -s "$DEPLOY/.env" "$S/env.orig" && cmp -s "$DEPLOY/docker-compose.yml" "$S/compose.orig" \
  && ! grep -qE "pg_dump|run --rm backend-migrate" "$FAKE/log" && [ "$(cur_id)" = "$R1" ] \
  && ok "ledgerfail: an unreadable ledger refuses the update (no dump, no migration, nothing changed)" || { bad "ledgerfail: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# … readable before, unreadable after a failed migration → "unknown", never "moved"/"unchanged"
setup ledgerlost r1; publish "$R2" 0012_new.sql
FAKE_MIGRATE_FAIL=1 FAKE_LEDGER_FAIL=after-migrate run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(last schema)" = unknown ] && [ "$(last dbRestored)" = false ] && [[ "$(last reason)" == *"whether the schema moved is unknown"* ]] \
  && [ "$(restores)" = 0 ] && grep -qF "synap restore $(last backup)" "$S/out" \
  && ok "ledgerlost: a ledger lost after the migration is recorded as schema:unknown, with the restore command" || { bad "ledgerlost: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# … a database without a ledger table yet is level 0, not unreadable
setup noledger r1; publish "$R2" 0012_new.sql
FAKE_NO_LEDGER=1 run_update --release "$R2"; rc=$?
grep -q "Migration level: 0| →" "$S/out" && ! grep -q "ledger unreadable" "$S/out" \
  && ok "noledger: no _migrations table yet reads as level 0 (not as unreadable)" || { bad "noledger: rc=$rc"; show; }

# ── 3d'. TimescaleDB: a postgres image must load the extension the database runs
# A newer image ships every older library: the update goes on and the lag is a
# notice. An image without the database's version would leave postgres unable
# to start (and a rollback swaps images only): refused before anything changes.
# An unreadable extension version refuses too (never read as "no extension").
setup tsdbnewer r1; PG_DIGEST=b publish "$R2" 0012_new.sql bundle
FAKE_TSDB_EXT=2.26.4 FAKE_TSDB_LIBS_NEW="2.26.4 2.27.0 2.28.3" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [[ "$(envpin SYNAP_IMAGE_POSTGRES)" == *"@sha256:$(D64 b)" ]] \
  && grep -q "database 'synap' runs 2.26.4; this postgres image ships up to 2.28.3" "$S/out" && ! grep -q "ALTER EXTENSION" "$FAKE/log" \
  && ok "tsdbnewer: a newer postgres image is taken; the extension lag is a notice, never an automatic ALTER EXTENSION" || { bad "tsdbnewer: rc=$rc"; show; }
# … SYNAP_UPDATE_TSDB_EXTENSION=update (opt-in, the founder picks the default):
# after the VERIFIED update, the runbook runs: the services holding a session
# stop, ALTER EXTENSION as the first command of a fresh `psql -X` session, the
# services start again; a database still behind ends the command 3, never
# "Update complete", and the record says why.
setup tsdbauto r1; PG_DIGEST=b publish "$R2" 0012_new.sql bundle
echo "SYNAP_UPDATE_TSDB_EXTENSION=update" >> "$DEPLOY/.env"
FAKE_TSDB_EXT=2.26.4 FAKE_TSDB_LIBS_NEW="2.26.4 2.27.0 2.28.3" FAKE_TSDB_ALTER_TO=2.28.3 run_update --release "$R2"; rc=$?
st=$(grep -n "compose stop" "$FAKE/log" | tail -1 | cut -d: -f1); al=$(grep -n "psql -X -U synap -d synap -v ON_ERROR_STOP=1 -c ALTER EXTENSION timescaledb UPDATE" "$FAKE/log" | head -1 | cut -d: -f1)
sa=$(grep -n "compose start" "$FAKE/log" | tail -1 | cut -d: -f1)
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ -n "$al" ] && [ -n "$st" ] && [ -n "$sa" ] && [ "$st" -lt "$al" ] && [ "$al" -lt "$sa" ] \
  && [ "$(last status)" = succeeded ] && [ -z "$(last reason)" ] && grep -q "database 'synap' 2.26.4 → 2.28.3" "$S/out" && grep -q "Update complete" "$S/out" \
  && ok "tsdbauto: opted in, the verified update stops the services, ALTERs the extension in a fresh -X session, starts them again" || { bad "tsdbauto: rc=$rc stop=$st alter=$al start=$sa"; show; }
setup tsdbautofail r1; PG_DIGEST=b publish "$R2" 0012_new.sql bundle
echo "SYNAP_UPDATE_TSDB_EXTENSION=update" >> "$DEPLOY/.env"
FAKE_TSDB_EXT=2.26.4 FAKE_TSDB_LIBS_NEW="2.26.4 2.27.0 2.28.3" FAKE_TSDB_ALTER_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" = 3 ] && [ "$(cur_id)" = "$R2" ] && [ "$(last status)" = succeeded ] && [ "$(last reason)" = "timescaledb extension behind its image" ] \
  && grep -q "compose start" "$FAKE/log" && ! grep -q "Update complete" "$S/out" \
  && ok "tsdbautofail: an ALTER that fails leaves the release live, the services started, and the command ends 3 with the reason recorded" || { bad "tsdbautofail: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup tsdbolder r1; PG_DIGEST=b publish "$R2" 0012_new.sql bundle
cp "$DEPLOY/docker-compose.yml" "$S/compose.orig"
FAKE_TSDB_EXT=2.28.3 FAKE_TSDB_LIBS_NEW="2.25.0 2.26.4" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "postgres image cannot load TimescaleDB 2.28.3 (database synap)" ] \
  && grep -q "ships TimescaleDB up to 2.26.4, but database 'synap' runs 2.28.3" "$S/out" \
  && cmp -s "$DEPLOY/.env" "$S/env.orig" && cmp -s "$DEPLOY/docker-compose.yml" "$S/compose.orig" \
  && ! grep -qE "pg_dump|run --rm backend-migrate" "$FAKE/log" && [ "$(cur_id)" = "$R1" ] \
  && ok "tsdbolder: an image that lacks the database's TimescaleDB is refused before anything changes" || { bad "tsdbolder: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup tsdbmajor r1; PG_DIGEST=b publish "$R2" 0012_new.sql bundle
FAKE_TSDB_EXT=2.28.3 FAKE_TSDB_LIBS_NEW="2.25.0 2.26.4" FAKE_TSDB_OTHER_MAJOR="2.28.3" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "postgres image cannot load TimescaleDB 2.28.3 (database synap)" ] \
  && ok "tsdbmajor: only the image's own postgres major counts (another major shipping 2.28.3 does not make it loadable)" || { bad "tsdbmajor: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup tsdbunread r1; PG_DIGEST=b publish "$R2" 0012_new.sql bundle
FAKE_TSDB_READ_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "TimescaleDB extension versions unreadable" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" && ! grep -q "run --rm backend-migrate" "$FAKE/log" \
  && ok "tsdbunread: an unreadable extension version refuses the image change (never read as 'no extension')" || { bad "tsdbunread: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup tsdbsame r1; publish "$R2" 0012_new.sql bundle
FAKE_TSDB_READ_FAIL=1 FAKE_TSDB_LIBS="2.25.0" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && ! grep -q "postgres image cannot load" "$S/out" \
  && ok "tsdbsame: a release that keeps the postgres image is not checked (nothing to load anew)" || { bad "tsdbsame: rc=$rc"; show; }

# ── 3e. minFrom compares the newest migration BY NAME, never the latest applied
# 0331 merged after 0336 was applied: it is the latest by time, 0336 the newest.
minfrom() { jq --arg m "$1" '.minFrom = $m' "$TMP/rel/$R2/release.json" > "$TMP/x" && mv "$TMP/x" "$TMP/rel/$R2/release.json"; }
setup minfromlate r1; publish "$R2" 0337_new.sql; minfrom 0335_x.sql
echo "13|0336_y.sql" > "$FAKE/level"; echo "13|0331_late.sql" > "$FAKE/level_by_time"
jq '.migrations.last = "0336_y.sql"' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"
FAKE_NEW_LEVEL="14|0337_new.sql" run_update --release "$R2"; rc=$?
[ "$(last status)" != aborted ] && grep -q "Migration level: 13|0336_y.sql →" "$S/out" \
  && ok "minfromlate: a late-merged migration does not make the pod look below minFrom" || { bad "minfromlate: record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup minfromlow r1; publish "$R2" 0012_new.sql; minfrom 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "below minFrom 0012_new.sql" ] && ! grep -qE "pg_dump|run --rm backend-migrate" "$FAKE/log" \
  && ok "minfromlow: a pod below minFrom is refused before the dump and the migration" || { bad "minfromlow: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# The refusal names the release to take first (minFromRelease, derived by make-manifest).
setup minfromrel r1; publish "$R2" 0012_new.sql; minfrom 0012_new.sql
jq '.minFromRelease = "v9.1.0"' "$TMP/rel/$R2/release.json" > "$TMP/x" && mv "$TMP/x" "$TMP/rel/$R2/release.json"
SYNAP_UPDATE_NO_HOP=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "below minFrom 0012_new.sql: update to v9.1.0 first" ] && grep -qF "Update to v9.1.0 first (synap update --release v9.1.0), then to $R2" "$S/out" \
  && ok "minfromrel: the refusal names the release to update to first" || { bad "minfromrel: rc=$rc reason=$(last reason)"; show; }
# ── minFromRelease hop: the engine takes the first release itself ─────────────
# The target (a bundle: its own engine decides) is below minFrom and names
# minFromRelease: the hop runs through the normal --release entry as a child
# (full update of its own), then the original command re-runs for the target.
mfrel() { # <release id> <minFrom> <minFromRelease> — sets them on a published manifest
  jq --arg m "$2" --arg r "$3" '.minFrom = $m | .minFromRelease = $r' "$TMP/rel/$1/release.json" > "$TMP/x" && mv "$TMP/x" "$TMP/rel/$1/release.json"
}
events_to() { jq -r --arg t "$1" 'select(.kind == "pod.update" and .to == $t) | .status' "$DEPLOY/state/events.jsonl" 2>/dev/null | tr '\n' ' '; }
migrates() { grep -c "run --rm backend-migrate" "$FAKE/log"; }
setup hop r1; publish v1.2.10 0012_new.sql bundle; publish "$R2" 0012_new.sql bundle; mfrel "$R2" 0012_new.sql v1.2.10
run_update --release "$R2"; rc=$?
hopev() { [ "$(jq -r --arg f "$R1" --arg t "$R2" 'select(.kind == "pod.update.hop" and .via == "v1.2.10" and .from == $f and .to == $t) | .status' "$DEPLOY/state/events.jsonl" 2>/dev/null)" = hopping ]; }
hopwhy=""
[ "$rc" = 0 ] || hopwhy="$hopwhy rc"
[ "$(cur_id)" = "$R2" ] || hopwhy="$hopwhy cur"
[ "$(last status)" = succeeded ] || hopwhy="$hopwhy status"
[ "$(events_to v1.2.10)" = "succeeded " ] && [ "$(events_to "$R2")" = "succeeded " ] || hopwhy="$hopwhy events"
[ "$(migrates)" = 2 ] || hopwhy="$hopwhy migrates"
grep -qF "Taking v1.2.10 first (this pod is too far behind $R2)" "$S/out" || hopwhy="$hopwhy log"
[ "$(last hop.from)" = "$R1" ] && [ "$(last 'hop.via|join(",")')" = v1.2.10 ] && [ "$(last hop.to)" = "$R2" ] || hopwhy="$hopwhy record-hop"
hopev || hopwhy="$hopwhy hop-event"
grep -q '^SYNAP_EVENT .*"kind":"pod.update.hop"' "$S/out" || hopwhy="$hopwhy stdout-event"
[ -z "$hopwhy" ] \
  && ok "hop: below minFrom, the engine updates to minFromRelease first (full update), then to the target — both applied, the hop named in the record and event" || { bad "hop: failed checks:$hopwhy (rc=$rc cur=$(cur_id) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null) hopevent=$(grep pod.update.hop "$DEPLOY/state/events.jsonl"))"; show; }
# The lock covers the chain: nothing else ran in between, the child never took a lock of its own.
[ ! -e "$DEPLOY/state/update.lock.d" ] && ! grep -q "another pod operation" "$S/out" \
  && ok "hop: the child and the re-run ran under the one update lock (no busy refusal, no stale lock)" || { bad "hop: lock"; show; }

# the unattended path (timer / pod-agent request): same chain, the request answered by the final record
setup hopreq r1; publish v1.2.10 0012_new.sql bundle; publish "$R2" 0012_new.sql bundle; mfrel "$R2" 0012_new.sql v1.2.10
mkdir -p "$TMP/cosignok"; printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/cosignok/cosign"; chmod +x "$TMP/cosignok/cosign"   # unattended enforces signatures
for r in v1.2.10 "$R2"; do echo '{"bundle":"fake"}' > "$TMP/rel/$r/release.json.sigstore.json"; done
mkdir -p "$DEPLOY/state/requests"; printf '{"schema":1,"id":"req-hop-1","release":"%s","requestedBy":"test"}\n' "$R2" > "$DEPLOY/state/requests/update.json"
PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ "$(last request)" = req-hop-1 ] && [ "$(last status)" = succeeded ] && [ "$(last 'hop.via[0]')" = v1.2.10 ] && [ "$(events_to v1.2.10)" = "succeeded " ] \
  && ok "hop: an unattended request takes the hop too, and the final record answers the request and names the hop" || { bad "hopreq: rc=$rc cur=$(cur_id) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# the hop fails (its canary): rolled back there, the target is never attempted, the outcome says so
setup hopfail r1; publish v1.2.10 0012_new.sql bundle; publish "$R2" 0012_new.sql bundle; mfrel "$R2" 0012_new.sql v1.2.10
FAKE_CANARY_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(cur_id)" = "$R1" ] && [ "$(last status)" = aborted ] && [ "$(last to)" = "$R2" ] && [[ "$(last reason)" == "hop to v1.2.10 did not apply (rolled_back"*"$R2 not attempted" ]] \
  && [ "$(last hop.failed)" = true ] && [ "$(events_to v1.2.10)" = "rolled_back " ] && [ "$(migrates)" = 1 ] \
  && ok "hopfail: a hop that rolls back stops the chain — the pod stays on $R1, $R2 is not attempted, the outcome is recorded" || { bad "hopfail: rc=$rc cur=$(cur_id) migrates=$(migrates) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# a hop older than the running release is a downgrade: refused as today, nothing taken
asrel() { jq --arg id "$1" '.id = $id' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"; }
setup hopold r1; asrel v1.3.0; publish v1.2.10 0012_new.sql bundle; publish "$R2" 0012_new.sql bundle; mfrel "$R2" 0012_new.sql v1.2.10
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "below minFrom 0012_new.sql: update to v1.2.10 first" ] && [ "$(cur_id)" = v1.3.0 ] \
  && ! grep -q "Taking v1.2.10 first" "$S/out" && [ "$(migrates)" = 0 ] \
  && ok "hopold: a minFromRelease older than the running release is refused with today's message (no downgrade hop)" || { bad "hopold: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# SYNAP_UPDATE_NO_HOP=1 (operators): today's abort
setup hopoff r1; publish v1.2.10 0012_new.sql bundle; publish "$R2" 0012_new.sql bundle; mfrel "$R2" 0012_new.sql v1.2.10
SYNAP_UPDATE_NO_HOP=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "below minFrom 0012_new.sql: update to v1.2.10 first" ] && ! grep -q "Taking v1.2.10 first" "$S/out" && [ "$(cur_id)" = "$R1" ] \
  && ok "hopoff: SYNAP_UPDATE_NO_HOP=1 keeps today's abort naming the release" || { bad "hopoff: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# no minFromRelease: today's abort
setup hopnone r1; publish "$R2" 0012_new.sql bundle; minfrom 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "below minFrom 0012_new.sql" ] && grep -q "Update to an intermediate release first" "$S/out" && ! grep -q "Taking" "$S/out" \
  && ok "hopnone: no minFromRelease in the manifest — today's abort" || { bad "hopnone: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# a chain: the hop itself needs a hop (v1.2.11 needs v1.2.10, the target needs v1.2.11) — within the bound
chain_setup() {
  setup "$1" r1; publish v1.2.10 0012_new.sql bundle; publish v1.2.11 0013_b.sql bundle; publish "$R2" 0014_c.sql bundle
  mfrel v1.2.11 0012_new.sql v1.2.10; mfrel "$R2" 0013_b.sql v1.2.11
  printf '12|0012_new.sql\n13|0013_b.sql\n14|0014_c.sql\n' > "$FAKE/migrate_seq"
}
chain_setup hopchain
run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ "$(events_to v1.2.10)" = "succeeded " ] && [ "$(events_to v1.2.11)" = "succeeded " ] && [ "$(migrates)" = 3 ] \
  && ok "hopchain: a hop whose own manifest also needs a hop recurses (v1.2.10 → v1.2.11 → $R2), all applied" || { bad "hopchain: rc=$rc cur=$(cur_id) migrates=$(migrates)"; show; }
# the bound: one hop allowed, the chain needs two — the inner hop is refused, the chain stops, the pod stays
chain_setup hopbound
SYNAP_UPDATE_MAX_HOPS=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(cur_id)" = "$R1" ] && [ "$(last status)" = aborted ] && [[ "$(last reason)" == "hop to v1.2.11 did not apply"* ]] && [[ "$(events_to v1.2.11)" == "aborted "* ]] \
  && grep -q "hop limit of 1 reached" "$DEPLOY/state/events.jsonl" && [ "$(migrates)" = 0 ] \
  && ok "hopbound: the hop limit stops a chain longer than SYNAP_UPDATE_MAX_HOPS — aborted, nothing changed" || { bad "hopbound: rc=$rc cur=$(cur_id) migrates=$(migrates) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# a hop that does not reach minFrom cannot loop: the re-run finds the same release asked for again and aborts
setup hoploop r1; publish v1.2.10 0012_new.sql bundle; publish "$R2" 0014_c.sql bundle; mfrel "$R2" 0013_b.sql v1.2.10
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(cur_id)" = v1.2.10 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "below minFrom 0013_b.sql: update to v1.2.10 first" ] && [ "$(migrates)" = 1 ] \
  && ok "hoploop: a hop that leaves the pod below minFrom is not repeated — the pod stays on what applied (v1.2.10)" || { bad "hoploop: rc=$rc cur=$(cur_id) migrates=$(migrates) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# The database reached minFrom only through an images-only rollback: the code it
# runs (R1, migrations up to 0011) is what a failed update would roll back to.
setup minfromrb r1; publish "$R2" 0013_c.sql; minfrom 0012_new.sql
echo "$NEW_LEVEL" > "$FAKE/level"   # 0012 applied by an update that was then rolled back
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "below minFrom 0012_new.sql" ] && grep -q "runs $R1 (migrations up to 0011_old.sql)" "$S/out" \
  && ! grep -qE "pg_dump|run --rm backend-migrate" "$FAKE/log" \
  && ok "minfromrb: a database ahead of its running release (rolled back) is still below minFrom" || { bad "minfromrb: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# Byte order, never the locale's: in C 'a' (0x61) sorts after 'Z' (0x5A); a
# glibc en_US collation puts a before Z, so `[[ < ]]` would refuse this pod.
COLL=""; for l in en_US.UTF-8 en_US.utf8 C.UTF-8; do LC_ALL=$l bash -c '[[ 0012_a.sql < 0012_Z.sql ]]' 2>/dev/null && { COLL=$l; break; }; done
if [ -z "$COLL" ]; then
  echo "skip - minfromcoll: no installed locale collates differently from byte order here"
else
setup minfromcoll r1; publish "$R2" 0013_c.sql; minfrom 0012_Z.sql
echo "12|0012_a.sql" > "$FAKE/level"; jq '.migrations.last = "0012_a.sql"' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"
LC_ALL=$COLL FAKE_NEW_LEVEL="13|0013_c.sql" run_update --release "$R2"; rc=$?
[ "$(last status)" != aborted ] && ok "minfromcoll: names compare in byte order (0012_a.sql ≥ 0012_Z.sql) under LC_ALL=$COLL" || { bad "minfromcoll: record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
fi

# ── 4. canary passes, production fails → rollback ────────────────────────────
setup prod r1; publish "$R2" 0012_new.sql
FAKE_PROD_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && ok "prod: failed update exits non-zero" || bad "prod: rc=0"
grep -q "compose --profile canary up -d backend-canary" "$FAKE/log" && ok "prod: the canary ran (and passed)" || bad "prod: no canary"
[ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" && [ "$(cat "$FAKE/backend_image")" != "ghcr.io/synap-core/backend@sha256:$NEW_DIGEST" ] \
  && ok "prod: back on $R1's digests" || bad "prod: current=$(cur_id) backend=$(cat "$FAKE/backend_image")"
[ "$(restores)" = 0 ] && [ "$(cat "$FAKE/level")" = "$NEW_LEVEL" ] && [ "$(last schema)" = migrated ] && ok "prod: level had moved → kept migrated, no restore" || bad "prod: restores=$(restores) schema=$(last schema)"
[ "$(last status)" = rolled_back ] && notified rolled_back && ok "prod: rollback recorded + notified" || { bad "prod: record=$(last status)"; show; }
# The swapped-in backend reads the run file to know it can still be rolled back
# (apps/api startup/move-webhook-secrets-once-serving.ts): it is there at the
# swap and while the previous version is put back.
[ "$(grep -c '^compose up -d --force-recreate --remove-orphans backend realtime :: phase=apply ' "$FAKE/phase-log")" = 2 ] && [ ! -e "$DEPLOY/state/update-run" ] \
  && ok "prod: the run file is there at the swap and at the rollback, and gone once recorded" || bad "prod: run file: $(grep 'force-recreate' "$FAKE/phase-log")"

# ── 4b. split workers: the old worker never meets the new API's jobs ─────────
# Stopped before the swap, after the canary passed; back up on every way out.
# RED when `split_workers_stop` leaves _swap_backend_canary (split), or when
# neither the swap's failure nor _ue_rollback calls split_workers_resume
# (splitcaddy: a failing service stops the compose up before the worker's turn).
split_pod() { # <name>
  setup "$1" r1; publish "$R2" 0012_new.sql
  echo "SYNAP_SPLIT_WORKERS=1" >> "$DEPLOY/.env"; cp "$DEPLOY/.env" "$S/env.orig"
  echo "up $(envpin SYNAP_IMAGE_BACKEND)" > "$FAKE/worker"
}
line_of() { grep -n -- "$1" "$FAKE/log" | head -1 | cut -d: -f1; }
WORKER_STOP="^compose --profile workers stop backend-worker$"
split_pod split; run_update --release "$R2"; rc=$?
st="$(line_of "$WORKER_STOP")"; cn="$(line_of '^compose --profile canary up')"; sw="$(line_of '^compose up -d --force-recreate --remove-orphans backend realtime')"
[ "$rc" = 0 ] && [ -n "$st" ] && [ "$cn" -lt "$st" ] && [ "$st" -lt "$sw" ] \
  && ok "split: backend-worker stops after the canary passed and before the swap" || { bad "split: rc=$rc canary=$cn stop=$st swap=$sw"; show; }
[ "$(cat "$FAKE/worker")" = "up ghcr.io/synap-core/backend@sha256:$NEW_DIGEST" ] \
  && ok "split: it runs again, on the new release" || bad "split: worker is '$(cat "$FAKE/worker")'"
split_pod splitprod; FAKE_PROD_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && grep -q "$WORKER_STOP" "$FAKE/log" \
  && [ "$(cat "$FAKE/worker")" = "up $(envpin SYNAP_IMAGE_BACKEND)" ] \
  && ok "splitprod: a rollback starts it again, on the previous release" || { bad "splitprod: rc=$rc status=$(last status) worker='$(cat "$FAKE/worker")'"; show; }
split_pod splitcaddy; FAKE_PROD_BAD=1 FAKE_CADDY_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && grep -q '^up' "$FAKE/worker" \
  && ok "splitcaddy: another service that fails in the rollback leaves the worker running" || { bad "splitcaddy: rc=$rc worker='$(cat "$FAKE/worker")'"; show; }
split_pod splitcanary; FAKE_CANARY_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && ! grep -q "$WORKER_STOP" "$FAKE/log" && grep -q '^up' "$FAKE/worker" \
  && ok "splitcanary: a canary that fails never stops it" || { bad "splitcanary: rc=$rc worker='$(cat "$FAKE/worker")'"; show; }

# ── 4a. a rollback restores the kratos.yml that was running ──────────────────
# kratos.yml is generated by the update, not shipped in the bundle: a bad render
# once outlived the rollback and left Kratos crash-looping (perso, 2026-10-14).
setup kratosrb r1; publish "$R2" 0012_new.sql
mkdir -p "$REPO/kratos"; printf 'version: v1.3.1\n# running-config-sentinel\n' > "$REPO/kratos/kratos.yml"
cp "$REPO/kratos/kratos.yml" "$S/kratos.orig"
FAKE_PROD_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && cmp -s "$REPO/kratos/kratos.yml" "$S/kratos.orig" \
  && ok "kratos: rollback restores the running kratos.yml" \
  || { bad "kratos: rc=$rc status=$(last status) sentinel=$(grep -c running-config-sentinel "$REPO/kratos/kratos.yml" 2>/dev/null)"; show; }

# ── 4c. a valid pre-update kratos.yml is preferred over kratos.yml.good ──────
setup kprefer r1; publish "$R2" 0012_new.sql
mkdir -p "$REPO/kratos"; printf 'version: v1.3.1\n# running-config-sentinel\n' > "$REPO/kratos/kratos.yml"
printf 'version: v1.3.1\n# good-config-sentinel\n' > "$REPO/kratos/kratos.yml.good"
cp "$REPO/kratos/kratos.yml" "$S/kratos.orig"; cp "$REPO/kratos/kratos.yml.good" "$S/kratos.good"
FAKE_PROD_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && cmp -s "$REPO/kratos/kratos.yml" "$S/kratos.orig" && cmp -s "$REPO/kratos/kratos.yml.good" "$S/kratos.good" \
  && ok "kprefer: a valid pre-update kratos.yml wins over .good; .good untouched" || { bad "kprefer: rc=$rc kratos=$(tail -1 "$REPO/kratos/kratos.yml")"; show; }

# ── 4d. the pre-update kratos.yml is itself broken → kratos.yml.good (N5) ────
setup kgood r1; publish "$R2" 0012_new.sql
mkdir -p "$REPO/kratos"
printf 'version: v1.3.1\n{"level":30,"msg":"config loaded"}\n' > "$REPO/kratos/kratos.yml"
printf 'version: v1.3.1\n# good-config-sentinel\n' > "$REPO/kratos/kratos.yml.good"; cp "$REPO/kratos/kratos.yml.good" "$S/kratos.good"
FAKE_PROD_BAD=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && cmp -s "$REPO/kratos/kratos.yml" "$S/kratos.good" \
  && ok "kgood: a broken pre-update kratos.yml is replaced by the last verified kratos.yml.good" \
  || { bad "kgood: rc=$rc status=$(last status) kratos=$(head -2 "$REPO/kratos/kratos.yml" | tail -1)"; show; }
grep -q "pre-update kratos.yml is itself broken" "$S/out" && ok "kgood: the operator is told why" || bad "kgood: no warning"
[ -s "$REPO/kratos/kratos.yml.good" ] && ok "kgood: kratos.yml.good survives the run" || bad "kgood: kratos.yml.good was removed"

# ── 4e. rollback, but Kratos never becomes ready → rollback_failed (N1) ──────
setup kratosdown r1; publish "$R2" 0012_new.sql
FAKE_PROD_BAD=1 FAKE_KRATOS_DOWN=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rollback_failed ] && notified rollback_failed \
  && [[ "$(last reason)" == *"Kratos (sign-in) is not ready"* ]] && grep -q "ROLLBACK INCOMPLETE" "$S/out" \
  && ok "kratosdown: Kratos not ready after the rollback records rollback_failed, with the reason" \
  || { bad "kratosdown: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
[ "$(grep -c 'compose exec -T kratos wget' "$FAKE/log")" = 2 ] && ok "kratosdown: readiness polled SYNAP_KRATOS_READY_TRIES times" || bad "kratosdown: polls=$(grep -c 'compose exec -T kratos wget' "$FAKE/log")"

# ── 4f. a service Docker marks unhealthy after the swap → rollback (N2) ──────
setup unhealthy r1; publish "$R2" 0011_old.sql
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_HEALTH="kratos=unhealthy" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = rolled_back ] && [ "$(last reason)" = "post-update verification failed" ] \
  && grep -q "unhealthy: kratos" "$S/out" && [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && ok "unhealthy: a service running but unhealthy after the swap rolls back" || { bad "unhealthy: rc=$rc record=$(last status)/$(last reason)"; show; }
setup starting r1; publish "$R2" 0011_old.sql
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_HEALTH="kratos=starting" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && grep -q "still starting: kratos" "$S/out" && [ "$(last status)" = rolled_back ] \
  && ok "starting: never healthy within the wait (crash-loop shape) rolls back" || { bad "starting: rc=$rc"; show; }
setup slowstart r1; publish "$R2" 0011_old.sql
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_HEALTH="postgres-backup=starting:1800000000000" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && grep -q "not judged healthy, not blocking the update: postgres-backup(starting)" "$S/out" \
  && ok "slowstart: a start_period longer than the wait (postgres-backup 30m) is warned, not rolled back" || { bad "slowstart: rc=$rc"; show; }
setup unhealthybefore r1; publish "$R2" 0011_old.sql
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_HEALTH="postgres-backup=unhealthy" FAKE_HEALTH_ALWAYS=1 run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && grep -q "postgres-backup(unhealthy before the update)" "$S/out" \
  && ok "unhealthybefore: a service already unhealthy before the update is warned, not rolled back" || { bad "unhealthybefore: rc=$rc"; show; }

# ── 4b. healthy, but not the release's build (buildStamp mismatch) → rollback ─
setup verify r1; publish "$R2" 0011_old.sql
FAKE_NEW_LEVEL="$OLD_LEVEL" FAKE_STAMP_WRONG=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && grep -q "buildStamp mismatch" "$S/out" && [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && [ "$(last status)" = rolled_back ] && [ "$(last reason)" = "post-update verification failed" ] \
  && ok "verify: a buildStamp that is not the release's gitSha rolls back" || { bad "verify: rc=$rc record=$(last status)/$(last reason)"; show; }

# ── 5. pull failure changes nothing ──────────────────────────────────────────
setup pull r1; publish "$R2" 0012_new.sql bundle
cp "$DEPLOY/docker-compose.yml" "$S/compose.orig"
FAKE_PULL_FAIL="$NEW_DIGEST" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && ok "pull: exits non-zero" || bad "pull: rc=0"
cmp -s "$DEPLOY/.env" "$S/env.orig" && cmp -s "$DEPLOY/docker-compose.yml" "$S/compose.orig" && ok "pull: .env and deploy files untouched" || bad "pull: files changed"
grep -E "compose (run|stop|.* up )|compose up|pg_dump" "$FAKE/log" && bad "pull: something ran after the failed pull" || ok "pull: no compose up/run/stop, no dump"
[ "$(cur_id)" = "$R1" ] && [ "$(last status)" = aborted ] && notified aborted && ok "pull: release unchanged, abort recorded + notified" || bad "pull: current=$(cur_id) record=$(last status)"

# ── 6. --from-source: synap-dev/* only, never the ghcr name ─────────────────
setup source r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"; : > "$REPO/packages/database/migrations/0012_new.sql"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "source: git fixture"
LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
SYNAP_SKIP_GIT_SYNC=1 run_update --from-source --dev-host; rc=$?
tag12="${LOCAL_SHA:0:12}"
[ "$rc" = 0 ] && ok "source: from-source update succeeded" || { bad "source: rc=$rc"; show; }
builds="$(grep '^build ' "$FAKE/log")"
[ "$(echo "$builds" | grep -c .)" = 2 ] && ok "source: two images built" || bad "source: builds: $builds"
echo "$builds" | grep -q ghcr && bad "source: a build mentions ghcr: $builds" || ok "source: no build is tagged with the ghcr name"
echo "$builds" | grep -q -- "-t synap-dev/backend:$tag12 " && echo "$builds" | grep -q -- "-t synap-dev/pod-admin:$tag12 " && ok "source: tags are synap-dev/*:$tag12" || bad "source: tags: $builds"
grep -qE "^(compose build|tag .* ghcr)" "$FAKE/log" && bad "source: compose build / ghcr retag used" || ok "source: no compose build, no ghcr retag"
grep -qE "^builder prune -f --max-used-space 2gb" "$FAKE/log" && ok "source: build cache capped after the update (disk)" || bad "source: build cache never pruned — every from-source update grows it"
! grep -qE "^builder prune .*-a|^(system|volume) prune" "$FAKE/log" && ok "source: cache prune is capped, never -a / system / volume" || bad "source: an unbounded prune ran"
# The build regrows the cache it capped before building; the preflight disk
# check comes next (perso, 27 Nov 2026: 9.7 GB of cache, update aborted "not
# enough disk" after the build). A cap must sit between the last build and the
# pre-update backup, not only after an applied update.
lb="$(grep -n '^build ' "$FAKE/log" | tail -1 | cut -d: -f1)"
bk="$(grep -nE 'pg_dump' "$FAKE/log" | head -1 | cut -d: -f1)"
[ -n "$lb" ] && [ -n "$bk" ] && sed -n "${lb},${bk}p" "$FAKE/log" | grep -qE "^builder prune -f --max-used-space 2gb" \
  && ok "source: the build cache is capped again after the build, before the disk check and the backup" || bad "source: no cache cap between the last build (line ${lb:-?}) and the backup (line ${bk:-?})"
[ "$(envpin SYNAP_IMAGE_BACKEND)" = "synap-dev/backend:$tag12" ] && [ "$(cur_id)" = "local-$tag12" ] && [ "$(jq -r .source "$DEPLOY/state/current-release.json")" = true ] \
  && ok "source: recorded as release local-$tag12 (source:true)" || bad "source: env=$(envpin SYNAP_IMAGE_BACKEND) id=$(cur_id)"
ls -d "$DEPLOY"/backups/postgres/*-pre-update >/dev/null 2>&1 && grep -q "canary" "$FAKE/log" && ok "source: same backup + canary path as a release" || bad "source: skipped backup/canary"
# Third-party images: pinned by digest by THE release rule (deploy/release/
# resolve-images.sh, as make-manifest.py) — never carried from .env, which left
# a pod that never took a published release on a floating compose default tag.
tp="$(for k in $KEYS; do grep -qE "\\\$\{$k:-[^}\$]*\}" "$HERE/deploy/docker-compose.yml" && echo "$k"; done)"
want9="sha256:$(printf '9%.0s' $(seq 1 64))"; badpin=""
for k in $tp; do
  d="$(grep -oE "\\\$\{$k:-[^}\$]*\}" "$HERE/deploy/docker-compose.yml" | head -1 | sed -E 's/^\$\{[A-Z0-9_]+:-//; s/\}$//')"
  [ "$(jq -r --arg k "$k" '.images[$k]' "$DEPLOY/state/current-release.json")" = "$d@$want9" ] && [ "$(envpin "$k")" = "$d@$want9" ] || badpin="$badpin $k=$(envpin "$k")"
done
[ "$(echo "$tp" | grep -c .)" -ge 5 ] && [ -z "$badpin" ] \
  && ok "source: every third-party image ($(echo $tp | wc -w | tr -d ' ')) is its compose default tag pinned by the resolved digest (never the .env carry)" || bad "source: third-party pins:$badpin"
grep -q "postgres RESTARTS during this update" "$S/out" && ok "source: the log says postgres restarts, and why" || bad "source: no postgres restart notice"
setup sourcenobuildx r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"
: > "$REPO/packages/database/migrations/0012_new.sql"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourcenobuildx: git fixture"
LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
FAKE_NO_BUILDX=1 SYNAP_SKIP_GIT_SYNC=1 run_update --from-source --dev-host; rc=$?
want7="sha256:$(printf '7%.0s' $(seq 1 64))"
[ "$rc" = 0 ] && [ "$(envpin SYNAP_IMAGE_POSTGRES)" = "timescale/timescaledb-ha:pg15@$want7" ] && grep -q "^pull -q timescale/timescaledb-ha:pg15$" "$FAKE/log" \
  && ok "sourcenobuildx: no buildx → each tag is pulled and pinned by the digest docker recorded (RepoDigests)" || { bad "sourcenobuildx: rc=$rc postgres=$(envpin SYNAP_IMAGE_POSTGRES)"; show; }
setup sourcepin r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourcepin: git fixture"
: > "$FAKE/log"
FAKE_RESOLVE_FAIL=1 SYNAP_SKIP_GIT_SYNC=1 run_update --from-source --dev-host; rc=$?
[ "$rc" != 0 ] && ! grep -q '^build ' "$FAKE/log" && grep -q "could not pin this release's third-party images" "$S/out" && [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && ok "sourcepin: a registry that cannot resolve the pins refuses the update BEFORE any build" || { bad "sourcepin: rc=$rc builds=$(grep -c '^build ' "$FAKE/log")"; show; }

# ── 6b. --from-source, a FAILED build resets the BuildKit cache ───────────────
# The lock-out this guards (perso, 2026-10-06): a build that dies mid-layer
# leaves cache records whose containerd snapshots no longer exist, and every
# retry then fails at its FIRST RUN with "failed to stat active key during
# commit: snapshot ... does not exist". The post-update cap cannot clear that —
# it runs only after a SUCCESSFUL applied update — so without a reset the pod
# can never rebuild, however many times it is retried.
setup sourcefail r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"; : > "$REPO/packages/database/migrations/0012_new.sql"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourcefail: git fixture"
: > "$FAKE/log"
FAKE_BUILD_FAIL=1 SYNAP_SKIP_GIT_SYNC=1 run_update --from-source --dev-host; rc=$?
[ "$rc" != 0 ] && ok "sourcefail: a failed build aborts the update" || { bad "sourcefail: rc=$rc (build failure ignored)"; show; }
grep -qE "^builder prune -af" "$FAKE/log" && ok "sourcefail: the (poisoned) BuildKit cache is reset after a failed build" || bad "sourcefail: cache not reset after a failed build — the pod self-locks, every retry re-fails"
[ "$(cur_id)" = "$R1" ] && ok "sourcefail: the release is unchanged after a failed build" || bad "sourcefail: current-release=$(cur_id)"

# ── 6c. a pod never builds its own images (pod resilience plan P5) ────────────
# A build a person typed (--from-source, no --dev-host, no SYNAP_ALLOW_SOURCE_BUILD) is
# honoured (founder, 2026-11-04): one warning, then it builds like a dev host's.
setup sourcepod r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"; : > "$REPO/packages/database/migrations/0012_new.sql"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourcepod: git fixture"
LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
: > "$FAKE/log"
SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(grep -c '^build ' "$FAKE/log")" = 2 ] \
  && ok "sourcepod: an explicit --from-source on a host not declared a dev host builds" || { bad "sourcepod: rc=$rc builds=$(grep -c '^build ' "$FAKE/log")"; show; }
[ "$(grep -c 'building from source uses a lot of memory' "$S/out")" = 1 ] && grep -q 'synap update --release' "$S/out" \
  && ok "sourcepod: one warning, naming the release path" || bad "sourcepod: warning count=$(grep -c 'building from source uses' "$S/out")"
! grep -q 'not declared a dev host' "$S/out" && ok "sourcepod: not refused" || bad "sourcepod: refusal text present"
grep -q "BUILDING THE IMAGES ON THIS HOST: no release main-${LOCAL_SHA:0:7} is published for commit ${LOCAL_SHA:0:12}" "$S/out" \
  && ok "sourcepod: no CI release for the commit → it says loudly that it builds here, and why" || bad "sourcepod: the fallback build was silent"
# SYNAP_ALLOW_SOURCE_BUILD in deploy/.env declares a dev host for every run (the unattended source channel too)
setup sourceenv r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"
: > "$REPO/packages/database/migrations/0012_new.sql"
echo "SYNAP_ALLOW_SOURCE_BUILD=true" >> "$DEPLOY/.env"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourceenv: git fixture"
LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
: > "$FAKE/log"
SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(grep -c '^build ' "$FAKE/log")" = 2 ] && ok "sourceenv: SYNAP_ALLOW_SOURCE_BUILD=true in .env lets this dev host build" || { bad "sourceenv: .env override rc=$rc"; show; }
# The unattended source channel on a pod (a buildable checkout): refused and recorded, never built, even though
# an explicit --from-source is honoured (nothing unattended is typed by a person)
setup sourcetimer r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release" "$DEPLOY/state"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"; : > "$REPO/packages/database/migrations/0012_new.sql"
echo '{"auto":true,"channel":"source","window":"00:00-00:00"}' > "$DEPLOY/state/update-policy.json"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourcetimer: git fixture"
LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
: > "$FAKE/log"
SYNAP_SKIP_GIT_SYNC=1 run_update --unattended; rc=$?
[ "$rc" != 0 ] && ! grep -q '^build ' "$FAKE/log" && [ "$(last status)" = aborted ] && last reason | grep -q 'not declared a dev host' && [ "$(cur_id)" = "$R1" ] \
  && ok "sourcetimer: a pod's unattended 'source' channel is refused and recorded, never built" || { bad "sourcetimer: rc=$rc record=$(last status)"; show; }
# The same unattended run with UE_SOURCE_EXPLICIT=1 inherited from its environment (a shell
# where it was exported, a wrapper): still refused. Only this installer's own re-exec keeps it
# (review bf96d410, #782 follow-up).
setup sourceinherit r1
mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release" "$DEPLOY/state"
cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
: > "$REPO/packages/database/migrations/0011_old.sql"; : > "$REPO/packages/database/migrations/0012_new.sql"
echo '{"auto":true,"channel":"source","window":"00:00-00:00"}' > "$DEPLOY/state/update-policy.json"
( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm fixture ) || bad "sourceinherit: git fixture"
LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
: > "$FAKE/log"
UE_SOURCE_EXPLICIT=1 SYNAP_SKIP_GIT_SYNC=1 run_update --unattended; rc=$?
[ "$rc" != 0 ] && ! grep -q '^build ' "$FAKE/log" && [ "$(last status)" = aborted ] && last reason | grep -q 'not declared a dev host' && [ "$(cur_id)" = "$R1" ] \
  && ok "sourceinherit: an inherited UE_SOURCE_EXPLICIT=1 does not pass the unattended refusal" || { bad "sourceinherit: rc=$rc builds=$(grep -c '^build ' "$FAKE/log") record=$(last status)"; show; }

# ── 6d. pull first (decision ce5fb987): a commit CI already released is PULLED ──
# The perso pod built every deploy itself (tsc at 150% CPU, load 18 on 4 CPUs).
# CI now publishes main-<sha7> for each all-green main commit, so --from-source
# of a clean checkout applies that release (by digest, through the handoff to
# its own engine) and never runs `docker build`. Each fixture commit carries its
# scenario's name, so its sha differs from the fixtures above (whose release is
# never published).
source_fixture() { # <scenario>
  mkdir -p "$REPO/apps/pod-admin" "$REPO/packages/database/migrations" "$DEPLOY/release"
  cp "$HERE/deploy/release/resolve-images.sh" "$DEPLOY/release/"
  cp "$HERE/deploy/Dockerfile" "$DEPLOY/Dockerfile"; echo "FROM scratch" > "$REPO/apps/pod-admin/Dockerfile"
  : > "$REPO/packages/database/migrations/0011_old.sql"; : > "$REPO/packages/database/migrations/0012_new.sql"
  ( cd "$REPO" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm "fixture $1" ) || bad "$1: git fixture"
  LOCAL_SHA="$(git -C "$REPO" rev-parse HEAD)"; export LOCAL_SHA
  : > "$FAKE/log"
}
setup sourcepull r1; source_fixture sourcepull
PULL_ID="main-${LOCAL_SHA:0:7}"
NEW_SHA="$LOCAL_SHA" publish "$PULL_ID" 0012_new.sql bundle
NEW_SHA="$LOCAL_SHA" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$PULL_ID" ] && ok "sourcepull: --from-source of a released commit applied release $PULL_ID" || { bad "sourcepull: rc=$rc current=$(cur_id)"; show; }
! grep -q '^build ' "$FAKE/log" && ok "sourcepull: no docker build ran on the host" || bad "sourcepull: built anyway: $(grep '^build ' "$FAKE/log" | head -2)"
[ "$(envpin SYNAP_IMAGE_BACKEND)" = "ghcr.io/synap-core/backend@sha256:$NEW_DIGEST" ] && ok "sourcepull: the backend is the CI image, pinned by digest" || bad "sourcepull: backend pin=$(envpin SYNAP_IMAGE_BACKEND)"
grep -q "CI already built this commit: applying release $PULL_ID" "$S/out" && ! grep -qE 'BUILDING THE IMAGES|building from source uses a lot of memory' "$S/out" \
  && ok "sourcepull: it says it pulls, and prints no build warning" || bad "sourcepull: wrong messages"
grep -q "Handing the rest of the update to release $PULL_ID" "$S/out" && ok "sourcepull: the release's own engine ran the rest (handoff applies the release, it does not build again)" || bad "sourcepull: no handoff"

setup sourcepulloff r1; source_fixture sourcepulloff
NEW_SHA="$LOCAL_SHA" publish "main-${LOCAL_SHA:0:7}" 0012_new.sql
SYNAP_SOURCE_PULL_FIRST=0 SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(grep -c '^build ' "$FAKE/log")" = 2 ] && [ "$(cur_id)" = "local-${LOCAL_SHA:0:12}" ] \
  && ok "sourcepulloff: SYNAP_SOURCE_PULL_FIRST=0 builds even though the release exists" || { bad "sourcepulloff: rc=$rc builds=$(grep -c '^build ' "$FAKE/log") current=$(cur_id)"; show; }

setup sourcepulldirty r1; source_fixture sourcepulldirty
NEW_SHA="$LOCAL_SHA" publish "main-${LOCAL_SHA:0:7}" 0012_new.sql
echo "# a local edit" >> "$REPO/apps/pod-admin/Dockerfile"
SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(grep -c '^build ' "$FAKE/log")" = 2 ] && grep -q "has local changes" "$S/out" \
  && ok "sourcepulldirty: a checkout with local changes builds (no release holds them), and says why" || { bad "sourcepulldirty: rc=$rc builds=$(grep -c '^build ' "$FAKE/log")"; show; }

# An untracked file is not in the commit: the release is still pulled, and the
# run says the file was left out.
setup sourcepulluntracked r1; source_fixture sourcepulluntracked
PULL_ID="main-${LOCAL_SHA:0:7}"
NEW_SHA="$LOCAL_SHA" publish "$PULL_ID" 0012_new.sql bundle
echo "scratch" > "$REPO/notes-untracked.txt"
NEW_SHA="$LOCAL_SHA" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$PULL_ID" ] && ! grep -q '^build ' "$FAKE/log" \
  && grep -qE "untracked files in the checkout are not in any release and are ignored for this check: .*notes-untracked\.txt" "$S/out" \
  && ok "sourcepulluntracked: an untracked file does not block the pull, and is named as ignored" || { bad "sourcepulluntracked: rc=$rc current=$(cur_id)"; show; }

# A registry that cannot be reached is not "no release published yet".
setup sourcepullnet r1; source_fixture sourcepullnet
FAKE_REL_DOWN=1 SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
grep -q "BUILDING THE IMAGES ON THIS HOST: could not reach the release registry: curl: (6) Could not resolve host: rel.test" "$S/out" \
  && ! grep -q "no release main-" "$S/out" \
  && ok "sourcepullnet: an unreachable registry is named as such, not as a missing release" || { bad "sourcepullnet: rc=$rc"; show; }

# ── 6e. a host build is bounded (decision ce5fb987) ──────────────────────────
# Two `docker build` clients hung on perso for 76 days and 39 hours, holding the
# update lock. A build past SYNAP_BUILD_TIMEOUT_SEC is stopped like a failed one.
if command -v timeout >/dev/null 2>&1; then
  setup sourceslow r1; source_fixture sourceslow
  started=$SECONDS
  FAKE_BUILD_SLEEP=60 SYNAP_BUILD_TIMEOUT_SEC=1 SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
  [ "$rc" != 0 ] && [ $((SECONDS - started)) -lt 30 ] && grep -q "backend image build did not finish within 1 s" "$S/out" \
    && ok "sourceslow: a hung build is stopped at SYNAP_BUILD_TIMEOUT_SEC and the update aborts" || { bad "sourceslow: rc=$rc after $((SECONDS - started)) s"; show; }
  grep -qE "^builder prune -af" "$FAKE/log" && [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
    && ok "sourceslow: cache reset as after any failed build; the release and .env unchanged" || bad "sourceslow: current=$(cur_id)"
else
  ok "sourceslow: skipped (no coreutils timeout on this machine; the engine then builds unbounded)"
fi

# ── 6f. a host build is bounded in DISK (finding 31554d20) ──────────────────
# 1 Dec 2026: a build that passed the free-space check before it started filled
# the pod's disk to 0 bytes; search wedged for two days. The build is stopped
# when the free space drops under SYNAP_BUILD_MIN_FREE_MB, like a failed build.
setup sourcedisk r1; source_fixture sourcedisk
started=$SECONDS
FAKE_BUILD_SLEEP=60 SYNAP_BUILD_TIMEOUT_SEC=25 SYNAP_BUILD_MIN_FREE_MB=2 FAKE_DF_AVAIL_KB=1024 \
  SYNAP_UPDATE_MIN_FREE_MB=0 SYNAP_UPDATE_MARGIN_MB=0 \
  SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" != 0 ] && [ $((SECONDS - started)) -lt 20 ] \
  && grep -q "backend image build was stopped: only 1 MB were left" "$S/out" \
  && ok "sourcedisk: a build that leaves under SYNAP_BUILD_MIN_FREE_MB is stopped at once, and says why" \
  || { bad "sourcedisk: rc=$rc after $((SECONDS - started)) s"; show; }
grep -qE "^builder prune -af" "$FAKE/log" && [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && [ "$(last status)" = aborted ] \
  && ok "sourcedisk: the cache is reset (the space comes back); the release and .env unchanged; recorded aborted" \
  || bad "sourcedisk: current=$(cur_id) status=$(last status)"

# ── 6g. a host build is refused when the machine cannot carry it (3 Dec 2026) ──
# perso built for 34 min in a 16 GB container while the Proxmox host was in swap:
# the pod answered nothing. Two reads before anything is built: MemAvailable, and
# the memory PRESSURE an LXC reads from its host. SYNAP_PROC_* point them at fixtures.
printf 'MemTotal: 16777216 kB\nMemAvailable: 1048576 kB\n' > "$TMP/meminfo.low"      # 1024 MB
printf 'MemTotal: 16777216 kB\nMemAvailable: 12582912 kB\n' > "$TMP/meminfo.ok"      # 12288 MB
printf 'some avg10=50.00 avg60=41.20 avg300=30.00 total=1\nfull avg10=9.00 avg60=7.00 avg300=5.00 total=1\n' > "$TMP/psi.high"
printf 'some avg10=2.00 avg60=3.10 avg300=4.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=1\n' > "$TMP/psi.low"

setup memlow r1; source_fixture memlow
SYNAP_BUILD_MIN_AVAIL_MB=6144 SYNAP_PROC_MEMINFO="$TMP/meminfo.low" SYNAP_PROC_PRESSURE="$TMP/psi.low" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" != 0 ] && grep -q "only 1024 MB of memory is available" "$S/out" && grep -q "synap update --release fast" "$S/out" \
  && ok "memlow: a build is refused with 1024 MB available, and the release path is named" || { bad "memlow: rc=$rc"; show; }
! grep -q '^build ' "$FAKE/log" && [ "$(cur_id)" = "$R1" ] && ok "memlow: nothing was built and the release is unchanged" || bad "memlow: built or changed: $(grep '^build ' "$FAKE/log" | head -1) cur=$(cur_id)"

setup mempsi r1; source_fixture mempsi
SYNAP_BUILD_MAX_MEM_PRESSURE=20 SYNAP_PROC_MEMINFO="$TMP/meminfo.ok" SYNAP_PROC_PRESSURE="$TMP/psi.high" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" != 0 ] && grep -q "already under memory pressure (41% " "$S/out" && ! grep -q '^build ' "$FAKE/log" \
  && ok "mempsi: plenty of free memory but a host at 41% pressure still refuses the build" || { bad "mempsi: rc=$rc"; show; }

# The guard must not over-refuse: enough memory and a calm host reach the build,
# and a file that cannot be read is no guard at all.
setup memok r1; source_fixture memok
SYNAP_BUILD_MIN_AVAIL_MB=6144 SYNAP_BUILD_MAX_MEM_PRESSURE=20 SYNAP_PROC_MEMINFO="$TMP/meminfo.ok" SYNAP_PROC_PRESSURE="$TMP/psi.low" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source
grep -q '^build ' "$FAKE/log" && ok "memok: 12288 MB available and 3% pressure reach the build" || { bad "memok: no build ran"; show; }
setup memnone r1; source_fixture memnone
SYNAP_BUILD_MIN_AVAIL_MB=6144 SYNAP_BUILD_MAX_MEM_PRESSURE=20 SYNAP_PROC_MEMINFO="$TMP/none.meminfo" SYNAP_PROC_PRESSURE="$TMP/none.psi" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source
grep -q '^build ' "$FAKE/log" && ok "memnone: unreadable meminfo and pressure files are no guard (a macOS dev install builds)" || { bad "memnone: no build ran"; show; }
setup memoff r1; source_fixture memoff
SYNAP_BUILD_MIN_AVAIL_MB=0 SYNAP_BUILD_MAX_MEM_PRESSURE=0 SYNAP_PROC_MEMINFO="$TMP/meminfo.low" SYNAP_PROC_PRESSURE="$TMP/psi.high" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source
grep -q '^build ' "$FAKE/log" && ok "memoff: 0 switches both checks off (the documented override)" || { bad "memoff: no build ran"; show; }

# ── 6h. a running update can be stopped while that changes nothing ───────────
# The engine says its phase (state/update-run); `synap update --cancel` stops it
# in a safe phase, and the run records "stopped by an operator". 3 Dec 2026: the
# only way out of a 34 min build was to find the docker client by hand.
setup cancelbuild r1; source_fixture cancelbuild
cp "$DEPLOY/.env" "$S/env.orig"
# The cleanup below finds the build client by its command line, which carries this
# scenario's own fake dir: two drills in parallel (or the negative controls) must
# never see, or kill, each other's sleeper.
CB_SLEEP=61
started=$SECONDS
FAKE_BUILD_SLEEP=$CB_SLEEP SYNAP_SKIP_GIT_SYNC=1 run_update --from-source &
BG=$!
for _i in $(seq 1 150); do grep -q '^phase=build$' "$DEPLOY/state/update-run" 2>/dev/null && break; sleep 0.2; done
grep -q '^phase=build$' "$DEPLOY/state/update-run" 2>/dev/null && grep -q '^safe=1$' "$DEPLOY/state/update-run" && grep -q '^mode=source$' "$DEPLOY/state/update-run" \
  && ok "cancelbuild: the engine says it is building, and that stopping it is safe" || { bad "cancelbuild: update-run=$(cat "$DEPLOY/state/update-run" 2>/dev/null | tr '\n' ' ')"; }
cancel_out="$( cd "$S"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_CANCEL_WAIT_SEC=30 bash "$REPO/synap" update --status 2>&1 </dev/null )"
case "$cancel_out" in *"An update is running"*"Phase: build"*"Stoppable: yes"*) ok "cancelbuild: --status names the phase and that it can be stopped" ;; *) bad "cancelbuild: --status said: $cancel_out" ;; esac
cancel_out="$( cd "$S"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_CANCEL_WAIT_SEC=30 bash "$REPO/synap" update --cancel 2>&1 </dev/null )"; crc=$?
wait "$BG" 2>/dev/null
[ "$crc" = 0 ] && [ $((SECONDS - started)) -lt 45 ] && ok "cancelbuild: --cancel returned 0 and the ${CB_SLEEP} s build did not run its course (${crc}, $((SECONDS - started)) s)" || { bad "cancelbuild: crc=$crc after $((SECONDS - started)) s: $cancel_out"; show; }
[ "$(last status)" = aborted ] && [ "$(last reason)" = "stopped by an operator (build)" ] \
  && ok "cancelbuild: the outcome is recorded as aborted, 'stopped by an operator (build)'" || bad "cancelbuild: status=$(last status) reason=$(last reason)"
[ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" && ! grep -qE "^builder prune -af" "$FAKE/log" \
  && ok "cancelbuild: the release and .env are unchanged, and the build cache was kept for the retry" || bad "cancelbuild: current=$(cur_id)"
[ ! -e "$DEPLOY/state/update-run" ] && ! pgrep -f -- "^fake-build ${FAKE} " >/dev/null && ok "cancelbuild: no run file, and the build client is gone" || { bad "cancelbuild: leftover run file or sleeper"; pkill -f -- "^fake-build ${FAKE} " 2>/dev/null; }

# Where the point of no return sits: read from the phase the engine was in at each
# docker call of a complete release update. The pull and the backup are safe; the
# migration (the first change to the pod) is not.
setup phases r1; publish "$R2" 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && ok "phases: the release update completed" || { bad "phases: rc=$rc"; show; }
grep -E '^pull ' "$FAKE/phase-log" | head -1 | grep -q 'phase=pull safe=1' \
  && ok "phases: the pull runs in phase 'pull', safe" || bad "phases: pull: $(grep -E '^pull ' "$FAKE/phase-log" | head -1)"
grep -E 'backend-migrate' "$FAKE/phase-log" | head -1 | grep -q 'phase=apply safe=0' \
  && ok "phases: the migration runs in phase 'apply', NOT safe (a stop is then a rollback)" || bad "phases: migrate: $(grep -E 'backend-migrate' "$FAKE/phase-log" | head -1)"
! grep -E 'backend-migrate|force-recreate' "$FAKE/phase-log" | grep -q 'safe=1' \
  && ok "phases: nothing that changes the pod ever runs while the run says safe" || bad "phases: a change ran in a safe phase: $(grep -E 'backend-migrate|force-recreate' "$FAKE/phase-log" | grep 'safe=1' | head -1)"
[ ! -e "$DEPLOY/state/update-run" ] && ok "phases: the run file is removed when the outcome is recorded" || bad "phases: update-run left behind"

# ── 7. edge=traefik: caddy never touched, every other service comes up ───────
setup traefik r1; publish "$R2" 0012_new.sql
echo "SYNAP_EDGE=traefik" >> "$DEPLOY/.env"; cp "$DEPLOY/.env" "$S/env.orig"
FAKE_CADDY_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && ok "traefik: update completed" || { bad "traefik: rc=$rc"; show; }
grep -E " up .*caddy|caddy .* up" "$FAKE/log" && bad "traefik: caddy was brought up" || ok "traefik: caddy never touched"
swap=$(grep -n "force-recreate --remove-orphans backend realtime" "$FAKE/log" | head -1 | cut -d: -f1)
rest=$(grep -n "up -d --remove-orphans .*redis" "$FAKE/log" | tail -1 | cut -d: -f1)
[ -n "$swap" ] && [ -n "$rest" ] && [ "$rest" -gt "$swap" ] && ok "traefik: the other services come up after the swap" || bad "traefik: swap=$swap rest=$rest"
for svc in postgres redis minio typesense kratos pod-admin postgres-backup; do
  sed -n "${rest:-0}p" "$FAKE/log" | grep -qw -- "$svc" || bad "traefik: $svc missing from the post-swap bring-up"
done
grep -q "up -d --force-recreate kratos" "$FAKE/log" && grep -q "up -d --force-recreate pod-admin" "$FAKE/log" && ok "traefik: kratos + pod-admin recreated" || bad "traefik: kratos/pod-admin not recreated"
[ "$(cur_id)" = "$R2" ] && [ "$(last status)" = succeeded ] && ok "traefik: release recorded" || bad "traefik: current=$(cur_id)"

# ── 8. edge refusals (nothing changes) + eve's SYNAP_SKIP_EDGE pin ────────────
setup eve r1; publish "$R2" 0012_new.sql
echo "# Marker: eve-managed:synap-loopback-override:v3" > "$DEPLOY/docker-compose.override.yml"
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && grep -q "SYNAP_EDGE=traefik" "$S/out" && cmp -s "$DEPLOY/.env" "$S/env.orig" && [ -z "$(grep -E '^pull|compose (run|up)' "$FAKE/log")" ] \
  && ok "eve-unpinned: refused with the SYNAP_EDGE hint, nothing changed" || { bad "eve-unpinned: rc=$rc"; show; }
[ "$(last status)" = aborted ] && [[ "$(last reason)" == *SYNAP_EDGE* ]] && ok "eve-unpinned: the refusal is recorded (aborted)" || bad "eve-unpinned: no outcome record: $(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"
( cd "$S"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_RELEASE_BASE_URL=https://rel.test SYNAP_SKIP_EDGE=1 \
  SYNAP_HEALTH_INTERVAL=0 SYNAP_UPDATE_HEALTH_TRIES=2 SYNAP_UPDATE_MIN_FREE_MB=1 SYNAP_RELEASE_VERIFY=warn bash "$REPO/synap" update --release "$R2" ) >"$S/out" 2>&1 </dev/null; rc=$?
[ "$rc" = 0 ] && [ "$(grep -c '^SYNAP_EDGE=traefik' "$DEPLOY/.env")" = 1 ] && ! grep -qE " up .*caddy" "$FAKE/log" \
  && ok "skip-edge: eve's SYNAP_SKIP_EDGE=1 pins SYNAP_EDGE=traefik once and skips caddy" || { bad "skip-edge: rc=$rc"; show; }

setup port80 r1; publish "$R2" 0012_new.sql
FAKE_PORT_HOLDER="eve-legs-traefik||" run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && grep -q "eve-legs-traefik" "$S/out" && cmp -s "$DEPLOY/.env" "$S/env.orig" && [ -z "$(grep -E '^pull|compose (run|up)' "$FAKE/log")" ] \
  && ok "port80: edge=caddy with :80 held elsewhere is refused before anything changes" || { bad "port80: rc=$rc"; show; }
[ "$(last status)" = aborted ] && [[ "$(last reason)" == *"80/443"* ]] && ok "port80: the refusal is recorded (aborted)" || bad "port80: no outcome record: $(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"

# ── 9. an invalid manifest is refused before anything changes ────────────────
setup invalid r1; publish "$R2" 0012_new.sql
jq '.images.SYNAP_IMAGE_REDIS = "redis:7-alpine"' "$TMP/rel/$R2/release.json" > "$TMP/x" && mv "$TMP/x" "$TMP/rel/$R2/release.json"
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && grep -q "SYNAP_IMAGE_REDIS is not pinned by digest" "$S/out" && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && ok "invalid: an unpinned image refuses the manifest, nothing changed" || { bad "invalid: rc=$rc"; show; }

# ── 9b. every early exit records an outcome (B3) ─────────────────────────────
# A pod-agent order waits for the record carrying its request id; an exit
# without one is reported as UPDATE_NO_OUTCOME three hours later.
setup secrets r1; publish "$R2" 0012_new.sql
grep -v '^JWT_SECRET=' "$DEPLOY/.env" > "$S/x" && cp "$S/x" "$DEPLOY/.env"
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [[ "$(last reason)" == *"missing critical secrets: JWT_SECRET"* ]] \
  && ok "secrets: a .env missing critical secrets is refused AND recorded" || { bad "secrets: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# BRIDGE_SECRET (backend → realtime) is written once when empty, never rotated
# (audit 2026-10-28: nothing generated it, so realtime's bridge took any caller).
setup bridge r1; publish "$R2" 0012_new.sql
grep -v '^BRIDGE_SECRET=\|^GRAFANA_PASSWORD=' "$DEPLOY/.env" > "$S/x" && cp "$S/x" "$DEPLOY/.env"; echo "BRIDGE_SECRET=" >> "$DEPLOY/.env"
run_update --release "$R2"; rc=$?
b1="$(grep '^BRIDGE_SECRET=' "$DEPLOY/.env" | tail -1 | cut -d= -f2-)"
g1="$(grep '^GRAFANA_PASSWORD=' "$DEPLOY/.env" | tail -1 | cut -d= -f2-)"
[ "$rc" = 0 ] && [[ "$b1" =~ ^[0-9a-f]{64}$ ]] && [[ "$g1" =~ ^[0-9a-f]{64}$ ]] && [ "$(grep -c '^BRIDGE_SECRET=' "$DEPLOY/.env")" = 1 ] \
  && ! grep -q "$b1" "$S/out" && ! grep -q "$g1" "$S/out" \
  && ok "secrets: an empty BRIDGE_SECRET and an absent GRAFANA_PASSWORD are generated by the update (one line each, never printed)" || { bad "secrets: rc=$rc bridge='$b1' grafana='$g1'"; show; }
run_update --release "$R2" --force; rc=$?
[ "$(grep '^BRIDGE_SECRET=' "$DEPLOY/.env" | tail -1 | cut -d= -f2-)" = "$b1" ] && [ "$(grep '^GRAFANA_PASSWORD=' "$DEPLOY/.env" | tail -1 | cut -d= -f2-)" = "$g1" ] \
  && ok "secrets: existing ones are never rotated" || bad "secrets: rotated on the next update"
mkdir -p "$TMP/cosignok"; printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/cosignok/cosign"; chmod +x "$TMP/cosignok/cosign"
setup noopreq r1; publish "$R1" 0011_old.sql
echo '{"bundle":"fake"}' > "$TMP/rel/$R1/release.json.sigstore.json"
mkdir -p "$DEPLOY/state/requests"
printf '{"schema":1,"release":"%s","requestedBy":"pod-agent","requestedAt":"2026-10-19T00:00:00Z","id":"req-noop"}\n' "$R1" > "$DEPLOY/state/requests/update.json"
PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?
[ "$rc" = 0 ] && [ "$(last status)" = noop ] && [ "$(last request)" = req-noop ] && [ "$(last to)" = "$R1" ] \
  && ok "noopreq: a request for the release the pod runs is recorded noop with its request id" || { bad "noopreq: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# A lab's open preview holds AUTOMATIC updates (founder, 24 Dec 2026): an
# order the control plane marked automatic is answered noop (its request id,
# nothing installed); a person's order, an expired preview or a pod that is not
# a lab installs as before. The timer half is below, after the nightly helpers.
preview_at() { mkdir -p "$DEPLOY/state"; printf '{"previous":"x","image":"ghcr.io/synap-core/pod-admin-preview:pr-1-abc1234","at":"%s"}\n' "$1" > "$DEPLOY/state/lab-preview.json"; }
ago() { date -u -d "@$(( $(date -u +%s) - $1 ))" +%Y-%m-%dT%H:%M:%SZ; }
req_r2() { mkdir -p "$DEPLOY/state/requests"; printf '{"schema":1,"release":"%s","requestedBy":"%s","requestedAt":"2026-12-24T00:00:00Z","id":"%s"%s}\n' "$R2" "$1" "$2" "$3" > "$DEPLOY/state/requests/update.json"; }
hold_case() { # <name> <lab 0|1> <preview age s> <requestedBy> <extra json> — leaves rc
  setup "$1" r1; publish "$R2" 0012_new.sql; echo '{"bundle":"fake"}' > "$TMP/rel/$R2/release.json.sigstore.json"
  [ "$2" = 1 ] && echo "SYNAP_LAB_POD=1" >> "$DEPLOY/.env"
  preview_at "$(ago "$3")"; req_r2 "$4" "req-$1" "$5"
  PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?; }
hold_case prevhold 1 600 pod-agent ',"automatic":true'
[ "$rc" = 0 ] && [ "$(last status)" = noop ] && [ "$(last request)" = req-prevhold ] && [ "$(cur_id)" = "$R1" ] \
  && [ "$(last reason)" = "a lab preview is open: this automatic update waits" ] && [ -f "$DEPLOY/state/lab-preview.json" ] && ! grep -q "^pull " "$FAKE/log" \
  && ok "preview: a lab's open preview holds an automatic order (noop with its request id, nothing pulled, preview kept)" || { bad "prevhold: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
hold_case prevperson 1 600 "pod admin (person)" ''
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ ! -f "$DEPLOY/state/lab-preview.json" ] \
  && ok "preview: a person's Update now installs through an open preview (and the release removes it)" || { bad "prevperson: rc=$rc current=$(cur_id)"; show; }
hold_case prevold 1 46800 pod-agent ',"automatic":true'
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] \
  && ok "preview: a preview opened 13 h ago no longer holds an automatic order" || { bad "prevold: rc=$rc current=$(cur_id)"; show; }
hold_case prevnotlab 0 600 pod-agent ',"automatic":true'
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] \
  && ok "preview: a pod that is not a lab ignores a preview file" || { bad "prevnotlab: rc=$rc current=$(cur_id)"; show; }
# A preview console's record (--slot) holds the whole lab the same way.
slot_case() { # <name> <preview age s>
  setup "$1" r1; publish "$R2" 0012_new.sql; echo '{"bundle":"fake"}' > "$TMP/rel/$R2/release.json.sigstore.json"
  echo "SYNAP_LAB_POD=1" >> "$DEPLOY/.env"; mkdir -p "$DEPLOY/state"
  printf '{"previous":"","image":"ghcr.io/synap-core/pod-admin-preview:pr-2-abc1234","at":"%s"}\n' "$(ago "$2")" > "$DEPLOY/state/lab-preview-slot-3.json"
  req_r2 pod-agent "req-$1" ',"automatic":true'
  PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?; }
slot_case slothold 600
[ "$rc" = 0 ] && [ "$(last status)" = noop ] && [ "$(cur_id)" = "$R1" ] && [ -f "$DEPLOY/state/lab-preview-slot-3.json" ] \
  && ok "preview: an open preview console holds an automatic order" || { bad "slothold: rc=$rc current=$(cur_id)"; show; }
slot_case slotold 46800
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ ! -f "$DEPLOY/state/lab-preview-slot-3.json" ] \
  && ok "preview: a 13 h old preview console holds nothing, and the release removes it" || { bad "slotold: rc=$rc current=$(cur_id)"; show; }
setup policy r1
mkdir -p "$DEPLOY/state"; echo '{"auto": true, "window": "25:00-26:00"}' > "$DEPLOY/state/update-policy.json"
run_update --unattended; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [[ "$(last reason)" == *"is not HH:MM-HH:MM"* ]] \
  && ok "policy: a broken update policy is recorded, not only printed" || { bad "policy: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# ── 9c. a release OLDER than the running one is refused unless --force ───────
asrel() { jq --arg id "$1" '.id = $id' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"; }
setup downgrade r1; asrel v1.10.0; publish v1.9.0 0012_new.sql
run_update --release v1.9.0; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "older than the running release v1.10.0" ] && [ "$(cur_id)" = v1.10.0 ] \
  && ! grep -qE "^pull |pg_dump" "$FAKE/log" && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && ok "downgrade: v1.10.0 → v1.9.0 is refused before anything changes (numbers, not strings)" || { bad "downgrade: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
run_update --release v1.9.0 --force; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = v1.9.0 ] && ok "downgrade: --force applies it" || { bad "downgrade: --force rc=$rc current=$(cur_id)"; show; }
setup upgrade r1; asrel v1.9.0; publish v1.10.0 0012_new.sql
run_update --release v1.10.0; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = v1.10.0 ] && ok "downgrade: v1.9.0 → v1.10.0 is an upgrade" || { bad "upgrade: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup noorder r1; asrel v9.0.0; publish "$R2" 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && ok "downgrade: v9.0.0 → $R2 has no order and is not refused" || { bad "noorder: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# A main-<sha> build is ordered by its signed manifest's createdAt (audit
# 2026-10-28: any superseded, signed main build used to apply without --force).
ascreated() { jq --arg t "$2" '.createdAt = $t' "$1" > "$TMP/x" && mv "$TMP/x" "$1"; }
setup mainolder r1; publish "$R2" 0012_new.sql; ascreated "$TMP/rel/$R2/release.json" 2026-10-01T00:00:00Z
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "older than the running release $R1" ] && [ "$(cur_id)" = "$R1" ] \
  && ! grep -qE "^pull |pg_dump" "$FAKE/log" && cmp -s "$DEPLOY/.env" "$S/env.orig" \
  && ok "downgrade: an older main build ($R1 → $R2 built earlier) is refused before anything changes" || { bad "mainolder: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
run_update --release "$R2" --force; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && ok "downgrade: --force applies the older main build" || { bad "mainolder --force: rc=$rc current=$(cur_id)"; show; }
# A target whose newest migration is behind the running release's is older,
# whatever its id or build time says.
setup migbehind r1; publish "$R2" 0012_new.sql
jq '.migrations.last = "0336_y.sql"' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "older than the running release $R1" ] && ! grep -qE "^pull |pg_dump" "$FAKE/log" \
  && ok "downgrade: a release behind the running migrations (0336 → 0012) is refused" || { bad "migbehind: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# Two stable ids are ordered by number only: a backport tag built later is not newer.
setup backport r1; asrel v1.2.5; ascreated "$DEPLOY/state/current-release.json" 2026-10-09T00:00:00Z; publish v1.3.0 0012_new.sql
run_update --release v1.3.0; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = v1.3.0 ] && ok "downgrade: v1.2.5 (built later) → v1.3.0 is an upgrade" || { bad "backport: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# ── 9e. a release whose commit the running HOST build already holds ──────────
# 3 Dec 2026: the nightly fast channel installed main-12ecce9 over a host build
# of 710332f, its descendant, both at migration 0472 (a host build's createdAt
# is never compared). The engine reads ancestry from the checkout's own objects.
host_fixture() { # <scenario> <C1|C2> — checkout C1 → C2; the pod runs a host build of C1 or C2
  ( cd "$REPO" && git init -q && echo deploy/state/ >> .git/info/exclude && git add -A && git -c user.email=t@t -c user.name=t commit -qm "c1 $1" \
      && echo "$1" > c2.txt && git add c2.txt && git -c user.email=t@t -c user.name=t commit -qm "c2 $1" ) || bad "$1: git fixture"
  C1="$(git -C "$REPO" rev-parse HEAD~1)"; C2="$(git -C "$REPO" rev-parse HEAD)"
  local run="$C2"; [ "$2" = C1 ] && run="$C1"
  HOST_ID="local-${run:0:12}"
  jq --arg id "$HOST_ID" --arg sha "$run" '.id = $id | .gitSha = $sha | .source = true | .channel = "local" | .migrations.last = "0012_new.sql"' \
    "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"
}
fast_policy() { # <id> — the nightly: policy auto on channel fast, which points at release <id> (signed)
  mkdir -p "$TMP/rel/channel-fast"; cp "$TMP/rel/$1/release.json" "$TMP/rel/channel-fast/release.json"
  echo '{"bundle":"fake"}' > "$TMP/rel/channel-fast/release.json.sigstore.json"
  echo '{"auto": true, "channel": "fast", "window": "00:00-00:00"}' > "$DEPLOY/state/update-policy.json"
}
unchanged() { [ "$(cur_id)" = "$HOST_ID" ] && ! grep -qE "^pull |pg_dump" "$FAKE/log" && cmp -s "$DEPLOY/.env" "$S/env.orig"; }
setup hostnightly r1; host_fixture hostnightly C2; NEW_SHA="$C1" publish "$R2" 0012_new.sql; fast_policy "$R2"
PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?
[ "$rc" = 0 ] && [ "$(last status)" = noop ] && [ "$(last to)" = "$HOST_ID" ] \
  && [ "$(last reason)" = "channel fast offers $R2, older than the running host build $HOST_ID: skipped" ] && unchanged \
  && grep -q -- "synap update --release $R2 --allow-older-or-same-commit" "$S/out" \
  && ok "hostbuild: the nightly skips a channel release older than the host build (noop, exit 0, nothing pulled)" || { bad "hostnightly: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup hostexplicit r1; host_fixture hostexplicit C2; NEW_SHA="$C1" publish "$R2" 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "older than the running host build $HOST_ID" ] && unchanged \
  && grep -q -- "synap update --release $R2 --allow-older-or-same-commit" "$S/out" \
  && ok "hostbuild: --release of an ancestor of the host build is refused, naming the override" || { bad "hostexplicit: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
run_update --release "$R2" --force; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "older than the running host build $HOST_ID" ] && unchanged \
  && ok "hostbuild: --force alone does not override it" || { bad "hostexplicit --force: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
setup hostsame r1; host_fixture hostsame C2; NEW_SHA="$C2" publish "$R2" 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(last status)" = noop ] && [ "$(last to)" = "$HOST_ID" ] && unchanged \
  && ok "hostbuild: a release of the very commit the host build runs is a noop" || { bad "hostsame: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# A dirty host build (its commit plus local changes) holds more than the release of that commit.
setup hostdirty r1; host_fixture hostdirty C2; NEW_SHA="$C2" publish "$R2" 0012_new.sql
HOST_ID="${HOST_ID}-dirty"; jq --arg id "$HOST_ID" '.id = $id' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"
run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "older than the running host build $HOST_ID" ] && unchanged \
  && ok "hostbuild: the release of a dirty host build's commit is refused (it would drop the local changes)" || { bad "hostdirty: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# The timer runs as root and the checkout may be another user's: git then
# refuses it ("dubious ownership") unless the engine trusts it. Git's own test
# switch plays that owner; the precondition is checked, so the case cannot pass
# on a git that ignores the switch.
setup hostroot r1; host_fixture hostroot C2; NEW_SHA="$C1" publish "$R2" 0012_new.sql; fast_policy "$R2"
if GIT_TEST_ASSUME_DIFFERENT_OWNER=1 git -C "$REPO" rev-parse HEAD >/dev/null 2>&1; then
  ok "hostroot: skipped ($(git --version) does not honour GIT_TEST_ASSUME_DIFFERENT_OWNER)"
else
  GIT_TEST_ASSUME_DIFFERENT_OWNER=1 PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?
  [ "$rc" = 0 ] && [ "$(last status)" = noop ] && [ "$(last to)" = "$HOST_ID" ] && unchanged \
    && ok "hostbuild: a checkout git calls another user's still decides (the nightly skips the older release)" || { bad "hostroot: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
fi
# --from-source whose checkout CI released installs the commit the person
# checked out, even one the running host build holds (a rollback by checkout).
setup hostpullfirst r1; host_fixture hostpullfirst C2
git -C "$REPO" checkout -q --detach "$C1"
PULL_ID="main-${C1:0:7}"; NEW_SHA="$C1" publish "$PULL_ID" 0012_new.sql bundle
NEW_SHA="$C1" SYNAP_SKIP_GIT_SYNC=1 run_update --from-source; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$PULL_ID" ] && ! grep -q '^build ' "$FAKE/log" \
  && ok "hostbuild: --from-source of a released ancestor applies it (the checkout decides)" || { bad "hostpullfirst: rc=$rc current=$(cur_id)"; show; }
setup hostnewer r1; host_fixture hostnewer C1; NEW_SHA="$C2" publish "$R2" 0012_new.sql; fast_policy "$R2"
NEW_SHA="$C2" PATH="$TMP/cosignok:$PATH" run_update --unattended; rc=$?
[ "$rc" = 0 ] && [ "$(last status)" = succeeded ] && [ "$(cur_id)" = "$R2" ] \
  && ok "hostbuild: the nightly installs a channel release that descends from the host build" || { bad "hostnewer: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
UNKNOWN_SHA="$(printf 'c%.0s' $(seq 1 40))"
setup hostunknown r1; host_fixture hostunknown C2; NEW_SHA="$UNKNOWN_SHA" publish "$R2" 0012_new.sql
NEW_SHA="$UNKNOWN_SHA" run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && grep -q "cannot be compared with the running host build's" "$S/out" \
  && ok "hostbuild: a commit the checkout does not have is not decided: the usual order applies (installed)" || { bad "hostunknown: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
# The deliberate rollback: the override installs it, through the release's own
# engine (handoff), which predates the flag and gets --force instead. The
# release is also behind the running migrations, so an engine that read the
# flag as a release id (no --force) would refuse it.
setup hostrollback r1; host_fixture hostrollback C2
jq '.migrations.last = "0013_later.sql"' "$DEPLOY/state/current-release.json" > "$TMP/x" && mv "$TMP/x" "$DEPLOY/state/current-release.json"
NEW_SHA="$C1" PUBLISH_PRE_FLAG_ENGINE=1 publish "$R2" 0012_new.sql bundle
NEW_SHA="$C1" run_update --release "$R2" --allow-older-or-same-commit; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ "$(last status)" = succeeded ] && grep -q "Handing the rest of the update to release $R2" "$S/out" \
  && ok "hostbuild: --allow-older-or-same-commit installs it, through a release engine that predates the flag" || { bad "hostrollback: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# ── 9g. the pod's own update setting (founder, 11 Dec 2026, options A+C) ─────
# state/update-setting/updates.json is written by the backend; the operator's
# state/update-policy.json wins key by key; the pod counts only when its owner
# chose (explicit). Root reads a file the backend controls: an invalid one
# stops the run with a FIXED reason, and nothing of its content is echoed.
# Every operator file below carries window 00:00-00:00 (always in the window).
pod_setting() { mkdir -p "$DEPLOY/state/update-setting"; printf '%s\n' "$1" > "$DEPLOY/state/update-setting/updates.json"; }
op_policy() { printf '%s\n' "$1" > "$DEPLOY/state/update-policy.json"; }
channel_pub() { # <fast|stable> <id> — the channel points at release <id>, signed
  mkdir -p "$TMP/rel/channel-$1"; cp "$TMP/rel/$2/release.json" "$TMP/rel/channel-$1/release.json"
  echo '{"bundle":"fake"}' > "$TMP/rel/channel-$1/release.json.sigstore.json"; }
fetched() { grep -q "/channel-$1/release.json" "$FAKE/curl_urls" 2>/dev/null; }
fetched_any() { [ -s "$FAKE/curl_urls" ] && grep -q "/release.json" "$FAKE/curl_urls"; }
unattended() { : > "$FAKE/curl_urls"; PATH="$TMP/cosignok:$PATH" run_update --unattended; }
POD_BAD_REASON="the pod's update setting (state/update-setting/updates.json) is not valid"
leaks() { grep -rlF "$1" "$S/out" "$DEPLOY/state/last-update.json" "$DEPLOY/state/events.jsonl" 2>/dev/null; }

setup podfast r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
unattended; rc=$?
[ "$rc" = 0 ] && fetched fast && ! fetched stable && [ "$(cur_id)" = "$R2" ] \
  && ok "podsetting: the pod's channel fast (chosen by its owner) is what the nightly run fetches" || { bad "podfast: rc=$rc urls=$(tr '\n' ' ' < "$FAKE/curl_urls" 2>/dev/null) current=$(cur_id)"; show; }

# stable offers the release the pod runs (a noop), fast a newer one: the exit
# code and the record show which channel the run really followed.
setup podopstable r1; publish "$R1" 0011_old.sql; publish "$R2" 0012_new.sql; channel_pub stable "$R1"; channel_pub fast "$R2"
op_policy '{"channel": "stable", "window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
unattended; rc=$?
[ "$rc" = 0 ] && fetched stable && ! fetched fast && [ "$(cur_id)" = "$R1" ] \
  && [ "$(last status)" = noop ] && [ "$(last to)" = "$R1" ] && [ "$(last reason)" = "already on release $R1" ] \
  && ok "podsetting: the operator's channel stable wins over the pod's fast (exit 0, recorded noop on $R1)" || { bad "podopstable: rc=$rc urls=$(tr '\n' ' ' < "$FAKE/curl_urls" 2>/dev/null) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

# The timer half of the preview hold: the nightly run waits while a lab's
# preview is open (nothing fetched); the same pod with no preview updates.
setup prevtimer r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"; echo "SYNAP_LAB_POD=1" >> "$DEPLOY/.env"
op_policy '{"window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
preview_at "$(ago 600)"
unattended; rc=$?
[ "$rc" = 0 ] && ! fetched_any && [ "$(cur_id)" = "$R1" ] && grep -q "a lab preview is open" "$S/out" \
  && ok "preview: the nightly run waits while a lab's preview is open (nothing fetched)" || { bad "prevtimer: rc=$rc urls=$(tr '\n' ' ' < "$FAKE/curl_urls" 2>/dev/null) current=$(cur_id)"; show; }
rm -f "$DEPLOY/state/lab-preview.json"
unattended; rc=$?
[ "$rc" = 0 ] && fetched fast && [ "$(cur_id)" = "$R2" ] \
  && ok "preview: with the preview reset, the same nightly run updates" || { bad "prevtimer reset: rc=$rc current=$(cur_id)"; show; }

# The operator's `pinned`: before the resolver `jq -r .pinned` = true took the
# boolean AND the string "true"; both still stop the nightly run (fail
# closed). The string "false" does not pin (the control: the run goes ahead).
for p in 'bool|true' 'str|"true"'; do
  setup "podpin-${p%%|*}" r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
  op_policy "{\"pinned\": ${p#*|}, \"window\": \"00:00-00:00\"}"
  pod_setting '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
  unattended; rc=$?
  [ "$rc" = 0 ] && ! fetched_any && grep -q "this pod is pinned" "$S/out" && [ "$(cur_id)" = "$R1" ] \
    && ok "pinned: \"pinned\": ${p#*|} stops the nightly run (nothing fetched, exit 0)" || { bad "podpin-${p%%|*}: rc=$rc urls=$(tr '\n' ' ' < "$FAKE/curl_urls" 2>/dev/null) current=$(cur_id)"; show; }
done
setup podpin-strfalse r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"pinned": "false", "window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
unattended; rc=$?
[ "$rc" = 0 ] && fetched fast && [ "$(cur_id)" = "$R2" ] && ! grep -q "this pod is pinned" "$S/out" \
  && ok "pinned: \"pinned\": \"false\" does not pin (the run installs $R2)" || { bad "podpin-strfalse: rc=$rc current=$(cur_id)"; show; }

setup podbadchan r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":true,"channel":"beta; x","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
unattended; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "$POD_BAD_REASON" ] && ! fetched_any && [ "$(cur_id)" = "$R1" ] \
  && ok "podsetting: a pod channel outside the enum stops the run, recorded with the fixed reason, nothing fetched" || { bad "podbadchan: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
[ -z "$(leaks 'beta; x')" ] && [ -z "$(leaks 'beta')" ] \
  && ok "podsetting: the invalid value appears nowhere (output, last-update.json, events.jsonl)" || bad "podbadchan: the raw value leaked into: $(leaks beta | tr '\n' ' ')"

setup podsymlink r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"window": "00:00-00:00"}'
printf '%s\n' '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"x","canary":"CANARY-7731-SECRET"}' > "$S/elsewhere.json"
mkdir -p "$DEPLOY/state/update-setting"; ln -s "$S/elsewhere.json" "$DEPLOY/state/update-setting/updates.json"
unattended; rc=$?
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "$POD_BAD_REASON" ] && ! fetched_any \
  && ok "podsetting: a symlinked setting file is invalid (root never follows it), recorded with the fixed reason" || { bad "podsymlink: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
[ -z "$(leaks CANARY-7731)" ] && ok "podsetting: the symlink target's content appears nowhere" || bad "podsymlink: canary leaked into: $(leaks CANARY-7731 | tr '\n' ' ')"

# The race: the file is a regular, valid one when the reader tests it, and the
# backend (which owns the folder) swaps in a symlink before the read opens it.
# A `timeout` wrapper plays the swap: the reader's read runs through
# _res_timeout, after its tests. The read must not follow the link
# (O_NOFOLLOW): the run stops on the fixed reason, the target never read.
setup podrace r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":true,"channel":"stable","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
printf '%s\n' '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"x","canary":"CANARY-5519-RACE"}' > "$S/race-target.json"
mkdir -p "$S/racebin"
cat > "$S/racebin/timeout" <<R
#!/usr/bin/env bash
for a in "\$@"; do
  case "\$a" in *update-setting/updates.json) p="\${a#if=}"; rm -f "\$p"; ln -s "$S/race-target.json" "\$p"; echo swapped >> "$S/race-swaps" ;; esac
done
while [[ "\${1:-}" == -* ]]; do shift; done; shift; exec "\$@"
R
chmod +x "$S/racebin/timeout"
: > "$FAKE/curl_urls"; PATH="$S/racebin:$TMP/cosignok:$PATH" run_update --unattended; rc=$?
[ -s "$S/race-swaps" ] && [ -L "$DEPLOY/state/update-setting/updates.json" ] \
  && ok "podrace: the swap happened between the reader's tests and its read (precondition)" || bad "podrace: the wrapper never saw the read (no swap): the case proves nothing"
[ "$rc" != 0 ] && [ "$(last status)" = aborted ] && [ "$(last reason)" = "$POD_BAD_REASON" ] && ! fetched_any && [ "$(cur_id)" = "$R1" ] \
  && ok "podrace: a symlink swapped in after the tests is not followed (O_NOFOLLOW read): fixed reason, nothing fetched" || { bad "podrace: rc=$rc urls=$(tr '\n' ' ' < "$FAKE/curl_urls" 2>/dev/null) record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }
[ -z "$(leaks CANARY-5519)" ] && ok "podrace: the swapped-in target's content appears nowhere" || bad "podrace: canary leaked into: $(leaks CANARY-5519 | tr '\n' ' ')"

setup podbig r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"window": "00:00-00:00"}'
pod_setting "{\"version\":1,\"auto\":true,\"channel\":\"fast\",\"explicit\":true,\"updatedAt\":\"$(printf 'x%.0s' $(seq 1 4200))\"}"
unattended; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "$POD_BAD_REASON" ] && ! fetched_any \
  && ok "podsetting: a setting file over 4 KiB is invalid" || { bad "podbig: rc=$rc record=$(cat "$DEPLOY/state/last-update.json" 2>/dev/null)"; show; }

setup podnotchosen r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
echo "SYNAP_UPDATE_CHANNEL=fast" >> "$DEPLOY/.env"
op_policy '{"window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":false,"channel":"stable","explicit":false,"updatedAt":"2026-12-11T10:00:00Z"}'
unattended; rc=$?
[ "$rc" = 0 ] && fetched fast && ! fetched stable && [ "$(cur_id)" = "$R2" ] \
  && ok "podsetting: a pod whose owner never chose counts for nothing (its auto:false and stable ignored; .env fast)" || { bad "podnotchosen: rc=$rc urls=$(tr '\n' ' ' < "$FAKE/curl_urls" 2>/dev/null) current=$(cur_id)"; show; }

setup podoff r1; publish "$R2" 0012_new.sql; channel_pub fast "$R2"
op_policy '{"window": "00:00-00:00"}'
pod_setting '{"version":1,"auto":false,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}'
unattended; rc=$?
[ "$rc" = 0 ] && ! fetched_any && grep -q "automatic updates are off" "$S/out" && [ "$(cur_id)" = "$R1" ] \
  && ok "podsetting: the owner's auto off (explicit) ⇒ automatic updates are off, nothing fetched" || { bad "podoff: rc=$rc"; show; }

# ── 9d. pg_dump's stderr: TimescaleDB's catalog warnings are not the operator's ─
# A FULL dump of a TimescaleDB database always warns about the circular foreign
# keys of its catalog tables (dumped data-only). After a successful dump only
# OTHER stderr lines reach the operator — the same warning about a table that
# is not TimescaleDB's catalog included; a failed dump shows all of it.
cat > "$TMP/pgdump.err" <<'E'
pg_dump: warning: there are circular foreign-key constraints on this table:
pg_dump: detail: hypertable
pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.
pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.
pg_dump: warning: there are circular foreign-key constraints on this table:
pg_dump: detail: chunk
pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.
pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.
pg_dump: warning: unknown-warning-marker on table public.users
pg_dump: warning: there are circular foreign-key constraints on this table:
pg_dump: detail: orders
pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.
pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.
pg_dump: warning: there are circular foreign-key constraints on this table:
pg_dump: detail: continuous_agg
pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.
pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.
E
setup dumpwarn r1; publish "$R2" 0012_new.sql
FAKE_PG_DUMP_STDERR="$TMP/pgdump.err" run_update --release "$R2"; rc=$?
d="$(ls -d "$DEPLOY"/backups/postgres/*-pre-update 2>/dev/null | head -1)"
[ "$rc" = 0 ] && grep -q "unknown-warning-marker on table public.users" "$S/out" && grep -q "pg_dump: detail: orders" "$S/out" \
  && [ "$(grep -c "circular foreign-key constraints on this table" "$S/out")" = 1 ] && ! grep -qE "detail: (hypertable|chunk|continuous_agg)" "$S/out" \
  && ok "dumpwarn: a successful dump shows the unknown warnings (orders' loop included), not TimescaleDB's catalog ones" || { bad "dumpwarn: rc=$rc"; show; }
[ -n "$d" ] && cmp -s "$d/synap.dump.log" "$TMP/pgdump.err" \
  && ok "dumpwarn: pg_dump's whole stderr is kept beside the dump" || bad "dumpwarn: no full stderr beside the dump: $(ls "$d" 2>/dev/null | tr '\n' ' ')"
setup dumpfail r1; publish "$R2" 0012_new.sql
FAKE_PG_DUMP_STDERR="$TMP/pgdump.err" FAKE_PG_DUMP_FAIL=1 run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && [ "$(last reason)" = "pre-update backup failed" ] && [ "$(grep -c "circular foreign-key constraints on this table" "$S/out")" = 4 ] \
  && grep -q "unknown-warning-marker" "$S/out" && grep -q "pg_dump failed for 'synap'" "$S/out" \
  && ok "dumpfail: a failed dump shows ALL of pg_dump's stderr, then refuses the update" || { bad "dumpfail: rc=$rc reason=$(last reason)"; show; }

# ── 10. channels resolve through channel-<name>/release.json ──────────────────
setup channel r1; publish "$R2" 0012_new.sql
mkdir -p "$TMP/rel/channel-fast"; cp "$TMP/rel/$R2/release.json" "$TMP/rel/channel-fast/release.json"
echo "SYNAP_UPDATE_CHANNEL=fast" >> "$DEPLOY/.env"
run_update; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && ok "channel: bare \`synap update\` follows SYNAP_UPDATE_CHANNEL=fast" || { bad "channel: rc=$rc current=$(cur_id)"; show; }

# ── 11. the console render smoke (incident 10 Dec 2026, H2) ──────────────────
# Before anything changes, the release's console image renders its pages
# against a stub pod in a throwaway container. A page that fails refuses the
# update with nothing to roll back: the previous console keeps serving, and
# the report says what failed and which console serves. A smoke that could not
# run refuses it too, reported as "did not run", never as a broken console.
smokes() { [ -f "$FAKE/smoke_runs" ] && wc -l < "$FAKE/smoke_runs" | tr -d ' ' || echo 0; }
untouched() { # the pod is exactly as it was: release, .env, no backup, no migration, no recreate
  [ "$(cur_id)" = "$R1" ] && cmp -s "$DEPLOY/.env" "$S/env.orig" \
    && ! grep -qE "pg_dump|backend-migrate|force-recreate|up -d" "$FAKE/log"
}
NEW_PA="ghcr.io/synap-core/pod-admin@sha256:$NEW_DIGEST"
OLD_PA="ghcr.io/synap-core/pod-admin@sha256:$(D64 a)"

setup smokepass r1; publish "$R2" 0012_new.sql
run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ "$(envpin SYNAP_IMAGE_POD_ADMIN)" = "$NEW_PA" ] \
  && ok "smokepass: a passing smoke installs the release and its new console" || { bad "smokepass: rc=$rc current=$(cur_id) console=$(envpin SYNAP_IMAGE_POD_ADMIN)"; show; }
[ "$(smokes)" = 1 ] && [ "$(cat "$FAKE/smoke_runs")" = "$NEW_PA" ] \
  && grep -q "^run --rm --name synap-console-smoke $NEW_PA node scripts/ci/pod-admin-smoke.mjs --server apps/pod-admin/server.js$" "$FAKE/log" \
  && ok "smokepass: the smoke ran once, inside the release's console image, by digest" || bad "smokepass: smoke runs: $(cat "$FAKE/smoke_runs" 2>/dev/null)"
p=$(grep -n "^pull " "$FAKE/log" | tail -1 | cut -d: -f1); k=$(grep -n "^run --rm --name synap-console-smoke " "$FAKE/log" | head -1 | cut -d: -f1)
b=$(grep -n "pg_dump" "$FAKE/log" | head -1 | cut -d: -f1)
[ -n "$p" ] && [ -n "$k" ] && [ -n "$b" ] && [ "$p" -lt "$k" ] && [ "$k" -lt "$b" ] \
  && grep "^run --rm --name synap-console-smoke " "$FAKE/phase-log" | head -1 | grep -q 'phase=smoke safe=1' \
  && ok "smokepass: order is pull → smoke → backup, in phase 'smoke', safe (nothing changed yet)" || bad "smokepass: order pull=$p smoke=$k backup=$b; $(grep '^run --rm --name synap-console-smoke ' "$FAKE/phase-log" | head -1)"
grep -q "console render smoke passed (All 6 pages as expected" "$S/out" && ok "smokepass: the pass is reported" || bad "smokepass: no pass line"

setup smokefail r1; publish "$R2" 0012_new.sql
FAKE_SMOKE=fail run_update --release "$R2"; rc=$?
[ "$rc" != 0 ] && untouched && [ "$(smokes)" = 1 ] \
  && ok "smokefail: a page that fails refuses the release before anything changed (rc=$rc, still $R1, .env unchanged, no backup, no recreate)" || { bad "smokefail: rc=$rc current=$(cur_id)"; show; }
[ "$(last status)" = aborted ] && case "$(last reason)" in "the new console failed its render smoke: ✗ GET /home (signed in): status 500"*) true ;; *) false ;; esac \
  && notified aborted && ok "smokefail: recorded aborted, the reason names the failed page" || bad "smokefail: status=$(last status) reason=$(last reason)"
grep -q "console FAILED its render smoke" "$S/out" && grep -q "✗ GET /home (signed in): status 500" "$S/out" && grep -q "    status 500" "$S/out" \
  && ! grep -q "ReferenceError" "$S/out" \
  && ok "smokefail: the smoke's own failure lines are printed (the console log stays in the smoke log)" || { bad "smokefail: failure lines not printed"; show; }
grep -q "Nothing was changed: the pod keeps serving $R1; its console: $OLD_PA (healthy)" "$S/out" \
  && grep -q "ReferenceError" "$DEPLOY/state/update/console-smoke.log" \
  && ok "smokefail: says the previous console still serves, re-checked (image + health), and where the whole output is" || { bad "smokefail: no 'still serving' line"; show; }

for how in nostart nomodule daemon; do
  setup "smokenotrun-$how" r1; publish "$R2" 0012_new.sql
  FAKE_SMOKE="$how" run_update --release "$R2"; rc=$?
  [ "$rc" != 0 ] && untouched && [ "$(last status)" = aborted ] \
    && case "$(last reason)" in "console render smoke did not run: exit "*) true ;; *) false ;; esac \
    && grep -q "the console render smoke did not run (exit" "$S/out" && ! grep -q "FAILED its render smoke" "$S/out" \
    && grep -q "synap update --release $R2 --no-smoke" "$S/out" \
    && ok "smokenotrun-$how: a smoke that could not run changes nothing and says 'did not run', never 'failed' ($(last reason | cut -c1-90))" \
    || { bad "smokenotrun-$how: rc=$rc status=$(last status) reason=$(last reason)"; show; }
done
if command -v timeout >/dev/null 2>&1; then
  setup smokehang r1; publish "$R2" 0012_new.sql
  FAKE_SMOKE=hang SYNAP_CONSOLE_SMOKE_TIMEOUT_SEC=1 run_update --release "$R2"; rc=$?
  [ "$rc" != 0 ] && untouched && [ "$(last reason)" = "console render smoke did not run: no verdict within 1 s (SYNAP_CONSOLE_SMOKE_TIMEOUT_SEC)" ] \
    && grep -q "^rm -f synap-console-smoke$" "$FAKE/log" \
    && ok "smokehang: a smoke with no verdict in time is 'did not run', and its container is removed" || { bad "smokehang: rc=$rc reason=$(last reason)"; show; }
fi

# --no-smoke rides the environment through the handoff to the release's own
# engine (a bundle): with a failing smoke, the release is installed anyway.
setup smokeoff r1; publish "$R2" 0012_new.sql bundle
FAKE_SMOKE=fail run_update --release "$R2" --no-smoke; rc=$?
[ "$rc" = 0 ] && [ "$(cur_id)" = "$R2" ] && [ "$(smokes)" = 0 ] && grep -q "Handing the rest of the update" "$S/out" \
  && grep -q "console render smoke OFF" "$S/out" \
  && ok "smokeoff: --no-smoke installs without the smoke, through the handoff, and warns" || { bad "smokeoff: rc=$rc current=$(cur_id) smokes=$(smokes)"; show; }

# The console image is unchanged: it already serves the pod, nothing to check.
setup smokesame r1; publish "$R2" 0012_new.sql
jq --arg pa "$NEW_PA" '.images.SYNAP_IMAGE_POD_ADMIN = $pa' "$DEPLOY/state/current-release.json" > "$S/cr" && mv "$S/cr" "$DEPLOY/state/current-release.json"
FAKE_SMOKE=fail run_update --release "$R2"; rc=$?
[ "$rc" = 0 ] && [ "$(smokes)" = 0 ] && grep -q "console image unchanged" "$S/out" \
  && ok "smokesame: an unchanged console image is not smoked again" || { bad "smokesame: rc=$rc smokes=$(smokes)"; show; }

exit $fail
