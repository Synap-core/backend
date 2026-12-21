#!/bin/sh
# ============================================================================
# Lab preview of the console (POSIX sh) — UI loop wave, 21 Dec 2026
# ============================================================================
#   lab-preview.sh preview <image-ref>   run this pod-admin image on the pod
#   lab-preview.sh reset                 put the release's pod-admin image back
#
# ONE implementation for two doors: `synap lab preview pod-admin <ref>|--reset`
# on the host, and pod-agent's `lab-preview` command inside its container
# (deploy dir at /deploy, like configure-pod.sh).
#
# Only a LAB pod (deploy/.env has SYNAP_LAB_POD=1, written by the control
# plane's lab provisioning) runs it; anything else is refused before any
# change. The image must be ghcr.io/synap-core/pod-admin:<tag> or @sha256:<64
# hex>, nothing else (the ref is used as a docker argument and an .env value).
#
# preview: pull -> the console render smoke on a throwaway container (the one
# `synap update` runs; a failure refuses the image and nothing changes) ->
# remember the image in use in state/lab-preview.json -> set the pod-admin
# image pin in .env (envcfg_write_raw, the engine's own writer) -> recreate
# ONLY pod-admin through the host (host_compose). If the host cannot recreate
# it, the remembered image is put back and recreated again.
# reset: put the remembered image back the same way and drop the marker.
# A later `synap update` rewrites the release block (the pod-admin pin with
# it) and removes state/lab-preview.json: the release wins.
# ============================================================================
set -u

DEPLOY_DIR="${SYNAP_DEPLOY_DIR:-$(cd "$(dirname "$0")" && pwd)}"
SYNAP_DEPLOY_DIR="$DEPLOY_DIR"; export SYNAP_DEPLOY_DIR
STATE="$DEPLOY_DIR/state/lab-preview.json"

log() { echo "[lab-preview] $*"; }
die() { echo "[lab-preview] ERROR: $*" >&2; exit 1; }

for helper in env-config.sh update-lock.sh host-request.sh; do
    [ -f "$DEPLOY_DIR/$helper" ] || die "$helper is missing from $DEPLOY_DIR. Nothing was changed."
done
# shellcheck source=/dev/null
. "$DEPLOY_DIR/env-config.sh"
# shellcheck source=/dev/null
. "$DEPLOY_DIR/update-lock.sh"
# shellcheck source=/dev/null
. "$DEPLOY_DIR/host-request.sh"

LAB_IMAGE_RE='^ghcr\.io/synap-core/pod-admin(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})$'
KEY=SYNAP_IMAGE_POD_ADMIN

lab_valid_ref() {
    case "$1" in ""|*[!A-Za-z0-9_.:@/-]*) return 1 ;; esac   # also refuses a newline
    printf '%s\n' "$1" | grep -Eq "$LAB_IMAGE_RE"
}

lab_require() {
    [ "$(envcfg_value SYNAP_LAB_POD)" = 1 ] \
        || die "this pod is not a lab pod (SYNAP_LAB_POD=1 is not set in its .env): a console preview is refused. Nothing was changed."
}

state_field() { # <key> — a string field of the one-line JSON this script wrote
    [ -f "$STATE" ] || return 0
    sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p" "$STATE" | head -n 1
}

# The same smoke `synap update` runs (_ue_console_smoke): the image renders its
# pages against a stub pod in a throwaway container. 0 passed, 1 a page failed,
# 2 did not run.
smoke() { # <image>
    _s_log="$DEPLOY_DIR/state/lab-preview-smoke.log"; _s_rc=0
    mkdir -p "$DEPLOY_DIR/state"
    docker rm -f synap-console-smoke >/dev/null 2>&1 || true
    if command -v timeout >/dev/null 2>&1; then
        timeout "${SYNAP_CONSOLE_SMOKE_TIMEOUT_SEC:-420}" docker run --rm --name synap-console-smoke "$1" \
            node scripts/ci/pod-admin-smoke.mjs --server apps/pod-admin/server.js > "$_s_log" 2>&1 </dev/null || _s_rc=$?
    else
        docker run --rm --name synap-console-smoke "$1" \
            node scripts/ci/pod-admin-smoke.mjs --server apps/pod-admin/server.js > "$_s_log" 2>&1 </dev/null || _s_rc=$?
    fi
    docker rm -f synap-console-smoke >/dev/null 2>&1 || true
    case "$_s_rc" in 0) return 0 ;; 3) return 1 ;; *) return 2 ;; esac
}

