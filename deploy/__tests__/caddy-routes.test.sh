#!/usr/bin/env bash
# Tripwire: the Caddyfile's plain-HTTP `{$DOMAIN}:80` block (the ONLY ingress of a
# tunnelled pod — cloudflared → caddy:80) must route every path the TLS
# `{$DOMAIN} {` block routes, to the SAME upstream.
#
# The defect (PODPROV B-report, 2026-10-13): the :80 block had fallen behind —
# no /.ory/hydra (no OAuth), no /storage + /synap-storage (no uploads), and
# /api/pod-agent went to the backend instead of the pod-agent (no CP control).
#
# Derived, never hand-listed: every `handle <path> {` of the TLS block is read
# with the upstream of its `reverse_proxy` (or `file_server` root) and looked up
# in the :80 block — an explicit handle with the same upstream, or, when the TLS
# upstream is backend:4000, the :80 catch-all `reverse_proxy backend:4000`.
# Also pinned: the /synap-storage sandbox CSP is on BOTH blocks (a stored SVG
# served on the pod origin must never run script, tunnelled or not), and the
# registration-proof route exists on both (PODPROV-CONTRACT §6.2).
#
# Security headers: every site block imports the ONE `(security_headers)`
# snippet, and no header is set outside it; with a caddy binary, `caddy adapt`
# proves every host route of both servers carries them.
#
# Compression: the API host's blocks import the ONE `(compression)` snippet,
# which skips streamed tRPC batches (by request header), SSE (by response type),
# Socket.IO and MinIO blobs (by path); with a caddy binary and python3 the
# snippet is served in front of a stub upstream and checked on the wire.
#
# NOT covered: matcher-based routes (`@name`, other than refusing to count one as
# the catch-all), header blocks other than the CSP above and the security
# snippet, the pod-admin route pair (both are one reverse_proxy), and what a
# running Caddy serves on the wire beyond the compression stub (the adapt check
# reads the config caddy builds; both need CADDY_BIN or `caddy` on PATH, not
# assumed in CI: there only the static checks run). The wire check serves the
# snippet alone, not the whole Caddyfile: that the API blocks import it is the
# static check's job.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CADDYFILE="${CADDY_ROUTES_CADDYFILE:-$HERE/Caddyfile}"
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

