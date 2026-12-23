# Agent pool

A tool, not a business application: an orchestrator and sub-agents work through a queue in Postgres. The main value is correctness under failures and concurrency. The design, diagrams and settings are described in [README.md](README.md).

## You are one in a line of agents

Other agents worked on this project before you, and others will come after you. Every session keeps a journal in `.claude/sessions/`: a hook gives its path and format at startup, and the Stop hook does not let you finish with an outdated journal. Update it before your last message.

If you had to figure out something basic (architecture, startup, tests), write down in "What to improve" what was missing: a document, a script, a test, a tool. Before an unfamiliar task, look for past experience: `grep -il "<tag>" .claude/sessions/*.md` in the main checkout.

## Commands

- `npm run check` — types, linter, all tests and at least 90% coverage. It must pass before you finish; the Stop hook, `git push` and CI run the same command. It needs a running Postgres, the same one as for development.
- `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:integration`, `npx tsx --test test/pipeline.test.ts` — separately. `git commit` runs the first three.
- `npm run start:mock` — start without a model (needs Postgres: `npm run db` or `npm run db:local`).
- `npm run dev`, `npm run dev:mock` — the same with a restart when code, roles or `.env` change.
- `npm run wt:new -- <slug>`, `npm run wt:rm -- <slug>` — create and remove a feature worktree together with its database.

## Working on a feature

Every request for a new feature is done in its own worktree and its own branch. Questions, reviews and edits to a feature already in progress do not need a new worktree.

Branch template: `feature/<slug>`, where `<slug>` is 2–4 English words joined by hyphens, for example `feature/run-search`. `wt:new` checks it.

1. **Create.** From the main checkout on `main`: `git pull --ff-only`, then `npm run wt:new -- <slug>`. The command creates `.claude/worktrees/<slug>` from `main`, installs dependencies, creates a temporary database with migrations and test data, and prints the address. If it warns about uncommitted changes and the feature relies on them, stop and ask the user.
2. **Work only in the worktree.** Move into it (`EnterWorktree` with `path`, if the tool exists). Server: `npm run start:mock` in the background from the worktree folder; the port comes from its `.env`.
3. **Check and commit.** `npm run check` passes in the worktree, and the changes are committed to the feature branch.
4. **Show proof** in the session:
   - interface — a screenshot of the changed screen from the running worktree, attached as a file (`SendUserFile`, if available); how to take one is described in [docs/README.md](docs/README.md#feature-worktrees);
   - everything else — output that shows the new behavior: a test, an API response, a log or a database query. "The checks passed" alone is not enough.
5. **Open a PR.** `git push -u origin feature/<slug>` (the hook runs the full check), then `gh pr create --base main` with a description: problem, solution, verification. No secrets or personal data. Wait for CI: `gh pr checks <number> --watch`. Fix a failed check in the same worktree.
6. **Ask for confirmation** to merge, giving the PR link, the proof and the CI state. Do not merge without an explicit yes. After comments or new commits, repeat steps 3–6: an earlier yes does not cover them.
7. **Merge.** `gh pr merge <number> --merge --match-head-commit <sha of the approved commit>`, only with green CI. Do not use `--admin`, `--squash`, `--delete-branch` or force-push. On a conflict, merge `origin/main` into the feature branch and return to step 3.
8. **Clean up.** Only after the merge: stop your server, return to the main checkout (`ExitWorktree` with `keep`), run `git pull --ff-only`, `npm run wt:rm -- <slug>` and `git push origin --delete feature/<slug>`. `--force` deletes uncommitted changes, so use it only when the user asks for it directly.

Do not commit or push directly to `main`. If `gh` is missing or not signed in, stop at step 5 and tell the user.

## Where things are

| File | Responsibility |
|---|---|
| `src/transitions.ts` | table of task status transitions, no imports |
| `src/queue.ts` | queue transactions; the only place that changes statuses |
| `src/config-store.ts` | config versions in the database: saving, the version pinned by a run |
| `src/runner.ts` | agent loop: model turn → tools → pause or result |
| `src/tools.ts` | policies: which spawns are allowed, what to return to the model; no I/O |
| `src/pool.ts` | slots, heartbeat, retries |
| `src/llm/` | model providers behind the `LlmProvider` interface |
| `src/app.ts` | assembly; the only place that wires concrete providers |
| `scripts/worktree.ts` | creating and removing a feature worktree and its database |
| `scripts/podman-db.ts` | starting the development Postgres in a Podman container |
| `scripts/session-journal.mjs` | session journal hooks: creation, format and freshness checks |
| `test/unit/`, `test/*.test.ts` | tests without a database and tests with Postgres |
| `scripts/seed.ts` | test data: runs go through the real queue with a mock model |

`.oxlintrc.json` checks the boundaries. If a rule gets in the way, move the code to the right module instead of weakening the rule.

## Invariants

1. A task status changes only through `move()` in `queue.ts`, following the `TRANSITIONS` table. A finished task never changes status.
2. Only the holder of the current `lockToken` can write to a task; everyone else gets `LeaseLostError`.
3. `waiting` exists only while there are unfinished sub-tasks: the last of them wakes the parent in the same transaction.
4. A finished run has no active tasks, and a running one has an active root task.
5. Transitions within a run lock the `runs` row first (exceptions: `claim` and `release`).
6. Session history is immutable: the prompt, tools and messages come from `sessions`, not from the current files.
7. A config version is immutable, and a run pins it on creation. Only agents of that version execute its tasks, with its timings, limits and retries; `current` is used only for new runs.

Items 1–4 are checked by `test/invariants.test.ts` on random sequences. On failure it prints `SEED=…`; to repeat: `SEED=17 npx tsx --test test/invariants.test.ts`.

## How to make changes

- A bug fix starts with a test that fails because of the bug.
- A new queue operation: a transition in `TRANSITIONS`, a method in `queue.ts`, an operation in `test/invariants.test.ts`.
- Changing entities: `npm run migration:generate`, then register the migration in `src/db/migrations/index.ts`. Do not edit existing migrations.
- Limits for pool agents live in code and config versions. The text in `roles/*.md` is a request to the model, not a guarantee.
- New code comes with tests: the 90% threshold covers `src`, `scripts` and `public`. Do not exclude files or lower the threshold to make the check pass. Do not bypass git hooks (`--no-verify`).
- If the same mistake happens again, add a test or a linter rule, not a line here.
- There are no comments in the code, `scripts/lint-policy.mjs` checks this; describe non-obvious reasons in [docs/design.md](docs/design.md). Diagrams are in mermaid.
- Rules on separate topics live in `.claude/rules/`, one file per topic.
