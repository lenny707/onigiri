import type { FastifyInstance } from "fastify";
import type { DataSource } from "typeorm";
import { createApi } from "./http/server.ts";
import { ConfigStore } from "./config/store.ts";
import { PROVIDERS, type PoolConfig } from "./config/schema.ts";
import { createDataSource } from "./db/data-source.ts";
import { CLAUDE_MODELS, ClaudeCliProvider } from "./llm/claude-cli.ts";
import { CODEX_MODELS, CodexCliProvider } from "./llm/codex-cli.ts";
import { MockProvider } from "./llm/mock.ts";
import { Logger } from "./log/logger.ts";
import { errorText } from "./shared/text.ts";
import { AgentPool, type PoolDeps } from "./agents/pool.ts";
import { TaskQueue } from "./queue/queue.ts";
import { checkRoles, type Roles } from "./roles/roles.ts";
import { TaskRunner } from "./agents/runner.ts";

export interface App {
  db: DataSource;
  configs: ConfigStore;
  queue: TaskQueue;
  pool: AgentPool;
  api: FastifyInstance;
  stop(): Promise<void>;
}

export async function createApp(opts: {
  initialConfig?: PoolConfig;
  roles: Roles;
  databaseUrl: string;
  providers?: Partial<PoolDeps["providers"]>;
  mock?: boolean;
  quiet?: boolean;
}): Promise<App> {
  const { roles, databaseUrl, mock = false } = opts;
  const db = await createDataSource(databaseUrl).initialize();
  const log = new Logger(db, opts.quiet);
  const configs = new ConfigStore(db);
  await configs.init(opts.initialConfig);
  try {
    checkRoles(configs.current.config, roles);
  } catch (err) {
    await log.warn("config.roles", errorText(err));
  }
  const queue = new TaskQueue(db, configs, log);
  const runner = new TaskRunner(queue, roles, log);
  const cli = { "claude-cli": new ClaudeCliProvider(), "codex-cli": new CodexCliProvider() };
  const stub = new MockProvider();
  const providers = {
    ...(mock ? { "claude-cli": stub, "codex-cli": stub } : cli),
    ...opts.providers,
  };
  const checked = new Set<string>();
  const checkProviders = async ({ orchestrator, subAgents }: PoolConfig) => {
    for (const name of PROVIDERS) {
      if (mock || opts.providers?.[name] || checked.has(name) || ![orchestrator.provider, subAgents.provider].includes(name)) continue;
      checked.add(name);
      const problem = await cli[name].problem();
      if (problem) await log.warn(`${name}.problem`, problem);
    }
  };
  const listModels = async () => ({
    "claude-cli": mock ? CLAUDE_MODELS : await cli["claude-cli"].models(),
    "codex-cli": mock ? CODEX_MODELS : await cli["codex-cli"].models(),
  });
  await checkProviders(configs.current.config);
  const pool = new AgentPool({ db, databaseUrl, configs, queue, runner, log, providers });
  const api = await createApi({ db, configs, roles, queue, mock, listModels, onConfigSaved: checkProviders });
  return {
    db,
    configs,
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
