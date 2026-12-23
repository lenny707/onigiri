# Configuration

The config lives only in the database. Press "Configure" next to the pool in the interface; edits are saved automatically. An empty database starts with `DEFAULT_CONFIG` from [`src/config/schema.ts`](../src/config/schema.ts).

| Field | Purpose |
|---|---|
| `pool` | model slots and their providers; each model may appear once |
| `orchestrator` | default model and spawn limits |
| `subAgents.defaultModel` | fallback model of sub-agents |
| `queue` | stale leases and retries |
| `limits` | turns and API tokens |

Providers are `claude-cli`, `codex-cli` (ChatGPT), `anthropic`, and `mock`. `codex debug models` lists the available ChatGPT models.

The listening address is not part of the config: set `PORT` (3000) and `BIND_HOST` (`127.0.0.1`) in `.env`. The server has no authentication and binds to `127.0.0.1` by default.

## Choosing a model

Pick a model in the run form, where models are grouped by provider, or pass `model` to `POST /api/runs`. `orchestrator.model` in the config is the default. The chosen model runs the orchestrator. Its `subAgentModel` runs the sub-agents, so by default a ChatGPT run stays on ChatGPT and a Claude run stays on Claude. This is a default, not a restriction: the orchestrator can request any model in the pool, and a role with its own `model` keeps it. To forbid mixing, keep only one provider in `pool`.

An optional `subAgentModel` on a pool group overrides `subAgents.defaultModel` for sub-agents started by that group. The model of a sub-agent is the first one set of: the orchestrator's explicit choice, the role's `model`, `subAgentModel`, `subAgents.defaultModel`.

## Config versions

Every change creates an immutable version in the `config_versions` table. A session records the current version when it is created and runs on it until it ends; later changes never affect it. New sessions use the latest version. The session page links to its version, and any older version can be restored, which saves it as a new one.

Each version in use has its own agents, named like `sonnet@v3-1`, which take tasks only from sessions of that version. Models, providers, agent counts, spawn limits, turns, tokens, retries, and lease timings therefore stay the same for the whole session. Agents of an old version stop when its last session ends. While sessions of several versions run at once, their agent counts add up, and so does the load on your subscriptions.

Role files are not versioned: a task keeps the prompt and tools from its start, but a sub-agent started later uses the current role file.

## Roles

Roles are Markdown files in [`roles/`](../roles/), with frontmatter fields `name`, `description`, and optional `model` and `tools`.

## Several servers

Multiple servers can share a database when each has its own `INSTANCE_ID` and `PORT`. They also share the config versions, so each runs the whole pool of every version in use.
