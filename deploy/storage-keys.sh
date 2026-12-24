# shellcheck shell=bash
# ============================================================================
# deploy/storage-keys.sh — the pod's MinIO keys: one root, scoped app users
# ============================================================================
# WHY (finding e9bd271a, review 6f1cd65c S2): backend, realtime, the migrate
# runner and the backup all used the MinIO ROOT key, and its access key id was
# printed in every signed file URL. A leak of the backend's environment was full
# MinIO admin (users, policies, every bucket); rotation had no door.
#
# NOW:
#   • root (MINIO_ACCESS_KEY / MINIO_SECRET_KEY in .env) stays where it is and
#     is used only by the minio container itself, by this door, and by the
#     operator's restore / reset. Its value is never changed here.
#   • the APP user (MINIO_APP_ACCESS_KEY / _SECRET_KEY, `synap-app-<hex>`):
#     backend, realtime, workers, canary and migrate. Policy `synap-app`:
#     object read/write/delete + list on the synap-storage bucket, nothing else
#     (no admin, no other bucket, no bucket create/delete). Signed URLs name it.
#   • the BACKUP user (MINIO_BACKUP_ACCESS_KEY / _SECRET_KEY,
#     `synap-backup-<hex>`): the hourly export. Policy `synap-backup`: list and
#     read synap-storage only. A restore writes, so it uses root.
#   • They are IAM USERS, never service accounts: this MinIO build
#     (2025-09-07) has CVE-2025-62506 (a service account can escalate to its
#     parent's rights), and keeping zero service accounts keeps it unreachable.
#
# NEVER LOCKS OUT. A key is written to .env only after MinIO accepted it AND a
# probe as that user did exactly what the service needs (and was refused what
# it must not do). Until the app key is in .env, compose falls back to root
# (`${MINIO_APP_ACCESS_KEY:-${MINIO_ACCESS_KEY}}`), so a pod that never ran
# this keeps working. An old user is removed only once no running container
# still holds its key (read from the containers themselves).
#
# NO SECRET IN ANY ARGV. Commands go to the minio container as a script on
# stdin (`exec -T minio sh -s`); root is read there from the container's own
# environment; new secrets reach `mc` on its stdin (here-documents). Nothing
# here prints a secret.
#
# Doors (sourced by `synap`, which also sources deploy/env-config.sh):
#   storage_keys_ensure            mint what is missing or broken; SK_CHANGED=1 when .env changed
#   storage_keys_retire            remove synap-app-*/synap-backup-* users nobody holds
#   storage_keys_apply [--rotate]  ensure (or mint new ones), recreate the app
#                                  services, wait healthy, retire; on an
#                                  unhealthy backend the previous keys come back
#   storage_keys_status            which key each role runs on (ids only)
# Runbook: deploy/runbooks/rotate-storage-keys.md
# ============================================================================

SK_BUCKET="synap-storage"
SK_APP_PREFIX="synap-app-"
SK_BACKUP_PREFIX="synap-backup-"
SK_CHANGED=0

_sk_log()  { echo "[storage-keys] $*"; }
_sk_warn() { echo "[storage-keys] ⚠️  $*" >&2; }
_sk_compose() { ${SK_COMPOSE_CMD:-docker compose} "$@"; }

# role → the .env keys and policy it uses
_sk_ak_var()  { case "$1" in app) echo MINIO_APP_ACCESS_KEY ;; backup) echo MINIO_BACKUP_ACCESS_KEY ;; esac; }
_sk_sk_var()  { case "$1" in app) echo MINIO_APP_SECRET_KEY ;; backup) echo MINIO_BACKUP_SECRET_KEY ;; esac; }
_sk_prefix()  { case "$1" in app) echo "$SK_APP_PREFIX" ;; backup) echo "$SK_BACKUP_PREFIX" ;; esac; }
_sk_policy_name() { echo "synap-$1"; }

# The least-privilege policies. ListBuckets needs no grant: MinIO lists the
# buckets a user may ListBucket (cmd/bucket-handlers.go ListBucketsHandler).
storage_keys_policy_json() { # app|backup
    case "$1" in
        app) printf '%s\n' '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetBucketLocation","s3:ListBucket","s3:ListBucketMultipartUploads"],"Resource":["arn:aws:s3:::synap-storage"]},{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject","s3:AbortMultipartUpload","s3:ListMultipartUploadParts"],"Resource":["arn:aws:s3:::synap-storage/*"]}]}' ;;
        backup) printf '%s\n' '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetBucketLocation","s3:ListBucket"],"Resource":["arn:aws:s3:::synap-storage"]},{"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::synap-storage/*"]}]}' ;;
        *) return 2 ;;
    esac
}

