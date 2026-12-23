# Pull request descriptions

A reviewer should understand the change in a minute, before opening the diff. Use these sections in this order:

```markdown
## Reason
What is wrong or missing, and for whom. 1–3 sentences.

## Solution
The approach, and why this one if there was a choice. 1–3 sentences.

## What changed
- Up to 6 bullets, one per result, the most important first.

## Verification
- What was run and what it showed.

## Diagram
Mermaid, only when needed.
```

What each branch type adds:

| Type | Reason | What changed | Verification |
|---|---|---|---|
| `feature` | what the user could not do | new behavior, settings, API | the new behavior in use: a screenshot or output |
| `fix` | symptom, conditions and root cause | behavior before → after | the test that failed before the fix and passes now |
| `harness` | which mistake or cost for agents or CI it removes | what agents or people must do differently | a case that is caught and a case that passes |
| `docs` | what was missing, wrong or hard to find | which question is answered, and where | links and commands that were checked |
| `refactor` | what the structure made difficult | what moved where | evidence that behavior is the same |

- Keep the text within about 200 words, without the diagram and command output. If it does not fit, consider splitting the PR.
- Describe results, not a list of files or the history of the work: the diff and the commits show those.
- State only what the diff contains and what was really run. Name what was not checked, known limits and breaking changes.
- Add a diagram when the change affects a flow, states or links between three or more parts. Show only the changed part.
- Omit an empty section. After new commits, update the description before asking for a review again.
