---
status: todo
priority: medium
---
# Remove leftovers of interrupted test runs

## Problem

An interrupted run leaves databases and temporary folders behind. A later run drops `pipe_test_*` databases after an hour, but nothing removes `pipe_wt_test_*` databases and `pipe worktree-*` folders.

## Idea

Extend the cleanup in `test/support.ts` to them, by age and exact name pattern, so that it can never touch the database of a real worktree.

## Sessions

- [session-journal-names-and-metadata](../../.claude/sessions/2026-12-23-session-journal-names-and-metadata-31276361.md): 43 abandoned databases were deleted by hand
- [worktree-test-hang](../../.claude/sessions/2026-12-23-worktree-test-hang-7e8d616e.md): two databases and a repository were left behind
