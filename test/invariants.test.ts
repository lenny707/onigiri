import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DataSource } from "typeorm";
import { createDataSource } from "../src/db/data-source.ts";
import { Session } from "../src/db/entities.ts";
import { Logger } from "../src/logger.ts";
import { LeaseLostError, TaskQueue, type ClaimedTask, type NewSubTask } from "../src/queue.ts";
import { TRANSITIONS } from "../src/transitions.ts";
import { makeConfig, startPostgres } from "./support.ts";

/**
 * Случайные последовательности операций очереди; после каждой проверяются
 * правила, которые верны всегда. Выбор операций зависит только от seed.
 * Повторить один прогон: SEED=17 npx tsx --test test/invariants.test.ts
 */
const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: 20 }, (_, i) => i + 1);
const STEPS = 60;
const USAGE = { inputTokens: 1, outputTokens: 1 };

let pg: Awaited<ReturnType<typeof startPostgres>>;
before(async () => {
  pg = await startPostgres();
});
after(() => pg.stop());

/** Каждый запрос возвращает строки-нарушения. */
const INVARIANTS: Record<string, string> = {
  "waiting только при незаконченных суб-задачах": `
    SELECT t.id FROM tasks t WHERE t.status = 'waiting' AND NOT EXISTS (
      SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND c.status IN ('queued', 'running', 'waiting'))`,
  "законченный запуск не имеет активных задач": `
    SELECT t.id FROM tasks t JOIN runs r ON r.id = t.run_id
    WHERE r.status <> 'running' AND t.status IN ('queued', 'running', 'waiting')`,
  "у идущего запуска активна корневая задача": `
    SELECT r.id FROM runs r JOIN tasks t ON t.run_id = r.id AND t.parent_id IS NULL
    WHERE r.status = 'running' AND t.status NOT IN ('queued', 'running', 'waiting')`,
  "lock_token есть у задачи в работе и только у неё": `
    SELECT id FROM tasks WHERE (status = 'running') <> (lock_token IS NOT NULL)`,
};

async function checkInvariants(db: DataSource, where: string) {
  for (const [name, sql] of Object.entries(INVARIANTS)) {
    const broken: unknown[] = await db.query(sql);
    assert.deepEqual(broken, [], `${name} (${where})`);
  }
}

/** Триггер ловит переход мимо таблицы TRANSITIONS, каким бы кодом он ни был сделан. */
async function forbidUnknownTransitions(db: DataSource) {
  const allowed = Object.values(TRANSITIONS).flatMap(({ from, to }) => from.map((f) => `'${f}>${to}'`));
  await db.query(`
    CREATE FUNCTION check_transition() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF OLD.status || '>' || NEW.status NOT IN (${allowed.join(", ")}) THEN
        RAISE EXCEPTION 'Перехода % > % нет в TRANSITIONS', OLD.status, NEW.status;
      END IF;
      RETURN NEW;
    END $$`);
  await db.query(`
    CREATE TRIGGER check_transition BEFORE UPDATE ON tasks FOR EACH ROW
    WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION check_transition()`);
}

async function openQueue() {
  const db = await createDataSource(await pg.createDatabase()).initialize();
  await forbidUnknownTransitions(db);
  // Без задержек и с большим таймаутом: ход теста не зависит от часов, агент «гибнет» только по команде.
  const config = makeConfig({
    queue: { pollIntervalMs: 50, heartbeatMs: 1000, staleAfterMs: 600_000, maxAttempts: 3, retryDelayMs: 0 },
  });
  return { db, queue: new TaskQueue(db, config, new Logger(db, true)) };
}

const sessionOf = (task: ClaimedTask) =>
  Object.assign(new Session(), {
    taskId: task.id, system: "", tools: [], messages: [{ role: "user", content: task.prompt }],
    pendingResults: [], turns: 1, spawnRounds: 0,
  });
const subTasks = (count: number): NewSubTask[] =>
  Array.from({ length: count }, (_, position) => ({
    role: "analyst", model: "small", title: `часть ${position}`, prompt: "задача", toolUseId: "call", position,
  }));

/** mulberry32 */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

async function assertRejected(queue: TaskQueue, task: ClaimedTask) {
  assert.equal(await queue.heartbeat(task), false, "heartbeat без прав на задачу");
  assert.equal(await queue.fail(task, "поздно", true), "lost");
  await queue.release(task);
  await assert.rejects(queue.saveProgress(task, sessionOf(task)), LeaseLostError);
  await assert.rejects(queue.suspend(task, sessionOf(task), subTasks(1), USAGE), LeaseLostError);
  await assert.rejects(queue.complete(task, "поздно", sessionOf(task), USAGE), LeaseLostError);
}