# Keys this door makes are lowercase hex behind a fixed prefix: safe inside a
# script, a here-document and an MC_HOST URL, with nothing to quote.
_sk_valid_ak() { [[ "$1" =~ ^synap-(app|backup)-[0-9a-f]{10,32}$ ]]; }
_sk_valid_sk() { [[ "$1" =~ ^[0-9a-f]{40,64}$ ]]; }
_sk_hex() { # <bytes>
    if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"
    else od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; fi
}

_sk_minio_running() { [ -n "$(_sk_compose ps -q --status running minio 2>/dev/null)" ]; }

# Run a script (stdin) in the minio container with root as alias `root`,
# `fail <why>` to stop it. _sk_exec prints everything the script printed;
# _sk_run prints only its `SK:` lines. Both return 0 only when the script
# reached its end (SK:DONE).
_sk_exec() {
    local body out
    body="$(cat)"
    out="$({
        cat <<'PRELUDE'
set -u
D="/tmp/.synap-keys-$$"
rm -rf "$D"; (umask 077 && mkdir -p "$D") || { echo "SK:FAIL no temp dir in the minio container"; exit 1; }
trap 'rm -rf "$D"' EXIT
M() { mc --config-dir "$D" --no-color "$@"; }
fail() { echo "SK:FAIL $*"; exit 1; }
if [ -z "${MINIO_ROOT_USER:-}" ] || [ -z "${MINIO_ROOT_PASSWORD:-}" ]; then
    fail "the minio container has no root credential"
fi
M alias set root http://localhost:9000 >/dev/null 2>&1 <<ROOT || fail "root cannot reach MinIO"
$MINIO_ROOT_USER
$MINIO_ROOT_PASSWORD
ROOT
PRELUDE
        printf '%s\n' "$body"
        echo 'echo "SK:DONE"'
    } | _sk_compose exec -T minio sh -s 2>/dev/null)"
    printf '%s\n' "$out"
    printf '%s\n' "$out" | grep -qx 'SK:DONE'
}
_sk_run() {
    local out rc=0
    out="$(_sk_exec)" || rc=1
    printf '%s\n' "$out" | grep '^SK:' || true
    return "$rc"
}

# The script lines that create the bucket and (re)write both policies.
_sk_script_bootstrap() {
    local role
    echo "M mb --ignore-existing root/${SK_BUCKET} >/dev/null 2>&1 || fail 'cannot create bucket ${SK_BUCKET}'"
    for role in app backup; do
        echo "M admin policy create root $(_sk_policy_name "$role") /dev/stdin >/dev/null 2>&1 <<'POLICY' || fail 'cannot write policy $(_sk_policy_name "$role")'"
        storage_keys_policy_json "$role"
        echo "POLICY"
    done
}

# Attach + probe <role> as <ak>/<sk>: everything the service needs, and a
# refusal of what it must not do (admin, a new bucket; for backup, any write).
_sk_script_attach_and_probe() { # role ak sk
    local role="$1" ak="$2" sk="$3" pol probe
    pol="$(_sk_policy_name "$role")"
    probe="${SK_BUCKET}/.synap-keys-probe/${ak}"
    cat <<EOF
M admin policy attach root ${pol} --user ${ak} >/dev/null 2>&1 || fail '${role}: user ${ak} missing or policy not attachable'
U() { MC_HOST_u="http://${ak}:${sk}@localhost:9000" mc --config-dir "\$D" --no-color "\$@"; }
if U admin user list u >/dev/null 2>&1; then fail '${role}: user can administer MinIO'; fi
if U mb u/synap-keys-probe-bucket >/dev/null 2>&1; then M rb --force root/synap-keys-probe-bucket >/dev/null 2>&1; fail '${role}: user can create buckets'; fi
EOF
    if [ "$role" = app ]; then
        cat <<EOF
echo probe | U pipe u/${probe} >/dev/null 2>&1 || fail 'app: cannot write an object'
U stat u/${probe} >/dev/null 2>&1 || fail 'app: cannot stat an object'
[ "\$(U cat u/${probe} 2>/dev/null)" = probe ] || fail 'app: cannot read an object'
U ls u/${SK_BUCKET}/.synap-keys-probe/ >/dev/null 2>&1 || fail 'app: cannot list the bucket'
U rm u/${probe} >/dev/null 2>&1 || fail 'app: cannot delete an object'
EOF
    else
        cat <<EOF
echo probe | M pipe root/${probe} >/dev/null 2>&1 || fail 'backup: root cannot write the probe'
U ls u >/dev/null 2>&1 || { M rm root/${probe} >/dev/null 2>&1; fail 'backup: cannot list buckets'; }
[ "\$(U cat u/${probe} 2>/dev/null)" = probe ] || { M rm root/${probe} >/dev/null 2>&1; fail 'backup: cannot read an object'; }
U mirror --quiet u/${SK_BUCKET}/.synap-keys-probe/ "\$D/mirror" >/dev/null 2>&1 || { M rm root/${probe} >/dev/null 2>&1; fail 'backup: cannot mirror the bucket'; }
if echo x | U pipe u/${probe}.w >/dev/null 2>&1; then M rm root/${probe}.w root/${probe} >/dev/null 2>&1; fail 'backup: user can write'; fi
if U rm u/${probe} >/dev/null 2>&1; then fail 'backup: user can delete'; fi
M rm root/${probe} >/dev/null 2>&1 || true
EOF
    fi
}

