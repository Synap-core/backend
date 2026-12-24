#!/usr/bin/env bash
# ============================================================================
# Scoped MinIO users (deploy/storage-keys.sh, finding e9bd271a, review
# 6f1cd65c S2), executed for real and daemon-free: the REAL door runs against
# a fake `docker` (compose ps/exec/up, inspect) whose `exec -T minio sh -s`
# runs the door's container script under sh with a fake `mc` that keeps
# MinIO's IAM (users, canned policies, attachments) and objects in a dir and
# ENFORCES the policies on every call. Every docker and mc argv is logged.
#
#   P. policies — the app policy is object read/write/delete + list on
#                 synap-storage only; the backup policy list + read only; no
#                 admin action, no wildcard action, no other bucket.
#   M. migrate  — a root-only pod gets an app and a backup user (prefixed,
#                 not root), both written in ONE .env write, policies attached.
#   C. compose  — with the keys in .env, every app service (backend anchor,
#                 realtime, migrate, workers, canary) resolves the APP key and
#                 only minio resolves root; without them, the root fallback.
#   I. idempotent — a second ensure mints nothing and leaves .env byte-equal.
#   L. lockout  — minio down: nothing written; MinIO refusing the new user:
#                 nothing written and the half-made user removed; a broken
#                 key is re-minted; rotate onto an unhealthy backend puts the
#                 previous keys back and keeps the previous user.
#   R. retire   — removes only synap-app-*/synap-backup-* users that neither
#                 .env nor any running container holds; never root, never
#                 another user; never when the containers cannot be read.
#   S. secrets  — no secret in any docker or mc argv, or in any output.
#   W. wiring   — update ensures before the migrations and retires after the
#                 verify; install applies; the backup export reads with the
#                 backup user and a restore with root.
#
# NOT covered (needs a daemon): the real mc/MinIO. The fake mc mirrors the mc
# argv/stdin contracts read at mc RELEASE.2025-08-13T08-35-41Z (alias set and
# admin user add read keys from stdin when not a tty; policy create reads the
# file argument; attach tolerates "already applied").
# ============================================================================
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  ✓ $*"; }
bad() { FAIL=$((FAIL+1)); echo "  ✗ $*"; }

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
D="$T/deploy"; mkdir -p "$D" "$T/bin" "$T/mc" "$T/containers"
cp "$HERE/deploy/storage-keys.sh" "$HERE/deploy/env-config.sh" "$HERE/deploy/env.schema" "$HERE/deploy/docker-compose.yml" "$D/"
export CALLS="$T/calls.log" MCSTATE="$T/mc" CONTAINERS="$T/containers" FAKE_T="$T"; : > "$CALLS"
ROOT_USER="rootuser$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
ROOT_PASS="rootpass+/$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"   # not hex: root may hold any character
cat > "$D/.env" <<EOF
COMPOSE_PROJECT_NAME=synap-backend
MINIO_ACCESS_KEY=$ROOT_USER
MINIO_SECRET_KEY=$ROOT_PASS
EOF
chmod 600 "$D/.env"
touch "$T/minio.up"
printf 'backend\nrealtime\nminio\n' > "$T/running"

# ── fake mc: MinIO IAM + objects, policies enforced ──────────────────────────
cat > "$T/bin/mc" <<'PY'
#!/usr/bin/env python3
import json, os, sys, fnmatch, urllib.parse
open(os.environ["CALLS"], "a").write("mc " + " ".join(sys.argv[1:]) + "\n")
S = os.environ["MCSTATE"]; os.makedirs(S + "/buckets", exist_ok=True)
def load(n, d):
    p = os.path.join(S, n); return json.load(open(p)) if os.path.exists(p) else d
def save(n, v): json.dump(v, open(os.path.join(S, n), "w"))
users = load("users.json", {}); policies = load("policies.json", {})
args = sys.argv[1:]; cfg = None
while args and args[0].startswith("--"):
    if args[0] == "--config-dir": cfg = args[1]; args = args[2:]
    else: args = args[1:]
