import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const fileOf = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const SESSION = "0123abcd-0000-4000-8000-000000000000";
const TITLE = 'Hook: "sessions" for $1 CAF\u00c9';
const TAGS = "one, two, three, four, five, six, seven, eight, nine, ten";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pipe-scripts-")));
  execFileSync("git", ["init", "-q", "-b", "main", root]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const modules = (...rows: string[]) => write("docs/architecture.md", ["| Module | Responsibility | May import | Types only |", "|---|---|---|---|", ...rows].join("\n"));
const lint = () => spawnSync(process.execPath, [fileOf("scripts/lint-policy.mjs"), root], { encoding: "utf8" });

test("the policy linter finds comments and unlinked documents", () => {
  for (const directory of ["src", "test", "scripts", "public"]) write(`${directory}/ok.ts`, 'export const url = "http://localhost";\n');
  modules("| `src/` | | | |", "| `scripts/` | | | |", "| `public/` | | | |");
  write("docs/README.md", "[module](queue/details.md) [site](https://example.com)");
  write("docs/queue/details.md", "text");
  assert.equal(lint().status, 0);

  write("src/bad.ts", ["const a = 1; /", "/ explanation"].join(""));
  write("docs/queue/orphan.md", "[to itself](orphan.md)");
  const { status, stderr } = lint();
  assert.equal(status, 1);
  assert.match(stderr, /src\/bad\.ts: comments/);
  assert.match(stderr, /docs\/queue\/orphan\.md: nested/);
  assert.doesNotMatch(stderr, /details/);
});

test("the policy linter finds Cyrillic text in every kind of repository file", () => {
  for (const directory of ["src", "test", "scripts", "public", "docs"]) mkdirSync(join(root, directory));
  modules("| `src/` | | | |", "| `scripts/` | | | |");
  const cyrillic = "\u0442\u0435\u043a\u0441\u0442";
  const checked = ["src/a.ts", "scripts/b.mjs", "roles/c.md", ".claude/rules/d.md", ".claude/hooks/e.sh", ".githooks/pre-push", ".github/workflows/f.yml", "g.json", ".env.example"];
  const skipped = [".env", "h.log", ".claude/settings.local.json", ".claude/sessions/i.md", ".claude/worktrees/j/k.md", "node_modules/l.md", "coverage/m.html"];
  write("docs/harness.md", "[d](../.claude/rules/d.md) [hook](../.githooks/pre-push)");
  for (const path of [...checked, ...skipped]) write(path, "caf\u00e9 \u2014 \u2192");
  assert.equal(lint().status, 0);

  for (const path of [...checked, ...skipped]) write(path, cyrillic);
  const { status, stderr } = lint();
  assert.equal(status, 1);
  assert.deepEqual(stderr.trim().split("\n").sort(), checked.map((path) => `${path}: text must be in English`).sort());
});

test("the policy linter compares imports with the module tables", () => {
  for (const directory of ["src", "test", "scripts", "public"]) mkdirSync(join(root, directory));
  modules("| `src/app.ts` | | `src/a/` | |", "| `src/a/` | | `src/b/api.ts` | `src/c/` |", "| `src/b/` | | | |", "| `src/c/` | | | |");
  write("src/app.ts", 'import { a } from "./a/a.ts";\nexport const app = a;\n');
  write("src/a/a.ts", 'import {\n  api,\n} from "../b/api.ts";\nimport type { C } from "../c/c.ts";\nimport { near } from "./near.ts";\n');
  for (const path of ["src/a/near.ts", "src/b/api.ts", "src/c/c.ts"]) write(path, "export {};\n");
  assert.equal(lint().stderr, "");

  write("src/a/near.ts", 'import { c } from "../c/c.ts";\nexport * from "../b/inner.ts";\nawait import("../app.ts");\n');
  write("src/c/c.ts", 'import "../b/api.ts";\n');
  write("src/lost.ts", "export {};\n");
  modules("| `src/app.ts` | | `src/a/` | |", "| `src/a/` | | `src/b/api.ts` | `src/c/` |", "| `src/b/` | | | |", "| `src/c/` | | | |", "| `src/gone/` | | | |");
  assert.deepEqual(lint().stderr.trim().split("\n").sort(), [
    "docs/architecture.md: module src/gone/ has no files",
    "src/a/near.ts: src/a/ must not import src/app.ts, not allowed by docs/architecture.md",
    "src/a/near.ts: src/a/ must not import src/b/inner.ts, not allowed by docs/architecture.md",
    "src/a/near.ts: src/a/ must not import src/c/c.ts, only import type is allowed",
    "src/c/c.ts: src/c/ must not import src/b/api.ts, not allowed by docs/architecture.md",
    "src/lost.ts: belongs to no module. Move it to a module from docs/architecture.md, or describe a new module there",
  ]);
  rmSync(join(root, "docs/architecture.md"));
  write("docs/other.md", "text");
  assert.match(lint().stderr, /module tables are missing/);
});

const link = (id: string) => `[s](../../.claude/sessions/2026-01-01-topic-${id}.md)`;
const row = (id: string, updated: string, tasks: string) => `| ${link(id).replace("../../", "../")} | ${updated} | ${tasks} |`;
const task = (status: string, priority: string, rest = "") => `---\nstatus: ${status}\npriority: ${priority}\n---\n# Title ${priority}\n\n## Problem\n\n## Idea\n${rest}`;

test("the policy linter requires every harness element in the list", () => {
  for (const name of ["src", "test", "scripts", "public"]) mkdirSync(join(root, name));
  write("src/a.ts", "export {};\n");
  modules("| `src/` | | | |");
  const elements = [".claude/rules/a.md", ".claude/skills/b/SKILL.md", ".githooks/pre-commit"];
  for (const path of [...elements, ".claude/skills/b/references/c.md"]) write(path, "text");
  write("docs/harness.md", elements.map((path) => `[x](../${path})`).join("\n"));
  assert.equal(lint().stderr, "");

  write("docs/harness.md", "empty");
  assert.deepEqual(lint().stderr.trim().split("\n").sort(), elements.map((path) => `${path}: add it to docs/harness.md under its type`));
});

test("the policy linter checks the fields and session links of backlog tasks", () => {
  for (const name of ["src", "test", "scripts", "public"]) mkdirSync(join(root, name));
  write("src/a.ts", "export {};\n");
  modules("| `src/` | | | |");
  write("backlog/harness/good.md", task("todo", "high", `\n## Sessions\n\n- ${link("aaaaaaaa")}: seen\n- ${link("cccccccc")}: not reviewed`));
  write("backlog/codebase/finished.md", task("done", "low", "\n## Result\n"));
  write("backlog/sessions.md", [row("aaaaaaaa", "2026-01-01 10:00", "[good](harness/good.md)"), row("bbbbbbbb", "2026-01-01 10:00", "none")].join("\n"));
  assert.equal(lint().stderr, "");

  write("backlog/other/Bad.md", "text");
  write("backlog/codebase/finished.md", task("done", "low"));
  write("backlog/harness/good.md", task("todo", "high", `\n- ${link("bbbbbbbb")}`));
  write("backlog/sessions.md", [
    row("aaaaaaaa", "yesterday", "[good](harness/good.md), [gone](harness/gone.md)"),
    row("bbbbbbbb", "2026-01-01 10:00", "none"),
    row("bbbbbbbb", "2026-01-01 10:00", "none"),
  ].join("\n"));
  const { status, stderr } = lint();
  assert.equal(status, 1);
  for (const expected of [
    "other/Bad.md: move it", "other/Bad.md: status", "other/Bad.md: priority", "other/Bad.md: a title",
    'finished.md: section "Result" is missing', "good.md: add a link to session aaaaaaaa", "more than one row",
    "aaaaaaaa needs the time", "gone.md, which does not exist", "row of session bbbbbbbb must link to backlog/harness/good.md",
  ]) assert.ok(stderr.includes(expected), `${expected}\n${stderr}`);
});

test("the backlog command sorts tasks, sees work in worktrees and lists sessions to review", () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, env, stdio: "pipe" });
  const run = () => spawnSync(process.execPath, [fileOf("scripts/backlog.mjs")], { cwd: root, encoding: "utf8", env });
  write("backlog/harness/later.md", task("todo", "low"));
  write("backlog/harness/soon.md", task("todo", "high"));
  write("backlog/harness/over.md", task("done", "high", "\n## Result\n"));
  git("add", ".");
  git("commit", "-qm", "tasks");
  assert.match(run().stdout, /No session journals/);
  git("worktree", "add", "-q", "-b", "feature/later", ".claude/worktrees/later");
  write(".claude/worktrees/later/backlog/harness/later.md", task("in-progress", "low"));

  const at = new Date(2026, 0, 1, 10, 0);
  for (const id of ["aaaaaaaa", "bbbbbbbb", "cccccccc"]) {
    write(`.claude/sessions/2026-01-01-topic-${id}.md`, "text");
    utimesSync(join(root, `.claude/sessions/2026-01-01-topic-${id}.md`), at, at);
  }
  write("backlog/sessions.md", [row("aaaaaaaa", "2026-01-01 10:00", "none"), row("bbbbbbbb", "2026-01-01 09:00", "none")].join("\n"));
  const { stdout, stderr } = run();
  assert.equal(stderr, "");
  assert.deepEqual([...stdout.matchAll(/harness\/(\w+)\.md/g)].map(([, name]) => name), ["later", "soon", "over"]);
  assert.match(stdout, /in-progress \(feature\/later\)/);
  assert.match(stdout, /Sessions to review: 2\n/);
  assert.match(stdout, /changed since 2026-01-01 09:00\) .*bbbbbbbb/);
  assert.match(stdout, /- 2026-01-01 10:00 .*cccccccc/);
  assert.doesNotMatch(stdout, /aaaaaaaa/);
});

