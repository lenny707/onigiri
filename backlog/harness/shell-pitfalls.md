---
status: todo
priority: high
---
# Tell agents about the shell pitfalls of this machine

## Problem

Agents lose calls, and twice lost files or pushed a wrong merge, on the same differences of zsh and macOS tools.

## Idea

Add one short rule file: write `${name}:` instead of `$name:`; `$VAR` with a command is not split into words; quote globs, for example `--include='*.ts'`; `git grep` needs `-E` for alternatives; chain writing steps with `&&` instead of relying on `set -e`; give `curl` a time limit; assert that every scripted text replacement matched.

## Sessions

- [feature-worktrees-and-quality-gates](../../.claude/sessions/2026-12-22-feature-worktrees-and-quality-gates-5611c6d7.md): a path lost its beginning after `$C:`
- [gh-install-and-merge-stack](../../.claude/sessions/2026-12-22-gh-install-and-merge-stack-887f7a6d.md): the same with `$b:refs`
- [pool-config-versioning](../../.claude/sessions/2026-12-22-pool-config-versioning-10604e15.md): an unsplit variable made rsync overwrite files
- [simplify-pool-config](../../.claude/sessions/2026-12-23-simplify-pool-config-99fd359d.md): an unsplit variable, a skipped replacement, a hanging `curl`
- [github-rulesets](../../.claude/sessions/2026-12-23-github-rulesets-586c724a.md): an unquoted glob
- [session-journal-names-and-metadata](../../.claude/sessions/2026-12-23-session-journal-names-and-metadata-31276361.md): `git grep` without `-E` found nothing
- [podman-database](../../.claude/sessions/2026-12-23-podman-database-639d7a05.md): the same with `git grep`
- [documentation-layout](../../.claude/sessions/2026-12-23-documentation-layout-1a79bf17.md): an incomplete merge was pushed after a failed step
