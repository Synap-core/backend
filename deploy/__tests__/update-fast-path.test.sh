#!/usr/bin/env bash
# D4: a release that differs from the running one
# ONLY in the console image takes the fast path (no dump, no migrations, no
# backend canary; pod-admin alone is recreated). ANY doubt = the full path.
#
#   D. the REAL _ue_fast_path_ok / _ue_bundle_unchanged (extracted from `synap`)
#      against manifests: console-only → fast; a different backend or pod-agent
#      digest, migration level, minFrom, compose, a missing/odd previous record,
#      a host build, a changed or unstaged deploy bundle → full.
#   E. wiring (the decision is useless if the engine ignores it): the engine asks
#      the question after the console smoke and before the backup, a fast update
#      recreates pod-admin only and clears a lab preview, doctor reads backendGitSha.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }

SYNAP_FILE="${SYNAP_FILE:-$HERE/synap}"   # the negative control points it at the pre-fix script
extract() { awk -v f="$1" '$0 ~ "^"f"\\(\\) \\{" {p=1} p{print} p&&/^}/{exit}' "$SYNAP_FILE"; }
{ echo 'UE_FAST_WHY=""'; extract _ue_bundle_unchanged; extract _ue_fast_path_ok; } > "$TMP/lib.sh"
grep -q '^_ue_fast_path_ok()' "$TMP/lib.sh" || { bad "no _ue_fast_path_ok in $SYNAP_FILE"; exit 1; }
# shellcheck source=/dev/null
. "$TMP/lib.sh"

D() { printf "$1%.0s" $(seq 1 64); }
manifest() { # <backend digest char> <admin digest char> [migration] [minFrom] [composeSha char]
    jq -n --arg b "$(D "$1")" --arg a "$(D "$2")" --arg ag "$(D c)" --arg mig "${3:-0100_x}" --arg mf "${4:-0050_y}" --arg cs "$(D "${5:-e}")" '
      {schema:1, id:"r", gitSha:("f"*1|.*40), composeSha:("sha256:"+$cs), minFrom:$mf, migrations:{last:$mig},
       images:{SYNAP_IMAGE_BACKEND:("ghcr.io/synap-core/backend@sha256:"+$b), SYNAP_IMAGE_POD_ADMIN:("ghcr.io/synap-core/pod-admin@sha256:"+$a), SYNAP_IMAGE_POD_AGENT:("ghcr.io/synap-core/pod-agent@sha256:"+$ag)},
       bundle:{asset:"synap-deploy-r.tar.gz", sha256:$cs}}'
}
cd "$TMP" || exit 1
mkdir -p root/deploy bundle/deploy
UE_BUNDLE_DIR="$TMP/bundle"
echo "synap-script" > bundle/synap; echo "compose" > bundle/deploy/docker-compose.yml
cp bundle/synap root/synap; cp bundle/deploy/docker-compose.yml root/deploy/docker-compose.yml
cd root/deploy || exit 1   # _ue_bundle_unchanged reads `cd ..` as the install root

manifest 1 2 > prev.json
decide() { # <name> <expect fast|full> <new manifest file> [prev file]
    local rc=0; _ue_fast_path_ok "$3" "${4:-prev.json}" || rc=$?
    case "$2:$rc" in
        fast:0) ok "$1 → fast path" ;;
        full:1) ok "$1 → full path (${UE_FAST_WHY})" ;;
        *) bad "$1: expected $2, got rc=$rc (${UE_FAST_WHY})" ;;
    esac
}
manifest 1 3 > admin-only.json;                     decide "console image only"            fast admin-only.json
manifest 1 2 > same.json;                           decide "nothing changed at all"        fast same.json
manifest 9 3 > backend.json;                        decide "backend digest differs"        full backend.json
manifest 1 3 | jq '.images.SYNAP_IMAGE_POD_AGENT = "ghcr.io/synap-core/pod-agent@sha256:'"$(D d)"'"' > agent.json
                                                    decide "pod-agent digest differs"      full agent.json
manifest 1 3 | jq '.images.SYNAP_IMAGE_REDIS = "redis@sha256:'"$(D d)"'"' > extra.json
                                                    decide "another image appears"         full extra.json
manifest 1 3 0200_z > mig.json;                     decide "migration level differs"       full mig.json
manifest 1 3 0100_x 0070_q > minfrom.json;          decide "minFrom differs"               full minfrom.json
manifest 1 3 0100_x 0050_y f > compose.json;        decide "docker-compose.yml differs"    full compose.json
manifest 1 3 | jq 'del(.images.SYNAP_IMAGE_POD_ADMIN)' > nocons.json
                                                    decide "no console image in the release" full nocons.json
