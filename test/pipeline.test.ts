import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { Agent, Run, Session, Task } from "../src/db/entities.ts";
import { FatalError, type CompletionRequest, type ToolResult } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles/roles.ts";
import { apps, createRun, databaseUrl, finished, isOrchestrator, newDatabase, results, say, spawn, start, until } from "./harness.ts";
import { makeConfig } from "./support.ts";

test("the orchestrator pauses, frees its agent and continues with the results", async () => {
  await newDatabase();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const seen: CompletionRequest[] = [];
  const app = await start(async (req) => {
    if (!isOrchestrator(req)) {
      await gate;
      return say(`answer to ${req.messages[0]!.content}`);
    }
    seen.push(req);
    return seen.length === 1 ? spawn(3, "call_1") : say("conclusion");
  });
  const { runId, taskId } = await createRun(app);

  await until(async () => (await app.db.getRepository(Task).findOneByOrFail({ id: taskId })).status === "waiting", "pause");
  await until(async () => (await app.db.getRepository(Task).countBy({ parentId: taskId, status: "running" })) === 3, "three sub-agents running");
  await until(async () => (await app.db.getRepository(Agent).findOneByOrFail({ id: "orchestrator@v1-1" })).taskId === null, "the orchestrator agent is idle");
  assert.equal((await app.db.getRepository(Session).findOneByOrFail({ taskId })).messages.length, 2);

  release();
  const run = await finished(app, runId);
  assert.equal(run.status, "completed");
  assert.equal(run.output, "conclusion");

  const [answer] = results(seen[1]!);
  assert.equal(answer!.tool_use_id, "call_1");
  assert.equal(answer!.is_error, false);
  assert.deepEqual(JSON.parse(answer!.content as string).map((r: any) => r.result), ["answer to task 0", "answer to task 1", "answer to task 2"]);
  assert.equal(JSON.stringify(seen[1]!.messages[1]!.content), JSON.stringify(spawn(3, "call_1").content), "the history has not changed by a single byte");
  assert.equal((await app.db.getRepository(Task).findOneByOrFail({ id: taskId })).inputTokens, 20);
});

test("one sub-agent slot is enough for several sessions: the pause prevents a deadlock", async () => {
  await newDatabase();
  const config = makeConfig({ subAgents: { provider: "claude-cli", model: "small", maxParallel: 1 } });
  const app = await start((req) => (!isOrchestrator(req) ? say("part") : results(req).length ? say("conclusion") : spawn(1)), config);
  const runs = await Promise.all([1, 2, 3].map(() => createRun(app)));
  for (const { runId } of runs) assert.equal((await finished(app, runId)).status, "completed");
});

test("the orchestrator and sub-agents on the same model keep their own effort", async () => {
  await newDatabase();
  const settings = { provider: "codex-cli", model: "same" };
  const config = makeConfig({
    orchestrator: { role: "orchestrator", ...settings, effort: "high", maxSpawnRounds: 1 },
    subAgents: { ...settings, effort: "low", maxParallel: 2 },
  });
  const seen: [boolean, string | undefined][] = [];
  const app = await start((req) => {
    seen.push([isOrchestrator(req), req.agent.effort]);
    return !isOrchestrator(req) ? say("part") : results(req).length ? say("conclusion") : spawn(2);
  }, config);
  const { runId } = await app.queue.createRun("task", "orchestrator", "same");
  assert.equal((await finished(app, runId)).status, "completed");
  assert.deepEqual(seen, [[true, "high"], [false, "low"], [false, "low"], [true, "high"]]);
});

test("a request over the limit is rejected, the model gets an explanation and continues", async () => {
  await newDatabase();
  const answers: ToolResult[] = [];
  const app = await start((req) => {
    if (!isOrchestrator(req)) return say("part");
    answers.push(...results(req));
    return req.messages.length === 1 ? spawn(4) : req.messages.length === 3 ? spawn(2) : say("conclusion");
  });
  const { runId } = await createRun(app);
  assert.equal((await finished(app, runId)).status, "completed");
  assert.equal(answers[0]!.is_error, true);
  assert.match(answers[0]!.content as string, /At most 3/);
  assert.equal(await app.db.getRepository(Task).countBy({ runId }), 3);
});

test("the number of agent groups is limited by maxSpawnRounds", async () => {
  await newDatabase();
  const app = await start((req) => {
    if (!isOrchestrator(req)) return say("part");
    return results(req)[0]?.is_error ? say("conclusion") : spawn(1);
  });
  const { runId } = await createRun(app);
  assert.equal((await finished(app, runId)).status, "completed");
  assert.equal(await app.db.getRepository(Task).countBy({ runId }), 3);
});

