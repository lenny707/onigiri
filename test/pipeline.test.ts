import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp, type App } from "../src/app.ts";
import { parsePoolConfig } from "../src/config/schema.ts";
import { createDataSource } from "../src/db/data-source.ts";
import { Agent, ConfigVersion, Run, Session, Task } from "../src/db/entities.ts";
import { TwoModels1798012800000 } from "../src/db/migrations/1798012800000-TwoModels.ts";
import { FatalError, type Completion, type CompletionRequest, type ToolResult } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles/roles.ts";
import { makeConfig, openPostgres } from "./support.ts";

type Script = (req: CompletionRequest) => Promise<Completion> | Completion;

let pg: Awaited<ReturnType<typeof openPostgres>>;
let databaseUrl: string;
const apps: App[] = [];

before(async () => {
  pg = await openPostgres();
});
after(() => pg.close());
afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();
});

async function newDatabase() {
  databaseUrl = await pg.createDatabase();
}

async function start(script: Script, config = makeConfig(), opts: { pool?: boolean } = {}) {
  const provider = { complete: async (req: CompletionRequest) => script(structuredClone({ ...req, signal: undefined }) as any) };
  const app = await createApp({ initialConfig: config, roles: loadRoles(), databaseUrl, providers: { "claude-cli": provider, "codex-cli": provider }, quiet: true });
  apps.push(app);
  if (opts.pool !== false) await app.pool.start();
  return app;
}

const reply = (stopReason: string, content: any[]): Completion => ({ stopReason, content, inputTokens: 10, outputTokens: 5 });
const say = (text: string) => reply("end_turn", [{ type: "text", text, citations: null }]);
const spawn = (n: number, id: string = randomUUID()) =>
  reply("tool_use", [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "tool_use", id, name: "spawn_agents", input: { agents: Array.from({ length: n }, (_, i) => ({ title: `part ${i}`, role: "analyst", task: `task ${i}` })) } },
  ]);
const isOrchestrator = (req: CompletionRequest) => req.tools.length > 0;
const results = (req: CompletionRequest) => {
  const { content } = req.messages.at(-1)!;
  return Array.isArray(content) ? (content.filter((b) => b.type === "tool_result") as ToolResult[]) : [];
};

async function until<T>(check: () => Promise<T | null | undefined | false>, what: string): Promise<T> {
  for (const deadline = Date.now() + 8000; Date.now() < deadline; await sleep(20)) {
    const value = await check();
    if (value) return value;
  }
  assert.fail(`Timed out waiting for: ${what}`);
}
const finished = (app: App, id: string) =>
  until(async () => {
    const run = await app.db.getRepository(Run).findOneByOrFail({ id });
    return run.status !== "running" && run;
  }, "run completion");
const createRun = (app: App) => app.queue.createRun("task", "orchestrator", "big");

const edit = async (app: App, patch: object, baseVersion = app.configs.current.version) =>
  app.api.inject({ method: "PUT", url: "/api/config", payload: { baseVersion, config: { ...app.configs.current.config, ...patch } } });
const agentIds = async (app: App) => (await app.db.getRepository(Agent).find({ order: { id: "ASC" } })).map((a) => a.id);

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
  const dead = (await app.queue.claim("dead", "orchestrator"))!;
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
  await edit(first, { subAgents: { ...first.configs.current.config.subAgents, maxParallel: 1 } });
  await apps.splice(apps.indexOf(first), 1)[0]!.stop();

  const second = await start(script);
  assert.equal(second.configs.current.version, 2);
  assert.equal((await finished(second, runId)).output, "conclusion");
  assert.equal(toolsSeen[0], toolsSeen[1]);
});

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

test("a task that never finishes is stopped by the turn limit", async () => {
  await newDatabase();
  let calls = 0;
  const app = await start(() => (calls++, spawn(4)));
  assert.match((await finished(app, (await createRun(app)).runId)).error!, /Turn limit exceeded: 20/);
  assert.equal(calls, 20);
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

test("migrations match the entities", async () => {
  await newDatabase();
  const { db } = await start(() => say(""), makeConfig(), { pool: false });
  assert.deepEqual((await db.driver.createSchemaBuilder().log()).upQueries.map((q) => q.query), []);
});
