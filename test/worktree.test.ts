import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import pgClient from "pg";
import { openPostgres, randomFirstPort } from "./support.ts";

const run = promisify(execFile);
const script = (name: string) => fileURLToPath(new URL(`../scripts/${name}.ts`, import.meta.url));
const tsx = import.meta.resolve("tsx");

const tag = `test-${randomBytes(4).toString("hex")}`;
const [runSearch, darkTheme, keepWork, leaseFix, broken] = ["run-search", "dark-theme", "keep-work", "lease-fix", "broken"].map((name) => `${tag}-${name}`) as [string, string, string, string, string];
const firstPort = randomFirstPort();
const databaseOf = (slug: string) => `pipe_wt_${slug.replaceAll("-", "_")}`;

let pg: Awaited<ReturnType<typeof openPostgres>>;
let repo: string;
let databaseUrl: string;

const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const branchesOf = (slug: string) => git("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter((name) => name.endsWith(`/${slug}`));
const commit = (dir: string, message: string) => {
  execFileSync("git", ["-C", dir, "add", "-A"]);
  execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", message]);
};
const worktree = (...args: string[]) =>
  run(process.execPath, ["--import", tsx, script("worktree"), ...args], { cwd: repo, env: { ...process.env, DATABASE_URL: databaseUrl, WORKTREE_FIRST_PORT: String(firstPort) } });
const pathOf = (slug: string) => join(repo, ".claude", "worktrees", slug);
const envOf = (slug: string) => parseEnv(readFileSync(join(pathOf(slug), ".env"), "utf8"));
const writeSeed = (command: string) => {
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { "db:seed": command } }));
};

async function query(url: string, sql: string) {
  const client = new pgClient.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}
const databases = async () =>
  (await query(databaseUrl, `SELECT datname FROM pg_database WHERE datname LIKE '${databaseOf(tag)}%' ORDER BY 1`)).map((r) => r.datname);

before(async () => {
  pg = await openPostgres();
  databaseUrl = await pg.createDatabase();
  repo = realpathSync(mkdtempSync(join(tmpdir(), "pipe worktree-")));
  git("init", "-q", "-b", "main");
  writeSeed("node -e \"require('fs').writeFileSync('seeded', process.env.DATABASE_URL)\"");
  writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ name: "fixture", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "fixture", version: "1.0.0" } } }));
  writeFileSync(join(repo, ".gitignore"), ".env\nseeded\nnode_modules\n.claude/worktrees\n");
  commit(repo, "init");
  writeFileSync(join(repo, ".env"), "CLAUDE_BIN=/opt/claude\nPORT=3000\nDATABASE_URL=postgres://other/pipe\n");
});
after(async () => {
  for (const name of await databases()) await query(databaseUrl, `DROP DATABASE ${name} WITH (FORCE)`);
  rmSync(repo, { recursive: true, force: true });
  await pg.close();
});

test("a worktree gets a branch, its own database and port, and is removed completely after the merge", async () => {
  await worktree("new", runSearch);
  await worktree("new", darkTheme);
  const [first, second] = [envOf(runSearch), envOf(darkTheme)];
  assert.equal(execFileSync("git", ["-C", pathOf(runSearch), "branch", "--show-current"], { encoding: "utf8" }).trim(), `feature/${runSearch}`);
  assert.deepEqual(await databases(), [databaseOf(darkTheme), databaseOf(runSearch)]);
  assert.equal(new URL(first.DATABASE_URL!).pathname, `/${databaseOf(runSearch)}`);
  assert.equal(readFileSync(join(pathOf(runSearch), "seeded"), "utf8"), first.DATABASE_URL);
  assert.equal(first.CLAUDE_BIN, "/opt/claude");
  assert.notEqual(first.PORT, second.PORT);
  for (const { PORT } of [first, second]) assert.ok(Number(PORT) >= firstPort && Number(PORT) < firstPort + 900);

  await worktree("rm", runSearch);
  await worktree("rm", darkTheme);
  assert.deepEqual(await databases(), []);
  assert.equal(existsSync(pathOf(runSearch)), false);
  assert.equal(git("for-each-ref", "refs/heads/feature"), "");
  await worktree("rm", runSearch);
});

test("cleanup does not lose uncommitted or unmerged work and does not touch a running server", async () => {
  await worktree("new", keepWork);
  writeFileSync(join(pathOf(keepWork), "feature.txt"), "work");
  await assert.rejects(worktree("rm", keepWork), /uncommitted changes/);
  commit(pathOf(keepWork), "feature");

  const port = Number(envOf(keepWork).PORT);
  const server = createServer((socket) => socket.destroy()).listen(port, "127.0.0.1");
  await once(server, "listening");
  const foreign = connect(port, "127.0.0.1").on("error", () => {});
  foreign.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
  await once(foreign, "connect");
  await assert.rejects(worktree("rm", keepWork), /still running on port/);
  await new Promise((resolve) => server.close(resolve));
  assert.deepEqual(await databases(), [databaseOf(keepWork)]);

  const { stdout } = await worktree("rm", keepWork);
  assert.match(stdout, /is not merged/);
  assert.equal(git("show", `feature/${keepWork}:feature.txt`), "work");
  assert.deepEqual(await databases(), []);
  await assert.rejects(worktree("new", keepWork), /already exists/);
});

test("a branch gets the requested type, and its slug belongs to one branch only", async () => {
  await assert.rejects(worktree("new", `hotfix/${leaseFix}`), /branch type "hotfix" is not valid: use one of feature, fix, harness, docs, refactor/);
  await assert.rejects(worktree("new", `fix/a/${leaseFix}`), /is not valid/);
  await worktree("new", `fix/${leaseFix}`);
  assert.deepEqual(branchesOf(leaseFix), [`fix/${leaseFix}`]);
  assert.deepEqual(await databases(), [databaseOf(leaseFix)]);

  await assert.rejects(worktree("rm", `docs/${leaseFix}`), /There is no branch docs/);
  assert.equal(existsSync(pathOf(leaseFix)), true);
  await worktree("rm", leaseFix);
  assert.deepEqual(branchesOf(leaseFix), []);
  assert.deepEqual(await databases(), []);

  git("branch", `docs/${leaseFix}`);
  await assert.rejects(worktree("new", `fix/${leaseFix}`), /Branch docs.* already exists/);
  await worktree("rm", `docs/${leaseFix}`);
  assert.deepEqual(branchesOf(leaseFix), []);
});

test("a failed creation leaves nothing behind", async () => {
  writeSeed("exit 1");
  commit(repo, "broken seed");
  await assert.rejects(worktree("new", broken));
  assert.equal(existsSync(pathOf(broken)), false);
  assert.equal(git("for-each-ref", `refs/heads/feature/${broken}`), "");
  assert.deepEqual(await databases(), []);
  await assert.rejects(worktree("new", "../Escape"), /is not valid/);
});

test("test data covers all outcomes and is not added to a non-empty database", async () => {
  const url = await pg.createDatabase();
  const seed = () => run(process.execPath, ["--import", tsx, script("seed")], { env: { ...process.env, DATABASE_URL: url } });
  await seed();
  const statuses = await query(url, "SELECT status, count(*)::int AS n FROM runs GROUP BY status ORDER BY status");
  assert.deepEqual(statuses, [{ status: "cancelled", n: 1 }, { status: "completed", n: 2 }, { status: "failed", n: 1 }]);
  await assert.rejects(seed(), /already has runs/);
  assert.equal((await query(url, "SELECT count(*)::int AS n FROM runs"))[0].n, 4);
});
