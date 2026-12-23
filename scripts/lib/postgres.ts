import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { DEFAULT_DATABASE_URL } from "../../src/db/default-url.ts";

export function localDatabaseUrl(serverUrl: string, database: string): string {
  const url = new URL(serverUrl);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error(`Temporary databases are created only on a local Postgres, but DATABASE_URL points to ${url.hostname}`);
  }
  url.pathname = `/${database}`;
  return url.href;
}

async function connect(serverUrl: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: localDatabaseUrl(serverUrl, "postgres") });
  try {
    await client.connect();
    return client;
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
}

export async function openServer(serverUrl: string, mainRoot: string): Promise<pg.Client> {
  try {
    return await connect(serverUrl);
  } catch (err) {
    if ((err as { code?: string }).code !== "ECONNREFUSED" || serverUrl !== DEFAULT_DATABASE_URL) throw err;
  }
  if (!existsSync(join(mainRoot, ".pgdata")) && podmanAvailable()) {
    execFileSync("npm", ["run", "db"], { cwd: mainRoot, stdio: "inherit" });
    return connect(serverUrl);
  }
  const logPath = join(mainRoot, ".pgdata.log");
  const log = openSync(logPath, "a");
  const server = spawn(process.execPath, ["--import", "tsx", "scripts/local-db.ts"], {
    cwd: mainRoot,
    detached: true,
    stdio: ["ignore", log, log],
  });
  server.unref();
  console.log(`Postgres was not running, starting it in the background. To stop it: kill ${server.pid}`);
  for (const deadline = Date.now() + 30_000; Date.now() < deadline && server.exitCode === null; await sleep(300)) {
    const client = await connect(serverUrl).catch(() => null);
    if (client) return client;
  }
  throw new Error(`Postgres did not start, see details in ${logPath}`);
}

function podmanAvailable(): boolean {
  try {
    execFileSync("podman", ["info"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
