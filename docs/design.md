# Design notes

Reasons behind behavior that is not obvious from the code. Invariants are listed in [CLAUDE.md](../CLAUDE.md).

## Queue

- Task status changes only in `move()`, which leaves rows that are not in the expected source status untouched. Claiming uses `FOR UPDATE SKIP LOCKED`. Every other transition, except `release`, locks the `runs` row first, so transitions within a run are strictly ordered: the last sub-agent to finish always wakes the orchestrator, and cancellation cannot race with creating new tasks.
- Each claim gets a new `lockToken`, so an agent that lost its task cannot write to it. A failed heartbeat tells the agent to stop.
- Server shutdown returns tasks to the queue without spending an attempt.
- `NOTIFY` reaches listeners only after commit. `LISTEN` needs a permanent connection, so it lives outside the TypeORM pool. The polling timeout covers missed notifications and picks up delayed retries.
- An error that reaches the slot loop is a database failure. If the task still belongs to the agent, `reapStale` returns it.

## Sessions

- The prompt and tools are a snapshot taken at the start: editing a role or the configuration must not change a running dialog, because the API verifies that history is unchanged.
- Session columns use `json`, not `jsonb`, because `jsonb` reorders object keys.
- `pendingResults` holds answers to calls rejected before a pause; the model receives them together with the sub-agent results.
- A truncated or refused reply may contain an incomplete tool call, so it is never executed.
- Web search uses `allowed_callers: ["direct"]`: otherwise a code execution container would have to be stored in the session.

## Config versions

- Versions are never edited in place, even unused ones: a session may pin a version at the same moment it is being saved. Saves are serialized by an advisory lock, and `baseVersion` prevents one browser tab from silently overwriting another.
- The only exception is a migration that changes the config format: it rewrites stored versions, so the code knows a single format. Unfinished tasks get the models of the converted version.
- Agents take tasks by kind, orchestrator or sub-agent, not by model: both may use the same model with different effort.
- There is one orchestrator slot per version. It is released while sub-agents work, so several sessions can progress at once.
- Edits are saved only on request. A version made from every keystroke filled the history with states nobody wanted.
- Slots belong to a version instead of being shared, so an edit cannot take agents away from a running session. The cost is that agent counts of versions in use add up.
- Lease timings come from the pinned version on both sides, in the heartbeat and in `reapStale`. Otherwise lowering `staleAfterMs` would take tasks away from live agents that still use an old `heartbeatMs`. Pool upkeep and expiry of agent rows use constants for the same reason.
- `PORT` and `BIND_HOST` stay in the environment: the server needs them before anyone can edit the config, and the unauthenticated interface must not be able to expose itself to the network.
- `LLM_PROVIDER=mock` replaces providers when the server is assembled and is not stored, so a mock run does not leave a mock config in a shared database.
- `NOTIFY` spreads a new version between servers; pool upkeep checks it again every two seconds in case the notification was missed.

## Providers

- The internal dialog format is the Messages API format; other providers convert it themselves.
- `claude -p` cannot receive a custom tool without MCP, so the decision to start sub-agents is returned as structured output. It runs in an empty directory without personal settings, hooks, `CLAUDE.md`, or MCP, and without inherited `ANTHROPIC_*` and `CLAUDE*` variables, because the server may itself have been started from Claude Code or with an API key.
- Each `codex-cli` turn is a separate ephemeral `codex exec` in an empty directory with a read-only sandbox. User configuration, shell access, plugins, skills, and Codex's own sub-agents are disabled: otherwise the model would call the built-in `spawn_agent` instead of the queue. `OPENAI_*` and `CODEX_*` variables, except `CODEX_HOME`, are not passed on, so Codex always uses its own login. Codex reports errors only as text, so sign-in, usage-limit, and invalid-request errors are recognized by message and fail immediately; all others are retried.
- The official installer puts `claude` in `~/.local/bin`, which may be missing from the server's `PATH`.
- For `claude-cli`, only service failures are retried: sign-in and subscription limits do not fix themselves quickly.
- Model lists are not checked on saving: a model may disappear from the list of a provider, and that must not block other edits.

## Logs and interface

- A failure to write a log entry must not stop work. Null bytes are stripped because the Postgres `text` type rejects them.
- List endpoints omit prompts and results, which are large and needed only in the task card.
- History search uses the `und-x-icu` collation: the databases created by `db:local` have the `C` locale, where `ILIKE` ignores case only for Latin letters.
- All text enters the page through text nodes, so model replies cannot become markup.
- The server reads `public/` once at startup. Reading it on every request paired a new interface with old server code after `git pull`: the page called endpoints that the running process did not have. The cost is a restart to see interface changes, which `npm run dev` does itself.

