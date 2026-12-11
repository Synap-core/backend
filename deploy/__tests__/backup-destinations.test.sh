#!/usr/bin/env bash
# The added destinations (W2b, design 427051bd §1.2): deploy/pgdata-safety.sh
# `_bk_push_destinations` pushes each dump to every repository plan.json lists,
# and `_bk_wait` takes a "copy now" request. restic is faked (state/bin/restic,
# the copy `_bk_bin` prefers), the functions are the real ones, sourced.
#   A. a pod with no backup password: the first added destination creates it
#      and the recovery kit, marked pending (W2b default A); the kit lists
#      every destination WITH its credentials (founder, 10 Dec 2026);
#   B. each repository is initialised when it has none yet, then backed up,
#      with its own credentials and only restic's names (a plan cannot set
#      LD_PRELOAD in restic's environment);
#   C. each result goes to results.json: the snapshot, or what failed;
#   D. results.json is never written through a link planted in the backend's
#      dir (finding d40fbb18);
#   E. a copy asked for now (run-now.json) ends the wait at once, and the
#      request is removed; with none, the wait goes in steps of at most 30 s;
#   F. no added destination: restic is never called, no password is made;
#   G. removing a destination writes the kit again without it, pending again
#      (a saved kit that still lists it would restore from nowhere); the same
#      set of destinations leaves a saved kit saved.
# NOT covered: real restic and real object storage (the backend's
# testDestination is tested with a fake provider).
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SAFETY="$HERE/deploy/pgdata-safety.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }

S="$T/state"; B="$T/backups"; mkdir -p "$S/bin" "$S/backup-plan" "$B/20261210T010000Z-auto" "$T/bin"
: > "$T/.env"
export SYNAP_STATE_DIR="$S" SYNAP_BACKUPS_DIR="$B" SYNAP_ENV_FILE="$T/.env" RESTIC_LOG="$T/restic.log"
cat > "$S/bin/restic" <<'SH'
#!/bin/sh
# One line per call: the repository, the key it got, whether LD_PRELOAD came
# through, then the arguments. `cat config` fails until `init` ran for that
# repository; a repository containing "fail" refuses backups.
m="$RESTIC_LOG.$(printf '%s' "$RESTIC_REPOSITORY" | tr -c 'a-z0-9' '_')"
echo "repo=$RESTIC_REPOSITORY key=${AWS_ACCESS_KEY_ID:-}${RESTIC_REST_USERNAME:-} preload=${LD_PRELOAD-unset} $*" >> "$RESTIC_LOG"
case "$1" in
  cat) [ -e "$m.init" ] ;;
  init) : > "$m.init" ;;
  backup) case "$RESTIC_REPOSITORY" in *fail*) exit 1 ;; esac
          echo '{"message_type": "summary", "snapshot_id": "abc123def456"}' ;;
  *) exit 0 ;;
esac
SH
chmod +x "$S/bin/restic"
run() { (cd "$T" && sh -c '. "$1"; shift; "$@"' _ "$SAFETY" "$@"); }

cat > "$S/backup-plan/plan.json" <<'J'
{"version":1,"writtenAt":"2026-12-10T00:00:00Z","enabled":true,
 "database":{"enabled":true,"everySeconds":3600,"offsite":null},
 "files":{"enabled":true,"offsite":null},"drill":{"everySeconds":604800},
 "repositories":[
  {"id":"d-aaaaaaaa","repository":"s3:https://r2.example/bucket/pod","files":true,
   "env":{"AWS_ACCESS_KEY_ID":"AK1","AWS_SECRET_ACCESS_KEY":"SK1","LD_PRELOAD":"/evil.so"}},
  {"id":"d-bbbbbbbb","repository":"rest:https://nas.example/fail","files":false,
   "env":{"RESTIC_REST_USERNAME":"me","RESTIC_REST_PASSWORD":"pw"}}]}
J

run _bk_push_destinations "$B/20261210T010000Z-auto" "5|100|1" manual >/dev/null 2>&1
pw="$S/backup/restic-password"; kit="$S/kit/recovery-kit.txt"
[ -s "$pw" ] && [ "$(wc -c < "$pw" | tr -d ' ')" = 64 ] && [ "$(cat "$S/kit/status")" = pending ] \
  && grep -q "Password   : $(cat "$pw")" "$kit" && grep -q "Repository : s3:https://r2.example/bucket/pod" "$kit" \
  && grep -q "Repository : rest:https://nas.example/fail" "$kit" \
  && ok "A: no password: the first added destination makes it and the kit (pending), the kit names each repository" \
  || bad "A: pw=$(cat "$pw" 2>&1) status=$(cat "$S/kit/status" 2>&1) kit=$(cat "$kit" 2>&1)"
grep -qx "  AWS_ACCESS_KEY_ID=AK1" "$kit" && grep -qx "  AWS_SECRET_ACCESS_KEY=SK1" "$kit" \
  && grep -qx "  RESTIC_REST_USERNAME=me" "$kit" && grep -qx "  RESTIC_REST_PASSWORD=pw" "$kit" && ! grep -q "LD_PRELOAD" "$kit" \
  && ok "A: the kit lists each destination's credentials (restic's names only)" || bad "A: kit credentials: $(cat "$kit")"

