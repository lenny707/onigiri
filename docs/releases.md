# Releases

Changes are collected in `stage` and reach `main` only as a release.

```mermaid
flowchart LR
  F["feature branch<br/>port from 5001"] -->|"PR with a change note"| S["stage<br/>port 4000"]
  S -->|"version PR: notes become a changelog"| S
  S -->|"release PR"| M["main<br/>port 3000"]
  M -->|"workflow release"| R["tag and GitHub release"]
```

## Two histories

| Part | Contents | History |
|---|---|---|
| `agent-pipe` | the application: `src/`, `public/`, `roles/` | `CHANGELOG.md` and [GitHub releases](https://github.com/lenny707/onigiri/releases) |
| `harness` | instructions for agents, checks, CI, tests, scripts, documentation, local environment | `harness/CHANGELOG.md` |

Each has its own version, so work on the harness does not produce versions of the application. [Changesets](https://github.com/changesets/changesets) reads the notes in `.changeset/`, takes the highest level of each part, raises its version and writes its changelog.

- `npm run changes` shows what is waiting in `.changeset/` and the next versions.
- `npm run changes:check` checks that the current branch has its note.

How to write a note is described in the [rule for agents](../.claude/rules/changes.md).

## Versions

| Stage | Versions | What raises them |
|---|---|---|
| Alpha, now | `0.1.0`, `0.1.1`, `0.2.0` | new or incompatible behavior: minor; a fix: patch |
| Beta | `1.0.0-beta.0`, `1.0.0-beta.1` | every release raises the last number |
| Stable | `1.0.0` | the usual rules of [Semantic Versioning](https://semver.org) |

`npm run lint` refuses `major` on `0.x`, because Changesets would turn it into 1.0.0. Only the owner of the project decides to move to the next stage.

## Making a release

The skill [release](../.claude/skills/release/SKILL.md) has the steps. The version is raised in a PR into `stage`, and then `stage` is merged into `main`, so `main` never has anything that `stage` lacks. After the merge, the [workflow](../.github/workflows/release.yml) creates the tag and the GitHub release from `CHANGELOG.md`. It does nothing if the version of the application did not change, and it can be started again by hand.

## Permanent checkouts

| Branch | Folder | Port | Database |
|---|---|---|---|
| `main` | the root of the repository | 3000 | `pipe` |
| `stage` | `.claude/worktrees/stage` | 4000 | `pipe_stage` |

`npm run deploy -- stage` and `npm run deploy -- main` update a checkout from GitHub, install dependencies and restart its server with real models. Unfinished tasks return to the queue. The first `deploy -- stage` creates the checkout and its database. The command refuses a checkout with uncommitted changes and a port used by another program. The output of the server is in `server.log` of the checkout.