def die(m): sys.stderr.write("mc: " + m + "\n"); sys.exit(1)
def cred_of(alias):
    env = os.environ.get("MC_HOST_" + alias)
    if env:
        u = urllib.parse.urlparse(env); ak, sk = urllib.parse.unquote(u.username or ""), urllib.parse.unquote(u.password or "")
    else:
        a = json.load(open(cfg + "/aliases.json")).get(alias) if cfg and os.path.exists(cfg + "/aliases.json") else None
        if not a: die("no alias " + alias)
        ak, sk = a
    return who(ak, sk)
def who(ak, sk):
    if ak == os.environ.get("MINIO_ROOT_USER") and sk == os.environ.get("MINIO_ROOT_PASSWORD"): return "root"
    if os.environ.get("FAKE_MC_REFUSE_USERS"): die("Access Denied (user refused)")
    if ak in users and users[ak]["sk"] == sk: return ak
    die("The Access Key Id you provided does not exist / signature mismatch")
def allowed(c, action, bucket, key=None):
    if c == "root": return True
    res = "arn:aws:s3:::" + bucket + ("" if key is None else "/" + key)
    for pn in users[c]["policies"]:
        for st in policies.get(pn, {}).get("Statement", []):
            if st.get("Effect") == "Allow" and action in st["Action"] and any(fnmatch.fnmatchcase(res, r) for r in st["Resource"]):
                return True
    return False
def split(t):
    a, _, rest = t.partition("/"); b, _, k = rest.partition("/"); return a, b, k
def need(c, action, b, k=None):
    if not allowed(c, action, b, k): die("Access Denied " + action)
def root_only(alias):
    if cred_of(alias) != "root": die("Access Denied (admin)")
cmd = args[0] if args else ""
if cmd == "alias" and args[1] == "set":
    name = args[2]
    if len(args) >= 6: ak, sk = args[4], args[5]          # argv form (the backup container's)
    else: ak = sys.stdin.readline().rstrip("\n"); sk = sys.stdin.readline().rstrip("\n")
    who(ak, sk)
    os.makedirs(cfg, exist_ok=True); al = json.load(open(cfg + "/aliases.json")) if os.path.exists(cfg + "/aliases.json") else {}
    al[name] = [ak, sk]; json.dump(al, open(cfg + "/aliases.json", "w")); sys.exit(0)
if cmd == "admin":
    sub = args[1:]
    if sub[:2] == ["user", "add"]:
        root_only(sub[2]); ak = sub[3]; sk = sys.stdin.readline().rstrip("\n")
        if len(sk) < 8: die("secret too short")
        users.setdefault(ak, {"policies": []})["sk"] = sk; save("users.json", users)
        print(json.dumps({"status": "success", "accessKey": ak, "secretKey": sk})); sys.exit(0)
    if sub[:2] == ["user", "remove"]:
        root_only(sub[2]); users.pop(sub[3], None); save("users.json", users); sys.exit(0)
    if sub[:2] == ["user", "list"]:
        root_only(sub[2])
        for ak in users: print(json.dumps({"status": "success", "accessKey": ak, "policyName": ",".join(users[ak]["policies"]), "userStatus": "enabled"}, separators=(",", ":")))
        sys.exit(0)
    if sub[:2] == ["policy", "create"]:
        root_only(sub[2]); policies[sub[3]] = json.load(open(sub[4])); save("policies.json", policies); sys.exit(0)
    if sub[:2] == ["policy", "attach"]:
        root_only(sub[2]); pn = sub[3]; ak = sub[sub.index("--user") + 1]
        if pn not in policies or ak not in users: die("no such policy or user")
        if pn not in users[ak]["policies"]: users[ak]["policies"].append(pn)
        save("users.json", users); sys.exit(0)
    die("unknown admin " + " ".join(sub))
pos = [a for a in args[1:] if not a.startswith("--")]
if cmd == "mb":
    a, b, _ = split(pos[0]); c = cred_of(a); need(c, "s3:CreateBucket", b)
    os.makedirs(S + "/buckets/" + b, exist_ok=True); sys.exit(0)
if cmd == "rb":
    import shutil; a, b, _ = split(pos[0]); c = cred_of(a); need(c, "s3:DeleteBucket", b); shutil.rmtree(S + "/buckets/" + b, True); sys.exit(0)
