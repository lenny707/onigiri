---
status: todo
priority: high
---
# Run the full check once per state of the code

## Problem

One small change runs the full check by hand, on push, in the Stop hook and in CI. The stamp of a successful check is written only by the Stop hook. After a failed check the hook runs it again even in turns without changes.

## Idea

Let `npm run check` write the stamp and let the Stop and push hooks read it. The stamp must identify the content that was checked, not only the time, because a push sends a commit rather than the working tree. Remember a failed state too.

## Sessions

- [worktree-test-hang](../../.claude/sessions/2026-12-23-worktree-test-hang-7e8d616e.md): three full checks for one small change
- [gh-install-and-merge-stack](../../.claude/sessions/2026-12-22-gh-install-and-merge-stack-887f7a6d.md): repeated checks in turns without code changes
- [pool-config-versioning](../../.claude/sessions/2026-12-22-pool-config-versioning-10604e15.md): a full check after a turn that was only conversation