# 0 when <role>'s keys work exactly as the service needs.
_sk_check() { # role ak sk
    _sk_valid_ak "$2" && _sk_valid_sk "$3" || return 1
    { _sk_script_bootstrap; _sk_script_attach_and_probe "$1" "$2" "$3"; } | _sk_run >/dev/null
}

# Mint a new user for <role>; prints "AK SK" on success. A user that MinIO
# took but that failed its probe is removed again.
_sk_mint() { # role
    local role="$1" ak sk out
    ak="$(_sk_prefix "$role")$(_sk_hex 6)"; sk="$(_sk_hex 24)"
    _sk_valid_ak "$ak" && _sk_valid_sk "$sk" || { _sk_warn "could not generate a key"; return 1; }
    if out="$({
        _sk_script_bootstrap
        cat <<EOF
M admin user add root ${ak} >/dev/null 2>&1 <<SECRET || fail '${role}: MinIO refused the new user'
${sk}
SECRET
EOF
        _sk_script_attach_and_probe "$role" "$ak" "$sk"
    } | _sk_run)"; then
        printf '%s %s\n' "$ak" "$sk"
        return 0
    fi
    _sk_warn "${role}: new user refused — $(printf '%s\n' "$out" | grep '^SK:FAIL' | head -1 | cut -c9-)"
    printf 'M admin user remove root %s >/dev/null 2>&1 || true\n' "$ak" | _sk_run >/dev/null
    return 1
}

