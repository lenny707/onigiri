# Pull request descriptions

A reviewer should understand the change in a minute, before opening the diff. Use these sections in this order:

```markdown
## Reason → Solution
2–3 connected sentences: what is wrong or missing and for whom, how this PR solves it, and why this way if there was a choice.

## What changed
- Up to 6 bullets, one per result, the most important first.

## Where to look
The riskiest place, as `file` and what could go wrong there, and what the author is not sure about.

## Verification
- What was run and what it showed. What was not checked.

## Diagram
Mermaid, only when the change affects a flow, states or links between three or more parts. Show only the changed part.
```

What each branch type adds:

| Type | Reason → Solution | What changed | Verification |
|---|---|---|---|
| `feature` | what the user could not do | new behavior, settings, API | the new behavior in use: a screenshot or output |
| `fix` | symptom, conditions and root cause | behavior before → after | the test that failed before the fix and passes now |
| `harness` | which mistake or cost for agents or CI it removes | what agents or people must do differently | a case that is caught and a case that passes |
| `docs` | what was missing, wrong or hard to find | which question is answered, and where | links and commands that were checked |
| `refactor` | what the structure made difficult | what moved where | evidence that behavior is the same |

## Length follows the size of the change

- **Small**, up to about 50 changed lines with one obvious effect: `Reason → Solution` and `Verification` are enough.
- **Medium**: all sections that have something to say, about 100–250 words without the diagram and command output.
- **Large**, from about 500 changed lines: also give the order in which to read the files. First consider splitting the PR.

## Before opening and after every push

Read `git diff origin/<base>...HEAD`, where `<base>` is the target branch of the PR, next to the description:

1. Every statement has a change in the diff or a command that was really run. Remove the rest, including plans and unfinished work.
2. Every noticeable change in the diff is in the description, including side changes and breaking ones.
3. Results are described, not a list of files or the history of the work.

## Notes on the diff

The code has no comments, so explain 1–3 lines that a reviewer would stop at: why it is done this way, or which simpler option does not work. Post them on the lines of the PR, starting with `Note:`.

```bash
gh api repos/{owner}/{repo}/pulls/<number>/comments -f commit_id=<head sha> -f path=<file> -F line=<line> -f side=RIGHT -f body='Note: …'
```

Do not retell the code, and skip the notes if nothing is surprising. A reason that stays important after the merge belongs in [docs/design.md](../../docs/design.md).
