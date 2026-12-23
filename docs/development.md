# Development

For development, `npm run dev` (or `npm run dev:mock`) restarts the server when source files, `public/`, `roles/*.md`, or `.env` change; unfinished tasks return to the queue. Reload the page after a change in `public/`. A server started with `npm start` or `npm run start:mock` keeps both its code and its interface until you restart it, also after `git pull`.

`npm run db:seed` adds test runs (completed, failed, and cancelled) to any empty database.

## Checks

`npm run check` runs everything; separate commands and when each one runs automatically are listed in [CLAUDE.md](../CLAUDE.md#commands). Git hooks live in [`.githooks/`](../.githooks/) and are enabled by `npm install`. Pushing needs a running Postgres; deleting a remote branch skips the checks. Coverage is measured over `src`, `scripts`, and `public`; the threshold is in [`.c8rc.json`](../.c8rc.json). Test levels and tools are described in [testing.md](testing.md).

## Feature worktrees

Features are developed in separate worktrees. Each has its own branch, database and port. The permanent checkouts of `main` and `stage` are described in [Releases](releases.md#permanent-checkouts). The process, from branch to merge, is described in [CLAUDE.md](../CLAUDE.md#working-on-a-feature); this section covers the commands.

```bash
npm run wt:new -- feature/run-search
```

The branch type is `feature`, `fix`, `harness`, `docs` or `refactor`; without a type it is `feature`. The folder and the database are named after the slug alone, so a slug can belong to only one branch.

This creates `.claude/worktrees/run-search` from `stage` on GitHub, installs dependencies, creates the database `pipe_wt_run_search`, applies migrations, and adds test runs (completed, failed, and cancelled). The worktree gets its own `.env`: a copy of the main one with a free `PORT` from 5001 and its own `DATABASE_URL`. Run `npm run start:mock` in the printed directory. If the default Postgres is not running, the command starts it in the background and leaves it running. If any step fails, everything created is removed.

To save a screenshot of the running worktree on macOS, optionally with `#<run id>` to open a run:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --window-size=1280,900 --virtual-time-budget=3000 --screenshot=/tmp/run-search.png http://127.0.0.1:5001/
```

To clean up, stop its server and run this from the main checkout:

```bash
npm run wt:rm -- feature/run-search
```

It copies the session journals to the main checkout, drops the database, removes the worktree, and deletes the branch if it is merged into `stage` on GitHub; an unmerged branch is kept. It refuses to run while the server or any other client is connected to that database or while there are uncommitted changes; `--force` discards those changes. A foreign process on the port of the worktree does not matter. Several `wt:new` and `wt:rm` commands may run at the same time. It is safe to repeat after a partial cleanup.
