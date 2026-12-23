---
name: add-rule
description: Turns a request for a lasting rule into the mechanism that fits it best (linter rule, test, script, hook, permission, rule file, skill, subagent, pool role or memory) and creates it. Use whenever the user asks to add, change or remember a rule, convention, ban or habit for this project or its agents, for example "add a rule", "from now on", "always do X", "never do Y", "make sure agents stop doing Z", in any language and even if they name no mechanism. Not for one-time instructions about the current task.
---

# Add a rule

The user states what should hold. Choose how to make it hold, and build it. Do not ask which mechanism to use: name the choice and the reason in one sentence, then continue. Ask only when the rule itself is ambiguous or contradicts an existing one. If the user names a mechanism, use it; if another one is clearly stronger, say so in one sentence.

## 1. Look for what exists

Search `CLAUDE.md`, `.claude/`, `.oxlintrc.json`, `scripts/policies/`, `docs/architecture.md`, `.githooks/` and `test/` for the same topic. Extend or replace what is there: two sources for one rule drift apart. If the rule already holds, show where and stop.

Then read the rules next to the new one and ask what it changes for them:

- **Outdated or contradicting**: an old rule that the new one makes wrong, redundant or weaker. Update or delete it in the same change.
- **Incomplete**: an old rule, script or document that should now mention the new case, for example a list of allowed values.
- **Missing**: something the new rule needs in order to work, or a neighboring case the user probably did not think of. Add it if the rule does not work without it; otherwise propose it.

Also compare the wording of the user with their goal. If another rule reaches the goal better, propose it with the reason before creating anything.

## 2. Choose the mechanism

Take the first row that fits. Text only asks the model, while code guarantees the result, so whatever a program can check goes into code.

| The rule | Mechanism | Where |
|---|---|---|
| Limits or instructs the agents of the pool, not the agents developing this repository | code or config for a limit, role text for a request | `src/agents/tools.ts`, config versions, `roles/*.md` |
| Is a personal preference of the user for all projects | global instructions | `~/.claude/CLAUDE.md`, only when the user asks for a global rule |
| Is a personal preference of the user in this project only | memory | the agent's memory, not the repository |
| Can be checked in the files of the repository | linter rule, policy check, module table or test | `.oxlintrc.json`, `scripts/policies/`, `docs/architecture.md`, `test/` |
| Forbids a command, tool or file outright | permission `deny` | `.claude/settings.json` |
| Must happen or be checked at a moment of the session: before a tool call, after an edit, at the end of a turn | hook | a script in `scripts/`, registered in `.claude/settings.json` |
| Must hold at commit or push for people too | git hook | `.githooks/` |
| Is a fixed sequence of commands without decisions | script | `scripts/`, with an npm command |
| Is a procedure with decisions, needed only for some tasks | skill | `.claude/skills/<name>/SKILL.md` |
| Is a separate job that needs a clean context, its own tools or model, or reads much and returns little | subagent | `.claude/agents/<name>.md` |
| Needs judgment and applies to all work, or to all work on certain files | rule file | `.claude/rules/<topic>.md`, with `paths` in the frontmatter if it concerns certain files |

If a rule has parts of different kinds, split it: for example, a linter check for the format and a rule file for the choice of words. Do not repeat in text what a check already reports, unless the agent has to know it before starting.

## 3. Create it

Follow "Working on a feature" in `CLAUDE.md`: a worktree, a PR, a merge only after confirmation. The branch type is usually `harness`. Memory and global instructions need none of this.

- **Check, hook or script**: write a test that fails without it. The error message says what to do instead. If existing files violate the rule, fix them in the same change; if there are too many, tell the user before going on.
- **Hook**: keep it fast, exit silently when it does not apply, and make sure it cannot block a session in a loop. Test it with `spawnSync` as in `test/unit/scripts.test.ts`.
- **Permission**: `deny` matches the text of a call and can be bypassed by another spelling. If bypassing matters, use a `PreToolUse` hook.
- **Rule file**: one topic per file, a few lines: what to do, and why if it is not obvious. Do not add the text to `CLAUDE.md`.
- **Skill**: the description says what it does and when to use it, in the words the user would use. For actions with side effects that only the user should start, set `disable-model-invocation: true`.
- **Subagent**: the description says when to delegate; give only the tools it needs, and define what it returns.

Loosening a check, permission or hook is not a rule to add silently: name what stops being protected and get a clear yes first.

## 4. Prove and report

Show the mechanism working: a violation that is caught and a correct case that passes. For a rule file, skill or subagent, try a request where it must apply and one where it must not. Then tell the user what was created, why in this form, and what it cannot catch. List the older rules you changed, and what you propose to change or add but did not, with one recommendation. If the review of neighboring rules found nothing, say so.
