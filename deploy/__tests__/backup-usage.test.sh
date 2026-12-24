#!/usr/bin/env bash
# What the local backup copies take on disk (design 427051bd, Storage page):
# `_bk_write_usage` (deploy/pgdata-safety.sh), run once a cycle by the backup
# loop, writes backups/postgres/.usage.json for the backend to read.
#   A. the dumps (everything but the two stages), the files' staging copy
#      and restic's cache, each in bytes, with when it was measured;
#   B. no staging copy or cache yet is 0 (nothing there), never left out;
#   C. a dump size du cannot read writes nothing: the last file stays (never
#      a 0 for "not measured");
#   D. the backup loop calls it every cycle.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SAFETY="$HERE/deploy/pgdata-safety.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "ok   - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
command -v jq >/dev/null 2>&1 || { echo "FAIL - jq is required"; exit 1; }
mk() { mkdir -p "$(dirname "$1")"; head -c "$2" /dev/zero > "$1"; }
usage() { SYNAP_BACKUPS_DIR="$1" sh -c '. "$1"; _bk_write_usage' _ "$SAFETY"; }

B="$TMP/a/backups"
mk "$B/20261207T0100Z-auto/synap.dump" 300000
mk "$B/20261207T0200Z-auto/synap.dump" 200000
mk "$B/.minio-mirror/synap-storage/a.png" 70000
mk "$B/.restic-cache/x" 9000
usage "$B"
J="$B/.usage.json"
d="$(jq -r '.dumpsBytes' "$J" 2>/dev/null)"; m="$(jq -r '.mirrorBytes' "$J" 2>/dev/null)"; c="$(jq -r '.cacheBytes' "$J" 2>/dev/null)"
# du -sb counts each directory's own size too: a few KB over the files.
[ -n "$d" ] && [ "$d" -ge 500000 ] && [ "$d" -lt 520000 ] && [ "$m" -ge 70000 ] && [ "$m" -lt 90000 ] && [ "$c" -ge 9000 ] && [ "$c" -lt 20000 ] \
  && jq -e '.version == 1 and (.sampledAt | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T"))' "$J" >/dev/null \
  && ok "A: dumps $d, staging copy $m, cache $c, with when" || bad "A: $(cat "$J" 2>/dev/null)"

B2="$TMP/b/backups"
mk "$B2/20261207T0100Z-auto/synap.dump" 1000
usage "$B2"
[ "$(jq -c '[.mirrorBytes, .cacheBytes]' "$B2/.usage.json" 2>/dev/null)" = '[0,0]' ] \
  && ok "B: no staging copy or cache yet: 0, never left out" || bad "B: $(cat "$B2/.usage.json" 2>/dev/null)"

mkdir -p "$TMP/bin"; printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/du"; chmod +x "$TMP/bin/du"
before="$(cat "$J")"
PATH="$TMP/bin:$PATH" SYNAP_BACKUPS_DIR="$B" sh -c '. "$1"; _bk_write_usage' _ "$SAFETY"
[ "$(cat "$J")" = "$before" ] && ok "C: du cannot read: the last file stays" || bad "C: rewritten: $(cat "$J")"

awk '/^backup_loop\(\)/,/^}/' "$SAFETY" | grep -q '_bk_write_usage' \
  && ok "D: the backup loop writes it every cycle" || bad "D: backup_loop never calls _bk_write_usage"

exit $fail
