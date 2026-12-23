# AI SDLC Training

A training project for the AI SDLC: software development carried out by agents. The goal is to learn how to:

- build a harness: the rules, skills, hooks and checks that direct agents and verify their work;
- integrate agents with their environment: Git, worktrees, databases, CI and pull requests;
- run several agents in parallel without them getting in each other's way;
- turn the experience of past sessions into improvements of the process.

The application matters less than the way it is built. What has been set up so far is described in [Harness](docs/harness.md) and [Development](docs/development.md).

## The practice project

The agents develop an agentic workflow called Agent Pool. You submit a task, an orchestrator splits it between sub-agents running on Claude or ChatGPT models, waits for their results and writes the final answer. Tasks go through a PostgreSQL queue that survives failures and restarts, and a web interface shows the pool, the queue and every dialog.

The stack is Node.js, TypeScript, TypeORM, and Fastify.

## Documentation

How agents develop the project:

- [Harness](docs/harness.md): rules, skills, hooks, checks and data files
- [CLAUDE.md](CLAUDE.md): instructions for agents, from a request to a merged pull request
- [Development](docs/development.md): watch mode, checks, feature worktrees
- [Releases](docs/releases.md): `stage` and `main`, versions, change history
- [Testing](docs/testing.md): test levels and tools

The application:

- [Getting started](docs/getting-started.md): installation, database, model providers
- [Configuration](docs/configuration.md): models, limits, config versions, roles
- [HTTP API](docs/api.md)
- [Architecture](docs/architecture.md): task flow, task states, modules
- [Design notes](docs/design.md): reasons behind non-obvious behavior
