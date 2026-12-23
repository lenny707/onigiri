import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_DATABASE_URL } from "../src/db/default-url.ts";
import { errorText } from "../src/shared/text.ts";
import { readEnv, writeEnv } from "./lib/env.ts";
import { git, gitSucceeds, mainCheckout } from "./lib/git.ts";
import { copyNewerJournals } from "./lib/journals.mjs";
import { isListening } from "./lib/ports.ts";
import { dropUnusedDatabase, localDatabaseUrl, openServer, withLock } from "./lib/postgres.ts";

const USAGE = "Usage: npm run wt:new -- [<type>/]<slug> | npm run wt:rm -- [<type>/]<slug> [--force]";
const BASE_BRANCH = "origin/stage";
const RESERVED = ["main", "stage"];
const BRANCH_TYPES = ["feature", "fix", "harness", "docs", "refactor"];
const DEFAULT_TYPE = "feature";
const SLUG = /^[a-z][a-z\d]*(-[a-z\d]+)*$/;
const MAX_SLUG_LENGTH = 40;
const FIRST_PORT = Number(process.env.WORKTREE_FIRST_PORT) || 5001;
const LAST_PORT = FIRST_PORT + 898;

const mainRoot = mainCheckout();
const worktreesDir = join(mainRoot, ".claude", "worktrees");
const serverUrl = process.env.DATABASE_URL || readEnv(mainRoot).DATABASE_URL || DEFAULT_DATABASE_URL;

function describe(name: string) {
  const separator = name.indexOf("/");
  const type = separator < 0 ? null : name.slice(0, separator);
  const slug = name.slice(separator + 1);
  if (type !== null && !BRANCH_TYPES.includes(type)) {
    throw new Error(`The branch type "${type}" is not valid: use one of ${BRANCH_TYPES.join(", ")}`);
  }
  if (!SLUG.test(slug) || slug.length > MAX_SLUG_LENGTH) {
    throw new Error(`The name "${slug}" is not valid: use Latin words joined by hyphens, up to ${MAX_SLUG_LENGTH} characters, for example run-search`);
  }
  if (RESERVED.includes(slug)) throw new Error(`"${slug}" is a permanent checkout, use npm run deploy -- ${slug}`);
  const database = `pipe_wt_${slug.replaceAll("-", "_")}`;
  return { type, slug, path: join(worktreesDir, slug), database, databaseUrl: localDatabaseUrl(serverUrl, database) };
}

function branchesOf(slug: string): string[] {
  return BRANCH_TYPES.map((type) => `${type}/${slug}`).filter((branch) => gitSucceeds("show-ref", "--verify", "--quiet", `refs/heads/${branch}`));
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

async function create(name: string): Promise<void> {
  const { type, slug, path, database, databaseUrl } = describe(name);
  git("fetch", "--quiet", "origin");
  const branch = `${type ?? DEFAULT_TYPE}/${slug}`;
  if (existsSync(path)) throw new Error(`Worktree already exists: ${path}`);
  const [taken] = branchesOf(slug);
  if (taken) throw new Error(`Branch ${taken} already exists`);
  if (git("-C", mainRoot, "status", "--porcelain")) {
    console.warn(`Warning: the main checkout has uncommitted changes, they will not be in the worktree (it is based on ${BASE_BRANCH}).`);
  }

  const undo: (() => unknown)[] = [];
  const server = await openServer(serverUrl, mainRoot);
  try {
    await server.query(`CREATE DATABASE ${database}`);
    undo.push(() => server.query(`DROP DATABASE ${database} WITH (FORCE)`));
    git("worktree", "add", "--quiet", "--no-track", "-b", branch, path, BASE_BRANCH);
    undo.push(() => {
      git("worktree", "remove", "--force", path);
      git("branch", "-D", branch);
    });
    const port = await withLock(server, mainRoot, async () => {
      const free = await choosePort();
      writeEnv(mainRoot, path, free, databaseUrl);
      return free;
    });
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

async function remove(name: string, force: boolean): Promise<void> {
  const { type, slug, path, database } = describe(name);
  const found = branchesOf(slug);
  if (type && found.length > 0 && !found.includes(`${type}/${slug}`)) {
    throw new Error(`There is no branch ${type}/${slug}, but there is ${found.join(", ")}`);
  }
  const branches = type ? found.filter((branch) => branch === `${type}/${slug}`) : found;
  const exists = existsSync(path);
  if (exists) {
    const target = realpathSync(path);
    if (`${realpathSync(process.cwd())}${sep}`.startsWith(`${target}${sep}`)) {
      throw new Error(`A worktree cannot be removed from inside it. Run the command from ${mainRoot}`);
    }
    if (!force && git("-C", path, "status", "--porcelain")) {
      throw new Error("The worktree has uncommitted changes. Commit them, or delete it together with them: --force");
    }
  }

  const journals = copyNewerJournals(join(path, ".claude", "sessions"), join(mainRoot, ".claude", "sessions"));
  for (const journal of journals) console.log(`Session journal copied to ${journal}`);

  const server = await openServer(serverUrl, mainRoot);
  try {
    await dropUnusedDatabase(server, database);
  } finally {
    await server.end();
  }
  if (exists) git("worktree", "remove", "--force", path);
  git("worktree", "prune");
  console.log(`Removed worktree ${path} and database ${database}`);

  if (!gitSucceeds("fetch", "--quiet", "--prune", "origin")) console.warn(`Warning: git fetch failed, ${BASE_BRANCH} may be outdated`);
  for (const branch of branches) {
    if (gitSucceeds("merge-base", "--is-ancestor", branch, BASE_BRANCH)) {
      git("branch", "-D", branch);
      console.log(`Branch ${branch} is merged into ${BASE_BRANCH} and has been deleted`);
    } else {
      console.log(`Branch ${branch} is not merged into ${BASE_BRANCH}, keeping it`);
    }
  }
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { force: { type: "boolean", default: false } } });
  const [command, name, ...extra] = positionals;
  if (!name || extra.length > 0) throw new Error(USAGE);
  if (command === "new") await create(name);
  else if (command === "rm") await remove(name, values.force);
  else throw new Error(USAGE);
} catch (err) {
  console.error(errorText(err));
  process.exitCode = 1;
}
