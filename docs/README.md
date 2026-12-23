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

The local CLIs use your subscriptions; for a server used by others, configure `provider: "anthropic"` and `ANTHROPIC_API_KEY` in `.env`. If a CLI is missing or signed out, the server still starts and logs a warning; remove its groups from `pool` if you do not need them.

For development, `npm run dev` (or `npm run dev:mock`) restarts the server when source files, `roles/*.md`, or `.env` change; unfinished tasks return to the queue. Files in `public/` need only a page reload.

In the interface, a session is one run with its tasks and model dialogs. "New session" opens the form for a new one; the sidebar lists past sessions with search.

## Feature worktrees

Each feature is developed in its own worktree, on a branch named `feature/<slug>`:

```bash
npm run wt:new -- run-search
```

This creates `.claude/worktrees/run-search` from local `main`, installs dependencies, creates the database `pipe_wt_run_search`, applies migrations, and adds test runs (completed, failed, and cancelled). The worktree gets its own `.env`: a copy of the main one with a free `PORT` from 3100 and its own `DATABASE_URL`. Run `npm run start:mock` in the printed directory. If the default Postgres is not running, the command starts it in the background and leaves it running. If any step fails, everything created is removed.

To save a screenshot of the running worktree on macOS, optionally with `#<run id>` to open a run:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --window-size=1280,900 --virtual-time-budget=3000 --screenshot=/tmp/run-search.png http://127.0.0.1:3100/
```

To clean up, stop its server and run this from the main checkout:

```bash
npm run wt:rm -- run-search
```

It drops the database, removes the worktree, and deletes the branch if it is merged into `main`; an unmerged branch is kept. It refuses to run while the server is up or while there are uncommitted changes; `--force` discards those changes. It is safe to repeat after a partial cleanup. Update local `main` first (`git pull --ff-only`), otherwise a branch merged on GitHub still looks unmerged.

Features reach `main` only through pull requests, which the agent opens and merges with the [GitHub CLI](https://cli.github.com/) after the user approves. The process is described in [CLAUDE.md](../CLAUDE.md).

`npm run db:seed` adds the same test runs to any empty database.

## Checks

| When | What runs |
|---|---|
| `git commit` | types, linters, unit tests (`test/unit/`, no database) |
| `git push`, end of an agent's turn, CI | `npm run check`: types, linters, all tests, 90% coverage |

Git hooks live in [`.githooks/`](../.githooks/) and are enabled by `npm install`. Pushing needs a running Postgres; deleting a remote branch skips the checks. Coverage is measured over `src`, `scripts`, and `public`; the threshold is in [`.c8rc.json`](../.c8rc.json).

## Session journals

Each Claude Code session keeps one Markdown file in `.claude/sessions/` of the main checkout, up to 2,000 words: task, solution, type of change, problems, suggested improvements, and about ten tags. The `SessionStart` hook creates it, the agent fills it in, and the `Stop` hook asks for an update if there was work after the last one. When the topic is set, the file is renamed to `<date>-<topic>-<session>.md`. Journals are local and ignored by Git. To find past experience:

```bash
grep -il "postgres" .claude/sessions/*.md
```

## Choosing a provider

Pick a model in the run form, where models are grouped by provider, or pass `model` to `POST /api/runs`. `orchestrator.model` in the config is the default. The chosen model runs the orchestrator. Its `subAgentModel` runs the sub-agents, so by default a ChatGPT run stays on ChatGPT and a Claude run stays on Claude. This is a default, not a restriction: the orchestrator can request any model in the pool, and a role with its own `model` keeps it. To forbid mixing, keep only one provider in `pool`.

## Architecture

```mermaid
sequenceDiagram
    actor U as User
    participant Q as Postgres queue and sessions
    participant O as opus-1
    participant S as sonnet-1..3
    U->>Q: orchestrator task, Opus model
    O->>Q: claims task
    O->>O: decides to call spawn_agents
    O->>Q: saves session, waits, creates three tasks
    Note over O: available for other work
    par in parallel
        S->>Q: claims tasks for its model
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

Any unfinished task can be cancelled (`cancelled`). The `tasks` table stores role, model, prompt, and status. Agents claim work with `FOR UPDATE SKIP LOCKED`; `LISTEN/NOTIFY` signals new work, with one-second polling as a fallback. Pausing, persisting a session, creating child tasks, and moving to `waiting` happen in one transaction. Each model turn is independent; session history is stored in Postgres. Transient errors retry with backoff, and stale tasks return to the queue. Requests above `maxSubAgents` are rejected as a whole.

## Configuration

The config lives only in the database. Press "Configure" next to the pool in the interface; edits are saved automatically (see [Config versions](#config-versions)). An empty database starts with `DEFAULT_CONFIG` from [`src/config.ts`](../src/config.ts). The listening address is not part of it: set `PORT` (3000) and `BIND_HOST` (`127.0.0.1`) in `.env`. `pool` defines model slots and providers; `orchestrator` sets spawn limits; `subAgents.defaultModel` selects a fallback model; `queue` controls stale leases and retries; `limits` controls turns and API tokens. Providers are `claude-cli`, `codex-cli` (ChatGPT), `anthropic`, and `mock`. Each model may appear in `pool` once. An optional `subAgentModel` on a pool group overrides `subAgents.defaultModel` for sub-agents started by that group; the order is the orchestrator's explicit choice, the role's `model`, `subAgentModel`, then `subAgents.defaultModel`. `codex debug models` lists the available ChatGPT models. Set `CLAUDE_BIN` in `.env` if Claude is outside `PATH` and `~/.local/bin`, and `CODEX_BIN` if Codex is outside `PATH`.

### Config versions

Every change creates an immutable version in the `config_versions` table. A session records the current version when it is created and runs on it until it ends; later changes never affect it. New sessions use the latest version. The session page links to its version, and any older version can be restored, which saves it as a new one.

Each version in use has its own agents, named like `sonnet@v3-1`, which take tasks only from sessions of that version. Models, providers, agent counts, spawn limits, turns, tokens, retries, and lease timings therefore stay the same for the whole session. Agents of an old version stop when its last session ends. While sessions of several versions run at once, their agent counts add up, and so does the load on your subscriptions.

Role files are not versioned: a task keeps the prompt and tools from its start, but a sub-agent started later uses the current role file.

Each `codex-cli` turn is a separate ephemeral `codex exec` in an empty directory with a read-only sandbox. User configuration, shell access, plugins, skills, and Codex's own sub-agents are disabled: otherwise the model would call the built-in `spawn_agent` instead of the queue. `OPENAI_*` and `CODEX_*` variables, except `CODEX_HOME`, are not passed on, so Codex always uses its own login. Codex reports errors only as text, so sign-in, usage-limit, and invalid-request errors are recognized by message and fail immediately; all others are retried.

Roles are Markdown files in [`roles/`](../roles/), with frontmatter fields `name`, `description`, and optional `model` and `tools`. A new provider implements `complete` from [`src/llm/types.ts`](../src/llm/types.ts) and is registered in `src/app.ts` and `src/config.ts`.

Multiple servers can share a database when each has its own `INSTANCE_ID` and `PORT`. They also share the config versions, so each runs the whole pool of every version in use. The server has no authentication and binds to `127.0.0.1` by default.

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/runs` | Create a run with `{ "prompt": "…", "model"?: "…", "role"?: "…" }` |
| `GET` | `/api/runs?q=&limit=` | List run history, newest first; `q` searches prompts |
| `GET` | `/api/runs/:id` | Read a run, output, and tasks |
| `POST` | `/api/runs/:id/cancel` | Cancel a run |
| `GET` | `/api/tasks/:id` | Read a task, result, and session |
| `GET` | `/api/config` | Read the current config version and roles |
| `PUT` | `/api/config` | Save `{ "baseVersion": 3, "config": {…} }` as a new version; `409` if version 3 is no longer current |
| `GET` | `/api/config/versions?limit=` | List versions, newest first |
| `GET` | `/api/config/versions/:version` | Read one version |
| `GET` | `/api/state` | Read pool and queue |
| `GET` | `/api/logs?runId=&taskId=&limit=` | Read operation logs |

## Project rules

See [contributor and architecture rules](../CLAUDE.md), [design notes](design.md), and [documentation structure](architecture.md). Module-specific documentation should be added only when needed and linked from the relevant top-level documentation.
