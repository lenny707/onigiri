#!/bin/bash
# Stop-хук: не даёт агенту закончить, пока npm run check не проходит.
# Если с прошлой успешной проверки ничего не менялось, сразу выходит.
input=$(cat)
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
# Агент может работать в worktree этого проекта: тогда проверяем worktree, а не основную копию.
cwd=$(printf '%s' "$input" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).cwd ?? ""' 2>/dev/null)
case "$cwd" in
  "$PWD"/.claude/worktrees/*) cd "$(git -C "$cwd" rev-parse --show-toplevel)" || exit 0 ;;
esac
[ -d node_modules ] || { echo '{"systemMessage":"Проверка пропущена: выполните npm install"}'; exit 0; }

stamp=node_modules/.cache/check-ok
sources=(src test scripts public roles .githooks .claude/hooks package.json tsconfig.json .oxlintrc.json .c8rc.json)
if [ -f "$stamp" ] && [ -z "$(find "${sources[@]}" -newer "$stamp" -print -quit 2>/dev/null)" ]; then exit 0; fi

mkdir -p "$(dirname "$stamp")"
touch "$stamp.start"
if output=$(npm run check 2>&1); then
  # Время начала, а не конца: правки во время проверки не потеряются.
  mv "$stamp.start" "$stamp"
  exit 0
fi

# Второй раз подряд не блокируем, чтобы не зациклиться, но говорим об этом пользователю.
if printf '%s' "$input" | grep -Eq '"stop_hook_active" *: *true'; then
  echo '{"systemMessage":"npm run check всё ещё не проходит"}'
  exit 0
fi
{
  echo "npm run check не проходит. Исправьте причину, не ослабляя тесты и правила:"
  printf '%s\n' "$output" | grep -Ev '^(ok |# Subtest|  \.\.\.|  ---|  duration_ms)' | tail -n 80
} >&2
exit 2
