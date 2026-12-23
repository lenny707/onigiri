---
paths:
  - "src/**"
  - "public/**"
  - "scripts/**"
  - "test/**"
---

# Writing and keeping tests

A test earns its place by failing when a behavior someone relies on breaks, and only then. The levels, the time limits and the tools are in [docs/testing.md](../../docs/testing.md).

## Before writing

1. Name the failure: "if … breaks, … gets the wrong result". If you cannot name who notices, do not write the test.
2. Search `test/` for the behavior. If a test already covers it, extend that test or add a row to its table of cases.
3. Choose the lowest level where this failure can happen. Repeat a behavior on a higher level only for what appears when the parts are joined, with one scenario, not every case again.

Correctness of the queue, access to files and processes, and data loss deserve more cases than anything else. Wording, layout and trivial code deserve none: a text may mark a state or name an error in a test, but is not itself what the test is about.

## While writing

- Go through the interface that callers use: a function of the module, the API, the command, the page. State the expected value from the requirement; do not compute it with the code under test.
- Replace only what is outside the project or cannot be controlled: models, foreign CLIs, the clock. Use the real Postgres and the real queue.
- Wait for a condition with `until`. To make a lease expire, move `heartbeat_at` back in the database, as in `test/config-versions.test.ts`, instead of waiting. A fixed `sleep` is only for a slow fake model, or for showing that nothing happens, together with a case where it does.
- The name states the behavior. The setup that matters for the result is visible in the test.

Do not write tests that:

- check the language, a library or the type checker;
- repeat a constant, a table or a config from the code;
- check that an internal function was called, instead of its effect;
- check only that something exists or does not throw, when there is a result to compare;
- exist to raise coverage. 90% is a lower limit, not proof. If a line is hard to reach through the interface, first ask whether it is needed.

## Prove that it works

For every new test, new case and changed assertion, break the behavior in the code, see the test fail for the right reason, and restore the code. Updating a text or a name that the test only uses as a marker does not need this. For a bug fix, the unfixed code is that proof. In "Verification" of the PR say which behaviors are protected now and what you broke to check it.

Then imagine a refactoring that keeps the behavior: the test must survive it.

## When a test fails or gets in the way

- After your change, first decide whether the behavior was meant to change. If not, fix the code. Do not loosen an assertion, raise a timeout or add a retry to get a pass.
- An unstable test is a bug in the test or in the code: find the cause.
- Delete a test only if it concerns the code you change; for others, propose it to the user. Reasons: its behavior is gone, another test fails in all the same cases, or it is on the list of tests not to write. In the PR name the test that still protects the behavior, or say that nobody needs it.

## Before merging: time

A successful `npm test` ends with the test times. The same report is in the log of the CI run, and `gh pr checks` does not show it: read it after CI passes, and compare with the last run on `stage` to see what your change slowed down. For each slow test that your change added or slowed down, run its file alone to exclude a busy machine, then find what takes the time and try, in this order:

1. a lower level;
2. less data or fewer steps that show the same failure;
3. shorter intervals through settings, waiting for a condition instead of a fixed time;
4. one start of a process or an application instead of several.

Never pay for speed with a weaker check. If the time is justified, add the test with the reason to `test/slow-tests.json` and explain it in the PR. Leave slow tests that your change did not touch alone.