if cmd == "ls":
    a, b, k = split(pos[0]); c = cred_of(a)
    if not b:
        bs = [x for x in sorted(os.listdir(S + "/buckets")) if allowed(c, "s3:ListBucket", x) or allowed(c, "s3:GetBucketLocation", x)]
        if not bs: die("Access Denied")
        for x in bs: print("[t] 0B " + x + "/")
        sys.exit(0)
    need(c, "s3:ListBucket", b); sys.exit(0)
if cmd in ("pipe", "stat", "cat", "rm"):
    for t in pos:
        a, b, k = split(t); c = cred_of(a); p = S + "/buckets/" + b + "/" + k
        if not os.path.isdir(S + "/buckets/" + b): die("no bucket")
        if cmd == "pipe":
            need(c, "s3:PutObject", b, k); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, "w").write(sys.stdin.read())
        elif cmd == "rm":
            need(c, "s3:DeleteObject", b, k)
            if os.path.exists(p): os.remove(p)
        else:
            need(c, "s3:GetObject", b, k)
            if not os.path.exists(p): die("not found")
            if cmd == "cat": sys.stdout.write(open(p).read())
    sys.exit(0)
if cmd == "mirror":
    a, b, k = split(pos[0]); c = cred_of(a); need(c, "s3:ListBucket", b); dst = pos[1]
    base = S + "/buckets/" + b + "/" + k
    for root, _, files in os.walk(base):
        for f in files:
            rel = os.path.relpath(os.path.join(root, f), S + "/buckets/" + b)
            need(c, "s3:GetObject", b, rel); os.makedirs(dst, exist_ok=True); open(os.path.join(dst, f), "w").write(open(os.path.join(root, f)).read())
    sys.exit(0)
die("unknown command " + " ".join(args))
PY
chmod +x "$T/bin/mc"

# ── fake docker ──────────────────────────────────────────────────────────────
cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >> "$CALLS"
envv() { sed -n "s/^$1=//p" "$FAKE_T/deploy/.env" | tail -1; }
resolved_env() { # what compose would hand an app service
    local ak sk; ak="$(envv MINIO_APP_ACCESS_KEY)"; sk="$(envv MINIO_APP_SECRET_KEY)"
    printf 'MINIO_ACCESS_KEY=%s\nMINIO_SECRET_KEY=%s\nNODE_ENV=production\n' "${ak:-$(envv MINIO_ACCESS_KEY)}" "${sk:-$(envv MINIO_SECRET_KEY)}"
}
if [ "$1" = compose ]; then
    shift
    case "$*" in
        "ps -q --status running minio") [ -e "$FAKE_T/minio.up" ] && echo minio-cid ;;
        "ps -q backend"|"ps -q realtime"|"ps -q backend-worker") echo "${*:3}" ;;
        "ps -q") [ -e "$FAKE_T/ps.fail" ] && exit 1; ls "$CONTAINERS" ;;
        "ps --status running --services") cat "$FAKE_T/running" ;;
        "exec -T minio sh -s")
            [ -e "$FAKE_T/minio.up" ] || exit 1
            PATH="$FAKE_T/bin:$PATH" MINIO_ROOT_USER="$(envv MINIO_ACCESS_KEY)" MINIO_ROOT_PASSWORD="$(envv MINIO_SECRET_KEY)" sh -s ;;
        "up -d --no-deps --force-recreate "*)
            for s in ${*:5}; do resolved_env > "$CONTAINERS/$s"; done ;;
        *) echo "fake docker compose: unhandled: $*" >&2; exit 1 ;;
    esac
    exit $?
fi
if [ "$1" = inspect ]; then
    case "$3" in
        *Health*) [ -e "$FAKE_T/unhealthy" ] && echo unhealthy || echo healthy ;;
        *Config.Env*) cat "$CONTAINERS/$4" 2>/dev/null || exit 1 ;;
    esac
    exit 0
fi
echo "fake docker: unhandled: $*" >&2; exit 1
SH
chmod +x "$T/bin/docker"
# The running services start on root, as every pod does today.
for s in backend realtime; do
    printf 'MINIO_ACCESS_KEY=%s\nMINIO_SECRET_KEY=%s\n' "$ROOT_USER" "$ROOT_PASS" > "$CONTAINERS/$s"
done

