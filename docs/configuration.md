# Configuration

The config lives only in the database. Press "Configure" next to the pool in the interface. Nothing changes until you press "Save"; "Cancel" drops the edits. An empty database starts with `DEFAULT_CONFIG` from [`src/config/schema.ts`](../src/config/schema.ts).

| Section | Contents |
|---|---|
| `orchestrator` | role, provider, model, effort; `maxSpawnRounds` is how many times it can call sub-agents in one task |
| `subAgents` | provider, model, effort; `maxParallel` is how many work at once, and the most that one call can request |
| `queue` | timings: delay before a retry, polling, heartbeat, and when an agent is considered lost. The interface keeps them under "Timings" |

A task gets at most 20 model turns and 3 attempts; these limits are constants in [`src/agents/runner.ts`](../src/agents/runner.ts) and [`src/queue/queue.ts`](../src/queue/queue.ts).

The listening address is not part of the config: set `PORT` (3000) and `BIND_HOST` (`127.0.0.1`) in `.env`. The server has no authentication and binds to `127.0.0.1` by default.

## Choosing a model

The config has two models: one for the orchestrator and one for all sub-agents. Each has its own provider and effort, so the two may use different providers. Providers are `claude-cli` and `codex-cli` (ChatGPT). A session starts with the models of the current config; there is no choice in the run form or in `POST /api/runs`.

The interface offers models from a list. For ChatGPT it comes from `codex debug models`, with a built-in list in [`src/llm/codex-cli.ts`](../src/llm/codex-cli.ts) if Codex does not answer. The Claude CLI cannot list models, so theirs is in [`src/llm/claude-cli.ts`](../src/llm/claude-cli.ts); update it when [new models](https://platform.claude.com/docs/en/models/overview) appear.

## Config versions

Every change creates an immutable version in the `config_versions` table. A session records the current version when it is created and runs on it until it ends; later changes never affect it. New sessions use the latest version. The session page links to its version, and any older version can be restored: its settings fill the form, and "Save" makes them a new version.

Each version in use has its own agents, named like `sub-agent@v3-1`: one orchestrator, which is free while its sub-agents work, and `subAgents.maxParallel` sub-agents, which take tasks only from sessions of that version. Models, providers, the number of sub-agents, spawn limits, and timings therefore stay the same for the whole session. Agents of an old version stop when its last session ends. While sessions of several versions run at once, their agent counts add up, and so does the load on your subscriptions.

Role files are not versioned: a task keeps the prompt and tools from its start, but a sub-agent started later uses the current role file.

## Roles

Roles are Markdown files in [`roles/`](../roles/), with frontmatter fields `name`, `description`, and optional `tools`.

## Several servers

Multiple servers can share a database when each has its own `INSTANCE_ID` and `PORT`. They also share the config versions, so each runs the whole pool of every version in use.
