# Documentation structure

Documentation forms a tree together with the code:

- `README.md` is the entry point for people: what the project is, how to run and use it.
- `docs/` holds concise top-level documents, which link to module-level documents where those exist.
- Detailed documentation of a module lives inside that module, next to its implementation.
- Add a document only when it is needed to explain a design or operational behavior. It complements the code and does not reproduce it.
- Rules for agents belong in `CLAUDE.md` or `.claude/rules/`, not in `docs/`.

Every Markdown file in a subdirectory of `docs/` must be linked from another Markdown document; `npm run lint` checks this (`scripts/lint-policy.mjs`). Only files directly inside `docs/` may be unreferenced.
