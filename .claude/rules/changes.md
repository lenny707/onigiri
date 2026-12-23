# Change notes

Every PR into `stage` adds a file `.changeset/<slug>.md`, named after the branch. CI refuses a PR without one; `npm run changes:check` checks the committed files locally.

```markdown
---
"agent-pipe": minor
---

Search past runs by text and status.
```

- **Package.** `agent-pipe` is the application: anything in `src/`, `public/` or `roles/`. `harness` is everything else: instructions, skills, hooks, CI, tests, scripts, documentation, the local environment. A PR that changes both adds two files, the second one as `<slug>-harness.md`.
- **Level**, while the version is `0.x`: `minor` for new or incompatible behavior, `patch` for a fix or an internal change. `major` is refused: it would release 1.0.0. Start the text of an incompatible change with `Breaking:` and say what to do about it.
- **Text.** 1–3 lines for a person who reads the history later: what they can do or what works differently now, not which files changed.

Do not edit `CHANGELOG.md`, `harness/CHANGELOG.md` or a version by hand: the release fills them from the notes. How versions and releases work is described in [docs/releases.md](../../docs/releases.md).
