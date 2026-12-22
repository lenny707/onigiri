---
name: commit-and-push
description: Commit the intended repository changes and push the current branch when explicitly requested. Use for requests to commit and push, publish changes, or set an upstream.
metadata:
  short-description: Commit and push repository changes
---

# Commit and push

Use this skill when the user explicitly asks to commit and push repository changes. A request to commit alone does not authorize pushing, and a request to push alone does not authorize creating a commit.

## Workflow

1. Inspect the repository status, current branch, upstream, and recent commit subjects. Review the diff, including staged and unstaged changes, to identify the intended scope. Preserve unrelated user changes and never stage everything blindly.
2. If the requested scope is ambiguous or includes unrelated changes, ask which changes to include. Otherwise stage only the intended files.
3. Create a concise commit message matching the repository's existing style. Commit only after the user requested a commit.
4. Before pushing, verify the destination branch and upstream. Push the current branch to its configured upstream when present; otherwise set an upstream on the same-named remote branch only when the remote and branch are unambiguous. Do not force-push, rewrite published history, or push a different branch without explicit authorization.
5. Report the commit hash, pushed branch and remote, and any checks or blockers. Do not claim success unless the command confirms it.

Follow repository instructions and use its commit and sync workflows when available. Stop if the target is unclear, the remote would require authentication, or the push is rejected; report the exact blocker rather than guessing or retrying risky operations.
