#!/usr/bin/env bash
# `synap lab preview pod-admin <image>|--reset` and
# pod-agent's `lab-preview` run ONE script, deploy/lab-preview.sh.
#
# The REAL script, env-config.sh and update-lock.sh in a scratch deploy dir; a
# fake docker (pull, run = the console smoke) and a stub host_compose that logs
# what the host would be asked. Covered:
#   R. refusal: a pod without SYNAP_LAB_POD=1 changes nothing and calls nothing
#   V. ref validation: only ghcr.io/synap-core/pod-admin[-preview]:<tag>|@sha256:<hex>
#   P. preview: pull, smoke, the pin set, the previous image remembered, ONLY
#      pod-admin recreated; a failed smoke or recreate leaves/puts the previous back
#   X. reset, and `synap update` (the real _ue_write_release_env) clearing a preview
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }

SCRIPT_SRC="${LAB_SCRIPT:-$HERE/deploy/lab-preview.sh}"   # the negative control points it at a pre-fix script
D="$TMP/deploy"; mkdir -p "$D/state" "$TMP/bin"
cp "$HERE/deploy/env-config.sh" "$HERE/deploy/update-lock.sh" "$HERE/deploy/env.schema" "$D/"
cp "$SCRIPT_SRC" "$D/lab-preview.sh"
cat > "$D/host-request.sh" <<'H'
host_compose() { echo "host_compose $*" >> "$FAKE_LOG"; [ -z "${FAKE_COMPOSE_FAIL:-}" ] || [ -f "$FAKE_LOG.once" ] && return 0; touch "$FAKE_LOG.once"; return 1; }
H
# FAKE_COMPOSE_FAIL=1 → the FIRST recreate fails (the rollback's succeeds)
cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  run) exit "${FAKE_SMOKE_RC:-0}" ;;
  pull) [ -z "${FAKE_PULL_FAIL:-}" ] ;;
  *) exit 0 ;;
esac
D
chmod +x "$TMP/bin/docker"
export FAKE_LOG="$TMP/log" PATH="$TMP/bin:$PATH"
IMG=ghcr.io/synap-core/pod-admin:pr-7-abc1234
REL="ghcr.io/synap-core/pod-admin@sha256:$(printf 'a%.0s' $(seq 1 64))"

fresh() { # <lab 1|0>
    rm -f "$D/state/lab-preview.json" "$FAKE_LOG" "$FAKE_LOG.once"
    { echo "DOMAIN=x.test"; [ "$1" = 1 ] && echo "SYNAP_LAB_POD=1"; echo "SYNAP_IMAGE_BACKEND=ghcr.io/synap-core/backend@sha256:b"; echo "SYNAP_IMAGE_POD_ADMIN=$REL"; } > "$D/.env"
    cp "$D/.env" "$TMP/env.start"
}
run() { env SYNAP_DEPLOY_DIR="$D" HOST_REQUEST_TIMEOUT_SECONDS=5 bash -c 'sh "$0" "$@"' "$D/lab-preview.sh" "$@" 2>&1; }
pin() { sed -n 's/^SYNAP_IMAGE_POD_ADMIN=//p' "$D/.env"; }
calls() { grep -c "^$1" "$FAKE_LOG" 2>/dev/null || true; }

# R. refusal
fresh 0
out="$(run preview "$IMG")"; rc=$?
[ "$rc" != 0 ] && echo "$out" | grep -q "not a UI lab" && cmp -s "$D/.env" "$TMP/env.start" && [ ! -f "$FAKE_LOG" ] && [ ! -f "$D/state/lab-preview.json" ] \
  && ok "a pod that is not the UI lab refuses a preview: .env untouched, no docker, no recreate" || bad "non-lab preview was not refused cleanly: rc=$rc $out"
out="$(run reset)"; rc=$?
[ "$rc" != 0 ] && echo "$out" | grep -q "not a UI lab" && ok "a pod that is not the UI lab refuses a reset" || bad "non-lab reset not refused: $out"
fresh 0; sed -i.bak 's/^SYNAP_LAB_POD=.*//' "$D/.env"; echo "SYNAP_LAB_POD=0" >> "$D/.env"
out="$(run preview "$IMG")"; rc=$?
[ "$rc" != 0 ] && [ ! -f "$FAKE_LOG" ] && ok "SYNAP_LAB_POD=0 is not a lab" || bad "SYNAP_LAB_POD=0 treated as lab"