# <site-header-regex> → "path<TAB>upstream" per `handle <path> {` in that block.
routes() {
    HDR="$1" awk '
        BEGIN { hdr = ENVIRON["HDR"] }
        $0 ~ hdr { inblk=1; depth=0; next }
        inblk {
            # Quoted strings first (the site-root HTML holds `#e4e4e7` and CSS
            # braces), then a comment: `#` at a line start or after a space.
            line=$0; gsub(/"[^"]*"/, "\"\"", line); sub(/(^|[[:space:]])#.*/, "", line)
            if (depth == 0 && line ~ /^}/) { inblk=0; next }
            if (depth == 0 && match(line, /^[[:space:]]*(handle|handle_path)[[:space:]]+\/[^[:space:]]*[[:space:]]*\{/)) {
                split(line, f, /[[:space:]]+/); i=1; while (f[i] == "") i++
                path=f[i+1]; up=""; depth=1; next
            }
            # A bare `handle {` is the catch-all ("*"); `handle @m {` is a
            # matcher route ("@m") and never counts as the catch-all.
            if (depth == 0 && match(line, /^[[:space:]]*handle[[:space:]]*\{/)) { path="*"; up=""; depth=1; next }
            if (depth == 0 && match(line, /^[[:space:]]*handle[[:space:]]+@[^[:space:]]+[[:space:]]*\{/)) {
                split(line, f, /[[:space:]]+/); i=1; while (f[i] == "") i++
                path=f[i+1]; up=""; depth=1; next
            }
            if (depth > 0) {
                if (line ~ /reverse_proxy[[:space:]]+[^[:space:]{]+/ && up == "") {
                    split(line, g, /[[:space:]]+/); for (j in g) if (g[j] == "reverse_proxy") k=j; up=g[k+1]
                }
                if (line ~ /^[[:space:]]*root[[:space:]]/ && up == "") { n=split(line, g, /[[:space:]]+/); up="root:" g[n] }
                if (line ~ /respond[[:space:]]+404/ && up == "") up="404"
                o=gsub(/\{/, "{", line); c=gsub(/\}/, "}", line); depth += o - c
                if (depth == 0) print path "\t" up
                next
            }
            if (line ~ /^[[:space:]]*reverse_proxy[[:space:]]+backend:4000/) print "*\tbackend:4000"
        }' "$CADDYFILE"
}
# <site-header-regex> <path> → the non-comment lines of that handle block
block_of() {
    HDR="$1" awk -v p="$2" '
        BEGIN { hdr = ENVIRON["HDR"] }
        $0 ~ hdr { inblk=1; next }
        inblk && /^}/ { inblk=0 }
        inblk && ($1 == "handle" || $1 == "handle_path") && $2 == p { want=1 }
        want { if ($0 !~ /^[[:space:]]*#/) print; if ($0 ~ /^[[:space:]]*}/) want=0 }' "$CADDYFILE"
}

TLS_HDR='^\{\$DOMAIN\} \{'
HTTP_HDR='^\{\$DOMAIN\}:80 \{'
tls="$(routes "$TLS_HDR")"
http="$(routes "$HTTP_HDR")"

ntls=$(printf '%s\n' "$tls" | grep -c .)
[ "$ntls" -ge 8 ] && ok "parsed $ntls path routes from the TLS block" || bad "only $ntls TLS routes parsed (scan went blind)"
printf '%s\n' "$tls" | grep -qxF "$(printf '/api/pod-agent/*\tpod-agent:4002')" \
    && ok "self-check: the parser sees the TLS /api/pod-agent/* → pod-agent:4002 route" || bad "self-check: parser misses a known TLS route"
printf '%s\n' "$http" | grep -qxF "$(printf '*\tbackend:4000')" \
    && ok "self-check: the :80 catch-all to backend:4000 is seen" || bad "self-check: :80 catch-all not found"

# The reverse direction (2026-10-19, lab pod): the TLS block answered a static
# "Synap Backend API" line for every path it did not list, so backend routes
# outside /api, /trpc and /mcp (/admin/connect = the Claude connect link, the
# MCP OAuth endpoints, /setup) were dead on a directly exposed pod while the
# :80 catch-all served them. Both blocks end in the backend catch-all, and both
# refuse the paths that are never public before it.
printf '%s\n' "$tls" | grep -qxF "$(printf '*\tbackend:4000')" \
    && ok "TLS block forwards unlisted paths to backend:4000 (catch-all)" \
    || bad "TLS block has no backend catch-all: backend routes it does not list are unreachable on a direct pod"
# Cleartext (2026-10-19): the :80 blocks served the API in plain HTTP to anyone
# on a directly exposed pod. Only private (tunnel-connector) clients are served;
# others are redirected. One rule, both :80 blocks.
for hdr in '{$DOMAIN}:80 {' '{$POD_ADMIN_DOMAIN}:80 {'; do
    blk="$(H="$hdr" awk 'index($0, ENVIRON["H"]) == 1 {p=1; next} p && /^}/ {exit} p' "$CADDYFILE")"
    [ -n "$blk" ] || bad "could not find the ${hdr} block (scan went blind)"
    grep -qE '^[[:space:]]*not remote_ip private_ranges$' <<<"$blk" \
      && grep -qE '^[[:space:]]*redir @cleartext_from_outside https://\{host\}\{uri\} 308$' <<<"$blk" \
      && ok "outside cleartext clients are redirected to HTTPS in ${hdr}" \
      || bad "${hdr} serves outside clients in cleartext"
done
# ── security headers: one snippet, imported by EVERY site block ──────────────
# The tunnel :80 blocks had none of the TLS blocks' headers (review 2026-10-20).
# The site blocks are DERIVED (every top-level `<address> {` that is neither the
# global options `{` nor a `(snippet) {`), so a fifth block joins by existing.
# Each must import security_headers at its top level, a host's :80 and TLS
# blocks must pass the same X-Frame-Options, and no header line outside the
# snippet may set a security header (a second copy is how they drifted).
SEC_HEADERS='Strict-Transport-Security|X-Content-Type-Options|X-Frame-Options|Referrer-Policy'
site_imports() { # → "<site address><TAB><import arg or NONE>" per site block
    awk '
        { line=$0; gsub(/"[^"]*"/, "\"\"", line); sub(/(^|[[:space:]])#.*/, "", line) }
        depth == 0 && line ~ /^[^[:space:](][^[:space:]]*[[:space:]]*\{[[:space:]]*$/ { site=line; sub(/[[:space:]]+\{[[:space:]]*$/, "", site); arg="NONE"; insite=1 }
        insite && depth == 1 && line ~ /^[[:space:]]*import[[:space:]]+security_headers([[:space:]]|$)/ { n=split(line, f, /[[:space:]]+/); arg=f[n] }
        { o=gsub(/\{/, "{", line); c=gsub(/\}/, "}", line); depth += o - c }
        insite && depth == 0 { print site "\t" arg; insite=0 }
    ' "$1"
}
sites="$(site_imports "$CADDYFILE")"
nsites="$(printf '%s\n' "$sites" | grep -c .)"
[ "$nsites" -ge 4 ] && ok "found $nsites site blocks to check for security headers" || bad "only $nsites site blocks found (scan went blind): $sites"
# Self-check: the scan sees a block WITHOUT the import, and one with it.
SC="$(mktemp)"
printf '(security_headers) {\n  header X 1\n}\n{$X}:80 {\n  respond 1\n}\n{$Y} {\n  import security_headers DENY\n}\n' > "$SC"
[ "$(site_imports "$SC" | tr '\t\n' '=;')" = '{$X}:80=NONE;{$Y}=DENY;' ] \
  && ok "self-check: the import scan tells a block without the snippet from one with it" || bad "self-check: import scan misreads: $(site_imports "$SC" | tr '\t\n' '=;')"
rm -f "$SC"
while IFS="$(printf '\t')" read -r site arg; do
    [ -n "$site" ] || continue
    case "$arg" in
        DENY|SAMEORIGIN) ok "$site imports security_headers ($arg)" ;;
        *) bad "$site does not import security_headers (DENY|SAMEORIGIN) at its top level: got '$arg'" ;;
    esac
    host="${site%:80}"
    twin="$(printf '%s\n' "$sites" | awk -F'\t' -v h="$host" '($1 == h || $1 == h ":80") {print $2}' | sort -u | grep -c .)"
    [ "$twin" = 1 ] || bad "$host: its :80 and TLS blocks pass different X-Frame-Options ($(printf '%s\n' "$sites" | awk -F'\t' -v h="$host" '($1 == h || $1 == h ":80") {print $1"="$2}' | tr '\n' ' '))"
done <<< "$sites"
snippet="$(awk '/^\(security_headers\) \{/ {p=1} p {print} p && /^}/ {exit}' "$CADDYFILE")"
for h in Strict-Transport-Security X-Content-Type-Options X-Frame-Options Referrer-Policy; do
    grep -qE "^[[:space:]]*>?$h[[:space:]]+\"" <<<"$snippet" && ok "the security_headers snippet sets $h" || bad "the security_headers snippet does not set $h"
done
grep -qE '^[[:space:]]*X-Frame-Options[[:space:]]+"\{args\[0\]\}"' <<<"$snippet" && ok "X-Frame-Options comes from the import argument" || bad "X-Frame-Options is not {args[0]} in the snippet"
outside="$(awk '/^\(security_headers\) \{/ {p=1} p && /^}/ {p=0; next} !p' "$CADDYFILE" | grep -vE '^[[:space:]]*#' | grep -E "(^|[[:space:]])>?($SEC_HEADERS)([[:space:]]|$)")"
[ -z "$outside" ] && ok "no security header is set outside the snippet" || bad "a security header is set outside the snippet (a second copy drifts): $outside"
# X-XSS-Protection is deprecated: current browsers ignore it and OWASP advises
# omitting it. Neither the edge nor the API (which sets its own headers, passed
# through by caddy) may send it. Each scan is proven to see a header that IS set
# (X-Content-Type-Options) with the same pattern, so a blind scan cannot pass.
API_SRC="${CADDY_ROUTES_API_SRC:-$HERE/../apps/api/src}"
caddy_sets() { grep -vE '^[[:space:]]*#' "$CADDYFILE" | grep -E "(^|[[:space:]])>?$1([[:space:]]|$)"; }
api_sets()   { grep -rnE --include='*.ts' "[\"']$1[\"']" "$API_SRC" | grep -vE '\.test\.ts:'; }
[ -n "$(caddy_sets X-Content-Type-Options)" ] && [ -n "$(api_sets X-Content-Type-Options)" ] \
  && ok "self-check: both header scans see X-Content-Type-Options where it is set" || bad "self-check: a header scan went blind (Caddyfile or $API_SRC)"
xss="$(caddy_sets X-XSS-Protection; api_sets X-XSS-Protection)"
[ -z "$xss" ] && ok "the deprecated X-XSS-Protection header is sent by neither caddy nor the API" || bad "X-XSS-Protection is still set (deprecated; OWASP: omit it): $xss"

# The MinIO CONSOLE is a full admin UI behind one root key: never routed.
grep -qE '^[^#]*reverse_proxy[[:space:]]+minio:9001' "$CADDYFILE" \
  && bad "a route reaches the MinIO console (minio:9001)" || ok "no route reaches the MinIO console"

# /api/webhooks/kratos*: Kratos calls its hooks on the compose network; from the
# internet the path only exposes the hooks' shared secret (audit 2026-10-28).
for never in '/internal/*' '/metrics' '/api/webhooks/kratos*'; do
    for blk in tls http; do
        eval "rt=\"\$$blk\""
        printf '%s\n' "$rt" | grep -qxF "$(printf '%s\t404' "$never")" \
            && ok "$blk block refuses $never" || bad "$blk block lets $never reach the backend"
    done
done

# /realtime/* reached no realtime route (requests hung): removed, never re-added.
printf '%s\n' "$tls" "$http" | grep -q '^/realtime/' \
    && bad "a block routes /realtime/* (realtime serves nothing there)" || ok "no block routes the dead /realtime/* prefix"

while IFS="$(printf '\t')" read -r path up; do
    [ -n "$path" ] || continue
    case "$path" in '*'|@*) continue;; esac   # catch-all + matcher routes: checked above / not covered
    want="$(printf '%s\t%s' "$path" "$up")"
    if printf '%s\n' "$http" | grep -qxF "$want"; then
        ok ":80 routes $path → $up"
    elif [ "$up" = "backend:4000" ] && ! printf '%s\n' "$http" | grep -q "^$(printf '%s' "$path" | sed 's/[.*/]/\\&/g')$(printf '\t')"; then
        ok ":80 routes $path → backend:4000 (catch-all)"
    else
        got="$(printf '%s\n' "$http" | awk -F'\t' -v p="$path" '$1 == p {print $2}')"
        bad ":80 block does not route $path to $up (got: ${got:-nothing — falls to the catch-all})"
    fi
done <<< "$tls"

csp='header Content-Security-Policy "sandbox;'
for hdr in "$TLS_HDR" "$HTTP_HDR"; do
    block_of "$hdr" '/synap-storage/*' | grep -qF "$csp" \
        && ok "/synap-storage/* carries the sandbox CSP in ${hdr}" || bad "/synap-storage/* lacks the sandbox CSP in ${hdr}"
    # MinIO CVE-2026-41145 / CVE-2026-40344: unsigned-trailer uploads are
    # written without a signature check in every free MinIO build, so the
    # public S3 route must refuse them before they reach MinIO.
    blk="$(block_of "$hdr" '/synap-storage/*')"
    grep -qE '^[[:space:]]*@minio_unsigned_trailer header X-Amz-Content-Sha256 STREAMING-UNSIGNED-PAYLOAD-TRAILER$' <<<"$blk" \
        && grep -qE '^[[:space:]]*respond @minio_unsigned_trailer 403$' <<<"$blk" \
        && ok "/synap-storage/* refuses unsigned-trailer uploads in ${hdr}" || bad "/synap-storage/* lets unsigned-trailer uploads reach MinIO in ${hdr}"
    grep -qE '^[[:space:]]*respond @minio_snowball 403$' <<<"$blk" \
        && ok "/synap-storage/* refuses Snowball auto-extract in ${hdr}" || bad "/synap-storage/* lets Snowball auto-extract reach MinIO in ${hdr}"
    block_of "$hdr" '/.well-known/synap-registration' | grep -q 'rewrite \* /nonce.json' \
        && ok "registration proof route present in ${hdr}" || bad "registration proof route missing in ${hdr}"
done
# The proof route's root must be what compose mounts from state/registration-nonce.
root="$(block_of "$TLS_HDR" '/.well-known/synap-registration' | awk '$1 == "root" {print $3}')"
grep -qE "^[[:space:]]*- \./state/registration-nonce:${root}:ro\$" "$HERE/docker-compose.yml" \
    && ok "compose mounts ./state/registration-nonce at ${root} (read-only) for Caddy" \
    || bad "compose does not mount ./state/registration-nonce at '${root}'"

# ── response compression: one snippet, the API host only, never a stream ─────
# The API host's JSON answers went out uncompressed (no `encode`). The ONE
# `(compression)` snippet encodes them, and must leave every stream alone: a
# streamed tRPC batch is `application/json` + chunked and is told apart only by
# its REQUEST (trpc-accept / Accept: application/jsonl, @trpc/server
# getAcceptHeader), server-sent events by their response type, Socket.IO and
# MinIO blobs by path. Behaviour (encoded or not, chunk timing) is proven below
# when a caddy binary exists.
gz="$(awk '/^\(compression\) \{/ {p=1} p {print} p && /^}/ {exit}' "$CADDYFILE")"
[ -n "$gz" ] && ok "the (compression) snippet exists" || bad "no (compression) snippet in the Caddyfile"
grep -qE '^[[:space:]]*encode[[:space:]]+@compressible[[:space:]]+zstd[[:space:]]+gzip[[:space:]]*\{' <<<"$gz" \
  && ok "the snippet encodes zstd then gzip, only on @compressible requests" || bad "the snippet does not 'encode @compressible zstd gzip {'"
for want in 'not header Trpc-Accept application/jsonl' 'not header Accept \*application/jsonl\*' 'not path /socket.io/\* /synap-storage/\*'; do
    grep -qE "^[[:space:]]*${want}[[:space:]]*\$" <<<"$gz" \
      && ok "@compressible: ${want//\\/}" || bad "@compressible lacks '${want//\\/}' (a stream or blob would be encoded)"
done
# Without its own `match`, encode's default list holds text/*: every SSE answer
# would be encoded. The list must name JSON and must not reach text/event-stream.
types="$(grep -E '^[[:space:]]*header[[:space:]]+Content-Type[[:space:]]' <<<"$gz" | awk '{print $3}')"
grep -qE '^[[:space:]]*match[[:space:]]*\{' <<<"$gz" && [ -n "$types" ] \
  && ok "encode has its own response match list ($(printf '%s\n' "$types" | grep -c .) types)" || bad "encode has no response match list (the default includes text/*: SSE would be encoded)"
grep -qxF 'application/json*' <<<"$types" && ok "the match list encodes application/json" || bad "the match list does not encode application/json"
# caddy's header wildcards (`x*` prefix, `*x` suffix, `*x*` contains, `*` any)
# are shell glob patterns over one value: an unquoted case pattern reads them.
reaches_sse() { # <type...> → the types whose pattern matches text/event-stream
    local t v; for t in "$@"; do [ -n "$t" ] || continue
        for v in "text/event-stream" "text/event-stream; charset=utf-8"; do case "$v" in $t) printf ' %s' "$t"; break ;; esac; done
    done
}
[ -n "$(reaches_sse 'application/json*' 'text/*')" ] && [ -n "$(reaches_sse 'text/event-stream')" ] && [ -z "$(reaches_sse 'text/plain*' 'application/json*')" ] \
  && ok "self-check: the SSE probe sees text/* and passes text/plain*" || bad "self-check: the SSE probe is blind"
# shellcheck disable=SC2086
sse_hit="$(set -f; reaches_sse $types)"   # set -f: the patterns are never pathnames
[ -z "$sse_hit" ] && ok "no match type reaches text/event-stream" || bad "match types reach text/event-stream (SSE would be encoded):$sse_hit"
# One definition: no encode outside the snippet; both API host blocks import it.
gz_out="$(awk '/^\(compression\) \{/ {p=1} p && /^}/ {p=0; next} !p' "$CADDYFILE" | grep -vE '^[[:space:]]*#' | grep -E '^[[:space:]]*encode([[:space:]]|$)')"
[ -z "$gz_out" ] && ok "no encode directive outside the snippet" || bad "an encode directive outside the (compression) snippet: $gz_out"
for hdr in '{$DOMAIN}:80 {' '{$DOMAIN} {'; do
    blk="$(H="$hdr" awk 'index($0, ENVIRON["H"]) == 1 {p=1; next} p && /^}/ {exit} p' "$CADDYFILE")"
    grep -qE '^    import compression[[:space:]]*$' <<<"$blk" \
      && ok "${hdr} imports compression" || bad "${hdr} does not import compression at its top level"
done

# ── the ACME email: an empty LETSENCRYPT_EMAIL must not make the Caddyfile invalid ──
# `email {$EMAIL}` with EMAIL="" is `email` with no argument: caddy refuses to
# load it (measured, caddy 2.11: "wrong argument count ... after 'email'"), and
# `synap update` validates the Caddyfile with caddy, so such a pod could never
# take a release. The option comes whole from compose (ACME_EMAIL_OPTION =
# "email <addr>" or nothing). Behavioural parts run when their tool exists:
# `docker compose config` (offline, no daemon) and a caddy binary (CADDY_BIN or
# `caddy` on PATH); each says when it was skipped.
COMPOSE_FILE_UNDER_TEST="${CADDY_ROUTES_COMPOSE:-$HERE/docker-compose.yml}"
EMAIL_RE='^[^#]*(^|[[:space:]])email[[:space:]]+\{\$'
printf '    email {$EMAIL}\n' | grep -qE "$EMAIL_RE" && ! printf '    # email {$EMAIL}\n' | grep -qE "$EMAIL_RE" \
    && ok "the email scan sees a literal 'email {\$EMAIL}' and ignores a comment" || bad "the email scan regex cannot see what it hunts"
if grep -qE "$EMAIL_RE" "$CADDYFILE"; then
    bad "the Caddyfile passes an env placeholder as the argument of email (empty ⇒ caddy cannot load it): $(grep -nE "$EMAIL_RE" "$CADDYFILE")"
else
    ok "no email directive takes a bare env placeholder"
fi
awk 'NR==1 && $0 !~ /^\{/ {exit 1} /^\}/ {exit} {print}' "$CADDYFILE" | grep -qE '^[[:space:]]*\{\$ACME_EMAIL_OPTION\}[[:space:]]*$' \
    && ok "the global options block takes the whole email option from ACME_EMAIL_OPTION" \
    || bad "the global options block does not read {\$ACME_EMAIL_OPTION}"
grep -qF 'ACME_EMAIL_OPTION: ${LETSENCRYPT_EMAIL:+email ${LETSENCRYPT_EMAIL}}' "$COMPOSE_FILE_UNDER_TEST" \
    && ok "compose sets ACME_EMAIL_OPTION only when LETSENCRYPT_EMAIL is non-empty" \
    || bad "compose does not derive ACME_EMAIL_OPTION from LETSENCRYPT_EMAIL (\${LETSENCRYPT_EMAIL:+email \${LETSENCRYPT_EMAIL}})"
ET="$(mktemp -d)"
env_base='DOMAIN=pod.example.com\nPOD_ADMIN_DOMAIN=admin.example.com\nPOD_ADMIN_URL=https://admin.example.com\nPUBLIC_URL=https://pod.example.com\nVAULT_SERVER_KEY=x\nBACKEND_VERSION=v0\n'
if docker compose version >/dev/null 2>&1; then
    for case in "ops@example.com|email ops@example.com" "|"; do
        addr="${case%%|*}"; want="${case#*|}"
        printf "${env_base}LETSENCRYPT_EMAIL=%s\n" "$addr" > "$ET/.env"
        got="$(docker compose --env-file "$ET/.env" -f "$COMPOSE_FILE_UNDER_TEST" config --format json caddy 2>/dev/null \
            | jq -r '.services.caddy.environment.ACME_EMAIL_OPTION // "<unset>"')"
        [ "$got" = "$want" ] && ok "compose: LETSENCRYPT_EMAIL='${addr}' → ACME_EMAIL_OPTION='${want}'" \
            || bad "compose: LETSENCRYPT_EMAIL='${addr}' → ACME_EMAIL_OPTION='${got}', want '${want}'"
    done
else
    echo "skip - docker compose is not installed: ACME_EMAIL_OPTION interpolation not exercised"
fi
CADDY="${CADDY_BIN:-$(command -v caddy || true)}"
if [ -n "$CADDY" ] && [ -x "$CADDY" ]; then
    # /var/log/caddy is the container's; point the access log at a temp dir.
    sed "s#/var/log/caddy#$ET/log#g" "$CADDYFILE" > "$ET/Caddyfile"; mkdir -p "$ET/log" "$ET/home"
    for opt in "" "email ops@example.com"; do
        out="$(cd "$ET" && HOME="$ET/home" XDG_DATA_HOME="$ET/home" XDG_CONFIG_HOME="$ET/home" DOMAIN=pod.example.com POD_ADMIN_DOMAIN=admin.example.com \
            EMAIL="${opt#email }" ACME_EMAIL_OPTION="$opt" "$CADDY" validate --config "$ET/Caddyfile" --adapter caddyfile 2>&1)" \
            && ok "caddy validates the Caddyfile with ACME_EMAIL_OPTION='${opt}'" \
            || bad "caddy refuses the Caddyfile with ACME_EMAIL_OPTION='${opt}': $(printf '%s' "$out" | tail -1)"
    done
    # What caddy actually builds: every host route of every server (TLS and
    # :80) carries the snippet's headers, with that host's X-Frame-Options.
    json="$(cd "$ET" && HOME="$ET/home" XDG_DATA_HOME="$ET/home" XDG_CONFIG_HOME="$ET/home" DOMAIN=pod.example.com POD_ADMIN_DOMAIN=admin.example.com \
        ACME_EMAIL_OPTION="" "$CADDY" adapt --config "$ET/Caddyfile" --adapter caddyfile 2>/dev/null)"
    hdrs="$(jq -r '.apps.http.servers | to_entries[] | .value.listen[0] as $l | .value.routes[]
        | (.match[0].host[0] // "-") as $h
        | [.. | objects | select(.handler? == "headers") | .response.set // {} | to_entries[] | "\(.key)=\(.value[0])"] | sort | unique
        | "\($l) \($h) \(map(select(test("^(X-Content-Type-Options|X-Frame-Options|Strict-Transport-Security|Referrer-Policy)="))) | join(","))"' <<<"$json" 2>/dev/null)"
    nroutes="$(printf '%s\n' "$hdrs" | grep -cE ' (pod|admin)\.example\.com ')"
    [ "$nroutes" -ge 4 ] && ok "caddy adapt: $nroutes host routes found across the TLS and :80 servers" || bad "caddy adapt: only $nroutes host routes found: $hdrs"
    while read -r listen host set; do
        case "$host" in pod.example.com) want=DENY ;; admin.example.com) want=SAMEORIGIN ;; *) continue ;; esac
        [[ "$set" == *"X-Content-Type-Options=nosniff"* && "$set" == *"X-Frame-Options=$want"* && "$set" == *"Strict-Transport-Security="* && "$set" == *"Referrer-Policy="* ]] \
            && ok "caddy adapt: $host on $listen sends the security headers (X-Frame-Options $want)" \
            || bad "caddy adapt: $host on $listen lacks security headers: '${set}'"
    done <<< "$hdrs"

    # ── compression on the wire: caddy serves the (compression) snippet, as cut
    # from the Caddyfile, in front of a stub upstream (python3). A JSON answer
    # is encoded; a streamed tRPC batch (application/json + chunked, asked with
    # trpc-accept or Accept: application/jsonl), an SSE answer and a Socket.IO
    # path are not, and their first chunk arrives before the upstream writes
    # the second (STREAM_GAP s later).
    if command -v python3 >/dev/null 2>&1; then
        G="$ET/gz"; mkdir -p "$G"
        cat > "$G/upstream.py" <<'PY'
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
BIG = json.dumps({"rows": [{"id": i, "title": "row %d" % i, "status": "open"} for i in range(3000)]}).encode()
open(sys.argv[2], "w").write(str(len(BIG)))
FIRST = (json.dumps({"0": {"result": {"data": ["x" * 40] * 60}}}) + "\n").encode()  # > encode's 512-byte minimum
GAP = float(sys.argv[3])
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def chunked(self, ctype, parts):
        self.send_response(200); self.send_header("Content-Type", ctype)
        self.send_header("Transfer-Encoding", "chunked"); self.end_headers()
        for i, p in enumerate(parts):
            if i: time.sleep(GAP)
            self.wfile.write(b"%x\r\n%s\r\n" % (len(p), p)); self.wfile.flush()
        self.wfile.write(b"0\r\n\r\n"); self.wfile.flush()
    def do_GET(self):
        if self.path in ("/big", "/socket.io/big"):
            self.send_response(200); self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(BIG))); self.send_header("ETag", '"big1"')
            self.end_headers(); self.wfile.write(BIG)
        elif self.path == "/stream":
            self.chunked("application/json", [FIRST, b'{"1":"done"}\n'])
        elif self.path == "/sse":
            self.chunked("text/event-stream", [b"data: " + FIRST, b"data: done\n\n"])
        else:
            self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers()
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
PY
        cat > "$G/client.py" <<'PY'
import http.client, sys, time, zlib
port, path = int(sys.argv[1]), sys.argv[2]
hdrs = dict(h.split(": ", 1) for h in sys.argv[3:])
c = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
t0 = time.time(); c.request("GET", path, headers=hdrs); r = c.getresponse()
first = r.read1(65536); t1 = time.time(); rest = r.read(); t2 = time.time()
body = first + rest; ce = r.getheader("Content-Encoding") or "none"
dec = len(zlib.decompress(body, 47)) if ce == "gzip" else (len(body) if ce == "none" else -1)
print("status=%d ce=%s vary=%s etag=%s raw=%d dec=%d first=%.2f total=%.2f" % (
    r.status, ce, (r.getheader("Vary") or "-").replace(" ", ""), r.getheader("ETag") or "-", len(body), dec, t1 - t0, t2 - t0))
PY
        free_port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
        UP="$(free_port)"; EP="$(free_port)"; GAP="${STREAM_GAP:-1.5}"
        { printf '{\n\tadmin off\n\tauto_https off\n}\n'; printf '%s\n' "$gz"
          printf 'http://127.0.0.1:%s {\n\timport compression\n\treverse_proxy 127.0.0.1:%s\n}\n' "$EP" "$UP"; } > "$G/Caddyfile"
        python3 "$G/upstream.py" "$UP" "$G/big.len" "$GAP" & up_pid=$!
        (cd "$G" && HOME="$ET/home" XDG_DATA_HOME="$ET/home" XDG_CONFIG_HOME="$ET/home" exec "$CADDY" run --config "$G/Caddyfile" --adapter caddyfile >"$G/caddy.log" 2>&1) & caddy_pid=$!
        for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$EP/nothing" 2>/dev/null && [ -s "$G/big.len" ] && break; sleep 0.2; done
        big="$(cat "$G/big.len" 2>/dev/null)"
        probe() { python3 "$G/client.py" "$EP" "$@" 2>&1; }
        field() { printf '%s\n' "$1" | tr ' ' '\n' | awk -F= -v k="$2" '$1 == k {print $2}'; }
        r="$(probe /big 'Accept-Encoding: gzip')"
        [ "$(field "$r" ce)" = gzip ] && [ "$(field "$r" dec)" = "$big" ] && [ "$(field "$r" raw)" -lt $((big / 3)) ] \
            && [[ "$(field "$r" vary)" == *Accept-Encoding* ]] && [ "$(field "$r" etag)" = '"big1-gzip"' ] \
            && ok "wire: a JSON answer is gzip-encoded when asked ($(field "$r" raw) of $big bytes, Vary, ETag \"big1-gzip\")" \
            || bad "wire: a JSON answer is not gzip-encoded as expected: $r (caddy log: $(tail -2 "$G/caddy.log" | tr '\n' ' '))"
        r="$(probe /big 'Accept-Encoding: zstd, gzip')"
        [ "$(field "$r" ce)" = zstd ] && ok "wire: zstd is preferred when the client accepts it" || bad "wire: zstd not chosen: $r"
        r="$(probe /big)"
        [ "$(field "$r" ce)" = none ] && [ "$(field "$r" dec)" = "$big" ] && ok "wire: no Accept-Encoding → identity, whole body" || bad "wire: identity answer wrong: $r"
        r="$(probe /socket.io/big 'Accept-Encoding: gzip')"
        [ "$(field "$r" ce)" = none ] && ok "wire: a Socket.IO path is never encoded" || bad "wire: a Socket.IO path was encoded: $r"
        for ask in 'trpc-accept: application/jsonl' 'Accept: application/json, application/jsonl'; do
            r="$(probe /stream 'Accept-Encoding: gzip, zstd' "$ask")"
            awk -v f="$(field "$r" first)" -v t="$(field "$r" total)" -v g="$GAP" 'BEGIN {exit !(f != "" && f < g * 0.6 && t >= g * 0.9)}' && [ "$(field "$r" ce)" = none ] \
                && ok "wire: a tRPC stream ($ask) is not encoded and its first chunk is not held back (first $(field "$r" first)s, end $(field "$r" total)s)" \
                || bad "wire: a tRPC stream ($ask) is encoded or held back: $r"
        done
        r="$(probe /sse 'Accept-Encoding: gzip, zstd')"
        awk -v f="$(field "$r" first)" -v g="$GAP" 'BEGIN {exit !(f != "" && f < g * 0.6)}' && [ "$(field "$r" ce)" = none ] \
            && ok "wire: an SSE answer is not encoded and its first event is not held back (first $(field "$r" first)s)" \
            || bad "wire: an SSE answer is encoded or held back: $r"
        kill "$caddy_pid" "$up_pid" 2>/dev/null; wait "$caddy_pid" "$up_pid" 2>/dev/null
    else
        echo "skip - no python3: compression is not exercised on the wire"
    fi
else
    echo "skip - no caddy binary (CADDY_BIN / PATH): the Caddyfile is not loaded by caddy here"
fi
rm -rf "$ET"

exit $fail
