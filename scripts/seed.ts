import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../src/app.ts";
import { DEFAULT_DATABASE_URL } from "../src/db/data-source.ts";
import { Run } from "../src/db/entities.ts";
import { MockProvider } from "../src/llm/mock.ts";
import { FatalError, type LlmProvider } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles/roles.ts";

const COMPLETED = ["Compare three ways to store a task queue", "Prepare a launch plan for an internal portal"];
const FAILED = "Build a report from an unavailable source";
const CANCELLED = "Write a ten-year market overview";
const TIMEOUT_MS = 30_000;

const mock = new MockProvider(0);
const provider: LlmProvider = {
  async complete(request) {
    if (request.messages[0]?.content === FAILED) throw new FatalError("Test error: the source is unavailable");
    return mock.complete(request);
  },
};

const app = await createApp({
  roles: loadRoles(),
  databaseUrl: process.env.DATABASE_URL || DEFAULT_DATABASE_URL,
  providers: { "claude-cli": provider, "codex-cli": provider, anthropic: provider, mock: provider },
  quiet: true,
});
const { role, model } = app.configs.current.config.orchestrator;
try {
  const runs = app.db.getRepository(Run);
  if ((await runs.count()) > 0) throw new Error("The database already has runs, test data is added only to an empty database");

  const cancelled = await app.queue.createRun(CANCELLED, role, model);
  await app.queue.cancelRun(cancelled.runId);
  for (const prompt of [FAILED, ...COMPLETED]) await app.queue.createRun(prompt, role, model);

  await app.pool.start();
  for (const deadline = Date.now() + TIMEOUT_MS; (await runs.countBy({ status: "running" })) > 0; await sleep(50)) {
    if (Date.now() > deadline) throw new Error("Test runs did not finish in time");
  }
  console.log(`Migrations applied, test runs: ${await runs.count()}`);
} finally {
  await app.stop();
}
