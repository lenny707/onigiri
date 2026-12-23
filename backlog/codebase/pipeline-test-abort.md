---
status: todo
priority: medium
---
# Make a failed pipeline test stop instead of hanging

## Problem

A pipeline test that fails before opening its gate hangs: `app.stop()` waits for the scripted provider, which ignores the abort signal. The timeout from pull request 15 ends the file, but hides the assertion that failed.

## Idea

Reject in the scripted provider when the signal is aborted. Pull request 16 moves this provider to `test/harness.ts`, so start after it.

## Sessions

- [simplify-pool-config](../../.claude/sessions/2026-12-23-simplify-pool-config-99fd359d.md): the full check hung without output for minutes
- [feature-worktrees-and-quality-gates](../../.claude/sessions/2026-12-22-feature-worktrees-and-quality-gates-5611c6d7.md): a test waited forever for a renamed event
