import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp, type App } from "../src/app.ts";
import { Agent, Run, Session, Task } from "../src/db/entities.ts";
import { FatalError, type Completion, type CompletionRequest, type ToolResult } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles.ts";
import { makeConfig, startPostgres } from "./support.ts";

type Script = (req: CompletionRequest) => Promise<Completion> | Completion;

let pg: Awaited<ReturnType<typeof startPostgres>>;
let databaseUrl: string;
const apps: App[] = [];

before(async () => {
  pg = await startPostgres();
});
after(() => pg.stop());
afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();
});

async function newDatabase() {
  databaseUrl = await pg.createDatabase();
}

async function start(script: Script, config = makeConfig(), opts: { pool?: boolean } = {}) {
  const provider = { complete: async (req: CompletionRequest) => script(structuredClone({ ...req, signal: undefined }) as any) };
  const app = await createApp({ config, roles: loadRoles(config), databaseUrl, providers: { mock: provider }, quiet: true });
  apps.push(app);
  if (opts.pool !== false) await app.pool.start();
  return app;
}

const reply = (stopReason: string, content: any[]): Completion => ({ stopReason, content, inputTokens: 10, outputTokens: 5 });
const say = (text: string) => reply("end_turn", [{ type: "text", text, citations: null }]);
const spawn = (n: number, id: string = randomUUID()) =>
  reply("tool_use", [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "tool_use", id, name: "spawn_agents", input: { agents: Array.from({ length: n }, (_, i) => ({ title: `часть ${i}`, role: "analyst", task: `задача ${i}` })) } },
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
  assert.fail(`Не дождались: ${what}`);
}
const finished = (app: App, id: string) =>
  until(async () => {
    const run = await app.db.getRepository(Run).findOneByOrFail({ id });
    return run.status !== "running" && run;
  }, "завершение запуска");
const createRun = (app: App) => app.queue.createRun("задание", "orchestrator", "big");

test("оркестратор встаёт на паузу, освобождает агента и продолжает с результатами", async () => {
  await newDatabase();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const seen: CompletionRequest[] = [];
  const app = await start(async (req) => {
    if (!isOrchestrator(req)) {
      await gate;
      return say(`ответ на ${req.messages[0]!.content}`);
    }
    seen.push(req);
    return seen.length === 1 ? spawn(3, "call_1") : say("вывод");
  });
  const { runId, taskId } = await createRun(app);

  await until(async () => (await app.db.getRepository(Task).findOneByOrFail({ id: taskId })).status === "waiting", "пауза");
  await until(async () => (await app.db.getRepository(Task).countBy({ parentId: taskId, status: "running" })) === 3, "три суб-агента в работе");
  await until(async () => (await app.db.getRepository(Agent).findOneByOrFail({ id: "big-1" })).taskId === null, "агент оркестратора свободен");
  assert.equal((await app.db.getRepository(Session).findOneByOrFail({ taskId })).messages.length, 2);

  release();
  const run = await finished(app, runId);
  assert.equal(run.status, "completed");
  assert.equal(run.output, "вывод");

  const [answer] = results(seen[1]!);
  assert.equal(answer!.tool_use_id, "call_1");
  assert.equal(answer!.is_error, false);
  assert.deepEqual(JSON.parse(answer!.content as string).map((r: any) => r.result), ["ответ на задача 0", "ответ на задача 1", "ответ на задача 2"]);
  assert.equal(JSON.stringify(seen[1]!.messages[1]!.content), JSON.stringify(spawn(3, "call_1").content), "история не изменилась ни на байт");
  assert.equal((await app.db.getRepository(Task).findOneByOrFail({ id: taskId })).inputTokens, 20);
});

test("один агент на всё: пауза не даёт взаимной блокировки", async () => {
  await newDatabase();
  const config = makeConfig({
    subAgents: { defaultModel: "big" },
    pool: [{ name: "solo", provider: "mock", model: "big", count: 1 }],
  });
  const app = await start((req) => (!isOrchestrator(req) ? say("часть") : results(req).length ? say("вывод") : spawn(3)), config);
  assert.equal((await finished(app, (await createRun(app)).runId)).status, "completed");
});

