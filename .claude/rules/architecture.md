# Working with the architecture

[docs/architecture.md](../../docs/architecture.md) describes the modules, and `npm run lint` enforces it. These rules do not repeat it.

- Put new code into the module that has its responsibility. "The nearest file" and "the file that is already open" are not reasons.
- When the check rejects an import, first look for the right place of the code. Change the table only if the structure itself should change, and explain why in the PR.
- When a file starts to serve a second responsibility, split it in the same change.
- Update the document together with the code it describes.

## When the structure gets in the way

Signs: one small change touches many modules, the same exception is needed again, code has no obvious place, the same logic appears twice, or finding the right place takes longer than the change.

1. Finish the task without a workaround that hides the problem, and do not restructure unrelated code along the way.
2. Add the tag `structure-friction` to the session journal and describe the case in "What to improve": which boundary, what it cost, what would help.
3. Look for earlier cases: `grep -l structure-friction .claude/sessions/*.md` in the main checkout. If another session met the same problem, or this one blocked the task, propose a separate refactoring to the user in your final message.
