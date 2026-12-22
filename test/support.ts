import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { parseConfig, type Config } from "../src/config.ts";

/** Временный Postgres на свободном порту. Каждый тест берёт себе отдельную базу. */
export async function startPostgres() {
  const dir = mkdtempSync(join(tmpdir(), "pipe-test-"));
  const port = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const free = (server.address() as AddressInfo).port;
      server.close(() => resolve(free));
    });
  });
  const pg = new EmbeddedPostgres({
    databaseDir: join(dir, "data"), user: "pipe", password: "pipe", port, persistent: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {},
  });
  await pg.initialise();
  await pg.start();
  return {
    async createDatabase(): Promise<string> {
      const name = `t_${randomUUID().replaceAll("-", "")}`;
      await pg.createDatabase(name);
      return `postgres://pipe:pipe@127.0.0.1:${port}/${name}`;
    },
    async stop(): Promise<void> {
      await pg.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const makeConfig = (patch: Record<string, unknown> = {}): Config =>
  parseConfig({
    server: { host: "127.0.0.1", port: 0 },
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