test("суб-агенты получают модель, заданную для выбранной модели оркестратора", async () => {
  await newDatabase();
  const config = makeConfig({
    pool: [
      { name: "big", provider: "mock", model: "big", count: 1 },
      { name: "small", provider: "mock", model: "small", count: 1 },
      { name: "other-big", provider: "mock", model: "other-big", count: 1, subAgentModel: "other-small" },
      { name: "other-small", provider: "mock", model: "other-small", count: 1 },
    ],
  });
  const app = await start((req) => (!isOrchestrator(req) ? say("часть") : results(req).length ? say("вывод") : spawn(1)), config);
  for (const [model, expected] of [["big", "small"], ["other-big", "other-small"]] as const) {
    const { runId } = await app.queue.createRun("задание", "orchestrator", model);
    assert.equal((await finished(app, runId)).status, "completed");
    const tasks = await app.db.getRepository(Task).findBy({ runId });
    assert.deepEqual(tasks.map((t) => t.model).sort(), [model, expected].sort());
  }
});

test("subAgentModel вне пула отклоняется при старте", () => {
  const pool = [
    { name: "big", provider: "mock", model: "big", count: 1, subAgentModel: "нет-такой" },
    { name: "small", provider: "mock", model: "small", count: 1 },
  ];
  assert.throws(() => makeConfig({ pool }), /subAgentModel "нет-такой" нет в pool/);
});

test("запрос сверх лимита отклоняется, модель получает объяснение и продолжает", async () => {
  await newDatabase();
  const answers: ToolResult[] = [];
  const app = await start((req) => {
    if (!isOrchestrator(req)) return say("часть");
    answers.push(...results(req));
    return req.messages.length === 1 ? spawn(4) : req.messages.length === 3 ? spawn(2) : say("вывод");
  });
  const { runId } = await createRun(app);
  assert.equal((await finished(app, runId)).status, "completed");
  assert.equal(answers[0]!.is_error, true);
  assert.match(answers[0]!.content as string, /не больше 3/);
  assert.equal(await app.db.getRepository(Task).countBy({ runId }), 3);
});

test("число групп агентов ограничено maxSpawnRounds", async () => {
  await newDatabase();
  const app = await start((req) => {
    if (!isOrchestrator(req)) return say("часть");
    return results(req)[0]?.is_error ? say("вывод") : spawn(1);
  });
  const { runId } = await createRun(app);
  assert.equal((await finished(app, runId)).status, "completed");
  assert.equal(await app.db.getRepository(Task).countBy({ runId }), 3);
});

test("упавший суб-агент не роняет запуск, оркестратор видит ошибку", async () => {
  await newDatabase();
  let seen: any[] = [];
  const app = await start((req) => {
    if (isOrchestrator(req)) {
      const [answer] = results(req);
      if (!answer) return spawn(2);
      seen = JSON.parse(answer.content as string);
      return say("вывод");
    }
    if (req.messages[0]!.content === "задача 0") throw new FatalError("сломался");
    return say("часть");
  });
  assert.equal((await finished(app, (await createRun(app)).runId)).status, "completed");
  assert.deepEqual(seen.map((r) => [r.status, r.error ?? r.result]), [["failed", "сломался"], ["completed", "часть"]]);
});

test("временная ошибка повторяется, исчерпанные попытки завершают запуск ошибкой", async () => {
  await newDatabase();
  let calls = 0;
  const app = await start(() => {
    if (++calls <= 2 || calls > 3) throw new Error("сеть");
    return say("вывод");
  });
  assert.equal((await finished(app, (await createRun(app)).runId)).output, "вывод");
  const failed = await finished(app, (await createRun(app)).runId);
  assert.deepEqual([failed.status, failed.error, calls], ["failed", "сеть", 6]);
});

test("ответ, обрезанный по max_tokens, не выполняется", async () => {
  await newDatabase();
  const app = await start(() => ({ ...spawn(1), stopReason: "max_tokens" }));
  const { runId } = await createRun(app);
  assert.match((await finished(app, runId)).error!, /max_tokens/);
  assert.equal(await app.db.getRepository(Task).countBy({ runId }), 1);
});

test("отмена останавливает и очередь, и работающих агентов", async () => {
  await newDatabase();
  const app = await start(async (req) => {
    if (isOrchestrator(req)) return spawn(3);
    await sleep(300);
    return say("поздно");
  });
  const { runId, taskId } = await createRun(app);
  await until(async () => (await app.db.getRepository(Task).countBy({ parentId: taskId, status: "running" })) > 0, "суб-агенты в работе");
  assert.equal(await app.queue.cancelRun(runId), true);
  assert.equal(await app.queue.cancelRun(runId), false);
  await sleep(500);
  assert.equal(await app.db.getRepository(Task).countBy({ runId, status: "cancelled" }), 4);
  assert.equal((await app.db.getRepository(Run).findOneByOrFail({ id: runId })).status, "cancelled");
});

