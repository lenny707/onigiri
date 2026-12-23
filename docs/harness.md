# Harness

The harness is everything that directs and checks the agents developing this repository. It is not part of the application: the agents of the pool are described in the [architecture](architecture.md).

## Types

| Type | What it is | When it acts | Force |
|---|---|---|---|
| Rule | text that holds for all work | loaded in every session | a request to the agent |
| Skill | a procedure for one kind of task | when a request matches its description, or by `/name` | a request to the agent |
| Hook | a script started by an event | by itself: session start, end of a turn, commit, push | can block |
| Check | a program that finds violations in files | inside `npm run lint`, so also in hooks and CI | blocks |
| Command | a program for one operation | when an agent or a person runs it | none |
| Record | data that agents keep for each other | read and written by the other elements | its format is checked |

## Elements

`npm run lint` requires every rule, skill, git hook and check to be linked here.

### Rules

- [CLAUDE.md](../CLAUDE.md): commands, the process of a feature, invariants
- [principles](../.claude/rules/principles.md): how to make decisions in any task
- [architecture](../.claude/rules/architecture.md): where code goes and what to do when the structure gets in the way
- [backlog](../.claude/rules/backlog.md): when to create, start and finish a task
- [documentation](../.claude/rules/documentation.md): what belongs in which document
- [git-language](../.claude/rules/git-language.md), [repository-language](../.claude/rules/repository-language.md): English in the repository and on GitHub
- [harness](../.claude/rules/harness.md): how to change and report harness elements
- [naming](../.claude/rules/naming.md): equal parameters have equal names

### Skills

- [add-rule](../.claude/skills/add-rule/SKILL.md): chooses and builds the mechanism for a lasting rule
- [backlog-task](../.claude/skills/backlog-task/SKILL.md): creates or updates a task without duplicates
- [session-retro](../.claude/skills/session-retro/SKILL.md): turns unreviewed session journals into tasks

### Hooks

- [session-journal](../scripts/session-journal.mjs): at session start gives the journal format, at the end of a turn requires a current journal
- [stop-check](../scripts/stop-check.sh): at the end of a turn runs the full check
- [pre-commit](../.githooks/pre-commit): types, linter and unit tests
- [pre-push](../.githooks/pre-push): the full check

### Checks

- [backlog](../scripts/policies/backlog.mjs): fields of tasks and links between tasks and sessions
- [comments](../scripts/policies/comments.mjs): no comments in the code
- [doc-links](../scripts/policies/doc-links.mjs): nested documents are linked
- [harness](../scripts/policies/harness.mjs): this list is complete
- [language](../scripts/policies/language.mjs): no Cyrillic text
- [modules](../scripts/policies/modules.mjs): imports follow the module tables

### Commands

- `npm run check`: types, linter, tests and coverage
- `npm run backlog`: tasks by status and priority, journals to review
- `npm run wt:new`, `npm run wt:rm`: create and remove a worktree with its database

### Records

- [backlog](../backlog/): tasks by category, with status and priority
- [backlog/sessions.md](../backlog/sessions.md): reviewed journals and the tasks they gave
- `.claude/sessions/`: session journals, only on the developer's machine
