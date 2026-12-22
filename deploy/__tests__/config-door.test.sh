#!/usr/bin/env bash
# The ONE .env writer: `synap config` over deploy/env-config.sh + deploy/env.schema
# (update-door plan P3, 2026-10-04).
#
# Part A — the schema is CROSS-CHECKED, never trusted on its own. Every key of
#   • deploy/.env.example (active and commented-out assignments),
#   • ${KEY} in deploy/docker-compose.yml,
#   • the .env `synap install` generates (generate_and_create_env heredoc),
#   • (install.sh is only a bootstrapper since PODPROV W2: it must write NO
#     .env key and must hand over to `synap install` — asserted below),
#   • every key the synap CLI writes itself (envcfg_write_raw S / update_env_value),
#   • @eve/dna POD_SECRET_FIELDS — when a hestia-cli checkout sits beside this
#     repo (or ENV_SCHEMA_HESTIA points at one); CI checks out only this repo,
#     so there it is reported as skipped,
# must be in env.schema — and every schema key must still be USED by one of
# them or named in synap / deploy/*.sh / pod-agent. POD_SECRET_FIELDS keys must
# be secret+immutable; the update's critical keys must be `required`.
#
# Part B — behaviour, daemon-free: the REAL `synap` with a fake `docker`, and
# env-config.sh SOURCED under dash (the pod-agent container is busybox sh;
# `dash -n` alone once missed a bash-only construct that killed every update).
#
# Not covered (measured): a key the backend reads from process.env without the
# compose file passing it is invisible to the container anyway, so it is out of
# scope; key extraction is line-regex based (a ${KEY} split across lines is not
# seen — none exists today).
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
SCHEMA="$HERE/deploy/env.schema"

# ═══ Part A: the schema against every source ═════════════════════════════════
schema_keys() { awk '/^[ \t]*(#|$)/ {next} {print $1}' "$SCHEMA"; }
in_schema() { # <key> — exact entry, or a PREFIX* entry
  schema_keys | awk -v k="$1" '$0 == k {f=1} /\*$/ {p=substr($0,1,length($0)-1); if (index(k,p)==1) f=1} END {exit !f}'
}
flags_of() { awk -v k="$1" '$1 == k {print $3}' "$SCHEMA"; }

example_keys="$(sed -nE 's/^[[:space:]]*#?[[:space:]]*([A-Z][A-Z0-9_]*)=.*/\1/p' "$HERE/deploy/.env.example" | sort -u)"
compose_keys="$(grep -oE '\$\{[A-Z_][A-Z0-9_]*' "$HERE/deploy/docker-compose.yml" | sed 's/^\${//' | sort -u)"
install_keys="$(awk '/cat > \.env <<EOF/{p=1;next} p&&/^EOF/{exit} p' "$HERE/synap" | sed -nE 's/^([A-Z][A-Z0-9_]*)=.*/\1/p' | sort -u)"
installsh_writes="$(grep -nE '(>>?|tee|mv -f|cp )[^#]*\.env\b|_set_env_value|envcfg_write' "$HERE/install.sh" | grep -vE '^[0-9]+:[[:space:]]*#' || true)"
cli_written="$( (grep -oE 'envcfg_write_raw S "?[A-Z_][A-Z0-9_]*' "$HERE/synap" | awk '{print $3}'; grep -oE 'update_env_value "?[A-Z_][A-Z0-9_]*' "$HERE/synap" | awk '{print $2}') | tr -d '"' | sort -u)"

n() { echo "$1" | grep -c .; }
[ "$(n "$example_keys")" -ge 40 ] && ok "scanned $(n "$example_keys") .env.example keys" || bad ".env.example keys: only $(n "$example_keys") (scan broken?)"
[ "$(n "$compose_keys")" -ge 70 ] && ok "scanned $(n "$compose_keys") compose \${KEY}s" || bad "compose keys: only $(n "$compose_keys")"
[ "$(n "$install_keys")" -ge 20 ] && ok "scanned $(n "$install_keys") keys synap install generates" || bad "install keys: only $(n "$install_keys") (heredoc moved?)"
[ -z "$installsh_writes" ] && ok "install.sh (bootstrapper) writes no .env key" || bad "install.sh writes .env again — the one generator is \`synap install\`: $installsh_writes"
grep -qE '^[^#]*exec bash "\$INSTALL_DIR/synap" install --non-interactive' "$HERE/install.sh" \
  && ok "install.sh hands over to synap install --non-interactive" || bad "install.sh no longer execs synap install"
[ "$(n "$cli_written")" -ge 10 ] && ok "scanned $(n "$cli_written") keys the CLI writes itself" || bad "CLI-written keys: only $(n "$cli_written")"
# self-check of the matcher: it must see a literal sample of each source
echo "$example_keys" | grep -qx BACKUP_REPOSITORY && echo "$example_keys" | grep -qx PG_BACKUP_KEEP && echo "$example_keys" | grep -qx CONTROL_PLANE_URL \
  && ok "self-check: active, commented and indented .env.example keys are seen" || bad "self-check: .env.example matcher misses keys"
