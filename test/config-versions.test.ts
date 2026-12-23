import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { parsePoolConfig } from "../src/config/schema.ts";
import { createDataSource } from "../src/db/data-source.ts";
import { ConfigVersion, Run, Task } from "../src/db/entities.ts";
import { TwoModels1798012800000 } from "../src/db/migrations/1798012800000-TwoModels.ts";
import { agentIds, apps, createRun, databaseUrl, edit, finished, isOrchestrator, newDatabase, results, say, spawn, start, until } from "./harness.ts";
import { makeConfig } from "./support.ts";

test("a session runs on its pinned config version, a new one on the changed version", async () => {
  await newDatabase();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const seen: [string, string | undefined][] = [];
  const app = await start(async (req) => {
    seen.push([req.agent.model, req.agent.effort]);
    if (!isOrchestrator(req)) {
      await gate;
      return say("part");
    }
    return results(req).length ? say("conclusion") : spawn(1);
  });
  const old = await createRun(app);
  await until(async () => (await app.db.getRepository(Task).findOneByOrFail({ id: old.taskId })).status === "waiting", "pause");

  const saved = await edit(app, {
    orchestrator: { ...app.configs.current.config.orchestrator, model: "bigger", effort: "high" },
  });
  assert.deepEqual(saved.json(), { version: 2 });
  release();
  assert.equal((await finished(app, old.runId)).status, "completed");
  assert.equal((await finished(app, old.runId)).configVersion, 1);
  assert.deepEqual(seen, [["big", undefined], ["small", undefined], ["big", undefined]]);

  const next = await finished(app, (await createRun(app)).runId);
  assert.equal(next.configVersion, 2);
  assert.equal(next.status, "completed");
  assert.deepEqual(seen[3], ["bigger", "high"]);
});

test("the delay before a retry comes from the pinned version", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  await createRun(app);
  await edit(app, { queue: { ...app.configs.current.config.queue, retryDelayMs: 60_000 } });
  await createRun(app);
  for (const version of [1, 2]) await app.queue.fail((await app.queue.claim("agent", "orchestrator", version))!, "failure", true);
  await sleep(50);
  assert.ok(await app.queue.claim("agent", "orchestrator", 1));
  assert.equal(await app.queue.claim("agent", "orchestrator", 2), null);
});

test("editing the pool does not change the number, models or providers of agents of a running session", async () => {
  await newDatabase();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const app = await start(async (req) => {
    if (!isOrchestrator(req)) {
      await sleep(300);
      return say("part");
    }
    if (results(req).length) return say("conclusion");
    await gate;
    return spawn(3);
  });
  const { runId, taskId } = await createRun(app);
  await until(async () => (await app.db.getRepository(Task).findOneByOrFail({ id: taskId })).status === "running", "the orchestrator is running");
  assert.equal((await edit(app, { subAgents: { provider: "codex-cli", model: "other", maxParallel: 1 } })).statusCode, 200);
  const both = ["orchestrator@v1-1", "orchestrator@v2-1", "sub-agent@v1-1", "sub-agent@v1-2", "sub-agent@v1-3", "sub-agent@v2-1"];
  await until(async () => (await agentIds(app)).join() === both.join(), "each version has its own agents");
  release();
  await until(async () => (await app.db.getRepository(Task).countBy({ parentId: taskId, status: "running" })) === 3, "three sub-agents at once");
  const tasks = await app.db.getRepository(Task).findBy({ runId });
  assert.deepEqual(tasks.map((t) => t.model).sort(), ["big", "small", "small", "small"]);
  assert.ok(tasks.every((t) => t.agentId === null || t.agentId.includes("@v1-")), "only agents of the pinned version work");
  assert.equal((await finished(app, runId)).status, "completed");
  await until(async () => (await agentIds(app)).join() === "orchestrator@v2-1,sub-agent@v2-1", "agents of the old version are stopped");
});

test("lease timings come from the pinned version", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  const slow = await createRun(app);
  await edit(app, { queue: { ...app.configs.current.config.queue, heartbeatMs: 10, staleAfterMs: 30 } });
  const fast = await createRun(app);
  for (const version of [1, 2]) assert.ok(await app.queue.claim("agent", "orchestrator", version));
  await app.db.query("UPDATE tasks SET heartbeat_at = now() - interval '200 milliseconds'");
  await app.queue.reapStale();
  const statusOf = async (id: string) => (await app.db.getRepository(Task).findOneByOrFail({ id })).status;
  assert.deepEqual([await statusOf(slow.taskId), await statusOf(fast.taskId)], ["running", "queued"]);
});

