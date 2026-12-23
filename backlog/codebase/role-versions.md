---
status: todo
priority: low
---
# Pin agent roles to the config version

## Problem

Roles in `roles/*.md` are not part of a config version. After a role is edited and the application restarted, new sub-agents of an old run use the new text, although the rest of its config is pinned.

## Idea

Decide whether a version should include the role texts. If not, document the exception next to the invariant about immutable versions.

## Sessions

- [pool-config-versioning](../../.claude/sessions/2026-12-22-pool-config-versioning-10604e15.md): the gap was found and left open
