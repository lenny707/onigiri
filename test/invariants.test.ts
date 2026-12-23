import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DataSource } from "typeorm";
import { ConfigStore } from "../src/config/store.ts";
import { createDataSource } from "../src/db/data-source.ts";
import { Session } from "../src/db/entities.ts";
import { Logger } from "../src/log/logger.ts";
import { LeaseLostError, TaskQueue, type AgentKind, type ClaimedTask, type NewSubTask } from "../src/queue/queue.ts";
import { TRANSITIONS } from "../src/queue/transitions.ts";
import { makeConfig, openPostgres } from "./support.ts";

const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: 20 }, (_, i) => i + 1);
const PARALLEL_SEEDS = 5;
const STEPS = 60;
const USAGE = { inputTokens: 1, outputTokens: 1 };

let pg: Awaited<ReturnType<typeof openPostgres>>;
before(async () => {
  pg = await openPostgres();
});
after(() => pg.close());

const INVARIANTS: Record<string, string> = {
  "waiting only with unfinished sub-tasks": `
    SELECT t.id FROM tasks t WHERE t.status = 'waiting' AND NOT EXISTS (
      SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND c.status IN ('queued', 'running', 'waiting'))`,
  "a finished run has no active tasks": `
    SELECT t.id FROM tasks t JOIN runs r ON r.id = t.run_id
    WHERE r.status <> 'running' AND t.status IN ('queued', 'running', 'waiting')`,
  "a running run has an active root task": `
    SELECT r.id FROM runs r JOIN tasks t ON t.run_id = r.id AND t.parent_id IS NULL
    WHERE r.status = 'running' AND t.status NOT IN ('queued', 'running', 'waiting')`,
  "a running task has a lock_token and no other task does": `
    SELECT id FROM tasks WHERE (status = 'running') <> (lock_token IS NOT NULL)`,
};

async function checkInvariants(db: DataSource, where: string) {
  for (const [name, sql] of Object.entries(INVARIANTS)) {
    const broken: unknown[] = await db.query(sql);
    assert.deepEqual(broken, [], `${name} (${where})`);
  }
}

