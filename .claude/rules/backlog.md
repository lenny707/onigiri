# Backlog

`backlog/<category>/` holds one Markdown file per task: work worth doing but not now. `npm run backlog` lists the tasks and the session journals that nobody has reviewed yet.

- When the user postpones something, or agrees to your proposal to postpone it, use the skill `backlog-task`.
- Do not start on a task without a request from the user.
- The branch that implements a task sets `status: in-progress` in its first commit and `status: done` with a section "Result" in its last one. A done task stays: it shows whether a problem came back.
