---
status: todo
priority: low
---
# Check the tools of the environment with one command

## Problem

The required tools are not listed in one place, and their failures are unclear: a missing `gh`, an x86 build of Podman or Homebrew on Apple Silicon, a stopped Docker.

## Idea

List the tools in the setup document and add a command that checks their presence, architecture, the `gh` sign-in and whether the database answers.

## Sessions

- [gh-install-and-merge-stack](../../.claude/sessions/2026-12-22-gh-install-and-merge-stack-887f7a6d.md): `gh` could not be installed at once
- [podman-database](../../.claude/sessions/2026-12-23-podman-database-639d7a05.md): Podman had the wrong architecture
- [feature-worktrees-and-quality-gates](../../.claude/sessions/2026-12-22-feature-worktrees-and-quality-gates-5611c6d7.md): pull requests were impossible without `gh`
