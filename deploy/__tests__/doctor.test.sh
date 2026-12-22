#!/usr/bin/env bash
# `synap doctor` (update-door plan P3): read-only, one finding per problem,
# non-zero exit on any finding, `--json` for machines.
#
# Daemon-free: the REAL `synap` in a throwaway git checkout, with a fake
# `docker` that plays either a HEALTHY pod or the DRIFTED shape the team pod
# had on 2026-10-04 (stray `deploy` project, local compose edit, runtime keys
# in .env, no release record match, hand override, no off-host backups,
# in-layer postgres). Asserts every check fires on its own fixture, stays
# quiet on the healthy one, and that doctor never ran a mutating command.
#
# Heal checks (W6-HEAL N4): the update-lock holder + age (a fake /proc/locks
# via SYNAP_PROC_LOCKS, so it is deterministic on Linux and macOS), Docker's
# health verdict + restart counts per container, and the kratos.yml shape
# (kratos_config_errors; its own table is in kratos-config-check.test.sh).
#
# Not covered: the HTTP probe of PUBLIC_URL (SYNAP_DOCTOR_PROBE=0 here — it
# needs a network). Disk uses the host's real df with the threshold forced
# (SYNAP_DOCTOR_MIN_FREE_PCT) — 0 elsewhere so a full dev disk cannot redden it.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }

SHA="$(printf 'b%.0s' $(seq 1 40))"
REPO="$TMP/repo"; DEPLOY="$REPO/deploy"
mkdir -p "$TMP/bin" "$DEPLOY/state" "$DEPLOY/backups/postgres"
cp "$HERE/synap" "$REPO/synap"
cp "$HERE/deploy/ensure-ory-databases.sh" "$HERE/deploy/pgdata-safety.sh" "$HERE/deploy/update-lock.sh" \
   "$HERE/deploy/env-config.sh" "$HERE/deploy/env.schema" "$HERE/deploy/docker-compose.yml" "$DEPLOY/"
# the unit templates (section 13 installs them into a fake systemd)
cp "$HERE/deploy/archive-limits.sh" "$DEPLOY/"; cp -R "$HERE/deploy/systemd" "$DEPLOY/systemd"
printf 'deploy/.env\ndeploy/.env.bak.*\ndeploy/state/\ndeploy/backups/\n' > "$REPO/.gitignore"
git -C "$REPO" init -q && git -C "$REPO" add -A && git -C "$REPO" -c user.email=t@t -c user.name=t commit -qm init

healthy_env() {
  cat > "$DEPLOY/.env" <<E
DOMAIN=pod.example.com
PUBLIC_URL=https://pod.example.com
COMPOSE_PROJECT_NAME=synap-backend
POSTGRES_PASSWORD=pgpass
JWT_SECRET=jwtsecret
KRATOS_SECRETS_COOKIE=cookie
BACKUP_REPOSITORY=/srv/restic
SYNAP_RELEASE_ID=main-bbbbbbb
SYNAP_IMAGE_BACKEND=ghcr.io/synap-core/backend@sha256:new
POSTGRES_TUNE_MEMORY=8192MB
E
  chmod 600 "$DEPLOY/.env"
  mkdir -p "$DEPLOY/state/backup"; echo pw > "$DEPLOY/state/backup/restic-password"
  jq -n --arg sha "$SHA" '{schema:1,id:"main-bbbbbbb",gitSha:$sha,images:{SYNAP_IMAGE_BACKEND:"ghcr.io/synap-core/backend@sha256:new"}}' > "$DEPLOY/state/current-release.json"
  rm -rf "$DEPLOY/backups/postgres"; mkdir -p "$DEPLOY/backups/postgres/20261004T100000Z-auto"
  rm -f "$DEPLOY/docker-compose.override.yml"
  rm -rf "$DEPLOY/state/update.lock" "$DEPLOY/state/update.lock.d"
  mkdir -p "$REPO/kratos"
  cat > "$REPO/kratos/kratos.yml" <<'K'
version: v1.3.1
serve:
  public:
    base_url: https://pod.example.com/.ory/kratos/public/
selfservice:
  methods:
    password:
      enabled: true
      config: {}
    oidc:
      enabled: true
      config:
        providers:
          - id: cp
            provider: generic
            issuer_url: https://api.synap.live
            client_id: pod:example.com
            client_secret: s3cret
            scope:
              - openid
K
  export FAKE_CONTAINERS="backend|running|healthy|0
kratos|running|healthy|0
postgres|running|healthy|0
backend-migrate|exited|none|0"
}

