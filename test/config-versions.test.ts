import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { Run, Task } from "../src/db/entities.ts";
import { agentIds, apps, createRun, edit, finished, isOrchestrator, newDatabase, results, say, spawn, start, until } from "./harness.ts";
import { makeConfig } from "./support.ts";

test("a subAgentModel outside the pool is rejected at startup", () => {
  const pool = [
    { name: "big", provider: "mock", model: "big", count: 1, subAgentModel: "missing" },
    { name: "small", provider: "mock", model: "small", count: 1 },
  ];
  assert.throws(() => makeConfig({ pool }), (err: z.ZodError) => /subAgentModel "missing" is not in pool/.test(z.prettifyError(err)));
});

test("a session runs on its pinned config version, a new one on the changed version", async () => {
  await newDatabase();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const seen: [string, string | undefined, number][] = [];
  const app = await start(async (req) => {
    seen.push([req.agent.model, req.agent.effort, req.maxTokens]);
    if (!isOrchestrator(req)) {
      await gate;
      return say("part");
    }
    return results(req).length ? say("conclusion") : spawn(1);
  });
  const old = await createRun(app);
  await until(async () => (await app.db.getRepository(Task).findOneByOrFail({ id: old.taskId })).status === "waiting", "pause");

  const saved = await edit(app, {
    limits: { maxTurns: 1, maxTokens: 777 },
    pool: [{ name: "big", provider: "mock", model: "big", count: 1, effort: "high" }, { name: "small", provider: "mock", model: "small", count: 3 }],
  });
  assert.deepEqual(saved.json(), { version: 2 });
  release();
  assert.equal((await finished(app, old.runId)).status, "completed");
  assert.equal((await finished(app, old.runId)).configVersion, 1);
  assert.deepEqual(seen, [["big", undefined, 1000], ["small", undefined, 1000], ["big", undefined, 1000]]);

  const next = await finished(app, (await createRun(app)).runId);
  assert.equal(next.configVersion, 2);
  assert.match(next.error!, /Turn limit exceeded: 1/);
  assert.deepEqual(seen[3], ["big", "high", 777]);
});

test("the number of retries comes from the pinned version", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  await createRun(app);
  await edit(app, { queue: { ...app.configs.current.config.queue, maxAttempts: 1 } });
  await createRun(app);
  const outcomes = [];
  for (const version of [1, 2]) outcomes.push(await app.queue.fail((await app.queue.claim("agent", "big", version))!, "failure", true));
  assert.deepEqual(outcomes, ["retry", "failed"]);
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
  const pool = [{ name: "big", provider: "anthropic", model: "big", count: 1 }];
  assert.equal((await edit(app, { pool, subAgents: { defaultModel: "big" } })).statusCode, 200);
  const both = ["big@v1-1", "big@v2-1", "small@v1-1", "small@v1-2", "small@v1-3"];
  await until(async () => (await agentIds(app)).join() === both.join(), "each version has its own agents");
  release();
  await until(async () => (await app.db.getRepository(Task).countBy({ parentId: taskId, status: "running" })) === 3, "three sub-agents at once");
  const tasks = await app.db.getRepository(Task).findBy({ runId });
  assert.ok(tasks.every((t) => t.agentId === null || t.agentId.includes("@v1-")), "only agents of the pinned version work");
  assert.equal((await finished(app, runId)).status, "completed");
  await until(async () => (await agentIds(app)).join() === "big@v2-1", "agents of the old version are stopped");
});

test("lease timings come from the pinned version", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  const slow = await createRun(app);
  await edit(app, { queue: { ...app.configs.current.config.queue, heartbeatMs: 10, staleAfterMs: 30 } });
  const fast = await createRun(app);
  for (const version of [1, 2]) assert.ok(await app.queue.claim("agent", "big", version));
  await app.db.query("UPDATE tasks SET heartbeat_at = now() - interval '200 milliseconds'");
  await app.queue.reapStale();
  const statusOf = async (id: string) => (await app.db.getRepository(Task).findOneByOrFail({ id })).status;
  assert.deepEqual([await statusOf(slow.taskId), await statusOf(fast.taskId)], ["running", "queued"]);
});

test("API: saving the config validates the data and does not overwrite another edit", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  const limits = (maxTurns: number) => ({ limits: { maxTurns, maxTokens: 1000 } });
  assert.equal((await edit(app, limits(0))).statusCode, 400);
  assert.equal((await edit(app, { subAgents: { defaultModel: "missing" } })).statusCode, 400);
  assert.equal((await edit(app, { server: { host: "0.0.0.0", port: 1 } })).statusCode, 400);
  assert.match((await edit(app, { orchestrator: { ...app.configs.current.config.orchestrator, role: "missing" } })).json().error, /There is no orchestrator role/);
  assert.deepEqual((await edit(app, {})).json(), { version: 1 }, "no new version without changes");

  const answers = await Promise.all([5, 6, 7].map((n) => edit(app, limits(n), 1)));
  assert.deepEqual(answers.map((r) => r.statusCode).sort((a, b) => a - b), [200, 409, 409]);
  const versions = (await app.api.inject("/api/config/versions")).json();
  assert.deepEqual(versions.map((v: any) => [v.version, v.runs]), [[2, 0], [1, 0]]);
  assert.equal((await app.api.inject("/api/config/versions/1")).json().config.limits.maxTurns, 10);
  assert.equal((await app.api.inject("/api/config/versions/9")).statusCode, 404);
  assert.equal((await app.api.inject("/api/config")).json().version, 2);
});

test("versions are stored in the database and survive a restart, the initial config is only for an empty database", async () => {
  await newDatabase();
  const first = await start(() => say("conclusion"), makeConfig(), { pool: false });
  await edit(first, { limits: { maxTurns: 5, maxTokens: 1000 } });
  await first.db.query("INSERT INTO runs (prompt) VALUES ('before the update')");
  await apps.splice(0)[0]!.stop();
  const second = await start(() => say("conclusion"), makeConfig({ limits: { maxTurns: 7, maxTokens: 1000 } }), { pool: false });
  assert.deepEqual([second.configs.current.version, second.configs.current.config.limits.maxTurns], [2, 5]);
  assert.equal((await second.db.getRepository(Run).findOneByOrFail({ prompt: "before the update" })).configVersion, 2);
});

test("an edit on one server reaches the other", async () => {
  await newDatabase();
  const a = await start(() => say("conclusion"));
  process.env.INSTANCE_ID = "second";
  const b = await start(() => say("conclusion")).finally(() => delete process.env.INSTANCE_ID);
  await edit(a, { limits: { maxTurns: 5, maxTokens: 1000 } });
  await until(async () => b.configs.current.version === 2, "the version on the second server");
});