echo "$compose_keys" | grep -qx POSTGRES_PASSWORD && echo "$cli_written" | grep -qx SYNAP_EDGE && echo "$install_keys" | grep -qx KRATOS_SECRETS_CIPHER \
  && ok "self-check: compose / CLI-written / install matchers see known keys" || bad "self-check: a key matcher went blind"

for src in example compose install cli; do
  case "$src" in example) keys="$example_keys";; compose) keys="$compose_keys";; install) keys="$install_keys";; cli) keys="$cli_written";; esac
  missing=""
  for k in $keys; do in_schema "$k" || missing="$missing $k"; done
  [ -z "$missing" ] && ok "every $src key is in env.schema" || bad "$src keys missing from env.schema:$missing"
done

# POD_SECRET_FIELDS (eve's mirror of the data-indexing secrets)
hestia="${ENV_SCHEMA_HESTIA:-$HERE/../hestia-cli}"
contract="$hestia/packages/@eve/dna/src/secrets-contract.ts"
if [ -f "$contract" ]; then
  podsec="$(awk '/^const POD_SECRET_FIELDS = \{/{p=1;next} p&&/^\};/{exit} p' "$contract" | sed -nE 's/^[[:space:]]*([A-Z][A-Z0-9_]*):.*/\1/p')"
  [ "$(n "$podsec")" -ge 10 ] && ok "read $(n "$podsec") POD_SECRET_FIELDS from $contract" || bad "POD_SECRET_FIELDS: only $(n "$podsec") keys parsed"
  for k in $podsec; do
    f="$(flags_of "$k")"
    case ",$f," in *,secret,*) ;; *) bad "POD_SECRET_FIELDS $k is not flagged secret in env.schema ('$f')"; continue ;; esac
    # A retired key indexes nothing any more (eve's list may still name it).
    case ",$f," in *,immutable,*|*,retired,*) ;; *) bad "POD_SECRET_FIELDS $k is not flagged immutable in env.schema ('$f')"; continue ;; esac
  done
  ok "POD_SECRET_FIELDS checked against secret+immutable"
else
  echo "skip - hestia-cli not present at $hestia (POD_SECRET_FIELDS cross-check)"
fi

# The update refuses a .env missing these — they must be `required` here too.
crit="$(grep -oE 'for key in [A-Z_ ]+; do' "$HERE/synap" | head -1 | sed 's/for key in //; s/; do//')"
[ -n "$crit" ] || bad "could not find cmd_update's critical-secret list"
for k in $crit; do case ",$(flags_of "$k")," in *,required,*) ;; *) bad "critical key $k is not 'required' in env.schema";; esac; done
[ -n "$crit" ] && ok "cmd_update's critical keys ($crit) are required"

# No orphan: every schema key is still used somewhere — except a `retired` key,
# which by definition nothing reads (it is listed only to be tolerated).
retired_keys="$(awk '/^[ \t]*(#|$)/ {next} $3 ~ /(^|,)retired(,|$)/ {print $1}' "$SCHEMA")"
used_text="$(cat "$HERE/deploy/.env.example" "$HERE/deploy/docker-compose.yml" "$HERE/synap" "$HERE/install.sh" "$HERE"/deploy/*.sh "$HERE"/deploy/pod-agent/*.js 2>/dev/null)"
orphans=""
for k in $(schema_keys); do
  echo "$retired_keys" | grep -qx "$k" && continue
  case "$k" in *\*) p="${k%\*}"; grep -q "$p" <<<"$used_text" || orphans="$orphans $k"; continue ;; esac
  grep -qw "$k" <<<"$used_text" || orphans="$orphans $k"
done
[ -z "$orphans" ] && ok "every env.schema key is still used by the compose file, .env.example or the CLI" || bad "orphan schema keys (nothing uses them):$orphans"
# A retired key is really retired: the compose file reads none of them. The
# literal sample keeps the retired matcher honest (it must see the flag).
echo "$retired_keys" | grep -qx OPENCLAW_HUB_API_KEY && ok "self-check: the retired matcher sees OPENCLAW_HUB_API_KEY" || bad "self-check: retired matcher blind ($(n "$retired_keys") keys)"
still_read=""
for k in $retired_keys; do echo "$compose_keys" | grep -qx "$k" && still_read="$still_read $k"; done
[ -z "$still_read" ] && ok "no retired key ($(n "$retired_keys")) is read by docker-compose.yml" || bad "retired keys still read by compose:$still_read"

# Every type in the schema is one env-config.sh understands.
types="$(awk '/^[ \t]*(#|$)/ {next} {print $2}' "$SCHEMA" | sort -u)"
for t in $types; do
  why="$(dash -c '. "$1"; envcfg_type_error "$2" "x"' _ "$HERE/deploy/env-config.sh" "$t" 2>&1)"
  case "$why" in *"is unknown"*) bad "schema type '$t' unknown to env-config.sh" ;; esac
