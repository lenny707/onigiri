import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const fileOf = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT_|GITHUB_)/.test(name)));

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pipe-changes-")));
  git("init", "-q", "-b", "stage");
  version("agent-pipe", "0.1.0");
  version("harness", "0.1.0");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", env });
function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const version = (name: string, value: string) => write(name === "harness" ? "harness/package.json" : "package.json", JSON.stringify({ name, version: value }));
const note = (slug: string, head: string, text = "Search past runs.") => write(`.changeset/${slug}.md`, `---\n${head}\n---\n\n${text}\n`);
function commit(message: string) {
  git("add", "-A");
  git("commit", "-qm", message);
}
const run = (script: string, extra: Record<string, string> = {}) => spawnSync(process.execPath, [fileOf(`scripts/${script}`)], { cwd: root, encoding: "utf8", env: { ...env, ...extra } });

test("the policy linter accepts one package per note and keeps 0.x from becoming 1.0.0", () => {
  for (const directory of ["src", "test", "scripts", "public"]) mkdirSync(join(root, directory));
  write("src/a.ts", "export {};\n");
  write("docs/architecture.md", "| Module | Responsibility | May import | Types only |\n|---|---|---|---|\n| `src/` | | | |");
  const lint = () => spawnSync(process.execPath, [fileOf("scripts/lint-policy.mjs"), root], { encoding: "utf8" }).stderr;
  note("good", '"agent-pipe": minor');
  note("quoted", "'harness': patch");
  assert.equal(lint(), "");

  note("both", '"agent-pipe": minor\n"harness": patch');
  note("unknown", '"other": minor');
  note("level", '"harness": huge');
  note("silent", '"harness": patch', "");
  note("long", '"harness": patch', "a".repeat(601));
  note("big", '"agent-pipe": major');
  const errors = lint();
  for (const [name, message] of [["both", "exactly one"], ["unknown", "exactly one"], ["level", "exactly one"], ["silent", "describe"], ["long", "601 characters"], ["big", "into 1.0.0"]]) {
    assert.match(errors, new RegExp(`${name}\\.md: .*${message}`));
  }
  assert.doesNotMatch(errors, /good|quoted/);

  for (const name of ["both", "unknown", "level", "silent", "long"]) rmSync(join(root, `.changeset/${name}.md`));
  write(".changeset/pre.json", JSON.stringify({ tag: "beta", changesets: [] }));
  assert.equal(lint(), "");
  rmSync(join(root, ".changeset/pre.json"));
  version("agent-pipe", "1.0.0");
  assert.equal(lint(), "");
});

test("a pull request into stage needs a new note for the part it changes", () => {
  note("earlier", '"agent-pipe": patch');
  commit("stage");
  git("update-ref", "refs/remotes/origin/stage", "HEAD");
  git("checkout", "-qb", "feature/run-search");
  const check = () => run("change-notes.mjs");

  write("scripts/a.mjs", "text");
  commit("harness change");
  assert.match(check().stderr, /for "harness"/);
  note("run-search", '"harness": patch');
  commit("harness note");
  assert.equal(check().status, 0);

  write("src/a.ts", "text");
  commit("application change");
  assert.match(check().stderr, /for "agent-pipe"/);
  note("run-search-app", '"agent-pipe": minor');
  commit("application note");
  assert.equal(check().status, 0);

  git("checkout", "-qb", "harness/release-2026-12-23", "stage");
  version("agent-pipe", "0.2.0");
  commit("version");
  assert.equal(check().status, 0);
});

test("only stage without unversioned changes is merged into main", () => {
  commit("stage");
  const check = (head: string) => run("change-notes.mjs", { GITHUB_BASE_REF: "main", GITHUB_HEAD_REF: head });
  assert.equal(check("stage").status, 0);
  assert.match(check("feature/run-search").stderr, /Only stage/);

  note("pending", '"harness": patch');
  assert.match(check("stage").stderr, /pending\.md/);
  write(".changeset/pre.json", JSON.stringify({ tag: "beta", changesets: ["pending"] }));
  assert.equal(check("stage").status, 0);
});

test("the release text is the changelog section of the current version", () => {
  write("CHANGELOG.md", "# agent-pipe\n\n## 0.1.0\n\n### Minor Changes\n\n- abc: Search\n\n## 0.0.1\n\n- Old\n");
  assert.equal(run("release-notes.mjs").stdout, "### Minor Changes\n\n- abc: Search\n");
  version("agent-pipe", "0.1");
  const missing = run("release-notes.mjs");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no section 0\.1$/m);
});

test("agents cannot change the permanent checkouts, but can use worktrees, ignored files and reading commands", () => {
  write(".gitignore", ".claude/sessions\n.claude/worktrees\n");
  commit("init");
  git("checkout", "-qb", "main");
  git("worktree", "add", "-q", ".claude/worktrees/stage", "stage");
  git("worktree", "add", "-q", "-b", "feature/a", ".claude/worktrees/a");
  const decide = (input: object, cwd = root) => {
    const { stdout, stderr } = spawnSync(process.execPath, [fileOf("scripts/protect-checkouts.mjs")], {
      encoding: "utf8", input: JSON.stringify({ cwd, tool_input: input }), env: { ...env, CLAUDE_PROJECT_DIR: root },
    });
    assert.equal(stderr, "");
    return stdout ? JSON.parse(stdout).hookSpecificOutput.permissionDecision : "allow";
  };
  const worktree = join(root, ".claude/worktrees/a");
  const stage = join(root, ".claude/worktrees/stage");
  const files: [string, string][] = [
    [join(root, "src/new/file.ts"), "deny"], [join(stage, "package.json"), "deny"],
    [join(worktree, "src/new/file.ts"), "allow"], [join(root, ".claude/sessions/2026-01-01-a-aaaaaaaa.md"), "allow"], [join(tmpdir(), "x.txt"), "allow"],
  ];
  for (const [path, decision] of files) assert.equal(decide({ file_path: path }), decision, path);
  assert.equal(decide({ notebook_path: "a.ipynb" }), "deny");

  const commands: [string, string, string?][] = [
    ["git pull --ff-only", "deny"], ["git fetch && git status", "allow"], ["git stash list", "allow"], ["git stash", "deny"],
    [`cd "${worktree}" && git commit -m "git pull; now"`, "allow"], ["git merge origin/stage", "allow", worktree],
    [`git -C "${root}" checkout feature/a`, "deny", worktree], [`cd '${stage}'; git -c a=b merge x`, "deny", worktree],
    ["PORT=1 npm start", "deny"], ["npm run dev:mock", "deny"], ["npm ci", "deny"], [`npm --prefix "${worktree}" install`, "allow"],
    ["npm run start:mock", "allow", worktree], ["npm run wt:new -- fix/a", "allow"], ["npm run deploy -- stage", "allow"], ["npm run deploy -- main", "ask", worktree],
  ];
  for (const [command, decision, cwd] of commands) assert.equal(decide({ command }, cwd), decision, command);
});
