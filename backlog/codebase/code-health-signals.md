---
status: todo
priority: low
---
# Code health signals

## Problem

The module check sees wrong dependencies, but not code that becomes hard to change inside a module. A limit on file length is a poor signal: a long file can be simple, and a short one tangled.

## Idea

- **Complexity.** Limit the complexity of a function instead of the length of a file. `oxlint` has the rule `complexity`; measure the current code first and choose a threshold from the result.
- **Hotspots.** At some stage, for example in CI or at session start, warn when the same lines or files change too often. Rank files by change frequency multiplied by complexity, using `git log`. This only warns and never blocks: frequent changes may be normal for an actively developed feature.

Open questions: the period and threshold for "too often", how to ignore moves and generated files, who reads the warning and what they do about it.

## When to return

When there is enough history to compare files, or when several session journals have the tag `structure-friction` for the same place.

## Sessions

- [modular-structure](../../.claude/sessions/2026-12-23-modular-structure-ad92578f.md): the idea was postponed