# Run the door in a fresh bash with the env-config door, like `synap` does.
door() { # <function> [args...] → stdout+stderr in $T/out, rc returned; SK_CHANGED in $T/changed
    ( cd "$D" && export PATH="$T/bin:$PATH" SYNAP_DEPLOY_DIR="$D" SK_HEALTH_TRIES=2 SYNAP_HEALTH_INTERVAL=0 \
        && source ./env-config.sh && source ./storage-keys.sh && "$@"; rc=$?; echo "$SK_CHANGED" > "$T/changed"; exit $rc ) > "$T/out" 2>&1
}
envval() { sed -n "s/^$1=//p" "$D/.env" | tail -1; }
users_json() { python3 -c 'import json,sys; print(" ".join(sorted(json.load(open(sys.argv[1])))))' "$T/mc/users.json" 2>/dev/null; }
policies_of() { python3 -c 'import json,sys; print(",".join(json.load(open(sys.argv[1]))[sys.argv[2]]["policies"]))' "$T/mc/users.json" "$1" 2>/dev/null; }
sha() { { sha256sum "$1" 2>/dev/null || shasum -a 256 "$1"; } | cut -d' ' -f1; }
ALL_OUT="$T/all-out.log"; : > "$ALL_OUT"
keep_out() { cat "$T/out" >> "$ALL_OUT"; }

echo "P. least-privilege policies"
( source "$D/storage-keys.sh"; storage_keys_policy_json app > "$T/app.json"; storage_keys_policy_json backup > "$T/backup.json" )
python3 - "$T/app.json" "$T/backup.json" > "$T/pol.out" 2>&1 <<'PY'
import json, sys
app, backup = (json.load(open(p)) for p in sys.argv[1:3])
def acts(p): return {(a, r) for st in p["Statement"] for a in st["Action"] for r in st["Resource"]}
B, O = "arn:aws:s3:::synap-storage", "arn:aws:s3:::synap-storage/*"
want_app = {(a, B) for a in ("s3:GetBucketLocation", "s3:ListBucket", "s3:ListBucketMultipartUploads")} | \
           {(a, O) for a in ("s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts")}
want_backup = {("s3:GetBucketLocation", B), ("s3:ListBucket", B), ("s3:GetObject", O)}
assert acts(app) == want_app, sorted(acts(app) ^ want_app)
assert acts(backup) == want_backup, sorted(acts(backup) ^ want_backup)
for p in (app, backup):
    for st in p["Statement"]:
        assert st["Effect"] == "Allow"
        assert not any(a.startswith("admin:") or a.endswith("*") for a in st["Action"]), st
print("ok")
PY
grep -qx ok "$T/pol.out" && ok "app = list + read/write/delete objects of synap-storage; backup = list + read; no admin, no wildcard, no other bucket" \
    || bad "policies: $(cat "$T/pol.out")"

echo "M. a root-only pod migrates"
before_bak="$(ls "$D"/.env.bak.* 2>/dev/null | wc -l)"
door storage_keys_ensure; rc=$?; keep_out
APP_AK="$(envval MINIO_APP_ACCESS_KEY)"; APP_SK="$(envval MINIO_APP_SECRET_KEY)"
BK_AK="$(envval MINIO_BACKUP_ACCESS_KEY)"; BK_SK="$(envval MINIO_BACKUP_SECRET_KEY)"
[ "$rc" = 0 ] && [ "$(cat "$T/changed")" = 1 ] && ok "ensure succeeds and reports a change" || bad "ensure rc=$rc: $(tail -3 "$T/out")"
[[ "$APP_AK" =~ ^synap-app-[0-9a-f]+$ ]] && [[ "$BK_AK" =~ ^synap-backup-[0-9a-f]+$ ]] && [ -n "$APP_SK" ] && [ -n "$BK_SK" ] \
    && ok "app and backup users written to .env ($APP_AK, $BK_AK)" || bad "keys in .env: app=$APP_AK backup=$BK_AK"
[ "$APP_AK" != "$ROOT_USER" ] && [ "$APP_SK" != "$ROOT_PASS" ] && [ "$(envval MINIO_ACCESS_KEY)" = "$ROOT_USER" ] && [ "$(envval MINIO_SECRET_KEY)" = "$ROOT_PASS" ] \
    && ok "root is unchanged and is not the app key" || bad "root changed or reused"