# V. ref validation
fresh 1
for ref in "" "ghcr.io/synap-core/backend:pr-1" "ghcr.io/synap-core/pod-admin" "ghcr.io/synap-core/pod-admin:" "evil.io/synap-core/pod-admin:t" \
           'ghcr.io/synap-core/pod-admin:t;id' 'ghcr.io/synap-core/pod-admin:$(id)' "ghcr.io/synap-core/pod-admin@sha256:abc" "ghcr.io/synap-core/pod-admin:a b" \
           "ghcr.io/synap-core/pod-admin:t
SYNAP_LAB_POD=0" "ghcr.io/synap-core/pod-admin-x:t" "ghcr.io/synap-core/pod-admin-preview" "ghcr.io/synap-core/pod-admin-preview-x:t" 'ghcr.io/synap-core/pod-admin-preview:t;id'; do
    out="$(run preview "$ref")"; rc=$?
    if [ "$rc" != 0 ] && cmp -s "$D/.env" "$TMP/env.start" && [ ! -f "$FAKE_LOG" ]; then :; else bad "ref '$ref' was not refused cleanly (rc=$rc)"; fi
done
ok "invalid image refs are refused before docker or .env are touched"
out="$(run preview)"; [ $? != 0 ] && ok "a preview without an image is refused" || bad "empty preview accepted"

# P. preview
fresh 1
out="$(run preview "$IMG")"; rc=$?
[ "$rc" = 0 ] || bad "preview failed rc=$rc: $out"
[ "$(pin)" = "$IMG" ] && ok "the pod-admin pin is the preview image" || bad "pin is '$(pin)'"
[ "$(jq -r .previous "$D/state/lab-preview.json")" = "$REL" ] && [ "$(jq -r .image "$D/state/lab-preview.json")" = "$IMG" ] && ok "the image in use is remembered in state/lab-preview.json" || bad "state file wrong: $(cat "$D/state/lab-preview.json" 2>/dev/null)"
grep -qx "docker pull -q $IMG" "$FAKE_LOG" && grep -q "^docker run --rm --name synap-console-smoke $IMG node scripts/ci/pod-admin-smoke.mjs" "$FAKE_LOG" && ok "pulled, then smoked on a throwaway container" || bad "pull/smoke missing: $(cat "$FAKE_LOG")"
[ "$(calls host_compose)" = 1 ] && grep -qx "host_compose --recreate --no-deps pod-admin" "$FAKE_LOG" && ok "ONLY pod-admin is recreated (host_compose --recreate --no-deps pod-admin)" || bad "recreate wrong: $(grep host_compose "$FAKE_LOG")"
grep -q "^DOMAIN=x.test" "$D/.env" && grep -q "^SYNAP_IMAGE_BACKEND=" "$D/.env" && [ "$(grep -c '^SYNAP_IMAGE_POD_ADMIN=' "$D/.env")" = 1 ] && ok "nothing else in .env moved" || bad ".env damaged: $(cat "$D/.env")"
# a second preview keeps the ORIGINAL image to go back to
IMG2=ghcr.io/synap-core/pod-admin-preview:pr-8-def5678   # the preview package
run preview "$IMG2" >/dev/null
[ "$(pin)" = "$IMG2" ] && [ "$(jq -r .previous "$D/state/lab-preview.json")" = "$REL" ] && ok "a second preview (from the preview package) still remembers the release's image" || bad "second preview lost the original: $(cat "$D/state/lab-preview.json")"

# P. a failed smoke changes nothing; a failed pull too
fresh 1
out="$(FAKE_SMOKE_RC=3 run preview "$IMG")"; rc=$?
[ "$rc" != 0 ] && cmp -s "$D/.env" "$TMP/env.start" && [ "$(calls host_compose)" = 0 ] && [ ! -f "$D/state/lab-preview.json" ] && echo "$out" | grep -q "FAILED its console render smoke" \
  && ok "a failed smoke refuses the image: .env untouched, running console not recreated" || bad "failed smoke not handled: rc=$rc $out"