# Fake docker: FAKE_POD=healthy|drifted
cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "ps -a --filter label=com.docker.compose.service=postgres"*)
    echo "synap-backend|$FAKE_DEPLOY"
    [ "$FAKE_POD" = drifted ] && echo "deploy|$FAKE_DEPLOY" ;;
  "compose ls -a --format json")
    if [ "$FAKE_POD" = drifted ]; then
      printf '[{"Name":"synap-backend","Status":"running(12)","ConfigFiles":"%s/docker-compose.yml"},{"Name":"deploy","Status":"running(1)","ConfigFiles":"%s/docker-compose.yml"},{"Name":"eve","Status":"running(3)","ConfigFiles":"/opt/eve/docker-compose.yml"}]\n' "$FAKE_DEPLOY" "$FAKE_DEPLOY"
    else
      printf '[{"Name":"synap-backend","Status":"running(12)","ConfigFiles":"%s/docker-compose.yml"},{"Name":"eve","Status":"running(3)","ConfigFiles":"/opt/eve/docker-compose.yml"}]\n' "$FAKE_DEPLOY"
    fi ;;
  "compose ps -q --status running backend") echo becid ;;
  "inspect -f {{.Image}} becid") [ "$FAKE_POD" = drifted ] && echo sha256:oldlocal || echo sha256:newimg ;;
  "image inspect -f {{.Id}} ghcr.io/synap-core/backend@sha256:new") echo sha256:newimg ;;
  "exec becid node -e "*) printf '{"buildStamp":"%s"}' "$FAKE_STAMP" ;;
  "compose ps -a -q postgres") echo pgcid ;;
  "compose ps -q --status running postgres") [ -n "${FAKE_TSDB:-}" ] && echo pgcid ;;
  "exec pgcid psql"*"where datallowconn and not datistemplate"*) printf '%s\n' postgres synap ;;
  "exec pgcid psql -U synap -d synap "*"timescaledb_information.job_stats"*)
    [ "${FAKE_TSDB_JOBS:-}" = unreadable ] && exit 2; [ -n "${FAKE_TSDB_JOBS:-}" ] && printf '%s\n' "$FAKE_TSDB_JOBS" ;;
  "exec pgcid psql -U synap -d synap "*"extname = 'timescaledb'"*) [ "$FAKE_TSDB" = unreadable ] && exit 2; echo 2.26.4 ;;
  "exec pgcid psql"*"from pg_config where name = 'PKGLIBDIR'"*) echo /usr/lib/postgresql/15/lib ;;
  "exec pgcid psql"*"current_setting('shared_buffers')"*) [ "${FAKE_PG_SB_MB:-}" = unreadable ] && exit 2; echo "${FAKE_PG_SB_MB:-2048}" ;;
  "exec pgcid sh -c ls '/usr/lib/postgresql/15/lib'") for v in $FAKE_TSDB_LIBS; do echo "timescaledb-$v.so"; done ;;
  *"{{range .Config.Env}}"*) echo PGDATA=/home/postgres/pgdata/data ;;
  *"{{range .Mounts}}"*) [ "$FAKE_POD" = drifted ] && echo /var/lib/other || echo /home/postgres/pgdata ;;
  "compose ps -a -q") [ -n "$FAKE_CONTAINERS" ] && echo "$FAKE_CONTAINERS" | awk -F'|' '{print "cid-" $1}' ;;
  "inspect -f {{index .Config.Labels"*) echo "$FAKE_CONTAINERS" ;;
esac
exit 0
D
chmod +x "$TMP/bin/docker"
export FAKE_LOG="$TMP/log" FAKE_DEPLOY="$DEPLOY" FAKE_STAMP="$SHA"

doctor() { # <healthy|drifted> [args]
  local pod="$1"; shift
  : > "$FAKE_LOG"
  ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_SYSTEMD_RUN_DIR="${SYSD_RUN:-$TMP/no-systemd}" SYNAP_SYSTEMD_DIR="$TMP/units" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_DOCTOR_PROBE=0 SYNAP_PROC_LOCKS="${PROC_LOCKS:-$TMP/no-proc-locks}" SYNAP_DOCTOR_MIN_FREE_PCT="${MIN_FREE:-0}" FAKE_POD="$pod" bash "$REPO/synap" doctor "$@" ) >"$TMP/out" 2>"$TMP/err"
}
finding() { jq -e --arg c "$1" --arg re "$2" '[.findings[] | select(.check == $c and (.message | test($re)))] | length > 0' "$TMP/out" >/dev/null 2>&1; }
state_sum() { (cd "$DEPLOY" && find . -type f ! -path './state/update.lock*' -exec cksum {} + | sort; cd "$REPO" && git status --porcelain) | cksum; }