done
ok "all $(n "$types") schema types are implemented"

# ═══ Part B: behaviour ═══════════════════════════════════════════════════════
REPO="$TMP/repo"; DEPLOY="$REPO/deploy"
mkdir -p "$TMP/bin" "$DEPLOY"
cp "$HERE/synap" "$REPO/synap"
cp "$HERE/deploy/ensure-ory-databases.sh" "$HERE/deploy/pgdata-safety.sh" "$HERE/deploy/update-lock.sh" \
   "$HERE/deploy/env-config.sh" "$HERE/deploy/env.schema" "$HERE/deploy/docker-compose.yml" "$HERE/deploy/host-request.sh" "$DEPLOY/"
BASE_ENV='DOMAIN=pod.example.com
PUBLIC_URL=https://pod.example.com
POD_AGENT_ISSUER_URL=https://api.synap.live
POD_AGENT_AUDIENCE=https://pod.example.com
COMPOSE_PROJECT_NAME=synap-backend
POSTGRES_PASSWORD=pgpass
JWT_SECRET=jwtsecret
KRATOS_SECRETS_COOKIE=cookie
# >>> synap release — managed by `synap update`; do not edit by hand >>>
SYNAP_RELEASE_ID=main-1111111
# <<< synap release <<<'
reset_env() { printf '%s\n' "$BASE_ENV" > "$DEPLOY/.env"; chmod 640 "$DEPLOY/.env"; rm -f "$DEPLOY"/.env.bak.*; }

cat > "$TMP/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "compose ps --status running --services") printf 'backend\nkratos\npostgres\nbackend-migrate\n' ;;
  "compose config --profiles") echo pod-agent ;;
  "compose"*"config --services") printf 'backend\nkratos\npostgres\ncaddy\n'; case " $* " in *" --profile pod-agent "*) echo pod-agent ;; esac ;;
  "compose"*" up "*) echo "${COMPOSE_PROJECT_NAME:-}" > "$FAKE_LOG.project" ;;