[ "$(policies_of "$APP_AK")" = synap-app ] && [ "$(policies_of "$BK_AK")" = synap-backup ] && ok "each user carries only its policy" || bad "policies attached: app=$(policies_of "$APP_AK") backup=$(policies_of "$BK_AK")"
[ "$(( $(ls "$D"/.env.bak.* 2>/dev/null | wc -l) - before_bak ))" = 1 ] && ok "both pairs landed in ONE .env write (one backup)" || bad "expected one .env write"
grep -q "admin user list u$" "$CALLS" \
    && ok "the probe asked for admin as the new user (and was refused)" || bad "no admin-refusal probe"

echo "C. compose hands the app key to the services, root only to minio"
python3 - "$D/docker-compose.yml" "$D/.env" > "$T/compose.out" 2>&1 <<'PY'
import re, sys, yaml
dc = yaml.safe_load(open(sys.argv[1]))
env = dict(l.rstrip("\n").split("=", 1) for l in open(sys.argv[2]) if "=" in l and not l.startswith("#"))
def interp(v, env):
    pat = re.compile(r"\$\{([A-Z0-9_]+)(?::-((?:[^{}]|\{[^{}]*\})*))?\}")
    while True:
        n = pat.sub(lambda m: env.get(m.group(1)) or (interp(m.group(2), env) if m.group(2) is not None else ""), str(v))
        if n == v: return n
        v = n
def svc_env(s):
    e = s.get("environment") or {}
    return e if isinstance(e, dict) else dict(x.split("=", 1) for x in e)
def check(env, app_ak, app_sk):
    root_ak, root_sk = env["MINIO_ACCESS_KEY"], env["MINIO_SECRET_KEY"]
    seen = []
    for name, s in dc["services"].items():
        e = {k: interp(v, env) for k, v in svc_env(s).items()}
        if name == "minio":
            assert e["MINIO_ROOT_USER"] == root_ak and e["MINIO_ROOT_PASSWORD"] == root_sk, "minio lost root"
            continue
        if "MINIO_ACCESS_KEY" in e:
            seen.append(name)
            assert e["MINIO_ACCESS_KEY"] == app_ak and e["MINIO_SECRET_KEY"] == app_sk, (name, "not on the app key")
        for k, v in e.items():
            assert root_sk not in v, (name, k, "holds the root secret")
    return seen
seen = check(env, env["MINIO_APP_ACCESS_KEY"], env["MINIO_APP_SECRET_KEY"])
for need in ("backend", "realtime", "backend-migrate", "backend-canary"):
    assert need in seen, (need, "not checked", seen)
# Before the door ran: the root fallback keeps the pod working.
pre = {k: v for k, v in env.items() if not k.startswith(("MINIO_APP_", "MINIO_BACKUP_"))}
for name, s in dc["services"].items():
    e = {k: interp(v, pre) for k, v in svc_env(s).items()}
    if name != "minio" and "MINIO_ACCESS_KEY" in e:
        assert e["MINIO_ACCESS_KEY"] == pre["MINIO_ACCESS_KEY"] and e["MINIO_SECRET_KEY"] == pre["MINIO_SECRET_KEY"], (name, "no root fallback")
print("ok " + ",".join(sorted(seen)))
PY
grep -q '^ok ' "$T/compose.out" && ok "app services on the app key: $(sed 's/^ok //' "$T/compose.out"); minio alone holds root; root fallback before the door ran" \
    || bad "compose: $(tail -3 "$T/compose.out")"

echo "I. idempotent"
h="$(sha "$D/.env")"; u="$(users_json)"
door storage_keys_ensure; rc=$?; keep_out
[ "$rc" = 0 ] && [ "$(cat "$T/changed")" = 0 ] && [ "$(sha "$D/.env")" = "$h" ] && [ "$(users_json)" = "$u" ] \
    && ok "a second ensure mints nothing and leaves .env byte-equal" || bad "second ensure changed something (rc=$rc): $(tail -2 "$T/out")"

