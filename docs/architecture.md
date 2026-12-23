# Architecture

How a task is processed, how the code is divided into modules, and where new code goes. Reasons behind particular behavior are in the [design notes](design.md).

## Task flow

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

## Task states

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

## Modules

`npm run lint` reads the tables below and compares them with the imports, so they are always current. A path ending in `/` is a directory. A file belongs to the longest matching module and may import that module freely; any other project file it imports must be listed in its row. "Types only" allows `import type`. Finer limits inside a module, such as "no database access in `tools.ts`", are in `.oxlintrc.json`.

### Server

Requests come in through `http`, agents take work through `agents`, and both meet only in `queue`. `app.ts` connects everything.

| Module | Responsibility | May import | Types only |
|---|---|---|---|
| `src/main.ts` | process: environment, start, stop | `src/app.ts`, `src/db/`, `src/roles/`, `src/shared/` | |
| `src/app.ts` | assembly; the only place that creates concrete model providers | `src/agents/`, `src/config/`, `src/db/`, `src/http/`, `src/llm/`, `src/log/`, `src/queue/`, `src/roles/`, `src/shared/` | |
| `src/http/` | HTTP server; `routes/` has one file per resource with its input schemas, `interface.ts` serves `public/` | `src/config/`, `src/db/`, `src/queue/`, `src/roles/`, `src/shared/` | |
| `src/agents/` | execution: `pool.ts` has slots, heartbeat and retries, `runner.ts` the loop of one task, `tools.ts` the policies without I/O | `src/config/`, `src/db/`, `src/llm/types.ts`, `src/queue/`, `src/roles/`, `src/shared/` | `src/log/` |
| `src/queue/` | `queue.ts` has the queue transactions and is the only place that changes statuses, `transitions.ts` the table of transitions | `src/db/`, `src/shared/` | `src/config/`, `src/log/` |
| `src/roles/` | agent roles: loading and validation | | `src/config/` |
| `src/config/` | `schema.ts` has the pool config and its validation, `store.ts` its versions in the database | `src/db/` | |
| `src/llm/` | model providers behind the `LlmProvider` interface from `types.ts` | | `src/config/` |
| `src/log/` | event log: console and database | `src/db/`, `src/shared/` | |
| `src/db/` | connection, entities, migrations | | `src/config/`, `src/llm/types.ts`, `src/queue/transitions.ts` |
| `src/shared/` | small functions without state or knowledge of the project | | |

### Client

Browser modules without a build step. Features do not know about each other: `app.js` passes them data and callbacks.

| Module | Responsibility | May import | Types only |
|---|---|---|---|
| `public/app.js` | polling, navigation, connecting the features | `public/features/`, `public/shared/` | |
| `public/features/runs/` | session history, form for a new session, page of a session | `public/shared/` | |
| `public/features/queue/` | queue on the main screen | `public/shared/` | |
| `public/features/pool/` | counters and agents | `public/shared/` | |
| `public/features/task/` | task card with the saved dialog | `public/shared/` | |
| `public/features/logs/` | logs of a session | `public/shared/` | |
| `public/features/settings/` | config editor: `draft.js` has the data and its validation, `form.js` the controls, `settings.js` the dialog and saving | `public/shared/` | |
| `public/shared/` | DOM, API calls, formatting, elements used by several features | | |

### Scripts

A file directly in `scripts/` is a command: it reads arguments, calls the steps and reports the result.

| Module | Responsibility | May import | Types only |
|---|---|---|---|
| `scripts/` | commands started by npm, git hooks and Claude Code hooks | `scripts/lib/`, `scripts/policies/`, `src/app.ts`, `src/db/`, `src/llm/`, `src/roles/`, `src/shared/` | |
| `scripts/policies/` | repository checks run by `lint-policy.mjs`, one per file | `scripts/lib/` | |
| `scripts/lib/` | git, ports, processes, `.env`, Postgres, the backlog, change notes, session journals and files for the commands | `src/db/default-url.ts` | |

## Where new code goes

| You add | Place |
|---|---|
| an API endpoint | the file of its resource in `src/http/routes/`; a new resource gets a new file, registered in `src/http/server.ts` |
| a change of a task or run | a method in `src/queue/queue.ts`, called from a route or an agent |
| a tool or a limit for pool agents | `src/agents/tools.ts` |
| a model provider | a file in `src/llm/` that implements `complete` from `types.ts`, registered in `src/app.ts` and `src/config/schema.ts` |
| a screen or panel | a directory in `public/features/`, connected in `public/app.js` |
| an element or function needed by two features | `public/shared/` |
| a command | a file in `scripts/` and an npm command; reusable steps go to `scripts/lib/` |
| a repository check | a file in `scripts/policies/`, registered in `scripts/lint-policy.mjs` |

Tests are not modules: `test/unit/` runs without a database, `test/*.test.ts` with Postgres. The levels are described in [testing.md](testing.md).

A new module is justified when the code has its own responsibility and none of the existing ones fits. Add its row to the table first: if the row needs almost every other module, the boundary is in the wrong place.