decide "no previous record" full admin-only.json missing.json
echo '{}' > empty-prev.json;                        decide "previous record without images" full admin-only.json empty-prev.json
manifest 1 2 | jq '. + {adopted:true}' > adopted.json; decide "adopted previous record"   full admin-only.json adopted.json
manifest 1 2 | jq '. + {source:true}' > host.json;     decide "host-build previous record" full admin-only.json host.json
echo 'not json' > junk.json;                        decide "unreadable previous record"    full admin-only.json junk.json

echo "changed" > "$TMP/bundle/deploy/docker-compose.yml"
decide "a deploy file of the bundle differs from the installed one" full admin-only.json
echo "compose" > "$TMP/bundle/deploy/docker-compose.yml"
decide "bundle identical again" fast admin-only.json
echo "new" > "$TMP/bundle/deploy/new-file.sh"
decide "the bundle brings a file the pod lacks" full admin-only.json
rm "$TMP/bundle/deploy/new-file.sh"
UE_BUNDLE_DIR=""
decide "manifest names a bundle that is not staged" full admin-only.json
UE_BUNDLE_DIR="$TMP/bundle"
SYNAP_UPDATE_FAST_PATH=0 decide "SYNAP_UPDATE_FAST_PATH=0" full admin-only.json

# ── E. wiring ────────────────────────────────────────────────────────────────
cd "$HERE" || exit 1
eng="$(awk '/^synap_update_engine\(\) \{/{p=1} p{print} p&&/^}/{exit}' "$SYNAP_FILE")"
smoke_ln="$(printf '%s\n' "$eng" | grep -n '_ue_console_smoke "\$m"' | head -1 | cut -d: -f1)"
fast_ln="$(printf '%s\n' "$eng" | grep -n '_ue_fast_path_ok "\$m"' | head -1 | cut -d: -f1)"
bk_ln="$(printf '%s\n' "$eng" | grep -n '_ue_phase backup' | head -1 | cut -d: -f1)"
[ -n "$smoke_ln" ] && [ -n "$fast_ln" ] && [ -n "$bk_ln" ] && [ "$smoke_ln" -lt "$fast_ln" ] && [ "$fast_ln" -lt "$bk_ln" ] \
  && ok "the engine decides after the console smoke and before the backup" || bad "engine order smoke($smoke_ln) < fast($fast_ln) < backup($bk_ln) does not hold"
printf '%s\n' "$eng" | grep -A3 '_ue_fast_path_ok "\$m"' | grep -q '"\$mode" = release\|_ue_fast_update' \
  && printf '%s\n' "$eng" | grep -B2 '_ue_fast_path_ok "\$m"' | grep -q 'mode" = release' \
  && ok "only a release (never --from-source) can take it" || bad "the fast path is not limited to release mode"
fu="$(awk '/^_ue_fast_update\(\) \{/{p=1} p{print} p&&/^}/{exit}' "$SYNAP_FILE")"
printf '%s\n' "$fu" | grep -q 'up -d --force-recreate --no-deps pod-admin' && ok "a fast update recreates pod-admin" || bad "no pod-admin recreate"
printf '%s\n' "$fu" | grep -qE 'backend-migrate|_swap_backend_canary|pgdata_backup|_ue_bring_up_rest|force-recreate (--no-deps )?(backend|kratos|caddy)' \
  && bad "the fast update touches the backend, migrations, backup or other services" || ok "a fast update never runs the dump, migrations, canary or any other service"
rot="$(awk '/^_ue_rotate_release_records\(\) \{/{p=1} p{print} p&&/^}/{exit}' "$SYNAP_FILE")"
printf '%s\n' "$fu" | grep -q '_ue_rotate_release_records' && printf '%s\n' "$rot" | grep -q 'cp -p state/current-release.json state/previous-release.json' && printf '%s\n' "$fu" | grep -q 'current-release.json' && printf '%s\n' "$fu" | grep -q '_ue_record succeeded' \
  && ok "a fast update records the release like the full one" || bad "a fast update does not record state like the full path"
printf '%s\n' "$fu" | grep -q 'rm -f state/lab-preview.json' && printf '%s\n' "$eng" | grep -q 'rm -f state/lab-preview.json' \
  && ok "both paths clear a lab preview: the release wins" || bad "a lab preview survives an update"
grep -q "backendGitSha // .gitSha" "$SYNAP_FILE" && ok "doctor compares the backend's buildStamp to backendGitSha" || bad "doctor would flag every console-only update"

[ "$fail" = 0 ] && echo "update-fast-path: all passed" || { echo "update-fast-path: FAILED"; exit 1; }
