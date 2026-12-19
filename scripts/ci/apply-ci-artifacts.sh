#!/usr/bin/env bash
# Apply the regenerated files a PR's CI run handed back, to the PR branch, in a
# commit built by git plumbing: no checkout, no build. Commits and pushes once.
#
#   scripts/ci/apply-ci-artifacts.sh <pr-number>
#
# Artifacts it knows (all produced by .github/workflows/ci.yml on a red):
#   reference-docs      -> docs/reference/
#   generated-api-types -> packages/api-types/src/generated.d.ts
#   mcp-generated       -> the MCP manifest only. NEVER the token-budget
#                          baseline it also carries: budget growth is fixed at
#                          its cause, never baked in (founder).
# NOTHING from an artifact is written into a working tree (a PR branch can
# commit a symlink that a checkout recreates and a copy writes through, onto
# the scripts that then run with the push token). The guard script
# (apply-generated.mjs stage) validates the artifact as data, reads the
# destination from the branch's git tree, builds the new tree by plumbing and
# refuses the whole run on anything off the allowlist. Only this checkout's
# own scripts run; nothing from the PR's branch is ever executed.
# The push is a compare-and-swap on the head CI judged: a commit pushed
# meanwhile is never overwritten.
# Exit 3: no CI run for the PR's head yet. Exit 4: that run is still going.
# Exit 5: the head moved since (EXPECTED_SHA, the fetch, or the push's lease).
# The Merge Bot runs it for a red PR run (.github/workflows/apply-generated.yml)
# with EXPECTED_SHA (the head CI judged), CI_RUN_ID (that run), FETCH_DEPTH=1
# and APPLIED_BY_BOT=1 (the trailer its loop guard reads), and PUSH_TOKEN (the
# app token: used by the git fetch and git push only, never in the
# environment of any other command).
# Never `gh pr merge`: the merge bot enqueues a PR once its checks are green.
set -euo pipefail
PR="${1:?usage: apply-ci-artifacts.sh <pr-number>}"
REPO="${REPO:-Synap-core/backend}"
ROOT="$(git rev-parse --show-toplevel)"
GUARD="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/apply-generated.mjs"

# The push token reaches git fetch and git push only, through git_auth below:
# it is taken out of the environment here, before cp/gh/node ever run.
AUTH=""
if [ -n "${PUSH_TOKEN:-}" ]; then
  AUTH=$(printf 'x-access-token:%s' "$PUSH_TOKEN" | base64 | tr -d '\n')
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::add-mask::$AUTH"; fi
fi
unset PUSH_TOKEN
git_auth() {
  if [ -n "$AUTH" ]; then
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.https://github.com/.extraheader" \
      GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $AUTH" git -c core.hooksPath=/dev/null "$@"
  else
    git -c core.hooksPath=/dev/null "$@"
  fi
}

read -r BRANCH SHA < <(gh pr view "$PR" -R "$REPO" --json headRefName,headRefOid -q '.headRefName+" "+.headRefOid')
if [ -n "${EXPECTED_SHA:-}" ] && [ "$SHA" != "$EXPECTED_SHA" ]; then
  echo "#$PR: head is $SHA, CI judged $EXPECTED_SHA: nothing pushed"; exit 5
fi
RUN="${CI_RUN_ID:-}"
if [ -z "$RUN" ]; then
  RUN=$(gh run list -R "$REPO" --commit "$SHA" --limit 20 --json databaseId,name,event -q '[.[]|select(.name=="CI" and .event=="pull_request")][0].databaseId')
fi
[ -n "$RUN" ] && [ "$RUN" != "null" ] || { echo "#$PR: no CI run for $SHA yet"; exit 3; }
[ "$(gh run view "$RUN" -R "$REPO" --json status -q .status)" = completed ] || { echo "#$PR: run $RUN is still going"; exit 4; }
ARTS=$(gh api "repos/$REPO/actions/runs/$RUN/artifacts" -q '.artifacts[].name')

cd "$ROOT"
# Objects only: no checkout, the working tree is never touched.
git_auth fetch -q ${FETCH_DEPTH:+--depth="$FETCH_DEPTH"} origin "refs/heads/$BRANCH"
[ "$(git rev-parse FETCH_HEAD)" = "$SHA" ] || { echo "#$PR: $BRANCH moved past $SHA: nothing pushed"; exit 5; }

# Each artifact lands in its own temp dir, as data. The mcp-generated one
# carries the manifest (mcp-tools.manifest.json) and the budget baseline; the
# guard maps the manifest only.
fetch() { local d; d=$(mktemp -d); gh run download "$RUN" -R "$REPO" -n "$1" -D "$d" >&2; echo "$d"; }
SPECS=()
if grep -qx reference-docs <<<"$ARTS"; then SPECS+=("reference-docs=$(fetch reference-docs)"); fi
if grep -qx generated-api-types <<<"$ARTS"; then SPECS+=("generated-api-types=$(fetch generated-api-types)"); fi
if grep -qx mcp-generated <<<"$ARTS"; then SPECS+=("mcp-generated=$(fetch mcp-generated)"); fi
[ "${#SPECS[@]}" -gt 0 ] || { echo "#$PR: no known artifact"; exit 0; }

TREE=$(node "$GUARD" stage "$SHA" "${SPECS[@]}")
if [ "$TREE" = UNCHANGED ]; then echo "#$PR: the artifacts change nothing"; exit 0; fi
MSG="chore: regenerate generated files from CI's own run

Applies the artifacts run $RUN generated for the tree it tested (this branch
merged with main)."
if [ -n "${APPLIED_BY_BOT:-}" ]; then MSG="$MSG

Applied-by: apply-generated (CI run $RUN)"; fi
NEW=$(git commit-tree "$TREE" -p "$SHA" -m "$MSG")
rc=0
git_auth push -q --force-with-lease="refs/heads/$BRANCH:$SHA" origin "$NEW:refs/heads/$BRANCH" || rc=$?
if [ "$rc" -ne 0 ]; then
  # A rejected lease means the author pushed meanwhile: not a failure.
  NOW=$(git_auth ls-remote origin "refs/heads/$BRANCH" | cut -f1)
  if [ -n "$NOW" ] && [ "$NOW" != "$SHA" ]; then echo "#$PR: $BRANCH moved to ${NOW:0:10} during the push: nothing pushed"; exit 5; fi
  exit "$rc"
fi
echo "#$PR: pushed ${NEW:0:10} to $BRANCH"
