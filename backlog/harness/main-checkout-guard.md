---
status: done
priority: medium
---
# Keep agents from changing the main checkout

## Problem

Sessions edit the main checkout at the same time or land in it by mistake. Unfinished work of one session then breaks the checks and `git pull` of the others.

## Idea

Refuse a commit on `main` in the pre-commit hook. Consider a `PreToolUse` hook that refuses edits of tracked files in the main checkout. GitHub already refuses a push to `main`.

## Sessions

- [podman-database](../../.claude/sessions/2026-12-23-podman-database-639d7a05.md): a commit command ran in the main checkout; a pull was refused
- [pipeline-builder-planning](../../.claude/sessions/2026-12-22-pipeline-builder-planning-8c1886bf.md): files of another session blocked a commit
- [pool-config-versioning](../../.claude/sessions/2026-12-22-pool-config-versioning-10604e15.md): two sessions changed the same files
- [feature-worktrees-and-quality-gates](../../.claude/sessions/2026-12-22-feature-worktrees-and-quality-gates-5611c6d7.md): a file changed between reading and writing
- [documentation-layout](../../.claude/sessions/2026-12-23-documentation-layout-1a79bf17.md): work started from an uncommitted move

## Result

The pre-commit hook refuses commits on `main` and `stage`, and `scripts/protect-checkouts.mjs` refuses edits, Git commands and server starts in their checkouts. New worktrees start from `origin/stage`, so nobody needs to pull in the main checkout.
