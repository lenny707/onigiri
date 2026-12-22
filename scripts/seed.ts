import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { DEFAULT_DATABASE_URL } from "../src/db/data-source.ts";
import { Run } from "../src/db/entities.ts";
import { MockProvider } from "../src/llm/mock.ts";
import { FatalError, type LlmProvider } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles.ts";

const COMPLETED = ["Сравни три способа хранить очередь задач", "Подготовь план запуска внутреннего портала"];
const FAILED = "Собери отчёт из недоступного источника";
const CANCELLED = "Составь обзор рынка за десять лет";
const TIMEOUT_MS = 30_000;

const mock = new MockProvider(0);
const provider: LlmProvider = {
  async complete(request) {
    if (request.messages[0]?.content === FAILED) throw new FatalError("Тестовая ошибка: источник недоступен");
    return mock.complete(request);
  },
};

const config = loadConfig();
const { role, model } = config.orchestrator;
const app = await createApp({
  config,
  roles: loadRoles(config),
  databaseUrl: process.env.DATABASE_URL || DEFAULT_DATABASE_URL,
  providers: { "claude-cli": provider, "codex-cli": provider, anthropic: provider, mock: provider },
  quiet: true,
});
try {
  const runs = app.db.getRepository(Run);
  if ((await runs.count()) > 0) throw new Error("В базе уже есть запуски, тестовые данные добавляются только в пустую базу");

  const cancelled = await app.queue.createRun(CANCELLED, role, model);
  await app.queue.cancelRun(cancelled.runId);
  for (const prompt of [FAILED, ...COMPLETED]) await app.queue.createRun(prompt, role, model);

  await app.pool.start();
  for (const deadline = Date.now() + TIMEOUT_MS; (await runs.countBy({ status: "running" })) > 0; await sleep(50)) {
    if (Date.now() > deadline) throw new Error("Тестовые запуски не завершились вовремя");
  }
  console.log(`Миграции применены, тестовых запусков: ${await runs.count()}`);
} finally {
  await app.stop();
}
