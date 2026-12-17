#!/usr/bin/env bash
# Stop hook: Claude may not finish while the server or the SDK has uncommitted changes that
# fail `pnpm check`, the website (or the media and icon it shows) has changes that fail its
# `pnpm check`, the witness has changes that fail its `pnpm check`, infra/ has changes
# that fail infra/scripts/check.sh, or (on macOS only)
# macos/ has changes that fail macos/scripts/check.sh.
# Exit 2 blocks the stop and hands the failure output back to Claude.
# After 3 consecutive blocks in a session the stop is allowed, so Claude can explain a
# problem it can't fix instead of looping. The pre-commit hook and CI still gate it.
set -euo pipefail

input=$(cat)
session=$(jq -r '.session_id // "unknown"' <<<"$input")
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}"
cd "$root"
counter="$(git rev-parse --git-path "achtung-stop-blocks-$session")"
max_blocks=3

failed=""
output=""
if [[ -n "$(git status --porcelain -- server)" ]] && ! output=$(pnpm --dir server run check 2>&1); then
  failed="pnpm check fails in server/"
elif [[ -n "$(git status --porcelain -- sdk/typescript)" ]] &&
  ! output=$(pnpm --dir sdk/typescript run check 2>&1); then
  failed="pnpm check fails in sdk/typescript/"
elif [[ -n "$(git status --porcelain -- handlers sdk/typescript)" ]] &&
  ! output=$(pnpm --recursive --filter './handlers/*' run check 2>&1); then
  failed="pnpm check fails in handlers/"
elif [[ -n "$(git status --porcelain -- website docs/media macos/Icon)" ]] &&
  ! output=$(pnpm --dir website run check 2>&1); then
  failed="pnpm check fails in website/"
elif [[ -n "$(git status --porcelain -- witness)" ]] && ! output=$(pnpm --dir witness run check 2>&1); then
  failed="pnpm check fails in witness/"
elif [[ -n "$(git status --porcelain -- infra)" ]] && ! output=$(infra/scripts/check.sh 2>&1); then
  failed="infra/scripts/check.sh fails"
elif [[ "$(uname -s)" == Darwin && -n "$(git status --porcelain -- macos)" ]] &&
  ! output=$(macos/scripts/check.sh 2>&1); then
  failed="macos/scripts/check.sh fails"
fi
if [[ -z "$failed" ]]; then
  rm -f "$counter"
  exit 0
fi

blocks=$(($(cat "$counter" 2>/dev/null || echo 0) + 1))
if ((blocks > max_blocks)); then
  rm -f "$counter"
  exit 0
fi
echo "$blocks" >"$counter"

{
  echo "$failed (block $blocks of $max_blocks). Fix the root cause before"
  echo "finishing; do not disable or weaken checks. If you can't fix it, or a rule is wrong"
  echo "for this case, explain why to the user and stop."
  echo
  printf '%s\n' "$output" | tail -n 80
} >&2
exit 2
