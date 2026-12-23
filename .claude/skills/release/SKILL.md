---
name: release
description: Releases what is collected in stage to main - raises the versions from the change notes, opens the version PR and the PR from stage to main, checks the GitHub release and updates main on port 3000. Use when the user asks to make, prepare or publish a release, to merge stage into main, or to move from alpha to beta or to the stable version, in any language. Not for merging a feature into stage.
---

# Release

How versions and changelogs work is described in [docs/releases.md](../../../docs/releases.md).

## 1. Prepare the version

1. `npm run wt:new -- harness/release-<date>`, for example `harness/release-2026-12-23`. CI knows version PRs by the prefix `harness/release-`.
2. In the worktree run `npm run changes`. If nothing is waiting, there is nothing to raise: if `stage` is ahead of `main`, go to step 2, otherwise say so and stop.
3. Run `npm run release`. Read both changelogs as the user would: fix unclear text there, but do not change the versions.
4. Commit `Release <version>`, or `Release harness <version>` if only the harness changed. Push and open a PR into `stage`.
5. After CI passes, show the user the new versions and the text of the changelog, and ask to release. State that a yes covers both merges, this PR and `stage` into `main`, as well as the exact commit.
6. Merge as described in `CLAUDE.md`.

## 2. Merge stage into main

1. `git fetch`, then `git diff --quiet <approved commit> origin/stage`. If they differ, something else was merged in between: show it and ask again.
2. `gh pr create --base main --head stage` with the title of the version commit and the changelog text as the description. Do not add a change note.
3. After CI passes: `gh pr merge <number> --merge --match-head-commit <sha of origin/stage>`. Never delete `stage`.

## 3. Check and update main

1. If the version of the application changed, wait for the workflow `release` and check `gh release view v<version>`. If it failed, fix the cause and start it again: `gh workflow run release.yml --ref main`.
2. Ask the user whether to update `main` and restart its pool on port 3000. After a yes: `npm run deploy -- main`. A hook asks the user once more; this is intended.
3. Remove the release worktree as described in `CLAUDE.md`, and give the user the link to the release.

## Moving to the next stage

Only when the user asks for it directly. Do it in step 1 before `npm run release`:

- **Alpha to beta**: `npx changeset pre enter beta`, then add a note with `"agent-pipe": major` that describes the state of the application. The version becomes `1.0.0-beta.0`. While the beta lasts, the versions of the harness have the suffix too: this mode covers all packages.
- **Beta to stable**: `npx changeset pre exit`. The version becomes `1.0.0`.