## Database container

- `npm run db` calls `podman run` directly: `podman compose` delegates to an external provider, often the one from Docker Desktop, which a single container does not justify.
- Readiness is checked over TCP: during initialization the Postgres image runs a temporary server that listens only on a Unix socket.
- The port is checked before the container is created, because a database started by `db:local` would otherwise cause an unclear Podman error.

## Feature worktrees

- Worktrees share one Postgres server and differ by database: a server per worktree would need its own process to be kept alive. The `pipe_wt_` prefix comes from the slug, not from `.env`, so cleanup cannot drop the main database; non-local servers are rejected.
- `wt:new` chooses a port and writes it to `.env` under a Postgres advisory lock named after the main checkout: two commands started together would otherwise find the same free port. Postgres releases the lock if the command dies, so there are no stale lock files.
- `wt:rm` recognizes a running server by its connections to the database of the worktree, not by the port: any process may listen on that port, while the server always keeps a connection for `LISTEN`. `DROP DATABASE` without `FORCE` checks this itself, so a server cannot slip in between a check and the removal. Postgres waits 5 seconds for connections to close before it refuses.
- Test data goes through the real queue with the mock provider, so it follows schema and session format changes without separate fixtures. All seeded runs are finished: otherwise `npm start` would spend a subscription on them.
- Pull requests are merged with a merge commit, not squashed: `wt:rm` recognizes a merged branch by its commits being in `origin/stage`, which it fetches first. `gh pr merge --delete-branch` is not used because the branch is still checked out in the worktree. `--match-head-commit` ensures that exactly the approved commit is merged.
- GitHub rulesets back this process, without exceptions for the owner. `main` and `stage` accept only pull requests with a passed `check` job and no force pushes; approvals are not required, because an author cannot approve their own pull request. New branches need one of the types from `scripts/worktree.ts` or the `revert-*/` prefix of the Revert button. Name patterns are an Enterprise rule, so the ruleset restricts the creation of all other branches instead. The rulesets are stored only on GitHub: change them together with the list of types or the name of the CI job.
- Dependencies are installed separately, so a branch can change them without affecting the main checkout.
- The Stop hook (`scripts/stop-check.sh`) checks the checkout the agent is working in, taken from `cwd` in the hook input. It skips the check if nothing changed since the last successful one; the time is taken before the check starts, so edits made during it are not lost. It blocks once per turn, so a session cannot loop.

- `wt:new` starts from `origin/stage`, not from a local branch, so nobody has to update a permanent checkout first.
- Worktree ports start at 5001: macOS uses 5000 for AirPlay.
- `wt:rm` copies the session journals itself, before anything can fail or be deleted. The Stop hook also copies them, but only at the end of a turn, and Git does not report ignored files as uncommitted.

## Permanent checkouts and releases

- `scripts/protect-checkouts.mjs` refuses agents' edits, Git commands and server starts in the checkouts of `main` and `stage`. It reads the command as text, so a script or an unusual shell construct can get around it: it prevents mistakes, not intent. The pre-commit hook and GitHub rulesets stand behind it. Files ignored by Git are allowed, because session journals live there. `deploy -- main` always asks the user.
- `npm run deploy` finds the running server by its port and stops it only if its working directory is the checkout being updated. The new server does not inherit `PORT`, `DATABASE_URL` or `LLM_PROVIDER` from the agent's shell; otherwise it could start with the data of a feature worktree.
- Notes stay separate files until the release. Appending to one changelog on every merge would make parallel branches conflict, and a workflow could not push the result: `stage` accepts only pull requests, and a push made with the workflow token starts no checks.
- The harness is an npm workspace without code. Changesets keeps a version and a changelog per package, which gives the harness its own history. The root has to be in the list of workspaces too, otherwise Changesets does not see the application.
- The notes check compares the PR with its base branch, so it is a separate CI step and not part of `npm run check`, which would fail in the middle of work. The workflow also runs on `edited`, because changing the base of a PR must repeat the check.

## Session journals