const directory = () => join(root, ".claude", "sessions");
const journals = () => readdirSync(directory());
const journal = (command: string, input: Record<string, unknown> = {}) =>
  spawnSync(process.execPath, [fileOf("scripts/session-journal.mjs"), command], {
    encoding: "utf8", input: JSON.stringify({ session_id: SESSION, cwd: root, ...input }), env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
const save = (text = entry()) => write(`.claude/sessions/2020-01-01-draft-0123abcd.md`, text);
const entry = (patch: { topic?: string; type?: string; tags?: string; solution?: string } = {}) => `---
session: ${SESSION}
topic: ${patch.topic ?? "git-hooks"}
type: [${patch.type ?? "tooling, test"}]
tags: [${patch.tags ?? TAGS}]
---

## Task
Hooks.

## Solution
${patch.solution ?? "Done."}

## Problems
None.

## What to improve
Speed up the tests.
`;
function transcript(...calls: { at: string; name?: string; input?: unknown }[]) {
  const lines = calls.map(({ at, name = "Edit", input = {} }) => JSON.stringify({ type: "assistant", timestamp: at, message: { content: [{ type: "tool_use", name, input }] } }));
  const titles = ["First title", TITLE].map((customTitle) => JSON.stringify({ type: "custom-title", customTitle }));
  write("transcript.jsonl", [...lines, ...titles, '{"tool_use" cut off', '{"type":"user","message":{"content":"\\"tool_use\\""}}'].join("\n"));
  return { transcript_path: join(root, "transcript.jsonl") };
}

test("startup creates no file and tells the agent the name, the template and the context", () => {
  const { stdout } = journal("start");
  assert.deepEqual(journals(), []);
  assert.match(stdout, /one in a line of agents/);
  assert.match(stdout, /\d{4}-\d\d-\d\d-<topic>-0123abcd\.md/);
  assert.match(stdout, /## What to improve/);
  save();
  assert.match(journal("start", { source: "resume" }).stdout, /Journal of this session: .*2020-01-01-draft-0123abcd\.md/);
  assert.equal(journal("start", { session_id: undefined }).stdout, "");
});

function linkedWorktree() {
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]);
  const path = join(root, "linked");
  execFileSync("git", ["-C", root, "worktree", "add", "-q", path]);
  mkdirSync(join(path, "src"));
  const inLinked = (command: string, input: object = {}) =>
    spawnSync(process.execPath, [fileOf("scripts/session-journal.mjs"), command], { encoding: "utf8", input: JSON.stringify({ session_id: SESSION, cwd: join(path, "src"), ...input }), env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  return { drafts: join(path, ".claude", "sessions"), inLinked };
}

test("a session started in a worktree writes its journal there, and the hook copies it to the main checkout", () => {
  const { drafts, inLinked } = linkedWorktree();
  const started = inLinked("start").stdout;
  assert.ok(started.includes(`Create it as ${drafts}/`));
  assert.ok(started.includes(`"${directory()}"`));
  const foreign = join(root, "foreign");
  execFileSync("git", ["init", "-q", foreign]);
  assert.ok(inLinked("start", { cwd: foreign }).stdout.includes(`Create it as ${directory()}/`));

  write("linked/.claude/sessions/2020-01-01-other-99999999.md", "a journal of another session");
  write("linked/.claude/sessions/2020-01-01-draft-0123abcd.md", entry({ topic: "first" }));
  const past = transcript({ at: "2020-01-01T12:00:00Z" });
  assert.equal(inLinked("stop", past).stderr, "");
  assert.deepEqual(journals(), ["2020-01-01-first-0123abcd.md"]);

  write("linked/.claude/sessions/2020-01-01-first-0123abcd.md", entry({ topic: "second", solution: "More." }));
  assert.equal(inLinked("stop", past).stderr, "");
  assert.deepEqual(journals(), ["2020-01-01-second-0123abcd.md"]);
  const [draft, copy] = [drafts, directory()].map((path) => join(path, "2020-01-01-second-0123abcd.md")) as [string, string];
  assert.match(readFileSync(copy, "utf8"), /More\./);
  assert.equal(readFileSync(copy, "utf8"), readFileSync(draft, "utf8"));
  assert.equal(statSync(copy).mtime.getTime(), statSync(draft).mtime.getTime());
});

test("a journal that exists only in the main checkout or is newer there is not lost", () => {
  const { drafts, inLinked } = linkedWorktree();
  save(entry({ solution: "Main." }));
  const draft = join(drafts, "2020-01-01-draft-0123abcd.md");
  assert.ok(inLinked("start", { source: "resume" }).stdout.includes(`Journal of this session: ${draft}`));
  assert.match(readFileSync(draft, "utf8"), /Main\./);

  write("linked/.claude/sessions/2020-01-01-draft-0123abcd.md", entry({ solution: "Old." }));
  utimesSync(draft, new Date("2020-01-01"), new Date("2020-01-01"));
  assert.equal(inLinked("stop", transcript({ at: "2020-01-01T12:00:00Z" })).stderr, "");
  for (const path of [drafts, directory()]) assert.match(readFileSync(join(path, "2020-01-01-git-hooks-0123abcd.md"), "utf8"), /Main\./);
});

test("a conversation without work leaves no file, but work requires a journal", () => {
  assert.equal(journal("stop").status, 0);
  assert.equal(journal("stop", transcript({ at: "2020-01-01T00:00:00Z", name: "mcp__ccd_turn__wrap_up" })).status, 0);
  assert.deepEqual(journals(), []);

  const worked = transcript({ at: "2099-01-01T00:00:00Z" });
  const { status, stderr } = journal("stop", worked);
  assert.equal(status, 2);
  assert.match(stderr, /does not exist yet/);
  assert.match(stderr, /<topic>-0123abcd\.md/);

  save("---\ntopic:\n---\n");
  assert.match(journal("stop", worked).stderr, /empty sections: Task, Solution, Problems, What to improve/);
  save("no metadata");
  assert.match(journal("stop", worked).stderr, /topic: English words/);

  const again = journal("stop", { ...worked, stop_hook_active: true });
  assert.equal(again.status, 0);
  assert.match(JSON.parse(again.stdout).systemMessage, /Update the session journal/);
});

test("a completed journal gets its topic in the name, and new work requires an update again", () => {
  save();
  const past = transcript({ at: "2020-01-01T12:00:00Z" }, { at: "2099-01-01T00:00:00Z", input: { file_path: "x-0123abcd.md" } });
  assert.equal(journal("stop", past).stderr, "");
  assert.deepEqual(journals(), ["2020-01-01-git-hooks-0123abcd.md"]);

  const path = join(directory(), journals()[0]!);
  utimesSync(path, new Date("2025-01-01"), new Date("2025-01-01"));
  assert.match(journal("stop", transcript({ at: "2025-06-01T00:00:00Z" })).stderr, /after the last update/);
});

test("the hook records the session title, creation and update time without counting as an update", () => {
  save(entry().replace("topic:", "date: 2026-01-02\ntitle: old\ntopic:"));
  const draft = join(directory(), journals()[0]!);
  const updated = new Date(2025, 0, 2, 3, 4);
  utimesSync(draft, updated, updated);
  const created = new Date(2025, 0, 1, 10, 20);
  assert.equal(journal("stop", transcript({ at: created.toISOString() })).status, 0);

  const path = join(directory(), "2025-01-01-git-hooks-0123abcd.md");
  const head = ["---", `session: ${SESSION}`, `title: ${JSON.stringify(TITLE)}`, "created: 2025-01-01 10:20", "updated: 2025-01-02 03:04", "topic: git-hooks"];
  assert.deepEqual(readFileSync(path, "utf8").split("\n").slice(0, 6), head);
  assert.equal(statSync(path).mtimeMs, updated.getTime());

  assert.equal(journal("stop").status, 0);
  assert.deepEqual(readFileSync(path, "utf8").split("\n").slice(0, 6), head);
});

test("a journal over the limit or without tags, topic or type is rejected", () => {
  for (const [patch, problem] of [
    [{ solution: "word ".repeat(2001) }, /at most 2000/],
    [{ tags: "one, one, two" }, /now 2/],
    [{ topic: "../../Hooks" }, /topic/],
    [{ type: "magic" }, /type/],
  ] as const) {
    save(entry(patch));
    assert.match(journal("stop", transcript({ at: "2020-01-01T00:00:00Z" })).stderr, problem);
  }
});

function fakeNpm(exitCode: number) {
  write("bin/npm", `#!/bin/sh\npwd >> "${root}/npm-calls"\necho "$@ [$GIT_DIR]" >> "${root}/npm-calls"\nexit ${exitCode}\n`);
  chmodSync(join(root, "bin/npm"), 0o755);
}
const npmCalls = () => readFileSync(join(root, "npm-calls"), "utf8");
const withFakeNpm = (cwd: string) => ({ encoding: "utf8" as const, cwd, env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, CLAUDE_PROJECT_DIR: root } });

test("the Stop hook checks the checkout where the agent works and skips an unchanged one", () => {
  const stop = (input: object) => spawnSync("bash", [fileOf("scripts/stop-check.sh")], { ...withFakeNpm(root), input: JSON.stringify(input) });
  write("src/index.ts", "");
  assert.match(stop({ cwd: root }).stdout, /npm install/);

  mkdirSync(join(root, "node_modules"));
  fakeNpm(1);
  assert.equal(stop({ cwd: root }).status, 2);
  assert.match(stop({ cwd: root, stop_hook_active: true }).stdout, /still fails/);

  const linked = join(root, ".claude", "worktrees", "feature");
  mkdirSync(join(linked, "node_modules"), { recursive: true });
  execFileSync("git", ["init", "-q", linked]);
  assert.equal(stop({ cwd: linked }).status, 2);
  assert.ok(npmCalls().includes(linked));
});

test("commit runs types, linter and unit tests, push runs the full check, and an error stops them", () => {
  execFileSync("git", ["-C", root, "symbolic-ref", "HEAD", "refs/heads/feature/a"]);
  for (const [hook, expected] of [["pre-commit", ["typecheck", "lint", "test:unit"]], ["pre-push", ["check"]]] as const) {
    copyFileSync(fileOf(`.githooks/${hook}`), join(root, hook));
    rmSync(join(root, "npm-calls"), { force: true });
    fakeNpm(0);
    const options = withFakeNpm(root);
    assert.equal(spawnSync(join(root, hook), { ...options, env: { ...options.env, GIT_DIR: join(root, ".git") } }).status, 0);
    for (const name of expected) assert.ok(npmCalls().includes(`run -s ${name} []`));
    fakeNpm(1);
    assert.notEqual(spawnSync(join(root, hook), withFakeNpm(root)).status, 0);
  }
});

test("a commit on main or stage is refused before the checks run", () => {
  copyFileSync(fileOf(".githooks/pre-commit"), join(root, "pre-commit"));
  fakeNpm(0);
  for (const [branch, status] of [["main", 1], ["stage", 1], ["fix/main", 0]] as const) {
    execFileSync("git", ["-C", root, "symbolic-ref", "HEAD", `refs/heads/${branch}`]);
    assert.equal(spawnSync(join(root, "pre-commit"), withFakeNpm(root)).status, status);
  }
});

test("deleting a remote branch does not run the check, pushing commits does", () => {
  copyFileSync(fileOf(".githooks/pre-push"), join(root, "pre-push"));
  fakeNpm(1);
  const zero = "0".repeat(40);
  const sha = "a".repeat(40);
  const deletion = `(delete) ${zero} refs/heads/feature/a ${sha}\n`;
  const update = `refs/heads/feature/b ${sha} refs/heads/feature/b ${zero}\n`;
  const push = (input: string) => spawnSync(join(root, "pre-push"), { ...withFakeNpm(root), input }).status;
  assert.equal(push(deletion), 0);
  assert.equal(push(update), 1);
  assert.equal(push(deletion + update), 1);
});
