# Development

For development, `npm run dev` (or `npm run dev:mock`) restarts the server when source files, `roles/*.md`, or `.env` change; unfinished tasks return to the queue. Files in `public/` need only a page reload.

`npm run db:seed` adds test runs (completed, failed, and cancelled) to any empty database.

## Checks

| When | What runs |
|---|---|
| `git commit` | types, linters, unit tests (`test/unit/`, no database) |
| `git push`, CI | `npm run check`: types, linters, all tests, 90% coverage |

Git hooks live in [`.githooks/`](../.githooks/) and are enabled by `npm install`. Pushing needs a running Postgres; deleting a remote branch skips the checks. Coverage is measured over `src`, `scripts`, and `public`; the threshold is in [`.c8rc.json`](../.c8rc.json).

## Feature worktrees

Features are developed in separate worktrees. Each has its own branch `feature/<slug>`, database and port.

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
