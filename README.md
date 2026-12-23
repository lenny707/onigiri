# Agent Pool

An orchestrator and sub-agents process tasks through a PostgreSQL queue. The stack is Node.js, TypeScript, TypeORM, and Fastify.

## Run

```bash
npm install
npm run db
npm run start:mock
```

Open http://127.0.0.1:3000. Migrations create the tables at startup. `npm run db` needs [Podman](https://podman.io): it starts the Podman machine if necessary and runs Postgres in the container `pipe-postgres` on port 5433 (`DB_PORT` overrides it), with data in the volume `pipe-pgdata`. Without Podman, run `npm run db:local` in a separate terminal; it uses the same port but keeps its own data in `.pgdata`, so run only one of them. For real models, install and authenticate the CLI of each provider you want to use, then run `npm start`:

- Claude: [Claude Code](https://code.claude.com/docs/en/setup), then `claude auth login`.
- ChatGPT: [Codex CLI](https://developers.openai.com/codex/cli), then `codex login`.

The local CLIs use your subscriptions. If a CLI chosen in the config is missing or signed out, the server still starts and logs a warning.

For development, `npm run dev` (or `npm run dev:mock`) restarts the server when source files, `public/`, `roles/*.md`, or `.env` change; unfinished tasks return to the queue. Reload the page after a change in `public/`. A server started with `npm start` or `npm run start:mock` keeps both its code and its interface until you restart it, also after `git pull`.

In the interface, a session is one run with its tasks and model dialogs. "New session" opens the form for a new one; the sidebar lists past sessions with search.

## Feature worktrees

Features are developed in separate worktrees. The process, from branch to merge, is described in [CLAUDE.md](CLAUDE.md#working-on-a-feature); this section covers the commands.

```bash
npm run wt:new -- feature/run-search
```

The branch type is `feature`, `fix`, `harness`, `docs` or `refactor`; without a type it is `feature`. The folder and the database are named after the slug alone, so a slug can belong to only one branch.

This creates `.claude/worktrees/run-search` from local `main`, installs dependencies, creates the database `pipe_wt_run_search`, applies migrations, and adds test runs (completed, failed, and cancelled). The worktree gets its own `.env`: a copy of the main one with a free `PORT` from 3100 and its own `DATABASE_URL`. Run `npm run start:mock` in the printed directory. If the default Postgres is not running, the command starts it in the background and leaves it running. If any step fails, everything created is removed.

To save a screenshot of the running worktree on macOS, optionally with `#<run id>` to open a run:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --window-size=1280,900 --virtual-time-budget=3000 --screenshot=/tmp/run-search.png http://127.0.0.1:3100/
```

To clean up, stop its server and run this from the main checkout:

```bash
npm run wt:rm -- feature/run-search
```

It drops the database, removes the worktree, and deletes the branch if it is merged into `main`; an unmerged branch is kept. It refuses to run while the server or any other client is connected to that database or while there are uncommitted changes; `--force` discards those changes. A foreign process on the port of the worktree does not matter. Several `wt:new` and `wt:rm` commands may run at the same time. It is safe to repeat after a partial cleanup. Update local `main` first (`git pull --ff-only`), otherwise a branch merged on GitHub still looks unmerged.

`npm run db:seed` adds the same test runs to any empty database.

## Checks

`npm run check` runs everything; separate commands and when each one runs automatically are listed in [CLAUDE.md](CLAUDE.md#commands). Git hooks live in [`.githooks/`](.githooks/) and are enabled by `npm install`. Deleting a remote branch skips the checks. Coverage is measured over `src`, `scripts`, and `public`; the threshold is in [`.c8rc.json`](.c8rc.json).

## Session journals

Claude Code sessions keep [journals](CLAUDE.md#you-are-one-in-a-line-of-agents) in `.claude/sessions/` of the main checkout; a session that works in a worktree writes to that folder of the worktree, and the hook copies its journal to the main checkout. They are local and ignored by Git. A file is named `<date>-<topic>-<session id>.md` and starts with the session title and the times of creation and last update. [`scripts/session-journal.mjs`](scripts/session-journal.mjs), started by the hooks in [`.claude/settings.json`](.claude/settings.json), maintains them. The reasons behind the format are in the [design notes](docs/design.md#session-journals).

## Choosing a model

The config has two models: one for the orchestrator and one for all sub-agents. Each has its own provider and effort, so the two may use different providers. A session starts with the models of the current config; there is no choice in the run form or in `POST /api/runs`.

The interface offers models from a list. For ChatGPT it comes from `codex debug models`, with a built-in list in [`src/llm/codex-cli.ts`](src/llm/codex-cli.ts) if Codex does not answer. The Claude CLI cannot list models, so theirs is in [`src/llm/claude-cli.ts`](src/llm/claude-cli.ts); update it when [new models](https://platform.claude.com/docs/en/models/overview) appear.

## Architecture

The modules of the code and their dependencies are described in [docs/architecture.md](docs/architecture.md). This section shows how a task is processed.

```mermaid
sequenceDiagram
    actor U as User
    participant Q as Postgres queue and sessions
    participant O as orchestrator-1
    participant S as sub-agent-1..3
    U->>Q: orchestrator task
    O->>Q: claims task
    O->>O: decides to call spawn_agents
    O->>Q: saves session, waits, creates three tasks
    Note over O: available for other work
    par in parallel
        S->>Q: claims sub-agent tasks
        S->>Q: writes results
    end
    Note over Q: last result queues the orchestrator
    O->>Q: claims task and reads session and results
    O->>Q: writes final output
```

Task states:

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: claimed by an available agent
    running --> waiting: spawned sub-agents
    waiting --> queued: all sub-agents finished
    running --> queued: transient error or stale agent
    running --> completed: result ready
    running --> failed: unrecoverable error
    completed --> [*]
    failed --> [*]
```

Any unfinished task can be cancelled (`cancelled`). The `tasks` table stores role, model, prompt, and status. Agents claim work with `FOR UPDATE SKIP LOCKED`; `LISTEN/NOTIFY` signals new work, with one-second polling as a fallback. Pausing, persisting a session, creating child tasks, and moving to `waiting` happen in one transaction. Each model turn is independent; session history is stored in Postgres. Transient errors retry with backoff, and stale tasks return to the queue. Requests above `subAgents.maxParallel` are rejected as a whole.

## Configuration

The config lives only in the database. Press "Configure" next to the pool in the interface. Nothing changes until you press "Save"; "Cancel" drops the edits. An empty database starts with `DEFAULT_CONFIG` from [`src/config/schema.ts`](src/config/schema.ts). The listening address is not part of it: set `PORT` (3000) and `BIND_HOST` (`127.0.0.1`) in `.env`.

| Section | Contents |
|---|---|
| `orchestrator` | role, provider, model, effort; `maxSpawnRounds` is how many times it can call sub-agents in one task |
| `subAgents` | provider, model, effort; `maxParallel` is how many work at once, and the most that one call can request |
| `queue` | timings: delay before a retry, polling, heartbeat, and when an agent is considered lost. The interface keeps them under "Timings" |

A task gets at most 20 model turns and 3 attempts; these limits are constants in [`src/agents/runner.ts`](src/agents/runner.ts) and [`src/queue/queue.ts`](src/queue/queue.ts).

Providers are `claude-cli` and `codex-cli` (ChatGPT). Set `CLAUDE_BIN` in `.env` if Claude is outside `PATH` and `~/.local/bin`, and `CODEX_BIN` if Codex is outside `PATH`.

### Config versions

Every change creates an immutable version in the `config_versions` table. A session records the current version when it is created and runs on it until it ends; later changes never affect it. New sessions use the latest version. The session page links to its version, and any older version can be restored: its settings fill the form, and "Save" makes them a new version.

Each version in use has its own agents, named like `sub-agent@v3-1`: one orchestrator, which is free while its sub-agents work, and `subAgents.maxParallel` sub-agents, which take tasks only from sessions of that version. Models, providers, the number of sub-agents, spawn limits, and timings therefore stay the same for the whole session. Agents of an old version stop when its last session ends. While sessions of several versions run at once, their agent counts add up, and so does the load on your subscriptions.

Role files are not versioned: a task keeps the prompt and tools from its start, but a sub-agent started later uses the current role file.

Each `codex-cli` turn is a separate ephemeral `codex exec` in an empty directory with a read-only sandbox. User configuration, shell access, plugins, skills, and Codex's own sub-agents are disabled: otherwise the model would call the built-in `spawn_agent` instead of the queue. `OPENAI_*` and `CODEX_*` variables, except `CODEX_HOME`, are not passed on, so Codex always uses its own login. Codex reports errors only as text, so sign-in, usage-limit, and invalid-request errors are recognized by message and fail immediately; all others are retried.

Roles are Markdown files in [`roles/`](roles/), with frontmatter fields `name`, `description`, and optional `tools`. A new provider implements `complete` from [`src/llm/types.ts`](src/llm/types.ts) and is registered in `src/app.ts` and `src/config/schema.ts`.

Multiple servers can share a database when each has its own `INSTANCE_ID` and `PORT`. They also share the config versions, so each runs the whole pool of every version in use. The server has no authentication and binds to `127.0.0.1` by default.

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/runs` | Create a run with `{ "prompt": "…" }` |
| `GET` | `/api/runs?q=&limit=` | List run history, newest first; `q` searches prompts |
| `GET` | `/api/runs/:id` | Read a run, output, and tasks |
| `POST` | `/api/runs/:id/cancel` | Cancel a run |
| `GET` | `/api/tasks/:id` | Read a task, result, and session |
| `GET` | `/api/config` | Read the current config version and roles |
| `PUT` | `/api/config` | Save `{ "baseVersion": 3, "config": {…} }` as a new version; `409` if version 3 is no longer current |
| `GET` | `/api/models` | List models of each provider |
| `GET` | `/api/config/versions?limit=` | List versions, newest first |
| `GET` | `/api/config/versions/:version` | Read one version |
| `GET` | `/api/state` | Read pool and queue |
| `GET` | `/api/logs?runId=&taskId=&limit=` | Read operation logs |

## Project rules

See [contributor rules](CLAUDE.md), [architecture](docs/architecture.md), [design notes](docs/design.md), and [documentation structure](.claude/rules/documentation.md).