# ── 1. a healthy pod: exit 0, no findings, every check reported ──────────────
healthy_env
doctor healthy; rc=$?
[ "$rc" = 0 ] && ok "healthy pod: exit 0" || bad "healthy pod exit $rc: $(cat "$TMP/out" "$TMP/err")"
grep -q "No findings" "$TMP/out" && ok "healthy pod: 'No findings'" || bad "healthy text: $(cat "$TMP/out")"
doctor healthy --json; rc=$?
[ "$rc" = 0 ] && [ "$(jq -r .ok "$TMP/out")" = true ] && [ "$(jq '.findings|length' "$TMP/out")" = 0 ] && ok "healthy --json: ok:true, 0 findings" || bad "healthy json (rc=$rc): $(cat "$TMP/out" "$TMP/err")"
for c in env project checkout release override backup pgdata lock containers kratos heal; do
  jq -e --arg c "$c" '[.checks[] | select(.check == $c and .severity == "ok")] | length > 0' "$TMP/out" >/dev/null && : || bad "healthy: check '$c' did not report ok"
done
ok "healthy: env, project, checkout, release, override, backup, pgdata, lock, containers, kratos all report ok"

# ── 2. the drifted pod: every check fires ────────────────────────────────────
healthy_env
printf 'NODE_VERSION=20\nPATH=/usr/bin\n' >> "$DEPLOY/.env"
sed -i.x '/^BACKUP_REPOSITORY=/d' "$DEPLOY/.env" && rm -f "$DEPLOY/.env.x"
chmod 644 "$DEPLOY/.env"
echo "# local edit" >> "$DEPLOY/docker-compose.yml"
printf 'services:\n  backend:\n    environment:\n      X: 1\n' > "$DEPLOY/docker-compose.override.yml"
rm -rf "$DEPLOY/backups/postgres"/*; echo "0 users" > "$DEPLOY/backups/postgres/.alarm"
sum_before="$(state_sum)"; touch "$TMP/marker"; sleep 1
doctor drifted --json; rc=$?
[ "$rc" != 0 ] && [ "$(jq -r .ok "$TMP/out")" = false ] && ok "drifted pod: non-zero exit, ok:false" || bad "drifted (rc=$rc): $(cat "$TMP/out" "$TMP/err")"
finding env "NODE_VERSION: unknown key"          && ok "finds a runtime key (NODE_VERSION) in .env"   || bad "env: NODE_VERSION not reported"
finding env "PATH: unknown key"                  && ok "finds PATH in .env"                           || bad "env: PATH not reported"
finding env "readable by every local user"       && ok "finds a world-readable .env"                  || bad "env: mode not reported"
finding project "other compose project.*deploy" && ok "finds the stray 'deploy' compose project"     || bad "project: stray project not reported: $(jq -c .findings "$TMP/out")"

finding checkout "docker-compose.yml"            && ok "finds the locally modified compose file"      || bad "checkout: local edit not reported"
finding release "running backend image"          && ok "finds the running image ≠ the release record" || bad "release: image drift not reported"
finding override "no eve-managed marker"         && ok "finds an unmanaged override"                  || bad "override: not reported"
finding backup "no off-host backup"              && ok "finds 'no off-host repository'"               || bad "backup: repository not reported"
finding backup "ALERT alarm"                     && ok "finds a backup alarm"                         || bad "backup: alarm not reported"
finding backup "no hourly database dump"         && ok "finds 'no dump'"                              || bad "backup: missing dump not reported"
finding pgdata "writable layer"                  && ok "finds the in-layer postgres cluster"          || bad "pgdata: legacy layout not reported"
jq -e '.findings | length >= 10' "$TMP/out" >/dev/null && ok "every finding is listed ($(jq '.findings|length' "$TMP/out"))" || bad "too few findings"

# ── 3. read-only ──────────────────────────────────────────────────────────────
grep -E "compose (.* )?(up|run|create|down|rm|stop|start|restart|pull|build)( |$)|^(rm|stop|kill|pull|tag|rmi|run|volume|system|image prune|network rm)" "$FAKE_LOG" \
  && bad "doctor ran a mutating docker command" || ok "doctor ran no mutating docker command ($(wc -l < "$FAKE_LOG" | tr -d ' ') read calls)"
touched="$(find "$REPO" -newer "$TMP/marker" -type f ! -path '*/.git/*' ! -name 'update.lock*' 2>/dev/null)"
[ "$(state_sum)" = "$sum_before" ] && [ -z "$touched" ] && ok "doctor created or changed no file in the deploy dir or the checkout" || bad "doctor wrote: ${touched:-content changed}"

# ── 4. buildStamp drift with the right image ─────────────────────────────────
healthy_env; git -C "$REPO" show HEAD:deploy/docker-compose.yml > "$DEPLOY/docker-compose.yml"
FAKE_STAMP="$(printf 'a%.0s' $(seq 1 40))" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding release "buildStamp aaaaaaaaaaaa" && ok "finds buildStamp ≠ release gitSha" || bad "buildStamp drift (rc=$rc): $(jq -c .findings "$TMP/out")"

# ── 5. no release record / two unpinned owners (doctor is exempt from the refusal) ──
healthy_env; rm -f "$DEPLOY/state/current-release.json"; sed -i.x '/^COMPOSE_PROJECT_NAME=/d' "$DEPLOY/.env" && rm -f "$DEPLOY/.env.x"
doctor drifted --json; rc=$?
[ "$rc" != 0 ] && finding release "no state/current-release.json" && ok "finds a pod with no release record" || bad "no release record: $(cat "$TMP/out" "$TMP/err" | head -5)"
finding project "each own a postgres container" && ok "doctor still runs (and reports) when two projects own postgres" || bad "conflict: $(cat "$TMP/out" "$TMP/err" | head -5)"
healthy_env; sed -i.x '/^COMPOSE_PROJECT_NAME=/d' "$DEPLOY/.env" && rm -f "$DEPLOY/.env.x"
doctor healthy --json
finding project "not pinned" && ok "finds an unpinned COMPOSE_PROJECT_NAME" || bad "pin: $(jq -c .findings "$TMP/out")"

# ── 6. disk below the threshold is a finding (the host's real df; threshold forced)
healthy_env; MIN_FREE=101 doctor healthy --json
finding disk "free on" && ok "low disk is a finding" || bad "disk: $(jq -c .findings "$TMP/out")"

# ── 7. Eve-managed override without an edge pin ──────────────────────────────
healthy_env; printf '# eve-managed: loopback\nservices:\n  backend:\n    ports: ["127.0.0.1:4000:4000"]\n' > "$DEPLOY/docker-compose.override.yml"
doctor healthy --json
finding override "SYNAP_EDGE is not pinned" && ok "Eve override without SYNAP_EDGE is a finding" || bad "eve override: $(jq -c .findings "$TMP/out")"
echo "SYNAP_EDGE=traefik" >> "$DEPLOY/.env"
doctor healthy --json; [ $? = 0 ] && ok "…and pinned SYNAP_EDGE=traefik clears it" || bad "edge pin not honoured: $(jq -c .findings "$TMP/out")"
# ── 8. update lock: holder + age (W6-HEAL N4) ─────────────────────────────────
iso_ago() { local t=$(( $(date +%s) - $1 )); date -u -d "@$t" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$t" +%Y-%m-%dT%H:%M:%SZ; }
ino_of() { stat -c %i "$1" 2>/dev/null || stat -f %i "$1"; }
healthy_env; echo "update pid=4242 since=$(iso_ago 10800)" > "$DEPLOY/state/update.lock"
printf '1: FLOCK  ADVISORY  WRITE 4242 fd:01:%s 0 EOF\n' "$(ino_of "$DEPLOY/state/update.lock")" > "$TMP/locks"
PROC_LOCKS="$TMP/locks" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding lock "held for 3h0m by pid 4242" && ok "a flock held 3 h (per /proc/locks) is a finding with the holder pid" || bad "lock age: rc=$rc $(jq -c .findings "$TMP/out")"
finding lock "another PID namespace" && bad "same pid flagged as a namespace mismatch" || ok "holder pid = owner text pid: no namespace finding"
printf '1: FLOCK  ADVISORY  WRITE 777 fd:01:%s 0 EOF\n' "$(ino_of "$DEPLOY/state/update.lock")" > "$TMP/locks"
PROC_LOCKS="$TMP/locks" doctor healthy --json
finding lock "held by pid 777 but its owner text names pid 4242" && ok "a holder the owner text does not name is reported (PID namespace)" || bad "namespace: $(jq -c .findings "$TMP/out")"
printf '1: FLOCK  ADVISORY  WRITE 4242 fd:01:999999999 0 EOF\n' > "$TMP/locks"
PROC_LOCKS="$TMP/locks" doctor healthy --json; rc=$?
[ "$rc" = 0 ] && jq -e '[.checks[] | select(.check == "lock" and .severity == "ok" and (.message | test("free \\(last holder: update pid=4242")))] | length == 1' "$TMP/out" >/dev/null \
  && ok "an old owner text with no kernel holder is 'free', not a finding" || bad "free lock: rc=$rc $(jq -c '[.checks[]|select(.check=="lock")]' "$TMP/out")"
echo "update pid=4242 since=$(iso_ago 600)" > "$DEPLOY/state/update.lock"
printf '1: FLOCK  ADVISORY  WRITE 4242 fd:01:%s 0 EOF\n' "$(ino_of "$DEPLOY/state/update.lock")" > "$TMP/locks"
PROC_LOCKS="$TMP/locks" doctor healthy --json; rc=$?
[ "$rc" = 0 ] && jq -e '[.checks[] | select(.check == "lock" and .severity == "info" and (.message | test("operation is running")))] | length == 1' "$TMP/out" >/dev/null \
  && ok "a 10-minute holder is info, not a finding" || bad "fresh holder: rc=$rc $(jq -c '[.checks[]|select(.check=="lock")]' "$TMP/out")"
healthy_env; sh -c 'exit 0' & dead=$!; wait "$dead"
mkdir -p "$DEPLOY/state/update.lock.d"; echo "update pid=$dead since=$(iso_ago 60)" > "$DEPLOY/state/update.lock.d/owner"
doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding lock "stale mkdir update lock" && ok "a mkdir lock whose holder pid is dead is a finding" || bad "stale mkdir: rc=$rc $(jq -c .findings "$TMP/out")"
[ -d "$DEPLOY/state/update.lock.d" ] && ok "…and doctor left it in place (read-only)" || bad "doctor removed the stale lock"
sleep 30 & live=$!
echo "update pid=$live since=$(iso_ago 60)" > "$DEPLOY/state/update.lock.d/owner"
doctor healthy --json; rc=$?
[ "$rc" = 0 ] && ! finding lock "." && ok "a live mkdir holder (no /proc/locks) is not a finding" || bad "live mkdir: rc=$rc $(jq -c .findings "$TMP/out")"
kill "$live" 2>/dev/null; wait "$live" 2>/dev/null

# ── 9. containers: Docker health + restart counts ─────────────────────────────
healthy_env; FAKE_CONTAINERS="backend|running|healthy|0
kratos|restarting|starting|14
pod-admin|running|unhealthy|2
realtime|running|healthy|6" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding containers "kratos is crash-looping \\(restarting, 14 restarts\\)" && ok "a restarting container is a crash-loop finding" || bad "crash-loop: rc=$rc $(jq -c .findings "$TMP/out")"
finding containers "pod-admin is unhealthy \\(2 restarts\\)" && ok "an unhealthy running container is a finding" || bad "unhealthy: $(jq -c .findings "$TMP/out")"
finding containers "realtime has restarted 6 times" && ok "≥ 5 restarts is a finding" || bad "restarts: $(jq -c .findings "$TMP/out")"
jq -e '[.checks[] | select(.check == "containers" and (.message | test("restart counts: kratos=14, pod-admin=2, realtime=6")))] | length == 1' "$TMP/out" >/dev/null \
  && ok "restart counts are listed" || bad "restart counts: $(jq -c '[.checks[]|select(.check=="containers")]' "$TMP/out")"

# ── 10. kratos.yml: the rendered-log-line incident is a finding ────────────────
healthy_env; sed -i.x 's|client_id: pod:example.com|client_id: {"level":30,"msg":"loaded config"}|' "$REPO/kratos/kratos.yml" && rm -f "$REPO/kratos/kratos.yml.x"
doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding kratos "client_id is not a plain string" && ok "a JSON log line rendered into client_id is a kratos finding" || bad "kratos: rc=$rc $(jq -c .findings "$TMP/out")"
healthy_env; rm -f "$REPO/kratos/kratos.yml"
doctor healthy --json
finding kratos "missing or empty" && ok "a missing kratos.yml is a finding" || bad "kratos missing: $(jq -c .findings "$TMP/out")"
grep -E "compose (.* )?(up|run|create|down|rm|stop|start|restart|pull|build)( |$)|^(rm|stop|kill|pull|tag|rmi|run|volume|system|image prune|network rm)" "$FAKE_LOG" \
  && bad "the heal checks ran a mutating docker command" || ok "the heal checks ran no mutating docker command"

# ── 11. self-heal (W7-HOST): heal markers, update headroom, units ───────────
healthy_env; mkdir -p "$DEPLOY/state/heal"
date +%s > "$DEPLOY/state/heal/exhausted-kratos"; date +%s > "$DEPLOY/state/heal/alert-postgres"
doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding heal "heal stopped restarting kratos" && ok "heal: a used-up restart budget is a finding" || bad "heal exhausted: rc=$rc $(jq -c .findings "$TMP/out")"
finding heal "postgres has been unhealthy since" && ok "heal: an alert-only service (postgres) is a finding" || bad "heal alert: $(jq -c .findings "$TMP/out")"
rm -rf "$DEPLOY/state/heal"
SYNAP_UPDATE_MIN_FREE_MB=999999999 doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding disk "the next update needs at least 999999999 MB" && ok "disk: free space below the update floor is a finding" || bad "disk floor: rc=$rc $(jq -c .findings "$TMP/out")"
doctor healthy --json
jq -e '[.checks[] | select(.check == "disk" and .severity == "ok" and (.message | test("update headroom")))] | length == 1' "$TMP/out" >/dev/null \
  && ok "disk: headroom vs the update floor reported ok on a roomy disk" || bad "disk headroom ok missing: $(jq -c .checks "$TMP/out")"
jq -e '[.checks[] | select(.check == "units")] | length >= 1' "$TMP/out" >/dev/null && ok "units: reported (no systemd here: info)" || bad "units check missing"
mkdir -p "$DEPLOY/state/clean"; echo '{}' > "$DEPLOY/state/clean/request.json"; touch -t 202601010000 "$DEPLOY/state/clean/request.json"
doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding units "clean request .* waited over 10 min in state/clean/request.json" \
  && ok "units: a clean request the host never took (10+ min) is a finding" || bad "units clean request: rc=$rc $(jq -c .findings "$TMP/out")"
rm -rf "$DEPLOY/state/clean"
grep -E "compose (.* )?(up|run|create|down|rm|stop|start|restart|pull|build)( |$)|^(rm|stop|kill|pull|tag|rmi|run|volume|system|image prune|network rm)" "$FAKE_LOG" \
  && bad "the self-heal checks ran a mutating docker command" || ok "the self-heal checks ran no mutating docker command"

# ── 12. TimescaleDB: a database behind its image's newest library is a NOTICE ─
# (it keeps working; the update path is a maintenance-window runbook), an
# unreadable version is a finding, and both read the RUNNING container only.
healthy_env
FAKE_TSDB=behind FAKE_TSDB_LIBS="2.25.0 2.26.4 2.28.3" doctor healthy --json; rc=$?
[ "$rc" = 0 ] && jq -e '[.checks[] | select(.check == "timescaledb" and .severity == "info" and (.message | test("database .synap. runs TimescaleDB 2.26.4; the postgres image ships up to 2.28.3")))] | length == 1' "$TMP/out" >/dev/null \
  && ok "timescaledb: an extension behind the image is an info notice naming both versions, not a finding" || bad "timescaledb behind (rc=$rc): $(jq -c '[.checks[] | select(.check == "timescaledb")]' "$TMP/out")"
grep -q "^exec pgcid sh -c ls '/usr/lib/postgresql/15/lib'" "$FAKE_LOG" && ! grep -qE "^(run|create)( |$)" "$FAKE_LOG" \
  && ok "timescaledb: read from the running postgres (docker exec), no container started" || bad "timescaledb: libraries not read by exec, or a container was started: $(grep -E '^(run|create|exec pgcid sh)' "$FAKE_LOG")"
FAKE_TSDB=current FAKE_TSDB_LIBS="2.25.0 2.26.4" doctor healthy --json; rc=$?
[ "$rc" = 0 ] && jq -e '[.checks[] | select(.check == "timescaledb" and .severity == "ok")] | length == 1' "$TMP/out" >/dev/null \
  && ok "timescaledb: on the image's newest library → ok" || bad "timescaledb current (rc=$rc): $(jq -c '[.checks[] | select(.check == "timescaledb")]' "$TMP/out")"
FAKE_TSDB=unreadable FAKE_TSDB_LIBS="2.26.4" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding timescaledb "could not read" && ok "timescaledb: an unreadable extension version is a finding (never 'ok')" || bad "timescaledb unreadable (rc=$rc): $(jq -c '[.checks[] | select(.check == "timescaledb")]' "$TMP/out")"

# ── 12b. TimescaleDB background jobs: a job whose last run failed is a FINDING
# (the founder's pod: compression failed every run for three weeks, unseen);
# none failing is ok; an unreadable job state is a finding too, never "ok".
FAKE_TSDB=current FAKE_TSDB_LIBS="2.26.4" FAKE_TSDB_JOBS="1000|policy_compression|2026-11-20 15:23 UTC|cannot drop portal \"\" while it is being set up" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding timescaledb-jobs "job 1000 \\(policy_compression\\) failed its last run; last success: 2026-11-20 15:23 UTC; last error: cannot drop portal" \
  && finding timescaledb-jobs "timescaledb-update.md" \
  && ok "timescaledb-jobs: a failing background job is a finding naming the job, its last success, its error and the runbook" || bad "timescaledb-jobs failing (rc=$rc): $(jq -c '[.checks[] | select(.check == "timescaledb-jobs")]' "$TMP/out")"
FAKE_TSDB=current FAKE_TSDB_LIBS="2.26.4" doctor healthy --json; rc=$?
[ "$rc" = 0 ] && jq -e '[.checks[] | select(.check == "timescaledb-jobs" and .severity == "ok")] | length == 1' "$TMP/out" >/dev/null \
  && ok "timescaledb-jobs: no failing job → ok" || bad "timescaledb-jobs none (rc=$rc): $(jq -c '[.checks[] | select(.check == "timescaledb-jobs")]' "$TMP/out")"
FAKE_TSDB=current FAKE_TSDB_LIBS="2.26.4" FAKE_TSDB_JOBS=unreadable doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding timescaledb-jobs "could not read" \
  && ok "timescaledb-jobs: an unreadable job state is a finding (never 'ok')" || bad "timescaledb-jobs unreadable (rc=$rc): $(jq -c '[.checks[] | select(.check == "timescaledb-jobs")]' "$TMP/out")"

# ── 13. Postgres sized for this pod (synap _pg_oversized): shared_buffers over
# half of POSTGRES_TUNE_MEMORY is a finding naming `synap tune-postgres`; an
# unreadable size is a finding too, never "ok".
FAKE_TSDB=current FAKE_TSDB_LIBS="2.26.4" doctor healthy --json; rc=$?
[ "$rc" = 0 ] && jq -e '[.checks[] | select(.check == "postgres-size" and .severity == "ok")] | length == 1' "$TMP/out" >/dev/null \
  && ok "postgres-size: 2 GB of shared_buffers on an 8 GB share → ok" || bad "postgres-size fits (rc=$rc): $(jq -c '[.checks[] | select(.check == "postgres-size")]' "$TMP/out")"
FAKE_PG_SB_MB=15872 FAKE_TSDB=current FAKE_TSDB_LIBS="2.26.4" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding postgres-size "shared_buffers is 15872MB.*synap tune-postgres" && ok "postgres-size: 15.5 GB on an 8 GB share is a finding naming synap tune-postgres" || bad "postgres-size oversized (rc=$rc): $(jq -c '[.checks[] | select(.check == "postgres-size")]' "$TMP/out")"
FAKE_PG_SB_MB=unreadable FAKE_TSDB=current FAKE_TSDB_LIBS="2.26.4" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding postgres-size "could not compare" && ok "postgres-size: an unreadable size is a finding (never 'ok')" || bad "postgres-size unreadable (rc=$rc): $(jq -c '[.checks[] | select(.check == "postgres-size")]' "$TMP/out")"
# ── 14. automatic updates: the units line names who decided; auto on with the
# timer off is a finding (founder, 11 Dec 2026, options A+C) ────────────────
healthy_env
mkdir -p "$TMP/run-systemd" "$TMP/units" "$TMP/sysd"
cat > "$TMP/bin/systemctl" <<'S'
#!/usr/bin/env bash
case "$1" in
  is-enabled) s="$(cat "$FAKE_SYSD/unit-$2" 2>/dev/null || echo enabled)"; echo "$s"; [ "$s" = enabled ] ;;
  is-active) echo active ;;
  *) exit 0 ;;
esac
S
chmod +x "$TMP/bin/systemctl"; export FAKE_SYSD="$TMP/sysd"
( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_SYSTEMD_RUN_DIR="$TMP/run-systemd" SYNAP_SYSTEMD_DIR="$TMP/units" SYNAP_DEPLOY_DIR="$DEPLOY" bash "$REPO/synap" units install ) >"$TMP/units.out" 2>&1 \
  || bad "doctor units: install failed: $(tail -2 "$TMP/units.out")"
units_line() { jq -r '[.checks[] | select(.check == "units" and .severity == "ok")][0].message // ""' "$TMP/out"; }
echo disabled > "$TMP/sysd/unit-synap-update.timer"; rm -f "$DEPLOY/state/update-policy.json" "$DEPLOY/state/update-setting/updates.json"
# The pod's default is auto on (founder, 21 Dec 2026): heal turns the timer
# on, so a default-on pod whose timer is still off is a finding too.
SYSD_RUN="$TMP/run-systemd" doctor healthy --json; rc=$?
units_line | grep -q "automatic updates off (timer disabled)" && units_line | grep -q "the pod's update setting is not applied here yet" \
  && [ "$rc" != 0 ] && finding units "automatic updates are on \\(auto true by default: .*\\) but synap-update.timer is disabled: heal turns it on within 2 min" \
  && ok "units: no pod setting file (default on), timer off: says the setting is not applied here yet, a finding naming heal" || bad "units default/no file: rc=$rc $(units_line) $(jq -c .findings "$TMP/out")"
mkdir -p "$DEPLOY/state/update-setting"
echo '{"version":1,"auto":true,"channel":"stable","explicit":false,"updatedAt":"2026-12-11T10:00:00Z"}' > "$DEPLOY/state/update-setting/updates.json"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json; rc=$?
units_line | grep -q "the pod's owner never chose" && [ "$rc" != 0 ] && finding units "automatic updates are on .*default is on.* but synap-update.timer is disabled" \
  && ok "units: a pod file that says explicit:false: the default (on) decides, timer off is a finding" || bad "units never chosen: rc=$rc $(units_line) $(jq -c .findings "$TMP/out")"
echo masked > "$TMP/sysd/unit-synap-update.timer"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json
! finding units "automatic updates are on" \
  && ok "units: default on, timer masked: no finding (masking is the operator's off)" || bad "units default masked: $(jq -c .findings "$TMP/out")"
echo disabled > "$TMP/sysd/unit-synap-update.timer"
echo '{"version":1,"auto":true,"channel":"fast","explicit":true,"updatedAt":"2026-12-11T10:00:00Z"}' > "$DEPLOY/state/update-setting/updates.json"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding units "automatic updates are on .*pod's update setting.* but synap-update.timer is disabled: heal turns it on within 2 min \\(the pod's setting keeps deciding\\)" \
  && ! finding units "enable-auto-update" && units_line | grep -q "channel fast (from: pod)" \
  && ok "units: the owner chose auto on but the timer is off: a finding naming the pod setting and heal as the remedy; the line names the channel's source" || bad "units pod on/timer off: rc=$rc $(units_line) $(jq -c .findings "$TMP/out")"
# The remedy follows why the timer is off, never --enable-auto-update (it
# would write the operator's auto:true, a second truth that then decides).
echo masked > "$TMP/sysd/unit-synap-update.timer"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding units "but synap-update.timer is masked: .*sudo systemctl unmask synap-update.timer .*the pod's setting keeps deciding" \
  && ! finding units "enable-auto-update" \
  && ok "units: owner chose on, timer masked: the remedy is unmask (heal then follows the pod), not --enable-auto-update" || bad "units masked: rc=$rc $(jq -c .findings "$TMP/out")"
echo not-found > "$TMP/sysd/unit-synap-update.timer"; mv "$TMP/units/synap-update.timer" "$TMP/units-update-timer.bak"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json; rc=$?
[ "$rc" != 0 ] && finding units "but synap-update.timer is not-installed: run: sudo synap units install — heal then turns it on .*the pod's setting keeps deciding" \
  && ! finding units "enable-auto-update" \
  && ok "units: owner chose on, timer not installed: the remedy is a plain units install, not --enable-auto-update" || bad "units not-installed: rc=$rc $(jq -c .findings "$TMP/out")"
mv "$TMP/units-update-timer.bak" "$TMP/units/synap-update.timer"
# The operator's auto:true never turns the timer on (heal), so a timer it
# finds off is no finding: the line says so.
echo disabled > "$TMP/sysd/unit-synap-update.timer"; echo '{"auto": true}' > "$DEPLOY/state/update-policy.json"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json
units_line | grep -q "automatic updates off (timer disabled)" && units_line | grep -q "auto true from the operator's state/update-policy.json (the operator's file never turns the timer on, only off)" \
  && ! finding units "automatic updates are on" \
  && ok "units: the operator's auto:true with the timer off: no finding (heal never turns it on from that file), the line says so" || bad "units operator on/timer off: $(units_line) $(jq -c .findings "$TMP/out")"
rm -f "$DEPLOY/state/update-policy.json"
echo enabled > "$TMP/sysd/unit-synap-update.timer"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json
units_line | grep -q "automatic updates on, channel fast (from: pod); auto true from the pod's update setting" && ! finding units "automatic updates are on" \
  && ok "units: timer on as the pod chose: the line says on and where it came from, no finding" || bad "units pod on/timer on: $(units_line) $(jq -c .findings "$TMP/out")"
echo '{"auto": false, "channel": "stable"}' > "$DEPLOY/state/update-policy.json"
SYSD_RUN="$TMP/run-systemd" doctor healthy --json
units_line | grep -q "auto false from the operator's state/update-policy.json" && units_line | grep -q "channel stable (from: operator)" \
  && ok "units: the operator's file wins and the line says so" || bad "units operator: $(units_line)"
rm -rf "$DEPLOY/state/update-policy.json" "$DEPLOY/state/update-setting" "$TMP/units"

exit $fail