test("задача погибшего агента возвращается в очередь, а его запоздалая запись отвергается", async () => {
  await newDatabase();
  const app = await start(() => say("вывод"), makeConfig(), { pool: false });
  const { runId } = await createRun(app);
  const dead = (await app.queue.claim("dead", "big"))!;
  await sleep(450);
  await app.pool.start();
  assert.equal((await finished(app, runId)).output, "вывод");
  assert.equal(await app.queue.heartbeat(dead), false);
  assert.equal(await app.queue.fail(dead, "поздно", false), "lost");
});

test("сессия на паузе переживает перезапуск сервера и правку конфига", async () => {
  await newDatabase();
  const toolsSeen: string[] = [];
  const script: Script = async (req) => {
    if (!isOrchestrator(req)) {
      await sleep(100);
      return say("часть");
    }
    toolsSeen.push(JSON.stringify(req.tools));
    return results(req).length ? say("вывод") : spawn(3);
  };
  const first = await start(script);
  const { runId, taskId } = await createRun(first);
  await until(async () => (await first.db.getRepository(Task).findOneByOrFail({ id: taskId })).status === "waiting", "пауза");
  await apps.splice(apps.indexOf(first), 1)[0]!.stop();

  const second = await start(script, makeConfig({ orchestrator: { role: "orchestrator", model: "big", maxSubAgents: 1, maxSpawnRounds: 1 } }));
  assert.equal((await finished(second, runId)).output, "вывод");
  assert.equal(toolsSeen[0], toolsSeen[1]);
});

test("два сервера на одной базе выполняют каждую задачу ровно один раз", async () => {
  await newDatabase();
  const done = new Map<string, number>();
  const script: Script = async (req) => {
    if (isOrchestrator(req)) return results(req).length ? say("вывод") : spawn(3);
    await sleep(5);
    return say("часть");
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

test("API: проверка ввода, создание и чтение запуска", async () => {
  await newDatabase();
  const { api, db } = await start(() => say("вывод"));
  const post = (payload: object) => api.inject({ method: "POST", url: "/api/runs", payload });
  assert.equal((await post({ prompt: " " })).statusCode, 400);
  assert.equal((await post({ prompt: "x", model: "нет" })).statusCode, 400);
  assert.equal((await api.inject("/api/runs/не-uuid")).statusCode, 400);
  assert.equal((await api.inject(`/api/runs/${randomUUID()}`)).statusCode, 404);

  const { runId, taskId } = (await post({ prompt: "задание" })).json();
  await until(async () => (await db.getRepository(Run).findOneByOrFail({ id: runId })).status === "completed", "завершение");
  assert.equal((await api.inject(`/api/runs/${runId}`)).json().tasks.length, 1);
  const task = (await api.inject(`/api/tasks/${taskId}`)).json();
  assert.equal(task.session.messages.length, 2);
  assert.equal("lockToken" in task, false);
  assert.ok((await api.inject(`/api/logs?runId=${runId}`)).json().length >= 3);
  assert.equal((await api.inject("/api/state")).json().agents.length, 4);
  assert.equal((await api.inject("/")).statusCode, 200);
});

test("API: история запусков отдаётся от новых к старым, с лимитом и поиском", async () => {
  await newDatabase();
  const { api, queue } = await start(() => say("вывод"), makeConfig(), { pool: false });
  for (const prompt of ["Первое задание", "скидка 100%", "третье_задание"]) await queue.createRun(prompt, "orchestrator", "big");
  const list = async (query: Record<string, string> = {}) => {
    const { runs, hasMore } = (await api.inject({ url: "/api/runs", query })).json();
    return [runs.map((r: Run) => r.prompt), hasMore];
  };
  assert.deepEqual(await list(), [["третье_задание", "скидка 100%", "Первое задание"], false]);
  assert.deepEqual(await list({ limit: "2" }), [["третье_задание", "скидка 100%"], true]);
  assert.deepEqual(await list({ limit: "3" }), [["третье_задание", "скидка 100%", "Первое задание"], false]);
  assert.deepEqual(await list({ q: "ПЕРВОЕ" }), [["Первое задание"], false]);
  assert.deepEqual(await list({ q: "%" }), [["скидка 100%"], false]);
  assert.deepEqual(await list({ q: "_" }), [["третье_задание"], false]);
  assert.deepEqual(await list({ q: "\\" }), [[], false]);
  assert.equal((await api.inject("/api/runs?limit=0")).statusCode, 400);
});

test("миграции соответствуют сущностям", async () => {
  await newDatabase();
  const { db } = await start(() => say(""), makeConfig(), { pool: false });
  assert.deepEqual((await db.driver.createSchemaBuilder().log()).upQueries.map((q) => q.query), []);
});