test("a failed sub-agent does not fail the run, the orchestrator sees the error", async () => {
  await newDatabase();
  let seen: any[] = [];
  const app = await start((req) => {
    if (isOrchestrator(req)) {
      const [answer] = results(req);
      if (!answer) return spawn(2);
      seen = JSON.parse(answer.content as string);
      return say("conclusion");
    }
    if (req.messages[0]!.content === "task 0") throw new FatalError("broken");
    return say("part");
  });
  assert.equal((await finished(app, (await createRun(app)).runId)).status, "completed");
  assert.deepEqual(seen.map((r) => [r.status, r.error ?? r.result]), [["failed", "broken"], ["completed", "part"]]);
});

test("a temporary error is retried, running out of attempts fails the run", async () => {
  await newDatabase();
  let calls = 0;
  const app = await start(() => {
    if (++calls <= 2 || calls > 3) throw new Error("network");
    return say("conclusion");
  });
  assert.equal((await finished(app, (await createRun(app)).runId)).output, "conclusion");
  const failed = await finished(app, (await createRun(app)).runId);
  assert.deepEqual([failed.status, failed.error, calls], ["failed", "network", 6]);
});

test("an answer cut off by max_tokens is not executed", async () => {
  await newDatabase();
  const app = await start(() => ({ ...spawn(1), stopReason: "max_tokens" }));
  const { runId } = await createRun(app);
  assert.match((await finished(app, runId)).error!, /max_tokens/);
  assert.equal(await app.db.getRepository(Task).countBy({ runId }), 1);
});

test("a task that never finishes is stopped by the turn limit", async () => {
  await newDatabase();
  let calls = 0;
  const app = await start(() => (calls++, spawn(4)));
  assert.match((await finished(app, (await createRun(app)).runId)).error!, /Turn limit exceeded: 20/);
  assert.equal(calls, 20);
});

test("API: input validation, creating and reading a run", async () => {
  await newDatabase();
  const { api, db } = await start(() => say("conclusion"));
  const post = (payload: object) => api.inject({ method: "POST", url: "/api/runs", payload });
  assert.equal((await post({ prompt: " " })).statusCode, 400);
  assert.equal((await post({ prompt: "x", model: "big" })).statusCode, 400, "the model comes only from the config");
  assert.equal((await api.inject("/api/runs/not-uuid")).statusCode, 400);
  assert.equal((await api.inject(`/api/runs/${randomUUID()}`)).statusCode, 404);

  const { runId, taskId } = (await post({ prompt: "task" })).json();
  await until(async () => (await db.getRepository(Run).findOneByOrFail({ id: runId })).status === "completed", "completion");
  assert.equal((await api.inject(`/api/runs/${runId}`)).json().tasks.length, 1);
  const task = (await api.inject(`/api/tasks/${taskId}`)).json();
  assert.equal(task.session.messages.length, 2);
  assert.equal("lockToken" in task, false);
  assert.ok((await api.inject(`/api/logs?runId=${runId}`)).json().length >= 3);
  assert.equal((await api.inject("/api/state")).json().agents.length, 4);
  assert.equal((await api.inject("/")).statusCode, 200);
});

test("API: run history goes from newest to oldest, with a limit and search", async () => {
  await newDatabase();
  const { api, queue } = await start(() => say("conclusion"), makeConfig(), { pool: false });
  for (const prompt of ["Café review", "discount 100%", "third_task"]) await queue.createRun(prompt, "orchestrator", "big");
  const list = async (query: Record<string, string> = {}) => {
    const { runs, hasMore } = (await api.inject({ url: "/api/runs", query })).json();
    return [runs.map((r: Run) => r.prompt), hasMore];
  };
  assert.deepEqual(await list(), [["third_task", "discount 100%", "Café review"], false]);
  assert.deepEqual(await list({ limit: "2" }), [["third_task", "discount 100%"], true]);
  assert.deepEqual(await list({ limit: "3" }), [["third_task", "discount 100%", "Café review"], false]);
  assert.deepEqual(await list({ q: "CAFÉ" }), [["Café review"], false]);
  assert.deepEqual(await list({ q: "%" }), [["discount 100%"], false]);
  assert.deepEqual(await list({ q: "_" }), [["third_task"], false]);
  assert.deepEqual(await list({ q: "\\" }), [[], false]);
  assert.equal((await api.inject("/api/runs?limit=0")).statusCode, 400);
});

test("API: model lists are available without the CLIs", async () => {
  await newDatabase();
  const app = await createApp({ roles: loadRoles(), databaseUrl, mock: true, quiet: true });
  apps.push(app);
  const lists = (await app.api.inject("/api/models")).json();
  const { orchestrator, subAgents } = app.configs.current.config;
  assert.ok(lists[orchestrator.provider].includes(orchestrator.model));
  assert.ok(lists[subAgents.provider].includes(subAgents.model));
  assert.ok(lists["codex-cli"].length > 0);
});

test("migrations match the entities", async () => {
  await newDatabase();
  const { db } = await start(() => say(""), makeConfig(), { pool: false });
  assert.deepEqual((await db.driver.createSchemaBuilder().log()).upQueries.map((q) => q.query), []);
});
