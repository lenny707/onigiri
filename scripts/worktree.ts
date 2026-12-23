import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_DATABASE_URL } from "../src/db/default-url.ts";
import { errorText } from "../src/shared/text.ts";
import { readEnv } from "./lib/env.ts";
import { git, gitSucceeds } from "./lib/git.ts";
import { isListening } from "./lib/ports.ts";
import { localDatabaseUrl, openServer } from "./lib/postgres.ts";

const USAGE = "Usage: npm run wt:new -- <slug> | npm run wt:rm -- <slug> [--force]";
const BASE_BRANCH = "main";
const SLUG = /^[a-z][a-z\d]*(-[a-z\d]+)*$/;
const MAX_SLUG_LENGTH = 40;
const FIRST_PORT = Number(process.env.WORKTREE_FIRST_PORT) || 3100;
const LAST_PORT = FIRST_PORT + 899;
const OWN_KEYS = /^\s*(?:export\s+)?(?:PORT|DATABASE_URL)\s*=/;

const mainRoot = dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
const worktreesDir = join(mainRoot, ".claude", "worktrees");
const serverUrl = process.env.DATABASE_URL || readEnv(mainRoot).DATABASE_URL || DEFAULT_DATABASE_URL;

function describe(slug: string) {
  if (!SLUG.test(slug) || slug.length > MAX_SLUG_LENGTH) {
    throw new Error(`The name "${slug}" is not valid: use Latin words joined by hyphens, up to ${MAX_SLUG_LENGTH} characters, for example run-search`);
  }
  const database = `pipe_wt_${slug.replaceAll("-", "_")}`;
  return { path: join(worktreesDir, slug), branch: `feature/${slug}`, database, databaseUrl: localDatabaseUrl(serverUrl, database) };
}

function assignedPort(path: string): number | null {
  return Number(readEnv(path).PORT) || null;
}

async function choosePort(): Promise<number> {
  const taken = new Set(existsSync(worktreesDir) ? readdirSync(worktreesDir).map((name) => assignedPort(join(worktreesDir, name))) : []);
  for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
    if (!taken.has(port) && !(await isListening(port))) return port;
  }
  throw new Error(`No free ports in the range ${FIRST_PORT}–${LAST_PORT}`);
}

function writeEnv(path: string, port: number, databaseUrl: string): void {
  const source = join(mainRoot, ".env");
  const inherited = existsSync(source) ? readFileSync(source, "utf8").split("\n").filter((line) => !OWN_KEYS.test(line)) : [];
  const own = [`PORT=${port}`, `DATABASE_URL=${databaseUrl}`];
  writeFileSync(join(path, ".env"), `${[...own, ...inherited].join("\n").trimEnd()}\n`, { mode: 0o600 });
}

async function create(slug: string): Promise<void> {
  const { path, branch, database, databaseUrl } = describe(slug);
  if (existsSync(path)) throw new Error(`Worktree already exists: ${path}`);
  if (gitSucceeds("show-ref", "--verify", "--quiet", `refs/heads/${branch}`)) throw new Error(`Branch ${branch} already exists`);
  if (git("-C", mainRoot, "status", "--porcelain")) {
    console.warn(`Warning: the main checkout has uncommitted changes, they will not be in the worktree (it is based on ${BASE_BRANCH}).`);
  }

  const undo: (() => unknown)[] = [];
  const server = await openServer(serverUrl, mainRoot);
  try {
    await server.query(`CREATE DATABASE ${database}`);
    undo.push(() => server.query(`DROP DATABASE ${database} WITH (FORCE)`));
    git("worktree", "add", "--quiet", "-b", branch, path, BASE_BRANCH);
    undo.push(() => {
      git("worktree", "remove", "--force", path);
      git("branch", "-D", branch);
    });
    const port = await choosePort();
    writeEnv(path, port, databaseUrl);
    const env = { ...process.env, DATABASE_URL: databaseUrl };
    execFileSync("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: path, env, stdio: "inherit" });
    execFileSync("npm", ["run", "db:seed"], { cwd: path, env, stdio: "inherit" });
    console.log(
      [
        "",
        "Worktree is ready.",
        `Folder:   ${path}`,
        `Branch:   ${branch}`,
        `Database: ${database}`,
        `Address:  http://127.0.0.1:${port}`,
        `Start:    cd "${path}" && npm run start:mock`,
      ].join("\n"),
    );
  } catch (err) {
    console.error("Failed, removing what was created…");
    for (const step of undo.reverse()) {
      try {
        await step();
      } catch (undoError) {
        console.error(errorText(undoError));
      }
    }
    throw err;
  } finally {
    await server.end();
  }
}

async function remove(slug: string, force: boolean): Promise<void> {
  const { path, branch, database } = describe(slug);
  const exists = existsSync(path);
  if (exists) {
    const target = realpathSync(path);
    if (`${realpathSync(process.cwd())}${sep}`.startsWith(`${target}${sep}`)) {
      throw new Error(`A worktree cannot be removed from inside it. Run the command from ${mainRoot}`);
    }
    const port = assignedPort(path);
    if (port && (await isListening(port))) throw new Error(`The server of this worktree is still running on port ${port}, stop it first`);
    if (!force && git("-C", path, "status", "--porcelain")) {
      throw new Error("The worktree has uncommitted changes. Commit them, or delete it together with them: --force");
    }
  }

  const server = await openServer(serverUrl, mainRoot);
  try {
    await server.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  } finally {
    await server.end();
  }
  if (exists) git("worktree", "remove", "--force", path);
  git("worktree", "prune");
  console.log(`Removed worktree ${path} and database ${database}`);

  if (!gitSucceeds("show-ref", "--verify", "--quiet", `refs/heads/${branch}`)) return;
  if (gitSucceeds("merge-base", "--is-ancestor", branch, BASE_BRANCH)) {
    git("branch", "-D", branch);
    console.log(`Branch ${branch} is merged into ${BASE_BRANCH} and has been deleted`);
  } else {
    console.log(`Branch ${branch} is not merged into ${BASE_BRANCH}, keeping it`);
  }
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { force: { type: "boolean", default: false } } });
  const [command, slug, ...extra] = positionals;
  if (!slug || extra.length > 0) throw new Error(USAGE);
  if (command === "new") await create(slug);
  else if (command === "rm") await remove(slug, values.force);
  else throw new Error(USAGE);
} catch (err) {
  console.error(errorText(err));
  process.exitCode = 1;
}
