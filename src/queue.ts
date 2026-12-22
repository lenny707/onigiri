import { randomUUID } from "node:crypto";
import { In, IsNull, type DataSource, type EntityManager, type FindOptionsWhere, type UpdateResult } from "typeorm";
import type { Config } from "./config.ts";
import { Run, Session, Task } from "./db/entities.ts";
import { clean, type Logger } from "./logger.ts";
import { ACTIVE_STATUSES, TRANSITIONS, type Transition } from "./transitions.ts";

export const QUEUE_CHANNEL = "pipe_queue";
const RESUMED_PRIORITY = 10;

export type ClaimedTask = Task & { lockToken: string; agentId: string };
export type NewSubTask = Pick<Task, "role" | "model" | "title" | "prompt" | "toolUseId" | "position">;
export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Задачу отменили или отдали другому агенту; писать в неё больше нельзя. */
export class LeaseLostError extends Error {
  constructor() {
    super("задача больше не закреплена за этим агентом");
  }
}

/**
 * Очередь задач в Postgres.
 *
 * Статус задачи меняет только move() по таблице из transitions.ts.
 * Захват — FOR UPDATE SKIP LOCKED. Все остальные переходы статусов сначала
 * блокируют строку запуска, поэтому внутри одного запуска идут строго по
 * очереди: последний закончивший суб-агент всегда разбудит оркестратора,
 * а отмена не разминется с созданием новых задач.
 */
export class TaskQueue {
  constructor(private db: DataSource, private config: Config, private log: Logger) {}

  /** Запуск пайплайна — это задача оркестратора в очереди. */
  async createRun(prompt: string, role: string, model: string): Promise<{ runId: string; taskId: string }> {
    const ids = await this.db.transaction(async (tx) => {
      const run = await tx.save(tx.create(Run, { prompt: clean(prompt) }));
      const task = await tx.save(
        tx.create(Task, { runId: run.id, role, model, title: clean(prompt).slice(0, 120), prompt: clean(prompt) }),
      );
      await notify(tx);
      return { runId: run.id, taskId: task.id };
    });
    await this.log.info("run.created", `Запуск создан, задача «${role}» (${model}) в очереди`, ids);
    return ids;
  }

  async claim(agentId: string, model: string): Promise<ClaimedTask | null> {
    return this.db.transaction(async (tx) => {
      const task = await tx
        .createQueryBuilder(Task, "t")
        .where("t.status = 'queued' AND t.model = :model AND t.availableAt <= now()", { model })
        .orderBy("t.priority", "DESC")
        .addOrderBy("t.queuedAt", "ASC")
        .limit(1)
        .setLock("pessimistic_write")
        .setOnLocked("skip_locked")
        .getOne();
      if (!task) return null;
      await move(tx, "claim", { id: task.id }, {
        agentId,
        lockToken: randomUUID(),
        attempts: task.attempts + 1,
        heartbeatAt: () => "now()",
        startedAt: () => "COALESCE(started_at, now())",
      });
      return (await tx.findOneByOrFail(Task, { id: task.id })) as ClaimedTask;
    });
  }

  /** false — задача отнята: агент должен остановиться. */
  async heartbeat(task: ClaimedTask): Promise<boolean> {
    const res = await this.db
      .getRepository(Task)
      .update({ id: task.id, lockToken: task.lockToken, status: "running" }, { heartbeatAt: () => "now()" });
    return res.affected === 1;
  }

