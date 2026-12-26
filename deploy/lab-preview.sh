#!/bin/sh
# lab-preview.sh preview [--slot 1|2|3] [--trusted-digest sha256:<hex>] <image-ref>
# lab-preview.sh reset [--slot 1|2|3]
# Runs a pod-admin image on the UI lab, or puts the release's image back.
# Without --slot: the lab's own console (service pod-admin). With --slot <n>:
# preview console <n> (service pod-admin-preview-<n>, preview-<n>.<lab host>),
# its own image pin and state file; the lab's own console is not touched.
# --trusted-digest: CI already ran the render smoke on this image; it is pulled
# by that digest, checked, and started without a second smoke.
# Refused unless SYNAP_LAB_POD=1 is in deploy/.env (lab pods only).
# Ref: ghcr.io/synap-core/pod-admin-preview:<tag> or @sha256:<64 hex>; a
# released ghcr.io/synap-core/pod-admin ref is also valid.
# A later `synap update` removes the preview: the release wins.
set -u

DEPLOY_DIR="${SYNAP_DEPLOY_DIR:-$(cd "$(dirname "$0")" && pwd)}"
SYNAP_DEPLOY_DIR="$DEPLOY_DIR"; export SYNAP_DEPLOY_DIR
STATE="$DEPLOY_DIR/state/lab-preview.json"
SERVICE=pod-admin
SLOT=""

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

LAB_IMAGE_RE='^ghcr\.io/synap-core/pod-admin(-preview)?(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})$'
KEY=SYNAP_IMAGE_POD_ADMIN

lab_valid_ref() {
    case "$1" in ""|*[!A-Za-z0-9_.:@/-]*) return 1 ;; esac   # also refuses a newline
    printf '%s\n' "$1" | grep -Eq "$LAB_IMAGE_RE"
}

lab_require() {
    [ "$(envcfg_value SYNAP_LAB_POD)" = 1 ] \
        || die "this pod is not a UI lab (SYNAP_LAB_POD=1 is not set in its .env): a preview is refused. Nothing was changed."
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

recreate() {
    if [ -n "$SLOT" ]; then host_compose --recreate --no-deps --profile lab-previews "$SERVICE"
    else host_compose --recreate --no-deps pod-admin; fi
}

# Reads the flags, points KEY/STATE/SERVICE at the slot, leaves the image in IMG.
parse_args() {
    IMG=""; DIGEST=""; _a_n=0
    while [ $# -gt 0 ]; do
        case "$1" in
            --slot)
                case "${2:-}" in 1|2|3) SLOT="$2" ;; *) die "--slot takes 1, 2 or 3. Nothing was changed." ;; esac
                shift 2 ;;
            --trusted-digest)
                DIGEST="${2:-}"
                case "$DIGEST" in
                    sha256:*) case "${DIGEST#sha256:}" in *[!0-9a-f]*) DIGEST="" ;; esac ;;
                    *) DIGEST="" ;;
                esac
                [ "${#DIGEST}" = 71 ] || die "--trusted-digest takes sha256:<64 hex>. Nothing was changed."
                shift 2 ;;
            --*) die "unknown option '$1'. Nothing was changed." ;;
            *) IMG="$1"; _a_n=$((_a_n + 1)); shift ;;
        esac
    done
    [ "$_a_n" -le 1 ] || die "one image at a time. Nothing was changed."
    if [ -n "$SLOT" ]; then
        KEY="SYNAP_LAB_PREVIEW_IMAGE_$SLOT"
        STATE="$DEPLOY_DIR/state/lab-preview-slot-$SLOT.json"
        SERVICE="pod-admin-preview-$SLOT"
    fi
}