echo "R. retire"
python3 - "$T/mc/users.json" <<'PY'
import json, sys
u = json.load(open(sys.argv[1]))
u["synap-app-00000000aa"] = {"sk": "x" * 40, "policies": ["synap-app"]}      # stale
u["synap-app-00000000bb"] = {"sk": "y" * 40, "policies": ["synap-app"]}      # still held by a container
u["operator-made"] = {"sk": "z" * 40, "policies": []}                         # not ours
json.dump(u, open(sys.argv[1], "w"))
PY
printf 'MINIO_ACCESS_KEY=synap-app-00000000bb\nMINIO_SECRET_KEY=%s\n' "$(printf 'y%.0s' $(seq 40))" > "$CONTAINERS/backend-worker"
touch "$T/ps.fail"
door storage_keys_retire; rc=$?; keep_out
[ "$rc" != 0 ] && users_json | grep -q synap-app-00000000aa && ok "containers unreadable: nothing removed" || bad "retired without reading the containers (rc=$rc)"
rm -f "$T/ps.fail"
door storage_keys_retire; keep_out
us="$(users_json)"
! grep -qw synap-app-00000000aa <<<"$us" && grep -qw synap-app-00000000bb <<<"$us" && grep -qw operator-made <<<"$us" \
    && grep -qw "$APP_AK" <<<"$us" && grep -qw "$BK_AK" <<<"$us" \
    && ok "only the stale prefixed user went; the one a container holds, .env's and the operator's stay" || bad "retire left: $us"
rm -f "$CONTAINERS/backend-worker"

echo "L. never locks out"
h="$(sha "$D/.env")"
rm -f "$T/minio.up"
door storage_keys_ensure; rc=$?; keep_out
[ "$rc" != 0 ] && [ "$(sha "$D/.env")" = "$h" ] && ok "minio down: refused, .env untouched" || bad "minio down: rc=$rc"
touch "$T/minio.up"
# A fresh pod whose MinIO refuses every non-root user.
cp "$D/.env" "$T/env.keep"
printf 'COMPOSE_PROJECT_NAME=synap-backend\nMINIO_ACCESS_KEY=%s\nMINIO_SECRET_KEY=%s\n' "$ROOT_USER" "$ROOT_PASS" > "$D/.env"
h="$(sha "$D/.env")"; u="$(users_json)"
FAKE_MC_REFUSE_USERS=1 door storage_keys_ensure; rc=$?; keep_out
[ "$rc" != 0 ] && [ "$(sha "$D/.env")" = "$h" ] && [ "$(users_json)" = "$u" ] \
    && ok "a user MinIO takes but that fails its probe: .env untouched, the user removed again" || bad "refused probe: rc=$rc users=$(users_json)"
cp "$T/env.keep" "$D/.env"
# A broken app key (its user is gone) is re-minted.
python3 -c 'import json,sys; u=json.load(open(sys.argv[1])); u.pop(sys.argv[2]); json.dump(u, open(sys.argv[1],"w"))' "$T/mc/users.json" "$APP_AK"
door storage_keys_ensure; rc=$?; keep_out
NEW_AK="$(envval MINIO_APP_ACCESS_KEY)"
[ "$rc" = 0 ] && [ "$NEW_AK" != "$APP_AK" ] && [[ "$NEW_AK" =~ ^synap-app- ]] && [ "$(envval MINIO_BACKUP_ACCESS_KEY)" = "$BK_AK" ] \
    && ok "a broken app key is re-minted; the working backup key is kept" || bad "re-mint: rc=$rc ak=$NEW_AK"
APP_AK="$NEW_AK"; APP_SK="$(envval MINIO_APP_SECRET_KEY)"
# Move the services onto it (apply = ensure + recreate + retire).
door storage_keys_apply; rc=$?; keep_out
[ "$rc" = 0 ] && grep -qx "MINIO_ACCESS_KEY=$APP_AK" "$CONTAINERS/backend" && grep -qx "MINIO_ACCESS_KEY=$APP_AK" "$CONTAINERS/realtime" \
    && ok "apply: backend and realtime run on the scoped key" || bad "apply: rc=$rc $(head -1 "$CONTAINERS/backend")"
