#!/bin/bash
# Stop hook: does not let the agent finish until npm run check passes.
# Exits at once if nothing has changed since the last successful check.
input=$(cat)
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
# The agent may be working in a worktree of this project: then check the worktree, not the main checkout.
cwd=$(printf '%s' "$input" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).cwd ?? ""' 2>/dev/null)
case "$cwd" in
  "$PWD"/.claude/worktrees/*) cd "$(git -C "$cwd" rev-parse --show-toplevel)" || exit 0 ;;
esac
[ -d node_modules ] || { echo '{"systemMessage":"Check skipped: run npm install"}'; exit 0; }

stamp=node_modules/.cache/check-ok
sources=(src test scripts public roles docs .githooks .claude/hooks package.json tsconfig.json .oxlintrc.json .c8rc.json)
if [ -f "$stamp" ] && [ -z "$(find "${sources[@]}" -newer "$stamp" -print -quit 2>/dev/null)" ]; then exit 0; fi

mkdir -p "$(dirname "$stamp")"
touch "$stamp.start"
if output=$(npm run check 2>&1); then
  # Start time rather than end time: edits made during the check are not lost.
  mv "$stamp.start" "$stamp"
  exit 0
fi

# Do not block twice in a row, to avoid a loop, but tell the user about it.
if printf '%s' "$input" | grep -Eq '"stop_hook_active" *: *true'; then
  echo '{"systemMessage":"npm run check still fails"}'
  exit 0
fi
{
  echo "npm run check fails. Fix the cause without weakening tests or rules:"
  printf '%s\n' "$output" | grep -Ev '^(ok |# Subtest|  \.\.\.|  ---|  duration_ms)' | tail -n 80
} >&2
exit 2