test("API: saving the config validates the data and does not overwrite another edit", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  const delay = (retryDelayMs: number) => ({ queue: { ...app.configs.current.config.queue, retryDelayMs } });
  assert.equal((await edit(app, delay(-1))).statusCode, 400);
  assert.equal((await edit(app, { subAgents: { provider: "anthropic", model: "small", maxParallel: 1 } })).statusCode, 400);
  assert.equal((await edit(app, { server: { host: "0.0.0.0", port: 1 } })).statusCode, 400);
  assert.match((await edit(app, { orchestrator: { ...app.configs.current.config.orchestrator, role: "analyst" } })).json().error, /no role "analyst" with the tool spawn_agents/);
  assert.match((await edit(app, { queue: { ...app.configs.current.config.queue, staleAfterMs: 100 } })).json().error, /at least three times/);
  assert.deepEqual((await edit(app, {})).json(), { version: 1 }, "no new version without changes");

  const answers = await Promise.all([5, 6, 7].map((n) => edit(app, delay(n), 1)));
  assert.deepEqual(answers.map((r) => r.statusCode).sort((a, b) => a - b), [200, 409, 409]);
  const versions = (await app.api.inject("/api/config/versions")).json();
  assert.deepEqual(versions.map((v: any) => [v.version, v.runs]), [[2, 0], [1, 0]]);
  assert.equal((await app.api.inject("/api/config/versions/1")).json().config.queue.retryDelayMs, 10);
  assert.equal((await app.api.inject("/api/config/versions/9")).statusCode, 404);
  assert.equal((await app.api.inject("/api/config")).json().version, 2);
});

test("versions are stored in the database and survive a restart, the initial config is only for an empty database", async () => {
  await newDatabase();
  const first = await start(() => say("conclusion"), makeConfig(), { pool: false });
  await edit(first, { queue: { ...first.configs.current.config.queue, retryDelayMs: 5 } });
  await first.db.query("INSERT INTO runs (prompt) VALUES ('before the update')");
  await apps.splice(0)[0]!.stop();
  const second = await start(() => say("conclusion"), makeConfig({ queue: { ...first.configs.current.config.queue, retryDelayMs: 7 } }), { pool: false });
  assert.deepEqual([second.configs.current.version, second.configs.current.config.queue.retryDelayMs], [2, 5]);
  assert.equal((await second.db.getRepository(Run).findOneByOrFail({ prompt: "before the update" })).configVersion, 2);
});

test("an edit on one server reaches the other", async () => {
  await newDatabase();
  const a = await start(() => say("conclusion"));
  process.env.INSTANCE_ID = "second";
  const b = await start(() => say("conclusion")).finally(() => delete process.env.INSTANCE_ID);
  await edit(a, { queue: { ...a.configs.current.config.queue, retryDelayMs: 5 } });
  await until(async () => b.configs.current.version === 2, "the version on the second server");
});

test("old config versions with model groups are converted, unfinished tasks move to the new models", async () => {
  await newDatabase();
  const db = await createDataSource(databaseUrl).initialize();
  const old = {
    orchestrator: { role: "orchestrator", model: "astra", maxSubAgents: 200, maxSpawnRounds: 2 },
    subAgents: { defaultModel: "sonnet" },
    pool: [
      { name: "a", provider: "codex-cli", model: "astra", count: 1, effort: "high", fallbacks: false, subAgentModel: "sol" },
      { name: "b", provider: "anthropic", model: "sol", count: 2, fallbacks: true },
      { name: "c", provider: "claude-cli", model: "sonnet", count: 3, fallbacks: false },
    ],
    queue: { pollIntervalMs: 50, heartbeatMs: 50, staleAfterMs: 400, maxAttempts: 3, retryDelayMs: 10 },
    limits: { maxTurns: 10, maxTokens: 1000 },
  };
  const direct = { ...old, orchestrator: { ...old.orchestrator, model: "sonnet", maxSubAgents: 4 } };
  await db.query("INSERT INTO config_versions (version, config) VALUES (1, $1), (2, $2)", [JSON.stringify(old), JSON.stringify(direct)]);
  await db.query("WITH r AS (INSERT INTO runs (prompt, config_version) VALUES ('old', 1) RETURNING id) INSERT INTO tasks (run_id, role, model, title, prompt, status) SELECT id, 'orchestrator', 'removed', status, 'p', status FROM r, unnest(ARRAY['queued', 'completed']) AS status");
  const runner = db.createQueryRunner();
  await new TwoModels1798012800000().up(runner);
  await runner.release();

  const configs = (await db.getRepository(ConfigVersion).find({ order: { version: "ASC" } })).map((v) => parsePoolConfig(v.config));
  assert.deepEqual(configs[0]!.orchestrator, { role: "orchestrator", provider: "codex-cli", model: "astra", effort: "high", maxSpawnRounds: 2 });
  assert.deepEqual(configs[0]!.subAgents, { provider: "claude-cli", model: "sol", maxParallel: 100 });
  assert.deepEqual(configs[1]!.subAgents, { provider: "claude-cli", model: "sonnet", maxParallel: 4 });
  const tasks = await db.getRepository(Task).find({ order: { title: "ASC" } });
  assert.deepEqual(tasks.map((t) => [t.title, t.model]), [["completed", "removed"], ["queued", "astra"]]);
  await db.destroy();
});