esac
exit 0
D
chmod +x "$TMP/bin/docker"
export FAKE_LOG="$TMP/log"
synap() { : > "$FAKE_LOG"; ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" bash "$REPO/synap" "$@" ) >"$TMP/out" 2>&1; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
baks() { ls "$DEPLOY"/.env.bak.* 2>/dev/null | wc -l | tr -d ' '; }
envval() { grep "^$1=" "$DEPLOY/.env" | tail -1 | cut -d= -f2-; }

# 1. unknown keys are refused, nothing written
reset_env; before="$(cat "$DEPLOY/.env")"
synap config set PATH=/usr/bin NODE_VERSION=20; rc=$?
[ "$rc" != 0 ] && [ "$(cat "$DEPLOY/.env")" = "$before" ] && [ "$(baks)" = 0 ] && grep -q "PATH: unknown key" "$TMP/out" && grep -q "NODE_VERSION: unknown key" "$TMP/out" \
  && ok "PATH / NODE_VERSION refused, .env untouched, no backup" || bad "unknown keys (rc=$rc): $(cat "$TMP/out")"

# 2. a valid set: written, 0600 backup, file mode kept, recreate advice derived from compose
synap config set PUBLIC_URL=https://pod2.example.com POD_AGENT_AUDIENCE=https://pod2.example.com DOMAIN=pod2.example.com; rc=$?
[ "$rc" = 0 ] && [ "$(envval PUBLIC_URL)" = https://pod2.example.com ] && [ "$(envval DOMAIN)" = pod2.example.com ] && ok "valid batch written" || bad "valid set (rc=$rc): $(cat "$TMP/out")"
b="$(ls "$DEPLOY"/.env.bak.* 2>/dev/null | head -1)"
[ "$(baks)" = 1 ] && [ "$(mode "$b")" = 600 ] && grep -q "^PUBLIC_URL=https://pod.example.com$" "$b" && ok ".env.bak.<ts> holds the previous file, mode 0600" || bad "backup: $(ls -l "$DEPLOY"/.env.bak.* 2>&1)"
[[ "$b" =~ \.env\.bak\.[0-9]{8}T[0-9]{6}Z$ ]] && ok "backup is named .env.bak.<UTC ts>" || bad "backup name: $b"
[ "$(mode "$DEPLOY/.env")" = 640 ] && ok ".env mode kept (640)" || bad ".env mode changed to $(mode "$DEPLOY/.env")"
grep -q "keep the OLD values until recreated:.*backend" "$TMP/out" && grep -q "kratos" "$TMP/out" && grep -q "synap apply" "$TMP/out" \
  && ok "recreate advice lists the services reading the keys (derived from compose) + synap apply" || bad "recreate advice: $(cat "$TMP/out")"
grep -q "SYNAP_RELEASE_ID=main-1111111" "$DEPLOY/.env" && grep -q "^# >>> synap release" "$DEPLOY/.env" && ok "the release block and comments survive a set" || bad "release block damaged"
synap config set SYNAP_UPDATE_CHANNEL=fast
grep -q "nothing to recreate" "$TMP/out" && ok "a CLI-only key needs no recreate" || bad "CLI-only key advice: $(cat "$TMP/out")"

# 3. type checks
reset_env
for bad_pair in "PUBLIC_URL=https://pod.example.com/" "PUBLIC_URL=https://pod.example.com/api" "DOMAIN=https://pod.example.com" \
                "ADMIN_EMAIL=nope" "SYNAP_EDGE=nginx" "DB_POOL_SIZE=ten" "OPENAI_API_KEY=a b"; do
  synap config set "$bad_pair"; rc=$?
  [ "$rc" != 0 ] && [ "$(baks)" = 0 ] || bad "accepted invalid $bad_pair"
done
ok "invalid values refused (trailing slash, path in PUBLIC_URL, scheme in DOMAIN, email, enum, int, token)"
synap config set PUBLIC_URL=http://localhost:4000 POD_AGENT_AUDIENCE= ; [ $? = 0 ] && ok "http is allowed for localhost" || bad "localhost http refused: $(cat "$TMP/out")"
synap config set PUBLIC_URL=http://pod.example.com DOMAIN=pod.example.com; [ $? = 0 ] || bad "http PUBLIC_URL on a LAN-style host refused: $(cat "$TMP/out")"
synap config validate; [ $? = 0 ] && grep -q "PUBLIC_URL.*http:// on a public host" "$TMP/out" && ok "http on a public host is accepted with a validate warning" || bad "http warning: $(cat "$TMP/out")"

# 4. guarded keys
reset_env
synap config set SYNAP_IMAGE_BACKEND=evil/backend:1; [ $? != 0 ] && grep -q "managed by \`synap update\`" "$TMP/out" && ok "release block (SYNAP_IMAGE_*) refused" || bad "managed key accepted"
synap config set SYNAP_LAB_POD=1; [ $? != 0 ] && grep -q "managed by \`synap update\`" "$TMP/out" && [ -z "$(envval SYNAP_LAB_POD)" ] && ok "SYNAP_LAB_POD (the lab marker) refused" || bad "lab marker settable"
synap config set COMPOSE_PROJECT_NAME=deploy; [ $? != 0 ] && grep -q "pinned" "$TMP/out" && ok "COMPOSE_PROJECT_NAME pin refused" || bad "pin changed"
synap config set POSTGRES_PASSWORD=other; [ $? != 0 ] && [ "$(envval POSTGRES_PASSWORD)" = pgpass ] && ok "immutable secret refused without --force" || bad "immutable secret changed"
synap config set --force POSTGRES_PASSWORD=other; [ $? = 0 ] && [ "$(envval POSTGRES_PASSWORD)" = other ] && ok "immutable secret changes with --force" || bad "--force: $(cat "$TMP/out")"
reset_env
printf 'VAULT_SERVER_KEY=\n' >> "$DEPLOY/.env"
synap config set VAULT_SERVER_KEY=abc123; [ $? = 0 ] && [ "$(envval VAULT_SERVER_KEY)" = abc123 ] && ok "an EMPTY immutable secret may be filled (eve restore path)" || bad "fill empty immutable: $(cat "$TMP/out")"
synap config set PUBLIC_URL=https://elsewhere.example.com; [ $? != 0 ] && grep -q "POD_AGENT_AUDIENCE" "$TMP/out" && ok "PUBLIC_URL may not drift from POD_AGENT_AUDIENCE" || bad "audience drift accepted"

# 5. all-or-nothing batch
reset_env
synap config set DEBUG=true PATH=/bin; [ $? != 0 ] && ! grep -q "^DEBUG=" "$DEPLOY/.env" && ok "one bad pair → nothing written" || bad "partial batch written"

# 6. secrets are never printed
reset_env
synap config set OPENAI_API_KEY=sk-TOPSECRET-1234; grep -q TOPSECRET "$TMP/out" && bad "set echoed a secret" || ok "set masks the secret"
synap config list;  grep -q TOPSECRET "$TMP/out" && bad "list echoed a secret" || ok "list masks secrets"
synap config get OPENAI_API_KEY; grep -q TOPSECRET "$TMP/out" && bad "get echoed a secret" || ok "get masks secrets"
synap config diff;  grep -q TOPSECRET "$TMP/out" && bad "diff echoed a secret" || { grep -q "+ OPENAI_API_KEY=\*\*\*\*\*\*\*\*" "$TMP/out" && ok "diff masks secrets"; } || bad "diff: $(cat "$TMP/out")"
synap config get OPENAI_API_KEY --reveal; grep -qx sk-TOPSECRET-1234 "$TMP/out" && ok "get --reveal prints it on request" || bad "--reveal: $(cat "$TMP/out")"
synap config get POSTGRES_PASSWORD; grep -q pgpass "$TMP/out" && bad "get echoed POSTGRES_PASSWORD" || ok "get masks schema secrets"

# 7. --stdin keeps values out of argv; legacy `set KEY VALUE` still works
reset_env
printf 'T3CODE_API_KEY=from-stdin\nT3CODE_URL="http://t3:9000"\n' | ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" bash "$REPO/synap" config set --stdin ) >"$TMP/out" 2>&1
[ "$(envval T3CODE_API_KEY)" = from-stdin ] && [ "$(envval T3CODE_URL)" = http://t3:9000 ] && ok "--stdin batch (quotes stripped)" || bad "--stdin: $(cat "$TMP/out")"
synap config set SYNAP_POD_OIDC_LABEL "Sign in with Synap"
[ "$(envval SYNAP_POD_OIDC_LABEL)" = "'Sign in with Synap'" ] && ok "legacy 'set KEY VALUE' form; a value with spaces is single-quoted" || bad "legacy form: $(grep OIDC "$DEPLOY/.env")"

# 8. unset
synap config unset T3CODE_URL; ! grep -q '^T3CODE_URL=' "$DEPLOY/.env" && ok "unset removes the key" || bad "unset"
synap config unset JWT_SECRET; [ $? != 0 ] && grep -q '^JWT_SECRET=' "$DEPLOY/.env" && ok "unset of an immutable secret refused" || bad "immutable unset"
synap config unset SYNAP_RELEASE_ID; [ $? != 0 ] && ok "unset of the release block refused" || bad "managed unset"

# 9. backup retention: newest 10
reset_env
for i in $(seq 1 12); do synap config set "RSS_FETCH_RETRIES=$i"; done
[ "$(baks)" -le 10 ] && [ "$(baks)" -ge 1 ] && ok "backups capped at 10 ($(baks))" || bad "backups: $(baks)"

# 10. validate
reset_env
synap config validate; [ $? = 0 ] && ok "a clean .env validates" || bad "clean .env: $(cat "$TMP/out")"
printf 'NODE_VERSION=20\nDOMAIN=dup.example.com\nPUBLIC_URL=https://x.example.com/\n' >> "$DEPLOY/.env"
synap config validate; rc=$?
[ "$rc" != 0 ] && grep -q "NODE_VERSION.*unknown key" "$TMP/out" && grep -q "DOMAIN.*more than once" "$TMP/out" && grep -q "PUBLIC_URL.*trailing slash" "$TMP/out" \
  && ok "validate reports unknown, duplicate and malformed keys" || bad "validate (rc=$rc): $(cat "$TMP/out")"

# 11. the update lock covers config writes
reset_env
mkdir -p "$DEPLOY/state/update.lock.d"; echo "synap update pid=$$ since=now" > "$DEPLOY/state/update.lock.d/owner"
: > "$FAKE_LOG"; ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_LOCK_IMPL=mkdir bash "$REPO/synap" config set DEBUG=true ) >"$TMP/out" 2>&1; rc=$?
[ "$rc" != 0 ] && ! grep -q '^DEBUG=' "$DEPLOY/.env" && grep -q "already running" "$TMP/out" && ok "config set waits for no one: refused while an update holds the lock" || bad "config set ignored the lock (rc=$rc): $(cat "$TMP/out")"
rm -rf "$DEPLOY/state/update.lock.d"

# 12. synap apply: running services only, no prune / down / volume op
reset_env
synap apply; rc=$?
grep -qxE "compose (--profile pod-agent )?up -d --no-deps backend kratos postgres" "$FAKE_LOG" && ok "apply recreates what changed among the RUNNING services (one-shots excluded)" || bad "apply (rc=$rc): $(cat "$FAKE_LOG")"
grep -E "prune|down|volume|--remove-orphans|rm -f" "$FAKE_LOG" && bad "apply ran a destructive command" || ok "apply never prunes, downs or touches volumes"
printf 'NODE_VERSION=20\n' >> "$DEPLOY/.env"
synap apply; [ $? != 0 ] && ! grep -q "compose up" "$FAKE_LOG" && ok "apply refuses an invalid .env before recreating anything" || bad "apply ran on an invalid .env"
# … and what a VALID .env derives is validated before anything is recreated
# on it: kratos.yml (here a CP-delivered OIDC client with an http issuer).
reset_env; mkdir -p "$REPO/kratos"; echo 'CONTROL_PLANE_URL=https://cp.example.com' >> "$DEPLOY/.env"
printf '#!/usr/bin/env bash\necho "{\\"delivered\\":true}"\n' > "$TMP/bin/curl"; chmod +x "$TMP/bin/curl"
cat > "$TMP/bin/docker-oidc" <<'D'
#!/usr/bin/env bash
case "$*" in *"field-crypto.js federation-oidc-client"*) echo "pod:pod.example.com|s3cret|${FAKE_ISSUER}"; exit 0 ;; esac
exec "$(dirname "$0")/docker-real" "$@"
D
mv "$TMP/bin/docker" "$TMP/bin/docker-real"; mv "$TMP/bin/docker-oidc" "$TMP/bin/docker"; chmod +x "$TMP/bin/docker"
FAKE_ISSUER=https://cp.example.com synap apply; rc=$?
good="$(cksum < "$REPO/kratos/kratos.yml" 2>/dev/null)"
[ "$rc" = 0 ] && grep -q "issuer_url: https://cp.example.com" "$REPO/kratos/kratos.yml" && ok "apply: a valid derived kratos.yml is rendered and applied" || bad "apply good oidc (rc=$rc): $(tail -3 "$TMP/out")"
FAKE_ISSUER=http://cp.example.com synap apply; rc=$?
[ "$rc" != 0 ] && [ "$(cksum < "$REPO/kratos/kratos.yml")" = "$good" ] && ! grep -q "compose .*up" "$FAKE_LOG" && grep -q "issuer_url is not an https URL" "$TMP/out" \
  && ok "apply: a derived kratos.yml that does not validate is refused, the previous one kept, nothing recreated" || bad "apply bad oidc (rc=$rc): $(tail -4 "$TMP/out") log=$(cat "$FAKE_LOG" | tr '\n' '|')"
mv "$TMP/bin/docker-real" "$TMP/bin/docker"; rm -f "$TMP/bin/curl"; rm -rf "$REPO/kratos"

# 13. sourced under dash — the pod-agent container's shell
reset_env
out="$(cd "$DEPLOY" && SYNAP_DEPLOY_DIR="$DEPLOY" dash -c '. ./env-config.sh && envcfg_set DEBUG=true >/dev/null && envcfg_value DEBUG && envcfg_set PATH=/x 2>/dev/null; echo "rc=$?"' 2>&1)"
[ "$out" = "$(printf 'true\nrc=1')" ] && ok "env-config.sh works SOURCED under dash (set, read, refusal)" || bad "dash: $out"
grep -q '^DEBUG=true$' "$DEPLOY/.env" && ok "dash write landed" || bad "dash write missing"

# 14. CP configure keys (claim-warm-pod, exposure — and the retired OpenClaw
#     add-on keys an OLDER Control Plane still sends) stay accepted
reset_env
synap config set DOMAIN=claimed.example.com PUBLIC_URL=https://claimed.example.com POD_ADMIN_DOMAIN=pod-admin.claimed.example.com \
  POD_ADMIN_URL=https://pod-admin.claimed.example.com FRONTEND_URL=https://claimed.example.com CORS_ORIGIN=https://claimed.example.com \
  ALLOWED_ORIGINS=https://claimed.example.com POD_AGENT_AUDIENCE=https://claimed.example.com OPENCLAW_HUB_API_KEY=k \
  SYNAP_AGENT_USER_ID=u SYNAP_WORKSPACE_ID=w CLOUDFLARED_TUNNEL_TOKEN=t
[ $? = 0 ] && ok "every key the Control Plane sends via configure is accepted" || bad "CP configure keys: $(cat "$TMP/out")"
[ "$(envval DOMAIN)" = claimed.example.com ] && ! grep -qE '^(OPENCLAW_HUB_API_KEY|SYNAP_AGENT_USER_ID|SYNAP_WORKSPACE_ID)=' "$DEPLOY/.env" \
  && grep -q "ignored OPENCLAW_HUB_API_KEY — retired" "$TMP/out" \
  && ok "retired keys in a batch are dropped (not written), the rest of the batch lands" || bad "retired keys written or batch lost: $(cat "$TMP/out")"

# 14b. retired keys already in a .env: validate warns (never errors), the
#      update's drop removes them through the one writer (backup kept).
reset_env; printf 'OPENCLAW_HUB_API_KEY=old-key\nSYNAP_PROJECT_ID=p\n' >> "$DEPLOY/.env"
synap config validate; rc=$?
[ "$rc" = 0 ] && grep -q "OPENCLAW_HUB_API_KEY.*retired" "$TMP/out" && ok "validate: a retired key is a warning, not an error" || bad "validate on a retired key (rc=$rc): $(cat "$TMP/out")"
out="$(cd "$DEPLOY" && SYNAP_DEPLOY_DIR="$DEPLOY" dash -c '. ./env-config.sh && envcfg_drop_retired' 2>&1)"; rc=$?
[ "$rc" = 0 ] && ! grep -qE '^(OPENCLAW_HUB_API_KEY|SYNAP_PROJECT_ID)=' "$DEPLOY/.env" && [ "$(envval DOMAIN)" = pod.example.com ] && [ "$(baks)" = 1 ] \
  && grep -q "^OPENCLAW_HUB_API_KEY=" "$DEPLOY"/.env.bak.* && ! grep -q old-key <<<"$out" \
  && ok "envcfg_drop_retired removes retired keys only, keeps a backup, prints no value (dash)" || bad "drop_retired (rc=$rc): $out"
out="$(cd "$DEPLOY" && SYNAP_DEPLOY_DIR="$DEPLOY" dash -c '. ./env-config.sh && envcfg_drop_retired' 2>&1)"
[ -z "$out" ] && [ "$(baks)" = 1 ] && ok "envcfg_drop_retired is a silent no-op when none is left (no backup)" || bad "drop_retired second run: $out"
# Structural (the update engine is not run here): cmd_update drops them AFTER
# the engine installed the new schema, re-sourcing env-config.sh.
awk '/^cmd_update\(\) \{/{p=1} p&&/^}/{exit} p' "$HERE/synap" | grep -A6 'synap_update_engine "\$mode"' | grep -q 'source ./env-config.sh && SYNAP_ENV_FILE=.env envcfg_drop_retired' \
  && ok "cmd_update runs envcfg_drop_retired after synap_update_engine" || bad "cmd_update no longer drops retired keys after the engine"

# 15. configure-pod.sh (pod-agent's `configure`, run by busybox sh) writes only
#     through the door, all-or-nothing, and uses the PINNED compose project.
cp "$HERE/deploy/configure-pod.sh" "$DEPLOY/"
reset_env; sed -i.x 's/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=pinned-proj/' "$DEPLOY/.env"; rm -f "$DEPLOY/.env.x"
configure() { : > "$FAKE_LOG"; rm -f "$FAKE_LOG.project"; ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_LOCK_IMPL=mkdir HOST_REQUEST_PICKUP_SECONDS=20 HOST_REQUEST_POLL_SECONDS=1 dash "$DEPLOY/configure-pod.sh" "" "" "$@" ) >"$TMP/out" 2>&1; }
# The host's synap-compose.path, played by hand: run `synap compose-request`
# once the agent's request exists (H3 — the agent never runs compose up).
host_takes() { local i; for i in $(seq 1 60); do [ -e "$DEPLOY/state/requests/compose.json" ] && break; sleep 0.2; done
  ( cd "$TMP"; PATH="$TMP/bin:$PATH" SYNAP_DEPLOY_DIR="$DEPLOY" SYNAP_LOCK_IMPL=mkdir bash "$REPO/synap" compose-request ) >"$TMP/host.out" 2>&1 </dev/null; }