async function simulate(seed: number, seen: Set<string>) {
  const rnd = random(seed);
  const { db, queue } = await openQueue();
  const runs: string[] = [];
  /** Захваты, которые ещё в силе, и те, что уже потеряны. */
  let held: ClaimedTask[] = [];
  const lost: ClaimedTask[] = [];
  const trace: string[] = [];

  const take = () => held.splice(rnd.int(held.length), 1)[0]!;
  const claim = async (model: string) => {
    const task = await queue.claim("agent", model);
    if (task) held.push(task);
    return task;
  };
  const operations: Record<string, () => Promise<unknown>> = {
    createRun: async () => runs.push((await queue.createRun("задание", "orchestrator", "big")).runId),
    claimBig: () => claim("big"),
    claimSmall: () => claim("small"),
  };
  const onHeld: Record<string, (task: ClaimedTask) => Promise<unknown>> = {
    saveProgress: async (task) => {
      await queue.saveProgress(task, sessionOf(task), USAGE);
      held.push(task);
    },
    suspend: async (task) => {
      if (task.parentId) return queue.complete(task, "часть", sessionOf(task), USAGE);
      await queue.suspend(task, sessionOf(task), subTasks(1 + rnd.int(3)), USAGE);
    },
    complete: (task) => queue.complete(task, "готово", sessionOf(task), USAGE),
    failRetryable: (task) => queue.fail(task, "сбой", true),
    failFatal: (task) => queue.fail(task, "ошибка", false),
    release: (task) => queue.release(task),
    crash: async (task) => {
      await db.query("UPDATE tasks SET heartbeat_at = now() - interval '1 day' WHERE id = $1", [task.id]);
      await queue.reapStale();
    },
  };

  try {
    for (let step = 0; step < STEPS; step++) {
      const names = [
        ...Object.keys(operations), "claimSmall",
        ...(held.length ? [...Object.keys(onHeld), "suspend"] : []),
        ...(runs.length && rnd.int(4) === 0 ? ["cancelRun"] : []),
        ...(lost.length ? ["lateWrite"] : []),
      ];
      const name = rnd.pick(names);
      trace.push(name);
      seen.add(name);
      if (name === "cancelRun") {
        const runId = rnd.pick(runs);
        await queue.cancelRun(runId);
        lost.push(...held.filter((t) => t.runId === runId));
        held = held.filter((t) => t.runId !== runId);
      } else if (name === "lateWrite") {
        await assertRejected(queue, rnd.pick(lost));
      } else if (name in operations) {
        await operations[name]!();
      } else {
        const task = take();
        await onHeld[name]!(task);
        if (!held.includes(task)) lost.push(task);
      }
      await checkInvariants(db, `seed ${seed}, шаг ${step}`);
    }

    // Живучесть: если агенты просто работают дальше, все запуски доходят до конца.
    trace.push("drain");
    for (const task of held) await queue.complete(task, "готово", sessionOf(task), USAGE);
    for (;;) {
      const task = (await queue.claim("agent", "small")) ?? (await queue.claim("agent", "big"));
      if (!task) break;
      await queue.complete(task, "готово", sessionOf(task), USAGE);
    }
    await checkInvariants(db, `seed ${seed}, конец`);
    assert.deepEqual(await db.query("SELECT id FROM runs WHERE status = 'running'"), [], "есть зависшие запуски");
  } catch (err) {
    throw new Error(`SEED=${seed}: ${(err as Error).message}\nОперации: ${trace.join(" → ")}`, { cause: err });
  } finally {
    await db.destroy();
  }
}

test("случайные последовательности операций не нарушают инварианты очереди", async () => {
  const seen = new Set<string>();
  for (const seed of SEEDS) await simulate(seed, seen);
  if (!process.env.SEED) assert.equal(seen.size, 12, `проверены не все операции: ${[...seen].join(", ")}`);
});

test("одновременное завершение суб-агентов и отмена не оставляют зависших запусков", async () => {
  const { db, queue } = await openQueue();
  try {
    for (let round = 0; round < 20; round++) {
      const { runId } = await queue.createRun("задание", "orchestrator", "big");
      const root = (await queue.claim("agent", "big"))!;
      await queue.suspend(root, sessionOf(root), subTasks(3), USAGE);
      const children = await Promise.all([1, 2, 3].map(() => queue.claim("agent", "small")));
      const [a, b, c] = children as [ClaimedTask, ClaimedTask, ClaimedTask];
      const cancel = round % 2 === 1;
      const outcomes = await Promise.allSettled([
        queue.complete(a, "часть", sessionOf(a), USAGE),
        queue.fail(b, "ошибка", false),
        queue.complete(c, "часть", sessionOf(c), USAGE),
        ...(cancel ? [queue.cancelRun(runId)] : []),
      ]);
      for (const o of outcomes) {
        if (o.status === "rejected") assert.ok(cancel && o.reason instanceof LeaseLostError, String(o.reason));
      }
      await checkInvariants(db, `раунд ${round}`);
      const resumed = await queue.claim("agent", "big");
      assert.equal(resumed?.id, cancel ? undefined : root.id);
      if (resumed) await queue.complete(resumed, "вывод", sessionOf(resumed), USAGE);
    }
  } finally {
    await db.destroy();
  }
});
