---
status: todo
priority: high
---
# Stop parallel checks from failing each other

## Problem

Several sessions run the full check at the same time. At a load average of 39-47 tests with fixed deadlines fail, and the same commit passes right after.

## Idea

Let full checks on one machine wait for each other with a lock that survives a killed process and reports what it waits for. Mind the 180 s limit of the Stop hook. Pull request 15 separates ports and extends one deadline; check first what still fails after it.

## Sessions

- [github-rulesets](../../.claude/sessions/2026-12-23-github-rulesets-586c724a.md): the Stop hook and a push failed once each
- [worktree-test-hang](../../.claude/sessions/2026-12-23-worktree-test-hang-7e8d616e.md): a 10 s startup deadline expired under load
- [simplify-pool-config](../../.claude/sessions/2026-12-23-simplify-pool-config-99fd359d.md): a push failed because of a parallel session
