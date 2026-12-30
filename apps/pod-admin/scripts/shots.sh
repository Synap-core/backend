#!/bin/bash
# Turns the body HTML a `*.shot.dom.test.tsx` wrote (SHOTS_OUT) into PNGs.
# Usage: apps/pod-admin/scripts/shots.sh <SHOTS_OUT dir>   (THEME=dark for the dark theme)
# Runs where pod-admin's dependencies are installed (the devbox gate tree) and
# chrome-headless-shell exists (~/.cache/ms-playwright). See
# app/_lib/__shots__/README.md. Prints one `png <path> <bytes>` line per shot.
set -eu
S=$(cd "${1:?usage: shots.sh <SHOTS_OUT dir>}" && pwd)
PA=$(cd "$(dirname "$0")/.." && pwd)
THEME=${THEME:-light}
ls "$S"/*.meta.json > /dev/null 2>&1 || { echo "no *.meta.json in $S: run the shot tests with SHOTS_OUT=$S first" >&2; exit 2; }

# One stylesheet for every shot: tailwind over the bodies and HeroUI's theme classes.
(cd "$PA" && npx tailwindcss -c tailwind.config.ts \
  --content "$S/*.body.html,./node_modules/@heroui/theme/dist/**/*.{js,mjs}" \
  -i app/globals.css -o "$S/out.css" > "$S/tailwind.log" 2>&1) || { cat "$S/tailwind.log" >&2; exit 3; }

CH=$(ls -d ~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2> /dev/null | tail -1)
[ -x "${CH:-}" ] || { echo "chrome-headless-shell not found under ~/.cache/ms-playwright" >&2; exit 4; }

# A frame gets the console's tokens from the page around it (`frameTokensCss`);
# the test's DOM has no stylesheet to read them from, so the real page does it
# here: the values this theme computes, for the names the frame uses.
FRAME_TOKENS='<script>for(const f of document.querySelectorAll("iframe[srcdoc]")){const c=getComputedStyle(document.body),d=f.srcdoc,t=[...new Set(d.match(/--synap-[a-z0-9-]+/g)||[])].map(n=>[n,c.getPropertyValue(n).trim()]).filter(x=>x[1]).map(x=>x.join(":")).join(";");if(t)f.srcdoc=d.replace(/^(\s*<!doctype[^>]*>)?/i,m=>m+"<style>:root{"+t+"}</style>")}</script>'

cp "$PA/app/synap-tokens.css" "$S/"
for meta in "$S"/*.meta.json; do
  read -r NAME WIDTH HEIGHT < <(node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(m.name,m.width,m.height)' "$meta")
  page="$S/$NAME.html"
  printf '<!doctype html><html class="%s"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="synap-tokens.css"><link rel="stylesheet" href="out.css"></head><body class="bg-background text-foreground"><main>%s</main>%s</body></html>' \
    "$THEME" "$(cat "$S/$NAME.body.html")" "$FRAME_TOKENS" > "$page"
  # --no-sandbox: the devbox runs as a plain user in a container; --window-size is WIDTH,HEIGHT in px.
  timeout 60 "$CH" --no-sandbox --disable-gpu --hide-scrollbars \
    --window-size="$WIDTH,$HEIGHT" --screenshot="$S/$NAME.png" "file://$page" > /dev/null 2>&1 \
    || { echo "chrome failed for $NAME" >&2; exit 5; }
  echo "png $S/$NAME.png $(stat -c %s "$S/$NAME.png")"
done