# Rotation onto an unhealthy backend: the previous keys come back.
touch "$T/unhealthy"
door storage_keys_apply --rotate; rc=$?; keep_out
[ "$rc" != 0 ] && [ "$(envval MINIO_APP_ACCESS_KEY)" = "$APP_AK" ] && [ "$(envval MINIO_APP_SECRET_KEY)" = "$APP_SK" ] \
    && grep -qx "MINIO_ACCESS_KEY=$APP_AK" "$CONTAINERS/backend" && users_json | grep -qw "$APP_AK" \
    && ok "rotate onto an unhealthy backend: previous keys back in .env and in the services, previous user kept" \
    || bad "unhealthy rotate: rc=$rc ak=$(envval MINIO_APP_ACCESS_KEY) $(tail -3 "$T/out")"
rm -f "$T/unhealthy"
door storage_keys_apply --rotate; rc=$?; keep_out
ROT_AK="$(envval MINIO_APP_ACCESS_KEY)"
[ "$rc" = 0 ] && [ "$ROT_AK" != "$APP_AK" ] && grep -qx "MINIO_ACCESS_KEY=$ROT_AK" "$CONTAINERS/backend" && ! users_json | grep -qw "$APP_AK" \
    && ok "rotate: new users, services moved, the old app user removed" || bad "rotate: rc=$rc new=$ROT_AK users=$(users_json)"

echo "S. no secret in any argv or output"
leak=""
for v in "$ROOT_PASS" "$(envval MINIO_APP_SECRET_KEY)" "$(envval MINIO_BACKUP_SECRET_KEY)" "$APP_SK" "$BK_SK"; do
    grep -qF -- "$v" "$CALLS" && leak="$leak argv"
    grep -qF -- "$v" "$ALL_OUT" && leak="$leak output"
done
[ -z "$leak" ] && [ -s "$CALLS" ] && ok "no secret in $(wc -l < "$CALLS" | tr -d ' ') docker/mc argvs or in any output" || bad "secret leaked:$leak"

echo "W. wiring"
SYNAP="$HERE/synap"
upd="$(awk '/^cmd_update\(\)|^_ue_apply|^ *# 5\. from here on every failure rolls back/{f=1} f' "$SYNAP")"
e="$(grep -n '_ue_storage_keys_ensure$' <<<"$upd" | head -1 | cut -d: -f1)"
mig="$(grep -nF 'docker compose run --rm backend-migrate || _ue_rollback' <<<"$upd" | head -1 | cut -d: -f1)"
v="$(grep -nF '_ue_verify "$m" "${UE_SERVICES[@]}" || _ue_rollback' <<<"$upd" | head -1 | cut -d: -f1)"
r="$(grep -n '^ *_ue_storage_keys_retire$' <<<"$upd" | head -1 | cut -d: -f1)"
[ -n "$e" ] && [ -n "$mig" ] && [ -n "$v" ] && [ -n "$r" ] && [ "$e" -lt "$mig" ] && [ "$v" -lt "$r" ] \
    && ok "update: ensure before the migrations ($e < $mig), retire after the verify ($v < $r)" || bad "update wiring e=$e mig=$mig v=$v r=$r"
grep -q 'storage_keys_apply || echo' "$SYNAP" && ok "install applies the scoped users" || bad "install does not apply"
grep -q '_bk_mc_setup read || return 1' "$HERE/deploy/pgdata-safety.sh" && grep -q '_bk_mc_setup write || return 1' "$HERE/deploy/pgdata-safety.sh" \
    && ok "backup export reads as the backup user, a restore writes as root" || bad "backup creds wiring"
# Behaviour: the export's mc alias is the backup user when .env has one.
: > "$CALLS"
( export PATH="$T/bin:$PATH" SYNAP_ENV_FILE="$D/.env"; . "$HERE/deploy/pgdata-safety.sh" 2>/dev/null
  _bk_bin() { echo "$T/bin/mc"; }; _bk_env_file() { echo "$D/.env"; }; _bk_mc_setup read ) >/dev/null 2>&1
grep -q "alias set synapbk .* $(envval MINIO_BACKUP_ACCESS_KEY) " "$CALLS" && ! grep -q "alias set synapbk .* $ROOT_USER " "$CALLS" \
    && ok "the export's mc runs as $(envval MINIO_BACKUP_ACCESS_KEY), not root" || bad "export alias: $(grep 'alias set' "$CALLS" | sed 's/ [^ ]*$/ ***/')"

echo ""
echo "storage-keys: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