# Set (or, with an empty ref, drop) the pod-admin pin; under the pod lock.
set_pin() { # <ref|"">
    synap_update_lock "$DEPLOY_DIR" "lab preview" || return 1
    if [ -n "$1" ]; then envcfg_write_raw S "$KEY" "$1"; else envcfg_write_raw U "$KEY"; fi
    _sp_rc=$?
    synap_update_unlock   # the host takes the lock itself for the recreate
    return "$_sp_rc"
}

recreate() { host_compose --recreate --no-deps pod-admin; }

do_preview() {
    _p_img="${1:-}"
    lab_require
    lab_valid_ref "$_p_img" || die "'$_p_img' is not ghcr.io/synap-core/pod-admin:<tag> or ghcr.io/synap-core/pod-admin@sha256:<64 hex>. Nothing was changed."
    log "pulling $_p_img"
    docker pull -q "$_p_img" >/dev/null || die "could not pull $_p_img. Nothing was changed."
    log "console render smoke on a throwaway container"
    smoke "$_p_img"; _p_s=$?
    case "$_p_s" in
        0) ;;
        1) die "$_p_img FAILED its console render smoke (see $DEPLOY_DIR/state/lab-preview-smoke.log). The running console is untouched." ;;
        *) die "the console render smoke did not run for $_p_img (see $DEPLOY_DIR/state/lab-preview-smoke.log). The running console is untouched." ;;
    esac
    # The image to go back to: the one a first preview found. A second preview
    # keeps it, so --reset always returns to what the release ran.
    if [ -f "$STATE" ]; then _p_prev="$(state_field previous)"
    else _p_prev="$(envcfg_value "$KEY")"; fi
    if [ -n "$_p_prev" ] && ! printf '%s\n' "$_p_prev" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9_./:@-]*$'; then
        die "the pod-admin image now in use ('$_p_prev') is not a plain image reference: not remembering it. Nothing was changed."
    fi
    synap_update_lock "$DEPLOY_DIR" "lab preview" || die "another pod operation is running"
    mkdir -p "$DEPLOY_DIR/state"
    ( umask 077 && printf '{"previous":"%s","image":"%s","at":"%s"}\n' "$_p_prev" "$_p_img" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE.tmp" ) \
        && mv -f "$STATE.tmp" "$STATE" || { synap_update_unlock; die "could not write $STATE"; }
    synap_update_unlock
    set_pin "$_p_img" || die "could not set the pod-admin image in .env"
    log "recreating pod-admin on $_p_img"
    if ! recreate; then
        log "the host could not recreate pod-admin on $_p_img: putting back ${_p_prev:-the default image}"
        set_pin "$_p_prev" || true
        recreate || die "ROLLBACK INCOMPLETE: pod-admin did not come back on ${_p_prev:-its default image}. Run: synap apply"
        rm -f "$STATE"
        die "pod-admin could not run $_p_img; ${_p_prev:-the previous image} is running again."
    fi
    log "pod-admin runs $_p_img (previous: ${_p_prev:-none pinned}). Back to the release: lab-preview reset"
}

do_reset() {
    lab_require
    if [ ! -f "$STATE" ]; then log "no preview is active: nothing to reset"; return 0; fi
    _r_prev="$(state_field previous)"
    if [ -n "$_r_prev" ] && ! printf '%s\n' "$_r_prev" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9_./:@-]*$'; then
        die "the remembered image '$_r_prev' is not a plain image reference. Nothing was changed."
    fi
    set_pin "$_r_prev" || die "could not restore the pod-admin image in .env"
    log "recreating pod-admin on ${_r_prev:-the default image}"
    recreate || die "the host could not recreate pod-admin; .env is restored, run again or: synap apply"
    rm -f "$STATE"
    log "pod-admin runs ${_r_prev:-the default image} again"
}

case "${1:-}" in
    preview) shift; do_preview "$@" ;;
    reset)   do_reset ;;
    *) echo "usage: lab-preview.sh preview <ghcr.io/synap-core/pod-admin:<tag>|@sha256:<hex>> | reset" >&2; exit 2 ;;
esac