# Mint what is missing or broken (or, with --rotate, new users for both roles)
# and write every new pair to .env in ONE atomic write. Returns 1 when a role
# could not be given a working key (that role keeps what it had).
storage_keys_ensure() { # [--rotate]
    local rotate=0 role ak sk pair pairs="" failed=0
    [ "${1:-}" = --rotate ] && rotate=1
    SK_CHANGED=0
    if ! _sk_minio_running; then
        _sk_warn "minio is not running — the services keep the keys they have"
        return 1
    fi
    for role in app backup; do
        ak="$(envcfg_value "$(_sk_ak_var "$role")")"; sk="$(envcfg_value "$(_sk_sk_var "$role")")"
        if [ "$rotate" != 1 ] && [ -n "$ak" ] && [ -n "$sk" ] && _sk_check "$role" "$ak" "$sk"; then
            continue
        fi
        if pair="$(_sk_mint "$role")"; then
            pairs="${pairs}$(_sk_ak_var "$role")=${pair%% *}
$(_sk_sk_var "$role")=${pair#* }
"
            _sk_log "${role}: new scoped user ${pair%% *}"
        else
            failed=1
        fi
    done
    if [ -n "$pairs" ]; then
        if printf '%s' "$pairs" | envcfg_set --stdin >/dev/null; then
            SK_CHANGED=1
        else
            _sk_warn "could not write the new keys to .env — the services keep the keys they have"
            failed=1
        fi
    fi
    [ "$failed" = 0 ]
}

# The access key every running container of the pod holds (never its secret).
# Fails when it cannot read them all (then nothing may be retired).
_sk_keys_in_use() {
    local ids c env
    ids="$(_sk_compose ps -q 2>/dev/null)" || return 1
    for c in $ids; do
        env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" 2>/dev/null)" || return 1
        printf '%s\n' "$env" | sed -n 's/^MINIO_ACCESS_KEY=//p; s/^MINIO_BACKUP_ACCESS_KEY=//p'
    done
}

# Remove synap-app-* / synap-backup-* users that neither .env nor a running
# container holds. Any other user (root, one the operator made) is never touched.
storage_keys_retire() {
    local keep users u
    _sk_minio_running || return 1
    keep="$(envcfg_value MINIO_APP_ACCESS_KEY; envcfg_value MINIO_BACKUP_ACCESS_KEY; _sk_keys_in_use)" || {
        _sk_warn "cannot read the keys the running containers hold — no user removed"; return 1; }
    users="$(echo 'M admin user list root --json 2>/dev/null || fail list' | _sk_exec)" || return 1
    for u in $(printf '%s\n' "$users" | sed -n 's/.*"accessKey": *"\([^"]*\)".*/\1/p'); do
        _sk_valid_ak "$u" || continue
        printf '%s\n' "$keep" | grep -qxF "$u" && continue
        if printf 'M admin user remove root %s >/dev/null 2>&1 || fail remove\n' "$u" | _sk_run >/dev/null; then
            _sk_log "removed the unused user $u"
        else
            _sk_warn "could not remove the unused user $u"
        fi
    done
}

# Services whose MinIO credential comes from the app key, running now.
_sk_app_services() {
    local running s
    running="$(_sk_compose ps --status running --services 2>/dev/null)"
    for s in $(envcfg_services_for MINIO_APP_ACCESS_KEY 2>/dev/null); do
        printf '%s\n' "$running" | grep -qx "$s" && echo "$s"
    done
}

# 0 when every running app service holds the app key .env names (or .env
# names none yet: then they rightly run on the root fallback).
_sk_services_on_env_key() {
    local want s c env
    want="$(envcfg_value MINIO_APP_ACCESS_KEY)"
    [ -n "$want" ] || return 0
    for s in $(_sk_app_services); do
        c="$(_sk_compose ps -q "$s" 2>/dev/null | head -1)"
        env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" 2>/dev/null)" || return 1
        printf '%s\n' "$env" | grep -qxF "MINIO_ACCESS_KEY=$want" || return 1
    done
}

_sk_backend_healthy() {
    local c i st
    for i in $(seq 1 "${SK_HEALTH_TRIES:-18}"); do
        c="$(_sk_compose ps -q backend 2>/dev/null | head -1)"
        st="$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)"
        [ "$st" = healthy ] && return 0
        sleep "${SYNAP_HEALTH_INTERVAL:-10}"
    done
    return 1
}

# Ensure (or rotate), then move the running services onto the keys in .env and
# retire the old users. A backend that does not come back healthy gets the
# previous keys back (that user was never removed). Installs and `synap
# storage-keys rotate` use this; `synap update` calls ensure before its own
# canary swap and retire after its verification.
storage_keys_apply() { # [--rotate]
    local prev svcs
    prev="$(for v in MINIO_APP_ACCESS_KEY MINIO_APP_SECRET_KEY MINIO_BACKUP_ACCESS_KEY MINIO_BACKUP_SECRET_KEY; do
        printf '%s=%s\n' "$v" "$(envcfg_value "$v")"; done)"
    storage_keys_ensure "$@" || [ "$SK_CHANGED" = 1 ] || return 1
    # Move the app services when .env changed now, or when one of them still
    # runs on another key (an earlier ensure wrote .env but nothing recreated it).
    if [ "$SK_CHANGED" = 1 ] || ! _sk_services_on_env_key; then
        svcs="$(_sk_app_services)"
        if [ -n "$svcs" ]; then
            _sk_log "moving $(echo $svcs | tr ' ' ',') onto the scoped key"
            # shellcheck disable=SC2086
            if ! _sk_compose up -d --no-deps --force-recreate $svcs || ! _sk_backend_healthy; then
                _sk_warn "the backend is not healthy on the new key — putting the previous keys back"
                # An empty value is "no scoped user": compose falls back to root.
                printf '%s\n' "$prev" | envcfg_set --stdin >/dev/null \
                    || _sk_warn "could not put the previous keys back — see .env.bak.*"
                # shellcheck disable=SC2086
                _sk_compose up -d --no-deps --force-recreate $svcs
                return 1
            fi
        fi
    fi
    storage_keys_retire || true
}

storage_keys_status() {
    local role ak
    for role in app backup; do
        ak="$(envcfg_value "$(_sk_ak_var "$role")")"
        if [ -z "$ak" ]; then echo "${role}: no scoped user yet — runs on the root key (synap storage-keys ensure)"
        else echo "${role}: ${ak}"; fi
    done
    _sk_keys_in_use | sort -u | sed 's/^/in use by a running container: /'
}
