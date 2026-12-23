# Agent pool

This repository is training in the AI SDLC, development carried out by agents, so the harness and the process matter as much as the application. The application is a tool, not a business application: an orchestrator and sub-agents work through a queue in Postgres. The main value is correctness under failures and concurrency. The documents are listed in [README.md](README.md); the task flow is in [docs/architecture.md](docs/architecture.md).

## You are one in a line of agents

Other agents worked on this project before you, and others will come after you. Every session keeps a journal in `.claude/sessions/`: a hook gives its name and format at startup, you create the file once there is work to describe, and the Stop hook does not let you finish with an outdated journal. Update it before your last message.

If you had to figure out something basic (architecture, startup, tests), write down in "What to improve" what was missing: a document, a script, a test, a tool. Before an unfamiliar task, look for past experience: `grep -il "<tag>" .claude/sessions/*.md` in the main checkout.

## Commands

- `npm run check` — types, linter, all tests and at least 90% coverage. It must pass before you finish; the Stop hook, `git push` and CI run the same command. It needs a running Postgres, the same one as for development.
- `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:integration`, `npx tsx --test test/pipeline.test.ts` — separately. `git commit` runs the first three.
- `npm run start:mock` — start without a model (needs Postgres: `npm run db` or `npm run db:local`).
- `npm run dev`, `npm run dev:mock` — the same with a restart when code, roles or `.env` change.
- `npm run wt:new -- <type>/<slug>`, `npm run wt:rm -- <type>/<slug>` — create and remove a feature worktree together with its database.
- `npm run changes` — change notes waiting for a release and the next versions; `npm run changes:check` — whether this branch has its note.
- `npm run deploy -- stage` — update the permanent `stage` checkout and restart its server on port 4000; only after the user agrees.
- `npm run backlog` — tasks from `backlog/` by status and priority, and session journals not reviewed yet.

## Working on a feature

Every new feature, fix or other change to the repository is done in its own worktree and its own branch, and is merged into `stage` through a PR. Questions, reviews and edits to work already in progress do not need a new worktree.

`main` in the root (port 3000) and `stage` in `.claude/worktrees/stage` (port 4000) are permanent checkouts. Do not edit, pull, commit or start a server there: a hook refuses it, and only `npm run deploy` updates them. `main` changes only through a release, see the skill `release`.

Branch template: `<type>/<slug>`, where `<slug>` is 2–4 English words joined by hyphens, for example `feature/run-search`. `wt:new` and a GitHub ruleset check it. Types:

- `feature` — new behavior of the application;
- `fix` — a bug fix;
- `harness` — agent instructions, hooks, skills, scripts, CI;
- `docs` — documentation only;
- `refactor` — a change of structure without a change of behavior.

1. **Create.** From the main checkout: `npm run wt:new -- <type>/<slug>`. The command creates `.claude/worktrees/<slug>` from `stage` on GitHub, installs dependencies, creates a temporary database with migrations and test data, and prints the address. If it warns about uncommitted changes and the feature relies on them, stop and ask the user.
2. **Work only in the worktree.** Move into it (`EnterWorktree` with `path`, if the tool exists). Server: `npm run start:mock` in the background from the worktree folder; the port comes from its `.env` and is 5001 or higher.
3. **Check and commit.** Add a change note as described in [.claude/rules/changes.md](.claude/rules/changes.md). `npm run check` passes in the worktree, and the changes are committed to the feature branch.
4. **Show proof** in the session:
   - interface — a screenshot of the changed screen from the running worktree, attached as a file (`SendUserFile`, if available); how to take one is described in [docs/development.md](docs/development.md#feature-worktrees);
   - everything else — output that shows the new behavior: a test, an API response, a log or a database query. "The checks passed" alone is not enough.
5. **Open a PR.** `git push -u origin <type>/<slug>` (the hook runs the full check), then `gh pr create --base stage` with a description in the format of [.claude/rules/pull-requests.md](.claude/rules/pull-requests.md). No secrets or personal data. Wait for CI: `gh pr checks <number> --watch`. Fix a failed check in the same worktree.
6. **Ask for confirmation** to merge, giving the PR link, the proof and the CI state. Do not merge without an explicit yes. After comments or new commits, repeat steps 3–6: an earlier yes does not cover them.
7. **Merge.** `gh pr merge <number> --merge --match-head-commit <sha of the approved commit>`, only with green CI. Do not use `--admin`, `--squash`, `--delete-branch` or force-push. On a conflict, merge `origin/stage` into the feature branch and return to step 3.
8. **Offer what comes next.** Right after the merge, ask the user about both:
   - updating `stage`: `npm run deploy -- stage` restarts its pool, and unfinished tasks return to the queue;
   - cleaning up: removing the worktree and archiving this session.
9. **Clean up** after a yes: stop your server, return to the main checkout (`ExitWorktree` with `keep`), run `npm run wt:rm -- <type>/<slug>` and `git push origin --delete <type>/<slug>`, then archive the session if the app has a tool for it. `wt:rm` first copies the session journals to the main checkout, whether the branch is merged or not. `--force` deletes uncommitted changes, so use it only when the user asks for it directly.

If `gh` is missing or not signed in, stop at step 5 and tell the user.

## Structure

Before adding, moving or splitting code, read [docs/architecture.md](docs/architecture.md): the modules, what each may import and where new code goes. The rules for working with it are in [.claude/rules/architecture.md](.claude/rules/architecture.md).

## Invariants

1. A task status changes only through `move()` in `src/queue/queue.ts`, following the `TRANSITIONS` table. A finished task never changes status.
2. Only the holder of the current `lockToken` can write to a task; everyone else gets `LeaseLostError`.
3. `waiting` exists only while there are unfinished sub-tasks: the last of them wakes the parent in the same transaction.
4. A finished run has no active tasks, and a running one has an active root task.
5. Transitions within a run lock the `runs` row first (exceptions: `claim` and `release`).
6. Session history is immutable: the prompt, tools and messages come from `sessions`, not from the current files.
7. A config version is immutable, and a run pins it on creation. Only agents of that version execute its tasks, with its models, spawn limits and timings; `current` is used only for new runs.

Items 1–4 are checked by `test/invariants.test.ts` on random sequences. On failure it prints `SEED=…`; to repeat: `SEED=17 npx tsx --test test/invariants.test.ts`.

## How to make changes

- A bug fix starts with a test that fails because of the bug.
- A new queue operation: a transition in `TRANSITIONS`, a method in `queue.ts`, an operation in `test/invariants.test.ts`.
- Changing entities: `npm run migration:generate`, then register the migration in `src/db/migrations/index.ts`. Do not edit existing migrations.
- Limits for pool agents live in code and config versions. The text in `roles/*.md` is a request to the model, not a guarantee.
- New behavior comes with tests that follow [.claude/rules/tests.md](.claude/rules/tests.md): the 90% threshold covers `src`, `scripts` and `public`. Do not exclude files or lower the threshold to make the check pass. Do not bypass git hooks (`--no-verify`).
- There are no comments in the code, `npm run lint` checks this; describe non-obvious reasons in [docs/design.md](docs/design.md). Diagrams are in mermaid.
- Rules on separate topics live in `.claude/rules/`, one file per topic.