  /** Сохраняет сессию после хода модели, чтобы после сбоя продолжить с него. */
  async saveProgress(task: ClaimedTask, session: Session, usage?: Usage): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.#lockOwned(tx, task);
      await persist(tx, task, session, usage);
    });
  }

  /** Пауза: сессия в базе, суб-агенты в очереди, агент свободен. Всё одной транзакцией. */
  async suspend(task: ClaimedTask, session: Session, children: NewSubTask[], usage: Usage): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.#lockOwned(tx, task);
      await persist(tx, task, session, usage);
      await tx.insert(
        Task,
        children.map((c) => ({
          ...c,
          title: clean(c.title),
          prompt: clean(c.prompt),
          runId: task.runId,
          parentId: task.id,
        })),
      );
      await move(tx, "suspend", { id: task.id }, RELEASED);
      await notify(tx);
    });
  }

  async complete(task: ClaimedTask, result: string, session: Session, usage: Usage): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.#lockOwned(tx, task);
      await persist(tx, task, session, usage);
      await move(tx, "complete", { id: task.id }, {
        result: clean(result),
        error: null,
        finishedAt: () => "now()",
        lockToken: null,
      });
      await this.#settle(tx, task.id);
    });
  }

  /** Возвращает, что стало с задачей: повтор, окончательная ошибка или она уже не наша. */
  async fail(task: ClaimedTask, error: string, retryable: boolean): Promise<"retry" | "failed" | "lost"> {
    return this.db.transaction(async (tx) => {
      const current = await this.#lockOwned(tx, task).catch((err) => {
        if (err instanceof LeaseLostError) return null;
        throw err;
      });
      if (!current) return "lost";
      if (retryable && current.attempts < this.config.queue.maxAttempts) {
        const delay = this.config.queue.retryDelayMs * 2 ** (current.attempts - 1);
        await move(tx, "retry", { id: task.id }, {
          error: clean(error),
          availableAt: () => `now() + interval '${Math.round(delay)} milliseconds'`,
          ...RELEASED,
        });
        return "retry";
      }
      await move(tx, "fail", { id: task.id }, {
        error: clean(error),
        finishedAt: () => "now()",
        lockToken: null,
      });
      await this.#settle(tx, task.id);
      return "failed";
    });
  }

  /** Сервер останавливается: вернуть задачу в очередь, не тратя попытку. */
  async release(task: ClaimedTask): Promise<void> {
    await move(this.db.manager, "release", { id: task.id, lockToken: task.lockToken }, { attempts: () => "attempts - 1", ...RELEASED });
  }

  /** Задачи, чей агент перестал подавать признаки жизни. */
  async reapStale(): Promise<void> {
    const stale = (await this.db
      .createQueryBuilder(Task, "t")
      .where("t.status = 'running' AND t.heartbeatAt < now() - :ms * interval '1 millisecond'", {
        ms: this.config.queue.staleAfterMs,
      })
      .getMany()) as ClaimedTask[];
    for (const task of stale) {
      const outcome = await this.fail(task, `Агент ${task.agentId} перестал отвечать`, true);
      if (outcome !== "lost") {
        await this.log.warn("task.stale", `Агент перестал отвечать, ${outcome === "retry" ? "задача снова в очереди" : "попытки исчерпаны"}`, ctx(task));
      }
    }
  }

  async cancelRun(runId: string): Promise<boolean> {
    const cancelled = await this.db.transaction(async (tx) => {
      const run = await lockRun(tx, runId);
      if (run?.status !== "running") return false;
      await move(tx, "cancel", { runId }, { finishedAt: () => "now()", lockToken: null });
      await tx.update(Run, runId, { status: "cancelled", finishedAt: () => "now()" });
      return true;
    });
    if (cancelled) await this.log.warn("run.cancelled", "Запуск отменён", { runId });
    return cancelled;
  }

  /** Суб-агенты, созданные указанными вызовами spawn_agents. */
  subTasks(parentId: string, toolUseIds: string[]): Promise<Task[]> {
    return this.db.getRepository(Task).find({ where: { parentId, toolUseId: In(toolUseIds) }, order: { position: "ASC" } });
  }

  loadSession(taskId: string): Promise<Session | null> {
    return this.db.getRepository(Session).findOneBy({ taskId });
  }

  async orphanedModels(models: string[]): Promise<string[]> {
    const rows = await this.db
      .createQueryBuilder(Task, "t")
      .select("DISTINCT t.model", "model")
      .where("t.status = 'queued' AND t.model NOT IN (:...models)", { models })
      .getRawMany<{ model: string }>();
    return rows.map((r) => r.model);
  }

  async #lockOwned(tx: EntityManager, task: ClaimedTask): Promise<Task> {
    await lockRun(tx, task.runId);
    const current = await tx.findOne(Task, {
      where: { id: task.id, lockToken: task.lockToken, status: "running" },
      lock: { mode: "pessimistic_write" },
    });
    if (!current) throw new LeaseLostError();
    return current;
  }

  /** Задача закончилась: завершить запуск или разбудить родителя, если это был последний суб-агент. */
  async #settle(tx: EntityManager, taskId: string): Promise<void> {
    const task = await tx.findOneByOrFail(Task, { id: taskId });
    if (!task.parentId) {
      await tx.update(Run, task.runId, {
        status: task.status === "completed" ? "completed" : "failed",
        output: task.result,
        error: task.error,
        finishedAt: () => "now()",
      });
      return;
    }
    const unfinished = await tx.countBy(Task, { parentId: task.parentId, status: In(ACTIVE_STATUSES) });
    if (unfinished > 0) return;
    await move(
      tx,
      "resume",
      { id: task.parentId, lockToken: IsNull() },
      { priority: RESUMED_PRIORITY, attempts: 0, queuedAt: () => "now()", availableAt: () => "now()" },
    );
    await notify(tx);
  }
}

const RELEASED = { agentId: null, lockToken: null, heartbeatAt: null };

type TaskPatch = Omit<Parameters<typeof EntityManager.prototype.update<Task>>[2], "status">;

/** Единственное место, где меняется статус задачи: строки не в исходном статусе не затрагиваются. */
function move(tx: EntityManager, name: Transition, where: FindOptionsWhere<Task>, patch: TaskPatch): Promise<UpdateResult> {
  const { from, to } = TRANSITIONS[name];
  return tx.update(Task, { ...where, status: In(from) }, { ...patch, status: to });
}

export const ctx = (task: Task) => ({ runId: task.runId, taskId: task.id, agentId: task.agentId });

const lockRun = (tx: EntityManager, id: string) =>
  tx.findOne(Run, { where: { id }, lock: { mode: "pessimistic_write" } });

/** Уведомление уходит слушателям только после коммита. */
const notify = (tx: EntityManager) => tx.query("SELECT pg_notify($1, '')", [QUEUE_CHANNEL]);

async function persist(tx: EntityManager, task: Task, session: Session, usage?: Usage): Promise<void> {
  await tx.upsert(
    Session,
    {
      taskId: task.id,
      system: session.system,
      tools: session.tools as any,
      messages: session.messages as any,
      pendingResults: session.pendingResults as any,
      turns: session.turns,
      spawnRounds: session.spawnRounds,
      updatedAt: () => "now()",
    },
    ["taskId"],
  );
  if (usage) {
    await tx.increment(Task, { id: task.id }, "inputTokens", usage.inputTokens);
    await tx.increment(Task, { id: task.id }, "outputTokens", usage.outputTokens);
  }
}

