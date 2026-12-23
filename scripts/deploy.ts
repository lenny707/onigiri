import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_DATABASE_URL } from "../src/db/default-url.ts";
import { errorText } from "../src/shared/text.ts";
import { readEnv, writeEnv } from "./lib/env.ts";
import { git, gitSucceeds, mainCheckout } from "./lib/git.ts";
import { isListening } from "./lib/ports.ts";
import { localDatabaseUrl, openServer, withLock } from "./lib/postgres.ts";
import { runsIn, serverOn, stopProcess } from "./lib/processes.ts";

const USAGE = "Usage: npm run deploy -- stage | npm run deploy -- main";
const MAIN_PORT = 3000;
const STAGE_PORT = Number(process.env.STAGE_PORT) || 4000;
const STAGE_DATABASE = process.env.STAGE_DATABASE || "pipe_stage";
const START_TIMEOUT_MS = 60_000;
const SESSION_ENV = new Set(["PORT", "DATABASE_URL", "LLM_PROVIDER", "INSTANCE_ID"]);

type Client = Awaited<ReturnType<typeof openServer>>;
type Target = "main" | "stage";

const mainRoot = mainCheckout();
const stageRoot = join(mainRoot, ".claude", "worktrees", "stage");
const serverUrl = process.env.DATABASE_URL || readEnv(mainRoot).DATABASE_URL || DEFAULT_DATABASE_URL;

async function prepareStage(server: Client): Promise<void> {
  const { rowCount } = await server.query("SELECT 1 FROM pg_database WHERE datname = $1", [STAGE_DATABASE]);
  if (!rowCount) await server.query(`CREATE DATABASE ${STAGE_DATABASE}`);
  if (!existsSync(stageRoot)) {
    const branch = gitSucceeds("show-ref", "--verify", "--quiet", "refs/heads/stage") ? ["stage"] : ["origin/stage"];
    const options = branch[0] === "stage" ? [] : ["--track", "-b", "stage"];
    git("worktree", "add", "--quiet", ...options, stageRoot, ...branch);
  }
  if (!existsSync(join(stageRoot, ".env"))) writeEnv(mainRoot, stageRoot, STAGE_PORT, localDatabaseUrl(serverUrl, STAGE_DATABASE));
}

function requireUpdatable(root: string, branch: string): void {
  const current = git("-C", root, "branch", "--show-current");
  if (current !== branch) throw new Error(`${root} is on "${current}", but ${branch} is expected`);
  if (git("-C", root, "status", "--porcelain")) throw new Error(`${root} has uncommitted changes. It must only receive merged ones: move them to a worktree`);
  if (!gitSucceeds("-C", root, "merge-base", "--is-ancestor", "HEAD", `origin/${branch}`)) throw new Error(`Local ${branch} has commits that are not in origin/${branch}`);
}

async function start(root: string, port: number): Promise<void> {
  const logPath = join(root, "server.log");
  const log = openSync(logPath, "w");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SESSION_ENV.has(name) && !name.startsWith("npm_")));
  const server = spawn("npm", ["start"], { cwd: root, env, detached: true, stdio: ["ignore", log, log] });
  server.unref();
  for (const deadline = Date.now() + START_TIMEOUT_MS; !(await isListening(port)); await sleep(200)) {
    if (server.exitCode !== null || Date.now() > deadline) {
      throw new Error(`The server did not start, see ${logPath}\n${readFileSync(logPath, "utf8").trim().split("\n").slice(-10).join("\n")}`);
    }
  }
}

async function deploy(branch: Target, server: Client): Promise<void> {
  git("fetch", "--quiet", "origin");
  if (branch === "stage") await prepareStage(server);
  const root = branch === "stage" ? stageRoot : mainRoot;
  const port = Number(readEnv(root).PORT) || MAIN_PORT;
  requireUpdatable(root, branch);

  const running = serverOn(port);
  if (running && !runsIn(root, running)) throw new Error(`Port ${port} is used by process ${running.pid} from ${running.directory || "an unknown folder"}, not by ${branch}`);
  if (running) {
    await stopProcess(running.pid);
    console.log(`Stopped the server of ${branch}, its unfinished tasks returned to the queue`);
  }
  const before = git("-C", root, "rev-parse", "--short", "HEAD");
  git("-C", root, "merge", "--quiet", "--ff-only", `origin/${branch}`);
  execFileSync("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" });
  await start(root, port);
  console.log([
    "",
    `${branch} is running: http://127.0.0.1:${port}`,
    `Commit: ${before} → ${git("-C", root, "rev-parse", "--short", "HEAD")}`,
    `Log:    ${join(root, "server.log")}`,
  ].join("\n"));
}

try {
  const [target, ...extra] = process.argv.slice(2);
  if ((target !== "main" && target !== "stage") || extra.length > 0) throw new Error(USAGE);
  const server = await openServer(serverUrl, mainRoot);
  try {
    await withLock(server, `deploy ${mainRoot}`, () => deploy(target, server));
  } finally {
    await server.end();
  }
} catch (err) {
  console.error(errorText(err));
  process.exitCode = 1;
}
