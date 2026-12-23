# Documentation structure

Documentation forms a tree together with the code:

- `README.md` is a short introduction: the purpose of the repository (training in the AI SDLC), a brief description of the practice project, and links. Purpose comes first, the application second. Installation, configuration, API, architecture, development and the harness each have their own document in `docs/`; put details there.
- `docs/` holds concise top-level documents, which link to module-level documents where those exist.
- Detailed documentation of a module lives inside that module, next to its implementation.
- Add a document only when it is needed to explain a design or operational behavior. It complements the code and does not reproduce it.
- Facts about the application, including its modules and where new code goes, belong in `docs/`: people and any agent need them. `CLAUDE.md` and `.claude/rules/` say how agents work and link to those facts instead of repeating them.

Every Markdown file in a subdirectory of `docs/` must be linked from another Markdown document; `npm run lint` checks this (`scripts/lint-policy.mjs`). Only files directly inside `docs/` may be unreferenced.
