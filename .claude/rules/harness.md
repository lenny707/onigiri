# Changes to the harness

[docs/harness.md](../../docs/harness.md) lists the rules, skills, hooks, lint checks, npm scripts and data files that direct the agents. Add a new one to the list in the same change.

When you report such a change, in the session or in a PR, write a short summary for a reader who has not seen the files:

- One bullet per result, at most six. Files that serve one result share its bullet; leave out supporting edits.
- Say what the reader can now do or what now happens. Then name the type and the file: "Past sessions can be turned into backlog tasks: skill `session-retro`".
- Keep the type names in English in any language: rule, skill, hook, lint check, npm script, data file.
- A name or a count alone explains nothing: not "`principles`: six principles", but what they make an agent do.
