import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openPostgres } from "./support.ts";

const script = fileURLToPath(new URL("../scripts/worktree.ts", import.meta.url));
const slug = `test-${randomBytes(4).toString("hex")}-guards`;

let pg: Awaited<ReturnType<typeof openPostgres>>;
let databaseUrl: string;
let repo: string;

const worktree = (args: string[], opts: { cwd?: string; url?: string } = {}) =>
  promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], {
    cwd: opts.cwd ?? repo, env: { ...process.env, DATABASE_URL: opts.url ?? databaseUrl },
  });

before(async () => {
  pg = await openPostgres();
  databaseUrl = await pg.createDatabase();
  repo = realpathSync(mkdtempSync(join(tmpdir(), "pipe-guards-")));
  const fixture = { name: "fixture", version: "1.0.0" };
  writeFileSync(join(repo, "package.json"), JSON.stringify({ ...fixture, scripts: { "db:seed": "exit 0" } }));
  writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ ...fixture, lockfileVersion: 3, requires: true, packages: { "": fixture } }));
  writeFileSync(join(repo, ".gitignore"), ".env\nnode_modules\n.claude/worktrees\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args]);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "init");
});
after(async () => {
  rmSync(repo, { recursive: true, force: true });
  await pg.close();
});

test("worktree нельзя создать дважды и удалить изнутри, а черновики в нём удаляет только --force", async () => {
  const path = join(repo, ".claude", "worktrees", slug);
  writeFileSync(join(repo, "draft.txt"), "черновик");
  assert.match((await worktree(["new", slug])).stderr, /незакоммиченные изменения/);
  await assert.rejects(worktree(["new", slug]), /Worktree уже существует/);
  await assert.rejects(worktree(["rm", slug], { cwd: path }), /изнутри/);
  writeFileSync(join(path, "draft.txt"), "черновик");
  await worktree(["rm", slug, "--force"]);
  assert.equal(existsSync(path), false);
});

test("неверный вызов и чужой сервер отклоняются", async () => {
  await assert.rejects(worktree(["new"]), /Использование/);
  await assert.rejects(worktree(["list", slug]), /Использование/);
  await assert.rejects(worktree(["new", slug], { url: "postgres://pipe@db.example.com/pipe" }), /только на локальном Postgres/);
});