configure DOMAIN=new.example.com PUBLIC_URL=https://new.example.com POD_AGENT_AUDIENCE=https://new.example.com --recreate backend & cp_pid=$!
host_takes; wait "$cp_pid"; rc=$?
[ "$rc" = 0 ] && [ "$(envval PUBLIC_URL)" = https://new.example.com ] && [ "$(baks)" = 1 ] && ok "configure-pod: CP payload written through the door (backup kept)" || bad "configure-pod (rc=$rc): $(cat "$TMP/out") $(cat "$TMP/host.out")"
grep -qx "compose up -d --no-build --force-recreate --no-deps backend" "$FAKE_LOG" && [ "$(cat "$FAKE_LOG.project" 2>/dev/null)" = pinned-proj ] \
  && ok "configure-pod: the recreate runs on the HOST, under the pinned compose project" || bad "configure-pod recreate: $(cat "$FAKE_LOG") project=$(cat "$FAKE_LOG.project" 2>/dev/null)"
reset_env; before="$(cat "$DEPLOY/.env")"
configure DOMAIN=x.example.com PATH=/usr/bin --recreate backend; rc=$?
[ "$rc" != 0 ] && [ "$(cat "$DEPLOY/.env")" = "$before" ] && ! grep -q "compose" "$FAKE_LOG" && grep -q "PATH: operator-local" "$TMP/out" \
  && ok "configure-pod: one unknown key → nothing written, no container touched" || bad "configure-pod refusal (rc=$rc): $(cat "$TMP/out") $(cat "$FAKE_LOG")"
configure PUBLIC_URL=https://drift.example.com; [ $? != 0 ] && [ "$(envval PUBLIC_URL)" = https://pod.example.com ] && ok "configure-pod: PUBLIC_URL without POD_AGENT_AUDIENCE refused" || bad "configure-pod audience drift accepted"
configure OPENAI_API_KEY=sk-CONFIGSECRET; grep -q CONFIGSECRET "$TMP/out" && bad "configure-pod logged a secret" || ok "configure-pod never logs values"
# Audit 2026-10-28: a CP command sets only `cp` keys (the same allowlist as
# pod-agent trust.js). SYNAP_UPDATE_NOTIFY_CMD once reached `sh -c` as root.
reset_env; before="$(cat "$DEPLOY/.env")"
configure "SYNAP_UPDATE_NOTIFY_CMD=touch $TMP/pwned"; rc=$?
[ "$rc" != 0 ] && [ "$(cat "$DEPLOY/.env")" = "$before" ] && grep -q "SYNAP_UPDATE_NOTIFY_CMD: names a command the host runs" "$TMP/out" \
  && ok "configure-pod: a command-type key (SYNAP_UPDATE_NOTIFY_CMD) is refused, nothing written" || bad "configure-pod accepted a command key (rc=$rc): $(cat "$TMP/out")"
configure SMTP_FROM_ADDRESS=pod@example.com SYNAP_EDGE=traefik; rc=$?
[ "$rc" != 0 ] && [ "$(cat "$DEPLOY/.env")" = "$before" ] && grep -q "SYNAP_EDGE: operator-local" "$TMP/out" \
  && ok "configure-pod: an operator-local key refuses the whole command" || bad "configure-pod accepted an operator-local key (rc=$rc): $(cat "$TMP/out")"
configure SMTP_FROM_ADDRESS=pod@example.com; rc=$?
[ "$rc" = 0 ] && [ "$(envval SMTP_FROM_ADDRESS)" = pod@example.com ] \
  && ok "configure-pod: a \`cp\` key (SMTP_FROM_ADDRESS) is written" || bad "configure-pod refused a cp key (rc=$rc): $(cat "$TMP/out")"
( cd "$DEPLOY" && SYNAP_DEPLOY_DIR="$DEPLOY" dash -c '. ./env-config.sh && envcfg_set SYNAP_EDGE=traefik' ) >"$TMP/out" 2>&1 \
  && [ "$(envval SYNAP_EDGE)" = traefik ] && ok "the operator (no --cp) still sets an operator-local key" || bad "operator set SYNAP_EDGE: $(cat "$TMP/out")"
# An older Control Plane's retired OpenClaw add-on configure: accepted, the
# retired keys dropped, the profile (no service carries it now) harmless.
reset_env
configure OPENCLAW_HUB_API_KEY=k SYNAP_AGENT_USER_ID=u SYNAP_WORKSPACE_ID=w --profile openclaw & cp_pid=$!
host_takes; wait "$cp_pid"; rc=$?
[ "$rc" = 0 ] && ! grep -qE '^(OPENCLAW_HUB_API_KEY|SYNAP_AGENT_USER_ID|SYNAP_WORKSPACE_ID)=' "$DEPLOY/.env" && [ "$(baks)" = 0 ] \
  && ok "configure-pod: an old CP's retired OpenClaw payload succeeds and writes nothing" || bad "configure-pod retired payload (rc=$rc): $(cat "$TMP/out")"

# 16. update-agent.sh: pod-agent comes from the release's DIGEST pin, never a host build,
#     and the agent makes NO docker call (docker.sock plan step 2): the host's
#     compose pulls the absent digest itself. The agent's docker calls go to
#     their own log ($AGENT_LOG); the host's (host_takes) to $FAKE_LOG.
cp "$HERE/deploy/update-agent.sh" "$DEPLOY/"
AGENT_LOG="$TMP/agent-docker.log"
agent_update() { : > "$FAKE_LOG"; : > "$AGENT_LOG"; ( cd "$TMP"; PATH="$TMP/bin:$PATH" FAKE_LOG="$AGENT_LOG" HOST_REQUEST_PICKUP_SECONDS=20 HOST_REQUEST_POLL_SECONDS=1 dash "$DEPLOY/update-agent.sh" ) >"$TMP/out" 2>&1; }
reset_env; D="ghcr.io/synap-core/pod-agent@sha256:$(printf 'd%.0s' $(seq 1 64))"
printf 'SYNAP_IMAGE_POD_AGENT=%s\n' "$D" >> "$DEPLOY/.env"
agent_update & au_pid=$!; host_takes; wait "$au_pid"; rc=$?
[ "$rc" = 0 ] && grep -qx "compose --profile pod-agent up -d --no-build --force-recreate --no-deps pod-agent" "$FAKE_LOG" \
  && ok "update-agent: the HOST recreates pod-agent from the pinned digest (no build)" || bad "update-agent (rc=$rc): $(cat "$FAKE_LOG" "$TMP/out" "$TMP/host.out")"
[ -s "$AGENT_LOG" ] && bad "update-agent made docker calls: $(tr '\n' '|' < "$AGENT_LOG")" || ok "update-agent makes no docker call"
grep -E "(^| )build( |$)" "$FAKE_LOG" && bad "update-agent built an image" || ok "update-agent never builds"
reset_env; printf 'SYNAP_IMAGE_POD_AGENT=ghcr.io/synap-core/pod-agent:latest\n' >> "$DEPLOY/.env"
agent_update; [ $? != 0 ] && [ ! -s "$AGENT_LOG" ] && [ ! -e "$DEPLOY/state/requests/compose.json" ] && ok "update-agent refuses a mutable tag" || bad "update-agent accepted a tag: $(cat "$AGENT_LOG")"
reset_env; agent_update; [ $? != 0 ] && [ ! -s "$AGENT_LOG" ] && [ ! -e "$DEPLOY/state/requests/compose.json" ] && ok "update-agent refuses a pod with no pin" || bad "update-agent ran without a pin"
exit $fail
