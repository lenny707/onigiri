# Agent Pool

An orchestrator and sub-agents work through a task queue in PostgreSQL. You submit a task, the orchestrator splits it between sub-agents running on Claude or ChatGPT models, waits for their results and writes the final answer. The queue survives failures and restarts, and a web interface shows the pool, the queue and every dialog.

The stack is Node.js, TypeScript, TypeORM, and Fastify.

## Documentation

- [Getting started](docs/getting-started.md): installation, database, model providers
- [Configuration](docs/configuration.md): pool, models, roles, config versions
- [HTTP API](docs/api.md)
- [Architecture](docs/architecture.md): task flow, task states, modules
- [Design notes](docs/design.md): reasons behind non-obvious behavior
- [Development](docs/development.md): checks, tests, feature worktrees
