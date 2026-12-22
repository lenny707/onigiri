import type { FastifyInstance } from "fastify";
import type { DataSource } from "typeorm";
import { createApi } from "./api.ts";
import type { Config } from "./config.ts";
import { createDataSource } from "./db/data-source.ts";
import { AnthropicProvider } from "./llm/anthropic.ts";
import { ClaudeCliProvider } from "./llm/claude-cli.ts";
import { CodexCliProvider } from "./llm/codex-cli.ts";
import { MockProvider } from "./llm/mock.ts";
import { Logger } from "./logger.ts";
import { AgentPool, type PoolDeps } from "./pool.ts";
import { TaskQueue } from "./queue.ts";
import type { Roles } from "./roles.ts";
import { TaskRunner } from "./runner.ts";

export interface App {
  db: DataSource;
  queue: TaskQueue;
  pool: AgentPool;
  api: FastifyInstance;
  stop(): Promise<void>;
}

export async function createApp(opts: {
  config: Config;
  roles: Roles;
  databaseUrl: string;
  providers?: Partial<PoolDeps["providers"]>;
  quiet?: boolean;
}): Promise<App> {
  const { config, roles, databaseUrl } = opts;
  const db = await createDataSource(databaseUrl).initialize();
  const log = new Logger(db, opts.quiet);
  const queue = new TaskQueue(db, config, log);
  const runner = new TaskRunner(queue, config, roles, log);
  const cli = { "claude-cli": new ClaudeCliProvider(), "codex-cli": new CodexCliProvider() };
  const providers = { ...cli, anthropic: new AnthropicProvider(), mock: new MockProvider(), ...opts.providers };
  for (const name of ["claude-cli", "codex-cli"] as const) {
    if (opts.providers?.[name] || !config.pool.some((p) => p.provider === name)) continue;
    const problem = await cli[name].problem();
    if (problem) await log.warn(`${name}.problem`, problem);
  }
  const pool = new AgentPool({ db, databaseUrl, config, queue, runner, log, providers });
  const api = await createApi({ db, config, roles, queue });
  return {
    db,
    queue,
    pool,
    api,
    async stop() {
      await api.close();
      await pool.stop();
      await db.destroy();
    },
  };
}
