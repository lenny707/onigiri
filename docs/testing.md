# Testing

What is tested where, and what the tools check. Reasons behind particular tests are in the [design notes](design.md#tests); how agents write tests is in [.claude/rules/tests.md](../.claude/rules/tests.md).

## Levels

Most tests belong at the bottom. The higher the level, the fewer the scenarios.

| Level | Place | Use it for | Time limit |
|---|---|---|---|
| unit | `test/unit/` | rules, validation, parsing, provider answers, the page with a fake API, a command with a fake program. No database | 1 s |
| integration | `test/*.test.ts` with `test/harness.ts` or the queue itself | what depends on Postgres and on parts working together: transactions, locks, leases, versions, the API | 3 s |
| whole process | `test/main.test.ts`, `test/worktree*.test.ts`, `test/deploy.test.ts` | what exists only in a real process: start, signals, exit codes, files of a real worktree. One scenario per outcome | 3 s |

`test/invariants.test.ts` stands apart: it tries random sequences of queue operations, so a new operation is added there instead of listing its combinations by hand.

## Tools

| Tool | What it does |
|---|---|
| `npm test` | runs everything, checks 90% coverage and prints the test times: totals per level, the longest files and the tests over the limit. A failed run prints no times |
| CI | adds a warning to the pull request for each test over the limit |
| `test/slow-tests.json` | tests that may exceed the limit, with the reason |
| `npm run lint` | rejects a test that calls neither `assert` nor a waiting helper, `only`, `skip` or `todo`, a repeated name, a unit test that uses the database, and an outdated entry in `slow-tests.json` |

A slow test is a warning, not a failure: times depend on the load of the machine, and a check that fails by chance teaches people to ignore it.

The linter cannot see whether an assertion is strong enough: that is what breaking the behavior by hand is for.

To see the report of a CI run: `gh run view <run id> --log | grep -A 40 "Test times"`. To measure one file without interference: `npx tsx --test test/pipeline.test.ts`.