do_preview() {
    lab_require
    parse_args "$@"
    _p_img="$IMG"
    lab_valid_ref "$_p_img" || die "'$_p_img' is not ghcr.io/synap-core/pod-admin-preview:<tag> or @sha256:<64 hex> (a released pod-admin ref also works). Nothing was changed."
    if [ -n "$DIGEST" ]; then
        case "$_p_img" in
            *@*) [ "${_p_img#*@}" = "$DIGEST" ] || die "the image digest differs from --trusted-digest. Nothing was changed." ;;
        esac
        _p_repo="${_p_img%@*}"
        case "${_p_repo##*/}" in *:*) _p_repo="${_p_repo%:*}" ;; esac
        _p_img="$_p_repo@$DIGEST"
    fi
    log "pulling $_p_img"
    docker pull -q "$_p_img" >/dev/null || die "could not pull $_p_img. Nothing was changed."
    if [ -n "$DIGEST" ]; then
        docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$_p_img" 2>/dev/null | grep -qxF "$_p_img" \
            || die "the pulled image does not carry digest $DIGEST. Nothing was changed."
        log "smoke-tested in CI and verified by digest: no second smoke"
    else
        log "console render smoke on a throwaway container"
        smoke "$_p_img"; _p_s=$?
        case "$_p_s" in
            0) ;;
            1) die "$_p_img FAILED its console render smoke (see $DEPLOY_DIR/state/lab-preview-smoke.log). The running console is untouched." ;;
            *) die "the console render smoke did not run for $_p_img (see $DEPLOY_DIR/state/lab-preview-smoke.log). The running console is untouched." ;;
        esac
    fi
    # The image to go back to: the one a first preview found. A second preview
    # keeps it, so --reset always returns to what the release ran. A slot goes
    # back to what it ran a moment ago if the new image cannot start; its
    # --reset removes the pin (the slot then runs the pod's console image).
    _p_old=""
    if [ -n "$SLOT" ]; then
        _p_prev="$(envcfg_value "$KEY")"
        [ ! -f "$STATE" ] || _p_old="$(cat "$STATE")"
    elif [ -f "$STATE" ]; then _p_prev="$(state_field previous)"
    else _p_prev="$(envcfg_value "$KEY")"; fi
    if [ -n "$_p_prev" ] && ! printf '%s\n' "$_p_prev" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9_./:@-]*$'; then
        die "the $SERVICE image now in use ('$_p_prev') is not a plain image reference: not remembering it. Nothing was changed."
    fi
    synap_update_lock "$DEPLOY_DIR" "lab preview" || die "another pod operation is running"
    mkdir -p "$DEPLOY_DIR/state"
    ( umask 077 && printf '{"previous":"%s","image":"%s","at":"%s"}\n' "$_p_prev" "$_p_img" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE.tmp" ) \
        && mv -f "$STATE.tmp" "$STATE" || { synap_update_unlock; die "could not write $STATE"; }
    synap_update_unlock
    set_pin "$_p_img" || die "could not set the $SERVICE image in .env"
    log "recreating $SERVICE on $_p_img"
    if ! recreate; then
        log "the host could not recreate $SERVICE on $_p_img: putting back ${_p_prev:-the default image}"
        set_pin "$_p_prev" || true
        recreate || die "ROLLBACK INCOMPLETE: $SERVICE did not come back on ${_p_prev:-its default image}. Run: synap apply"
        if [ -n "$_p_old" ]; then printf '%s\n' "$_p_old" > "$STATE"; else rm -f "$STATE"; fi
        die "$SERVICE could not run $_p_img; ${_p_prev:-the previous image} is running again."
    fi
    log "$SERVICE runs $_p_img (previous: ${_p_prev:-none pinned}). Back to the release: lab-preview reset${SLOT:+ --slot $SLOT}"
}

do_reset() {
    lab_require
    parse_args "$@"
    [ -z "$IMG$DIGEST" ] || die "reset takes no image. Nothing was changed."
    if [ ! -f "$STATE" ]; then log "no preview is active${SLOT:+ in slot $SLOT}: nothing to reset"; return 0; fi
    if [ -n "$SLOT" ]; then _r_prev=""; else _r_prev="$(state_field previous)"; fi
    if [ -n "$_r_prev" ] && ! printf '%s\n' "$_r_prev" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9_./:@-]*$'; then
        die "the remembered image '$_r_prev' is not a plain image reference. Nothing was changed."
    fi
    set_pin "$_r_prev" || die "could not restore the $SERVICE image in .env"
    log "recreating $SERVICE on ${_r_prev:-the default image}"
    recreate || die "the host could not recreate $SERVICE; .env is restored, run again or: synap apply"
    rm -f "$STATE"
    log "$SERVICE runs ${_r_prev:-the default image} again"
}

case "${1:-}" in
    preview) shift; do_preview "$@" ;;
    reset)   shift; do_reset "$@" ;;
    *) echo "usage: lab-preview.sh preview [--slot 1|2|3] [--trusted-digest sha256:<hex>] <ghcr.io/synap-core/pod-admin-preview:<tag>|@sha256:<hex>> | reset [--slot 1|2|3]" >&2; exit 2 ;;
esac
