---
status: todo
priority: medium
---
# Find broken links in documents

## Problem

The linter counts links to nested documents but does not notice relative links and anchors that lead nowhere.

## Idea

Extend `scripts/policies/doc-links.mjs`: every relative link and anchor in a tracked document must resolve. Skip links to `.claude/sessions/`, which exist only on the developer's machine.

## Sessions

- [documentation-layout](../../.claude/sessions/2026-12-23-documentation-layout-1a79bf17.md): a move of the README left broken links unnoticed
