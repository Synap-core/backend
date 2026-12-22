#!/usr/bin/env bash
# "Continue with Synap Cloud" survives a Control Plane that cannot be reached
# while a pod renders kratos.yml (perso pod + menteo-fresh, 22 Dec 2026: an
# update ran while the CP was redeploying, the `cp` provider vanished, and the
# owners could not sign in with Synap Cloud until the next update).
#
# Runs the REAL generate_kratos_config with a fake curl (the CP's
# /pods/oidc/provision) and a fake docker (the client the pod stores):
#   1. CP unreachable, pod holds a client  → oidc enabled with that client
#   2. CP answers delivered:false, pod holds one → oidc enabled with it
#   3. CP unreachable, pod holds none      → oidc disabled (unchanged)
#   4. CP delivers                          → oidc enabled (unchanged)
#
# Does NOT cover: Kratos accepting the file at runtime.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok() { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

extract() { awk -v f="$1" '$0 ~ "^"f"\\(\\) \\{" {p=1} p{print} p&&/^}/{exit}' "$HERE/synap"; }
{
  echo 'RED=;YELLOW=;BLUE=;NC=;GREEN=;'
  for f in pod_admin_domain_for_domain pod_admin_url_for_domain synap_tenant_zones is_public_suffix common_parent_domain shared_cookie_domain synap_first_party_web_origins generate_kratos_config; do
    extract "$f"
  done
} > "$TMP/lib.sh"
grep -q 'generate_kratos_config()' "$TMP/lib.sh" || { bad "could not extract generate_kratos_config"; exit 1; }

# render <name> <curl-mode: down|undelivered|delivered> <stored: yes|no>
render() {
  local d="$TMP/$1"
  mkdir -p "$d/bin" "$d/deploy" "$d/kratos"
  case "$2" in
    down) printf '#!/usr/bin/env bash\nexit 7\n' > "$d/bin/curl" ;;
    undelivered) printf '#!/usr/bin/env bash\necho %s\n' "'{\"ok\":true,\"delivered\":false}'" > "$d/bin/curl" ;;
    delivered) printf '#!/usr/bin/env bash\necho %s\n' "'{\"delivered\":true}'" > "$d/bin/curl" ;;
  esac
  if [ "$3" = yes ]; then
    printf '#!/usr/bin/env bash\necho "pod:pod.example.com|stable-secret|https://api.synap.live"\n' > "$d/bin/docker"
  else
    printf '#!/usr/bin/env bash\nexit 0\n' > "$d/bin/docker"
  fi
  chmod +x "$d/bin/curl" "$d/bin/docker"
  cat > "$d/deploy/.env" <<'E'
KRATOS_WEBHOOK_SECRET=test-secret
CONTROL_PLANE_URL=https://api.synap.live
PUBLIC_URL=https://pod.example.com
E
  ( cd "$d/deploy"; PATH="$d/bin:$PATH"; . "$TMP/lib.sh"; generate_kratos_config pod.example.com ) >"$d/out" 2>&1
  [ -s "$d/kratos/kratos.yml" ] || { bad "$1: kratos.yml not generated: $(tail -3 "$d/out")"; return 1; }
}

# oidc <name> → "enabled <client_id>" or "disabled"
oidc() {
  python3 - "$TMP/$1/kratos/kratos.yml" <<'PY'
import sys, yaml
m = yaml.safe_load(open(sys.argv[1]))["selfservice"]["methods"]["oidc"]
if m.get("enabled") is True:
    ps = (m.get("config") or {}).get("providers") or []
    print("enabled", ",".join(f"{p.get('id')}:{p.get('client_id')}" for p in ps))
else:
    print("disabled")
PY
}

render down down yes && {
  r="$(oidc down)"
  [ "$r" = "enabled cp:pod:pod.example.com" ] && ok "CP unreachable: the client the pod holds keeps Synap Cloud sign-in ($r)" || bad "CP unreachable: $r — $(grep -i oidc "$TMP/down/out" | tail -2)"
  grep -q 'already held by this pod' "$TMP/down/out" && ok "CP unreachable: it says the stored client was used" || bad "CP unreachable: no word of the stored client"
}
render undelivered undelivered yes && {
  r="$(oidc undelivered)"
  [ "$r" = "enabled cp:pod:pod.example.com" ] && ok "CP did not deliver: the stored client keeps it ($r)" || bad "CP did not deliver: $r"
}
render none down no && {
  r="$(oidc none)"
  [ "$r" = "disabled" ] && ok "CP unreachable and no stored client: disabled, as before" || bad "no stored client: $r"
}
render fresh delivered yes && {
  r="$(oidc fresh)"
  [ "$r" = "enabled cp:pod:pod.example.com" ] && ok "CP delivers: enabled, as before ($r)" || bad "CP delivers: $r"
}
exit $fail
