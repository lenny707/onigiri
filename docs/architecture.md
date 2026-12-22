# Architecture and documentation rules

The codebase and its documentation must form a tree. Keep top-level documents in `docs/` concise and link to any necessary module-level documents. Put detailed module documentation inside that module, next to its implementation. Add documentation files only when they are necessary to explain a design or operational behavior; documentation must complement code, not reproduce it.

Only top-level Markdown documents directly inside `docs/` may be unreferenced. Every Markdown file in nested documentation directories must be linked from another tracked Markdown document. The lint policy enforces this rule.

Source code must contain no comments. Explain non-obvious behavior with clear names and structure, and put necessary durable explanations in linked documentation instead.