- The agent writes the journal itself: it already has the context, while summarizing the transcript with a separate model call would cost tokens for reading it again. The hook (`scripts/session-journal.mjs`) only checks format and freshness and fills in the metadata.
- The agent creates the file when there is work to describe. Creating it at startup left an empty file for every session that was opened and never used.
- `title`, `created` and `updated` come from the transcript and the file's modification time, not from the agent, which does not know them reliably. The title stays in the language of the session, unlike the rest of the journal. Writing the metadata keeps the modification time, otherwise it would count as an update.
- Freshness compares the file's modification time with tool calls in the transcript, so a conversation without work needs no update.
- The Stop hook blocks once per turn; if the journal is still wrong, it only shows a message, so a session cannot loop.
- Journals live in the main checkout, so they survive `wt:rm`, are visible from every worktree, and never make `main` dirty.
- A session started inside a worktree, for example by the desktop app, may not write to `.claude/` of the main checkout. A session that works in a worktree therefore keeps the journal there, and the hook copies it to the main checkout at the end of every turn, also an incomplete one. The newer file wins, so a journal edited in the main checkout is not overwritten. The worktree comes from `cwd` in the hook input: `CLAUDE_PROJECT_DIR` points to the main checkout even for such a session, and hooks run from there, so a change of a hook works only after it is merged.

## Backlog

- The status and priority of a task are in its own file, and `npm run backlog` builds the table. A committed table would be a second source and a conflict between parallel branches.
- `main` changes only through merged pull requests, so it would never show work in progress. The command also reads the backlog of all local worktrees and shows a task as in progress if one of them says so.
- A journal can grow after it was reviewed. `backlog/sessions.md` therefore stores the time of the reviewed version, and the command lists the journal again when the file is newer.
- `npm run lint` compares the links between tasks and reviewed sessions in both directions. It cannot check that a journal exists, because journals are not in the repository.

## Tests

- Each coverage run writes raw data to its own temporary directory: agents run checks in the same checkout at the same time, and a shared directory silently loses results.
- Git hooks clear Git's environment variables first: otherwise tests that create temporary repositories would act on this one.
- Interface tests load `public/app.js` into happy-dom with a fake API and timers sped up 20 times. Layout and styles are not covered; check them with a screenshot.
- `scripts/local-db.ts` has no test because it uses a fixed port that is busy during development.
- Tests use the development Postgres server and create their own `pipe_test_*` databases in it, so no test starts a server. They refuse non-local servers and never touch other databases. Databases are dropped after each file; those left by an interrupted run are dropped by a later run once they are an hour old.
- CI starts the same Postgres image in Docker instead of calling `npm run db`: the first Podman calls on a GitHub runner take about 10 seconds, while Docker is already running. The database lives for one job, so writes to disk are not awaited (`fsync=off`). It starts in the background while dependencies are installed. `test/unit/podman-db.test.ts` covers the script itself with a fake Podman.
- CI uses a Node version that is preinstalled on the runner image, because downloading another one takes several seconds.
- `TEST_CONCURRENCY` sets how many test files run at once. CI sets more than it has cores, because the tests mostly wait for the database and child processes. Locally the default of Node applies.
- The test times come from a second reporter, `scripts/test-reporter.mjs`, next to the normal output. The normal format is set explicitly, because `node:test` drops its default as soon as another reporter is named.
- Tests that start the whole application share `test/harness.ts` and are divided into files, because `node:test` runs only files in parallel.
- The test scripts set `--test-timeout` to 2 minutes, so a stuck test fails instead of blocking the Stop hook, `git push` and CI. On Node 20 the limit covers a whole test file, not one test: the slowest file takes about 20 seconds, and the Stop hook itself allows 3 minutes. The stuck file is killed without its `after` hooks, so what it created stays behind.
- Worktree tests set `WORKTREE_FIRST_PORT` to a random port, so they do not take ports from real worktrees. They never listen on an assigned port, because another process may have it too: a test that needs a listener asks the system for a free port.
- `test/worktree.test.ts` adds a random tag to its slugs, because it creates and drops `pipe_wt_*` databases next to those of real worktrees.
- `test/invariants.test.ts` runs random queue operations and checks the invariants after each one. A database trigger catches transitions outside `TRANSITIONS`, whatever code makes them. The sequence depends only on the seed; delays are disabled and the timeout is long, so the clock does not affect it. Seeds run in parallel, each in its own database; five at a time, because checks of several worktrees share the connections of one server.
- Session fixtures deliberately use non-alphabetical key order to detect a switch to `jsonb`.

## Module boundaries

- The lint check reads the tables in [architecture.md](architecture.md) instead of having its own list, so the description and the check cannot disagree.
- Modules are listed as allowed dependencies, not forbidden ones: a new file or module is restricted from the start.
- `src/db/entities.ts` takes the types of JSON columns from the modules that own the data. These imports disappear at runtime, so the modules do not depend on each other in a circle.
