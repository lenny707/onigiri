---
name: backlog-task
description: Creates or updates a task in backlog/ without duplicates, with category, priority, status and links to the sessions behind it. Use when the user wants to postpone or record work ("add to the backlog", "create a task", "not now, but later"), agrees to postpone your proposal, or asks to change the status or priority of a task, in any language. Also used by session-retro. Not for work that should be done now.
---

# Backlog task

## 1. Look for the same problem

Run `npm run backlog`, then search `backlog/` for the terms of the problem. Compare causes, not titles.

- **An open task has the same cause**: update it. Add the new session and what it showed, correct the text, and raise the priority if the evidence justifies it.
- **A done task has the same cause**: read its "Result" and the linked sessions. If the solution did not hold, set `status: todo` again and describe under "Problem" what it missed. If the case is different, create a new task that links to the old one.
- **Nothing similar**: create a task.

## 2. Write

The file is `backlog/<category>/<slug>.md`:

```markdown
---
status: todo
priority: medium
---
# Imperative title

## Problem

What goes wrong, for whom, and what it costs.

## Idea

The smallest change that solves it, and what is still open.

## Sessions

- [topic](../../.claude/sessions/<file name>.md): what this session showed
```

| Category | What it improves |
|---|---|
| `codebase` | the application, its tests and documents |
| `environment` | the machine, database, dependencies, CI |
| `harness` | agent instructions, skills, hooks, repository checks |
| `workflow` | how the user and agents work together: splitting, briefing, approving, parallel sessions |

- Priority: `high` when it repeats and costs time or correctness in many sessions, `medium` when it repeats or its single case was expensive, `low` otherwise.
- Status: `todo`, `in-progress`, `done`. A done task needs a section "Result": what was done and in which branch.
- Optional section "When to return": the condition that makes the task worth starting.
- Leave out "Sessions" if no session is behind the task. For the current session, use the journal path from the startup message.
- If `backlog/sessions.md` has a row for a linked session, add the task to that row. Do not add rows here: a row means that the whole journal was reviewed.

`npm run lint` checks the fields, sections and links. The change goes through a branch and a PR like any other; during other work, include it in the branch of that work.