grep -q '^repo=s3:https://r2.example/bucket/pod key=AK1 preload=unset init' "$RESTIC_LOG" \
  && grep -q '^repo=s3:https://r2.example/bucket/pod key=AK1 preload=unset backup .*--tag trigger:manual --tag fp:5|100|1' "$RESTIC_LOG" \
  && grep -q '^repo=rest:https://nas.example/fail key=me preload=unset init' "$RESTIC_LOG" \
  && ok "B: each repository initialised, then backed up with its own key; LD_PRELOAD never reaches restic" \
  || bad "B: $(cat "$RESTIC_LOG")"
grep -q -- "--exclude $S/backup-plan" "$RESTIC_LOG" && ok "B: plan.json (it holds the destinations' keys) stays out of the snapshot" || bad "B: backup-plan not excluded"

R="$S/backup-plan/results.json"
[ "$(jq -c '[.version, .destinations["d-aaaaaaaa"].status, .destinations["d-aaaaaaaa"].snapshot, .destinations["d-bbbbbbbb"].status, .destinations["d-bbbbbbbb"].detail]' "$R" 2>&1)" \
    = '[1,"ok","abc123def456","failed","restic backup failed"]' ] \
  && ok "C: results.json says each destination: the snapshot, or what failed" || bad "C: $(cat "$R" 2>&1)"

before="$(cat "$pw")"
echo canary > "$T/canary"; rm -f "$R"; ln -s "$T/canary" "$R"
run _bk_push_destinations "$B/20261210T010000Z-auto" "5|100|1" scheduled >/dev/null 2>&1
[ "$(cat "$T/canary")" = canary ] && [ -f "$R" ] && [ ! -L "$R" ] \
  && ok "D: a link planted at results.json is replaced, never written through" || bad "D: canary=$(cat "$T/canary") $(ls -l "$S/backup-plan")"
[ "$(cat "$pw")" = "$before" ] && grep -c ' init' "$RESTIC_LOG" | grep -qx 2 \
  && ok "A/B: a second push keeps the password and does not init again" || bad "second push: $(grep -c ' init' "$RESTIC_LOG") inits"

printf '#!/bin/sh\necho "$1" >> "%s"\n' "$T/sleep.log" > "$T/bin/sleep"; chmod +x "$T/bin/sleep"
: > "$S/backup-plan/run-now.json"; : > "$T/sleep.log"
PATH="$T/bin:$PATH" run _bk_wait 3600; rc=$?
[ "$rc" = 0 ] && [ ! -e "$S/backup-plan/run-now.json" ] && [ ! -s "$T/sleep.log" ] \
  && ok "E: a copy asked for now ends the wait at once, and the request is taken" || bad "E: rc=$rc sleep=$(cat "$T/sleep.log")"
: > "$T/sleep.log"; PATH="$T/bin:$PATH" run _bk_wait 45; rc=$?
[ "$rc" = 1 ] && [ "$(tr '\n' ' ' < "$T/sleep.log")" = "30 15 " ] \
  && ok "E: no request: the wait runs out in steps of at most 30 s" || bad "E: rc=$rc sleep=$(cat "$T/sleep.log")"

echo saved > "$S/kit/status"
run _bk_push_destinations "$B/20261210T010000Z-auto" "5|100|1" scheduled >/dev/null 2>&1
[ "$(cat "$S/kit/status")" = saved ] && ok "G: the same destinations: a saved kit stays saved" || bad "G: status $(cat "$S/kit/status")"
python3 - "$S/backup-plan/plan.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1])); p["repositories"] = p["repositories"][:1]
json.dump(p, open(sys.argv[1], "w"))
PY
run _bk_push_destinations "$B/20261210T010000Z-auto" "5|100|1" scheduled >/dev/null 2>&1
[ "$(cat "$S/kit/status")" = pending ] && ! grep -q "nas.example" "$kit" && grep -q "r2.example" "$kit" \
  && ok "G: a destination removed: the kit is written again without it, and waits to be saved again" \
  || bad "G: status=$(cat "$S/kit/status") kit=$(cat "$kit")"

S2="$T/state2"; mkdir -p "$S2/bin" "$S2/backup-plan"; cp "$S/bin/restic" "$S2/bin/"; : > "$RESTIC_LOG"
python3 - "$S/backup-plan/plan.json" "$S2/backup-plan/plan.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1])); p["repositories"] = []
json.dump(p, open(sys.argv[2], "w"))
PY
SYNAP_STATE_DIR="$S2" run _bk_push_destinations "$B/20261210T010000Z-auto" "5|100|1" manual >/dev/null 2>&1
[ ! -s "$RESTIC_LOG" ] && [ ! -e "$S2/backup/restic-password" ] \
  && ok "F: no added destination: restic never runs, no password is made" || bad "F: $(cat "$RESTIC_LOG")"

exit $fail
