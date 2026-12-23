---
status: todo
priority: high
---
# Show failures first in the check output

## Problem

The Stop hook prints the last 80 lines of `npm run check`, which the coverage table fills completely, so the failed test is invisible. `git commit` and `git push` print the whole test log even on success, which costs tokens.

## Idea

Print the `not ok` blocks and the coverage threshold errors first; on success print one line. Use the same filter in the Stop hook and in both git hooks.

## Sessions

- [github-rulesets](../../.claude/sessions/2026-12-23-github-rulesets-586c724a.md): the failed test stayed unknown
- [worktree-test-hang](../../.claude/sessions/2026-12-23-worktree-test-hang-7e8d616e.md): the cause had to be guessed from the coverage of one file
- [session-journal-names-and-metadata](../../.claude/sessions/2026-12-23-session-journal-names-and-metadata-31276361.md): a push prints the whole test log
