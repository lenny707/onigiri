# Harness

The harness is everything that directs and checks the agents developing this repository. It is not part of the application: the agents of the pool are described in the [architecture](architecture.md).

## Types

| Type | What it is |
|---|---|
| Rule | a Markdown file with instructions that Claude Code loads into every session |
| Skill | a `SKILL.md` file with a procedure that the agent loads when a request matches its description, or by `/name` |
| Hook | a script that Claude Code or Git runs by itself on an event, such as the end of a turn or a commit; it can block |
| Lint check | a script inside `npm run lint` that fails when files break a convention |
| npm script | a command that an agent or a person runs by hand |
| Data file | a file that agents write for later agents |

Rules and skills are requests to the model. Only hooks and lint checks enforce something.

## List

`npm run lint` requires every rule, skill, Git hook and lint check to be linked here.

### Rules

- [CLAUDE.md](../CLAUDE.md): commands, the process of a feature, invariants
- [principles](../.claude/rules/principles.md): state the goal and the smallest change first, prove the result by running it
- [architecture](../.claude/rules/architecture.md): where code goes and what to do when the structure gets in the way
- [backlog](../.claude/rules/backlog.md): when to create, start and finish a task
- [changes](../.claude/rules/changes.md): the note every PR adds for the version and the history
- [documentation](../.claude/rules/documentation.md): what belongs in which document
- [git-language](../.claude/rules/git-language.md), [repository-language](../.claude/rules/repository-language.md): English in the repository and on GitHub
- [harness](../.claude/rules/harness.md): how to add to this list and how to summarize such changes
- [naming](../.claude/rules/naming.md): equal parameters have equal names
- [pull-requests](../.claude/rules/pull-requests.md): sections and length of a PR description, comparison with the diff, notes on surprising lines
- [tests](../.claude/rules/tests.md): which tests to write, how to prove them, what to do with slow ones

### Skills

- [add-rule](../.claude/skills/add-rule/SKILL.md): chooses and builds the mechanism for a lasting rule
- [backlog-task](../.claude/skills/backlog-task/SKILL.md): creates or updates a task without duplicates
- [release](../.claude/skills/release/SKILL.md): raises the versions and brings `stage` to `main`
- [session-retro](../.claude/skills/session-retro/SKILL.md): turns unreviewed session journals into tasks

### Hooks

- [protect-checkouts](../scripts/protect-checkouts.mjs): before a tool call refuses changes in the permanent checkouts of `main` and `stage`
- [session-journal](../scripts/session-journal.mjs): at session start gives the journal format, at the end of a turn requires a current journal and copies it from a worktree to the main checkout
- [stop-check](../scripts/stop-check.sh): at the end of a turn runs the full check
- [pre-commit](../.githooks/pre-commit): no commits on `main` and `stage`, types, linter and unit tests
- [pre-push](../.githooks/pre-push): the full check

### Lint checks

- [backlog](../scripts/policies/backlog.mjs): fields of tasks and links between tasks and sessions
- [changes](../scripts/policies/changes.mjs): change notes have one package, an allowed level and a text
- [comments](../scripts/policies/comments.mjs): no comments in the code
- [doc-links](../scripts/policies/doc-links.mjs): nested documents are linked
- [harness](../scripts/policies/harness.mjs): this list is complete
- [language](../scripts/policies/language.mjs): no Cyrillic text
- [modules](../scripts/policies/modules.mjs): imports follow the module tables
- [tests](../scripts/policies/tests.mjs): tests check something, run, have unique names and stay on their level

### npm scripts

- `npm run check`: types, linter, tests and coverage
- `npm test`: all tests, coverage and the [test times](testing.md)
- `npm run backlog`: tasks by status and priority, journals to review
- `npm run wt:new`, `npm run wt:rm`: create and remove a worktree with its database, saving its session journals
- `npm run deploy`: updates `stage` or `main` and restarts its server
- `npm run changes`, `npm run changes:check`, `npm run release`: change notes and [versions](releases.md)

### Data files

- `.changeset/`: change notes waiting for a release
- `harness/CHANGELOG.md`: released changes of the harness
- [backlog](../backlog/): tasks by category, with status and priority
- [backlog/sessions.md](../backlog/sessions.md): reviewed journals and the tasks they gave
- `.claude/sessions/`: session journals, only on the developer's machine
- [test/slow-tests.json](../test/slow-tests.json): accepted slow tests with the reason
