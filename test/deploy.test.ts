import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import pgClient from "pg";
import { openPostgres } from "./support.ts";
import { serverOn, stopProcess } from "../scripts/lib/processes.ts";

const script = fileURLToPath(new URL("../scripts/deploy.ts", import.meta.url));
const STAGE_DATABASE = `pipe_stage_${randomBytes(4).toString("hex")}`;
const SERVER = `import { createServer } from "node:http";
import { readFileSync } from "node:fs";
if (process.env.LLM_PROVIDER) throw new Error("the environment of the session leaked");
const text = readFileSync("version.txt", "utf8");
if (text === "broken") throw new Error("cannot start");
createServer((_, response) => response.end(text)).listen(Number(readFileSync(".env", "utf8").match(/^PORT=(.*)$/m)[1]), "127.0.0.1");
`;

let pg: Awaited<ReturnType<typeof openPostgres>>;
let databaseUrl: string;
let origin: string;
let repo: string;
let ports: { main: number; stage: number };

const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8" }).trim();
const deploy = (target: string) =>
  promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), script, target], {
    cwd: repo, env: { ...process.env, DATABASE_URL: databaseUrl, STAGE_DATABASE, STAGE_PORT: String(ports.stage), LLM_PROVIDER: "mock" },
  });
const answer = async (port: number) => (await fetch(`http://127.0.0.1:${port}`)).text();
const stageRoot = () => join(repo, ".claude", "worktrees", "stage");
const hasStageDatabase = async () => (await query(`SELECT 1 FROM pg_database WHERE datname = '${STAGE_DATABASE}'`)).length === 1;

async function query(sql: string) {
  const client = new pgClient.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

function publish(version: string, branch: string) {
  git("checkout", "-q", "--detach", `origin/${branch}`);
  writeFileSync(join(repo, "version.txt"), version);
  git("commit", "-qam", version);
  git("push", "-q", "origin", `HEAD:${branch}`);
  git("checkout", "-q", "main");
}

before(async () => {
  pg = await openPostgres();
  databaseUrl = await pg.createDatabase();
  ports = { main: await freePort(), stage: await freePort() };
  repo = realpathSync(mkdtempSync(join(tmpdir(), "pipe deploy-")));
  origin = realpathSync(mkdtempSync(join(tmpdir(), "pipe-origin-")));
  execFileSync("git", ["init", "-q", "--bare", origin]);
  const fixture = { name: "fixture", version: "1.0.0" };
  writeFileSync(join(repo, "package.json"), JSON.stringify({ ...fixture, type: "module", scripts: { start: "node server.js" } }));
  writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ ...fixture, lockfileVersion: 3, requires: true, packages: { "": fixture } }));
  writeFileSync(join(repo, ".gitignore"), ".env\n*.log\nnode_modules\n.claude/worktrees\n");
  writeFileSync(join(repo, "server.js"), SERVER);
  writeFileSync(join(repo, "version.txt"), "one");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("remote", "add", "origin", origin);
  git("push", "-q", "-u", "origin", "main", "main:stage");
  writeFileSync(join(repo, ".env"), `PORT=${ports.main}\n`);
});
after(async () => {
  for (const port of Object.values(ports)) {
    const server = serverOn(port);
    if (server) await stopProcess(server.pid);
  }
  for (const path of [repo, origin]) rmSync(path, { recursive: true, force: true });
  await query(`DROP DATABASE IF EXISTS ${STAGE_DATABASE}`);
  await pg.close();
});

test("stage gets its own checkout, database and port, and a repeated deploy replaces the running server", async () => {
  assert.match((await deploy("stage")).stdout, /stage is running/);
  assert.equal(await answer(ports.stage), "one");
  assert.equal(await hasStageDatabase(), true);
  assert.equal(new URL(parseEnv(readFileSync(join(stageRoot(), ".env"), "utf8")).DATABASE_URL!).pathname, `/${STAGE_DATABASE}`);

  publish("two", "stage");
  assert.match((await deploy("stage")).stdout, /Stopped the server of stage/);
  assert.equal(await answer(ports.stage), "two");
  assert.equal(serverOn(ports.main), null);
  assert.equal(readFileSync(join(repo, "version.txt"), "utf8"), "one");
});

test("main is updated from origin/main, and a draft or a foreign server stops the deploy", async () => {
  publish("release", "main");
  writeFileSync(join(repo, "version.txt"), "draft");
  await assert.rejects(deploy("main"), /uncommitted changes/);
  git("checkout", "version.txt");

  const foreign = createServer().listen(ports.main, "127.0.0.1");
  await once(foreign, "listening");
  await assert.rejects(deploy("main"), /is used by process/);
  foreign.close();
  await once(foreign, "close");

  await deploy("main");
  assert.equal(await answer(ports.main), "release");
});

test("a version that does not start is reported with its log", async () => {
  publish("broken", "stage");
  await assert.rejects(deploy("stage"), /did not start.*cannot start/s);
  await assert.rejects(deploy("other"), /Usage/);
  assert.equal(existsSync(stageRoot()), true);
});
