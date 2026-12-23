# Getting started

## Start

```bash
npm install
npm run db
npm start
```

Open http://127.0.0.1:3000. Migrations create the tables at startup. To try the application without models, run `npm run start:mock` instead of `npm start`: the answers are stubs.

## Database

`npm run db` needs [Podman](https://podman.io): it starts the Podman machine if necessary and runs Postgres in the container `pipe-postgres` on port 5433 (`DB_PORT` overrides it), with data in the volume `pipe-pgdata`. Without Podman, run `npm run db:local` in a separate terminal; it uses the same port but keeps its own data in `.pgdata`, so run only one of them.

## Model providers

Install and authenticate the CLI of each provider you want to use:

- Claude: [Claude Code](https://code.claude.com/docs/en/setup), then `claude auth login`.
- ChatGPT: [Codex CLI](https://developers.openai.com/codex/cli), then `codex login`.

The local CLIs use your subscriptions; for a server used by others, configure `provider: "anthropic"` and `ANTHROPIC_API_KEY` in `.env`. If a CLI is missing or signed out, the server still starts and logs a warning; remove its groups from `pool` if you do not need them.

Set `CLAUDE_BIN` in `.env` if Claude is outside `PATH` and `~/.local/bin`, and `CODEX_BIN` if Codex is outside `PATH`.

## Interface

In the interface, a session is one run with its tasks and model dialogs. "New session" opens the form for a new one; the sidebar lists past sessions with search. Agent counts, models and limits are changed with "Configure" next to the pool; see [configuration](configuration.md).
