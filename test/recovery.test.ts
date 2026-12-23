import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Run, Task } from "../src/db/entities.ts";
import { apps, createRun, edit, finished, isOrchestrator, newDatabase, results, say, spawn, start, until, type Script } from "./harness.ts";
import { makeConfig } from "./support.ts";

test("cancellation stops both the queue and running agents", async () => {
  await newDatabase();
  const app = await start(async (req) => {
    if (isOrchestrator(req)) return spawn(3);
    await sleep(300);
    return say("late");
  });
  const { runId, taskId } = await createRun(app);
  await until(async () => (await app.db.getRepository(Task).countBy({ parentId: taskId, status: "running" })) > 0, "sub-agents running");
  assert.equal(await app.queue.cancelRun(runId), true);
  assert.equal(await app.queue.cancelRun(runId), false);
  await sleep(500);
  assert.equal(await app.db.getRepository(Task).countBy({ runId, status: "cancelled" }), 4);
  assert.equal((await app.db.getRepository(Run).findOneByOrFail({ id: runId })).status, "cancelled");
});

test("the task of a dead agent returns to the queue, and its late write is rejected", async () => {
  await newDatabase();
  const app = await start(() => say("conclusion"), makeConfig(), { pool: false });
  const { runId } = await createRun(app);
  const dead = (await app.queue.claim("dead", "big"))!;
  await sleep(450);
  await app.pool.start();
  assert.equal((await finished(app, runId)).output, "conclusion");
  assert.equal(await app.queue.heartbeat(dead), false);
  assert.equal(await app.queue.fail(dead, "late", false), "lost");
});

test("a paused session survives a server restart and a config edit", async () => {
  await newDatabase();
  const toolsSeen: string[] = [];
  const script: Script = async (req) => {
    if (!isOrchestrator(req)) {
      await sleep(100);
      return say("part");
    }
    toolsSeen.push(JSON.stringify(req.tools));
    return results(req).length ? say("conclusion") : spawn(3);
  };
  const first = await start(script);
  const { runId, taskId } = await createRun(first);
  await until(async () => (await first.db.getRepository(Task).findOneByOrFail({ id: taskId })).status === "waiting", "pause");
  await edit(first, { orchestrator: { role: "orchestrator", model: "big", maxSubAgents: 1, maxSpawnRounds: 1 } });
  await apps.splice(apps.indexOf(first), 1)[0]!.stop();

  const second = await start(script);
  assert.equal(second.configs.current.version, 2);
  assert.equal((await finished(second, runId)).output, "conclusion");
  assert.equal(toolsSeen[0], toolsSeen[1]);
});

test("two servers on one database execute each task exactly once", async () => {
  await newDatabase();
  const done = new Map<string, number>();
  const script: Script = async (req) => {
    if (isOrchestrator(req)) return results(req).length ? say("conclusion") : spawn(3);
    await sleep(5);
    return say("part");
  };
  const a = await start(script);
  process.env.INSTANCE_ID = "second";
  const b = await start(script).finally(() => delete process.env.INSTANCE_ID);
  const runs = await Promise.all(Array.from({ length: 12 }, () => createRun(a)));
  for (const { runId } of runs) assert.equal((await finished(b, runId)).status, "completed");
  const tasks = await a.db.getRepository(Task).find();
  assert.equal(tasks.length, 48);
  for (const t of tasks) done.set(t.status, (done.get(t.status) ?? 0) + 1);
  assert.deepEqual([...done], [["completed", 48]]);
  assert.equal(tasks.reduce((sum, t) => sum + t.outputTokens, 0), 12 * (2 + 3) * 5);
});