fresh 1
out="$(FAKE_SMOKE_RC=124 run preview "$IMG")"; rc=$?
[ "$rc" != 0 ] && cmp -s "$D/.env" "$TMP/env.start" && [ "$(calls host_compose)" = 0 ] && ok "a smoke that did not run also refuses" || bad "smoke timeout not refused: $out"
fresh 1
out="$(FAKE_PULL_FAIL=1 run preview "$IMG")"; rc=$?
[ "$rc" != 0 ] && cmp -s "$D/.env" "$TMP/env.start" && [ "$(calls host_compose)" = 0 ] && ok "a failed pull changes nothing" || bad "failed pull not handled"

# P. the host cannot recreate pod-admin on the new image → the previous one is put back
fresh 1
out="$(FAKE_COMPOSE_FAIL=1 run preview "$IMG")"; rc=$?
[ "$rc" != 0 ] && [ "$(pin)" = "$REL" ] && [ ! -f "$D/state/lab-preview.json" ] && [ "$(calls host_compose)" = 2 ] \
  && ok "a failed recreate puts the remembered image back and recreates again" || bad "no rollback: rc=$rc pin=$(pin) host_compose=$(calls host_compose) $out"

# X. reset
fresh 1; run preview "$IMG" >/dev/null; : > "$FAKE_LOG"
out="$(run reset)"; rc=$?
[ "$rc" = 0 ] && [ "$(pin)" = "$REL" ] && [ ! -f "$D/state/lab-preview.json" ] && grep -qx "host_compose --recreate --no-deps pod-admin" "$FAKE_LOG" \
  && ok "--reset restores the release's image, recreates pod-admin only, drops the marker" || bad "reset wrong: rc=$rc pin=$(pin) $out"
: > "$FAKE_LOG"; out="$(run reset)"; [ $? = 0 ] && [ ! -s "$FAKE_LOG" ] && ok "--reset with no preview active does nothing" || bad "idle reset acted: $(cat "$FAKE_LOG")"
# a pod with no pin before the preview goes back to NO pin
fresh 1; sed -i.bak '/^SYNAP_IMAGE_POD_ADMIN=/d' "$D/.env"; run preview "$IMG" >/dev/null; run reset >/dev/null
[ -z "$(pin)" ] && ok "a pod that had no pin gets no pin back" || bad "reset left pin '$(pin)'"

# X. `synap update` rewrites the release block: the REAL _ue_write_release_env drops the preview pin
{ echo "DOMAIN=x.test"; echo "SYNAP_LAB_POD=1"; echo "# >>> synap release — managed by \`synap update\`; do not edit by hand >>>"; echo "SYNAP_IMAGE_POD_ADMIN=$IMG"; echo "# <<< synap release <<<"; } > "$TMP/env.up"
jq -n --arg a "$REL" '{id:"r9", images:{SYNAP_IMAGE_POD_ADMIN:$a}}' > "$TMP/m.json"
awk '/^_ue_write_release_env\(\) \{/{p=1} p{print} p&&/^}/{exit}' "$HERE/synap" > "$TMP/we.sh"
( . "$TMP/we.sh"; _ue_write_release_env "$TMP/m.json" "$TMP/env.up" )
[ "$(sed -n 's/^SYNAP_IMAGE_POD_ADMIN=//p' "$TMP/env.up")" = "$REL" ] && [ "$(grep -c '^SYNAP_IMAGE_POD_ADMIN=' "$TMP/env.up")" = 1 ] && ok "an update's release block overwrites the preview pin: the release wins" || bad "preview pin survived: $(cat "$TMP/env.up")"

# wiring: both doors run this script, the CLI door only for pod-admin
grep -q 'cmd_lab()' "$HERE/synap" && grep -q 'lab-preview.sh" reset' "$HERE/synap" && grep -q 'lab-preview.sh" preview' "$HERE/synap" && ok "synap lab preview pod-admin <image>|--reset runs the script" || bad "synap lab not wired"

[ "$fail" = 0 ] && echo "lab-preview: all passed" || { echo "lab-preview: FAILED"; exit 1; }