async function forbidUnknownTransitions(db: DataSource) {
  const allowed = Object.values(TRANSITIONS).flatMap(({ from, to }) => from.map((f) => `'${f}>${to}'`));
  await db.query(`
    CREATE FUNCTION check_transition() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF OLD.status || '>' || NEW.status NOT IN (${allowed.join(", ")}) THEN
        RAISE EXCEPTION 'Transition % > % is not in TRANSITIONS', OLD.status, NEW.status;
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
  const config = makeConfig({
    queue: { pollIntervalMs: 50, heartbeatMs: 1000, staleAfterMs: 600_000, retryDelayMs: 0 },
  });
  const configs = new ConfigStore(db);
  await configs.init(config);
  return { db, queue: new TaskQueue(db, configs, new Logger(db, true)) };
}

const sessionOf = (task: ClaimedTask) =>
  Object.assign(new Session(), {
    taskId: task.id, system: "", tools: [], messages: [{ role: "user", content: task.prompt }],
    pendingResults: [], turns: 1, spawnRounds: 0,
  });
const subTasks = (count: number): NewSubTask[] =>
  Array.from({ length: count }, (_, position) => ({
    role: "analyst", model: "small", title: `part ${position}`, prompt: "task", toolUseId: "call", position,
  }));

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
  assert.equal(await queue.heartbeat(task), false, "heartbeat without rights to the task");
  assert.equal(await queue.fail(task, "late", true), "lost");
  await queue.release(task);
  await assert.rejects(queue.saveProgress(task, sessionOf(task)), LeaseLostError);
  await assert.rejects(queue.suspend(task, sessionOf(task), subTasks(1), USAGE), LeaseLostError);
  await assert.rejects(queue.complete(task, "late", sessionOf(task), USAGE), LeaseLostError);
}

async function simulate(seed: number, seen: Set<string>) {
  const rnd = random(seed);
  const { db, queue } = await openQueue();
  const runs: string[] = [];
  let held: ClaimedTask[] = [];
  const lost: ClaimedTask[] = [];
  const trace: string[] = [];

  const take = () => held.splice(rnd.int(held.length), 1)[0]!;
  const claim = async (kind: AgentKind) => {
    const task = await queue.claim("agent", kind);
    if (task) held.push(task);
    return task;
  };
  const operations: Record<string, () => Promise<unknown>> = {
    createRun: async () => runs.push((await queue.createRun("task", "orchestrator", "big")).runId),
    claimOrchestrator: () => claim("orchestrator"),
    claimSubAgent: () => claim("sub-agent"),
  };
  const onHeld: Record<string, (task: ClaimedTask) => Promise<unknown>> = {
    saveProgress: async (task) => {
      await queue.saveProgress(task, sessionOf(task), USAGE);
      held.push(task);
    },
    suspend: async (task) => {
      if (task.parentId) return queue.complete(task, "part", sessionOf(task), USAGE);
      await queue.suspend(task, sessionOf(task), subTasks(1 + rnd.int(3)), USAGE);
    },
    complete: (task) => queue.complete(task, "done", sessionOf(task), USAGE),
    failRetryable: (task) => queue.fail(task, "failure", true),
    failFatal: (task) => queue.fail(task, "error", false),
    release: (task) => queue.release(task),
    crash: async (task) => {
      await db.query("UPDATE tasks SET heartbeat_at = now() - interval '1 day' WHERE id = $1", [task.id]);
      await queue.reapStale();
    },
  };

  try {
    for (let step = 0; step < STEPS; step++) {
      const names = [
        ...Object.keys(operations), "claimSubAgent",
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
      await checkInvariants(db, `seed ${seed}, step ${step}`);
    }

    trace.push("drain");
    for (const task of held) await queue.complete(task, "done", sessionOf(task), USAGE);
    for (;;) {
      const task = (await queue.claim("agent", "sub-agent")) ?? (await queue.claim("agent", "orchestrator"));
      if (!task) break;
      await queue.complete(task, "done", sessionOf(task), USAGE);
    }
    await checkInvariants(db, `seed ${seed}, end`);
    assert.deepEqual(await db.query("SELECT id FROM runs WHERE status = 'running'"), [], "there are stuck runs");
  } catch (err) {
    throw new Error(`SEED=${seed}: ${(err as Error).message}\nOperations: ${trace.join(" → ")}`, { cause: err });
  } finally {
    await db.destroy();
  }
}

test("random sequences of operations do not break queue invariants", async () => {
  const seen = new Set<string>();
  const pending = [...SEEDS];
  const outcomes = await Promise.allSettled(Array.from({ length: PARALLEL_SEEDS }, async () => {
    for (let seed = pending.shift(); seed !== undefined; seed = pending.shift()) await simulate(seed, seen);
  }));
  for (const o of outcomes) if (o.status === "rejected") throw o.reason;
  if (!process.env.SEED) assert.equal(seen.size, 12, `not all operations were checked: ${[...seen].join(", ")}`);
});

test("simultaneous completion of sub-agents and cancellation leave no stuck runs", async () => {
  const { db, queue } = await openQueue();
  try {
    for (let round = 0; round < 20; round++) {
      const { runId } = await queue.createRun("task", "orchestrator", "big");
      const root = (await queue.claim("agent", "orchestrator"))!;
      await queue.suspend(root, sessionOf(root), subTasks(3), USAGE);
      const children = await Promise.all([1, 2, 3].map(() => queue.claim("agent", "sub-agent")));
      const [a, b, c] = children as [ClaimedTask, ClaimedTask, ClaimedTask];
      const cancel = round % 2 === 1;
      const outcomes = await Promise.allSettled([
        queue.complete(a, "part", sessionOf(a), USAGE),
        queue.fail(b, "error", false),
        queue.complete(c, "part", sessionOf(c), USAGE),
        ...(cancel ? [queue.cancelRun(runId)] : []),
      ]);
      for (const o of outcomes) {
        if (o.status === "rejected") assert.ok(cancel && o.reason instanceof LeaseLostError, String(o.reason));
      }
      await checkInvariants(db, `round ${round}`);
      const resumed = await queue.claim("agent", "orchestrator");
      assert.equal(resumed?.id, cancel ? undefined : root.id);
      if (resumed) await queue.complete(resumed, "conclusion", sessionOf(resumed), USAGE);
    }
  } finally {
    await db.destroy();
  }
});
