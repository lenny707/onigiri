import { randomInt, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import pg from "pg";
import { parsePoolConfig, type PoolConfig } from "../src/config/schema.ts";
import { DEFAULT_DATABASE_URL } from "../src/db/default-url.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const PREFIX = "pipe_test_";
const ABANDONED_AFTER_MS = 3_600_000;

export const randomFirstPort = () => randomInt(10_000, 31_000);

export async function openPostgres() {
  const urlOf = (database: string) => Object.assign(new URL(process.env.DATABASE_URL || DEFAULT_DATABASE_URL), { pathname: `/${database}` }).href;
  const { hostname } = new URL(urlOf("postgres"));
  if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) throw new Error(`Tests create databases only on a local Postgres, but DATABASE_URL points to ${hostname}`);
  const client = new pg.Client({ connectionString: urlOf("postgres") });
  await client.connect().catch((err: { code?: string }) => {
    throw err.code === "ECONNREFUSED" ? new Error("Postgres is unavailable. Run `npm run db` (Podman) or `npm run db:local`.") : err;
  });
  const drop = (name: string) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  const existing = await client.query<{ datname: string }>("SELECT datname FROM pg_database");
  for (const { datname } of existing.rows) {
    const created = /^pipe_test_(\d+)_[\da-f]{32}$/.exec(datname)?.[1];
    if (created && Date.now() - Number(created) > ABANDONED_AFTER_MS) await drop(datname);
  }
  const names: string[] = [];
  return {
    async createDatabase(): Promise<string> {
      const name = `${PREFIX}${Date.now()}_${randomUUID().replaceAll("-", "")}`;
      await client.query(`CREATE DATABASE ${name}`);
      names.push(name);
      return urlOf(name);
    },
    async close(): Promise<void> {
      for (const name of names) await drop(name);
      await client.end();
    },
  };
}

export const makeConfig = (patch: Record<string, unknown> = {}): PoolConfig =>
  parsePoolConfig({
    orchestrator: { role: "orchestrator", model: "big", maxSubAgents: 3, maxSpawnRounds: 2 },
    subAgents: { defaultModel: "small" },
    pool: [
      { name: "big", provider: "mock", model: "big", count: 1 },
      { name: "small", provider: "mock", model: "small", count: 3 },
    ],
    queue: { pollIntervalMs: 50, heartbeatMs: 50, staleAfterMs: 400, maxAttempts: 3, retryDelayMs: 10 },
    limits: { maxTurns: 10, maxTokens: 1000 },
    ...patch,
  });
