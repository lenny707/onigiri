import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openPostgres, randomFirstPort } from "./support.ts";

const script = fileURLToPath(new URL("../scripts/worktree.ts", import.meta.url));
const slug = `test-${randomBytes(4).toString("hex")}-guards`;
const WORKTREE_FIRST_PORT = String(randomFirstPort());

let pg: Awaited<ReturnType<typeof openPostgres>>;
let databaseUrl: string;
let repo: string;
let origin: string;

const worktree = (args: string[], opts: { cwd?: string; url?: string } = {}) =>
  promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], {
    cwd: opts.cwd ?? repo, env: { ...process.env, DATABASE_URL: opts.url ?? databaseUrl, WORKTREE_FIRST_PORT },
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
  origin = mkdtempSync(join(tmpdir(), "pipe-origin-"));
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("remote", "add", "origin", origin);
  git("push", "-q", "origin", "HEAD:stage");
});
after(async () => {
  for (const path of [repo, origin]) rmSync(path, { recursive: true, force: true });
  await pg.close();
});

test("a worktree cannot be created twice or removed from inside, and only --force deletes drafts in it", async () => {
  const path = join(repo, ".claude", "worktrees", slug);
  writeFileSync(join(repo, "draft.txt"), "draft");
  assert.match((await worktree(["new", slug])).stderr, /uncommitted changes/);
  await assert.rejects(worktree(["new", slug]), /Worktree already exists/);
  await assert.rejects(worktree(["rm", slug], { cwd: path }), /from inside/);
  writeFileSync(join(path, "draft.txt"), "draft");
  await worktree(["rm", slug, "--force"]);
  assert.equal(existsSync(path), false);
});

test("an invalid call and a foreign server are rejected", async () => {
  await assert.rejects(worktree(["new"]), /Usage/);
  await assert.rejects(worktree(["rm", "stage", "--force"]), /permanent checkout/);
  await assert.rejects(worktree(["list", slug]), /Usage/);
  await assert.rejects(worktree(["new", slug], { url: "postgres://pipe@db.example.com/pipe" }), /only on a local Postgres/);
});
