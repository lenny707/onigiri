import { randomUUID } from "node:crypto";
import { In, IsNull, type DataSource, type EntityManager, type FindOptionsWhere, type UpdateResult } from "typeorm";
import type { ConfigStore } from "../config/store.ts";
import { ConfigVersion, Run, Session, Task } from "../db/entities.ts";
import type { Logger } from "../log/logger.ts";
import { clean } from "../shared/text.ts";
import { ACTIVE_STATUSES, TRANSITIONS, type Transition } from "./transitions.ts";

export const QUEUE_CHANNEL = "pipe_queue";
const RESUMED_PRIORITY = 10;

export type ClaimedTask = Task & { lockToken: string; agentId: string };
export type NewSubTask = Pick<Task, "role" | "model" | "title" | "prompt" | "toolUseId" | "position">;
export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export class LeaseLostError extends Error {
  constructor() {
    super("the task is no longer assigned to this agent");
  }
}

export class TaskQueue {
  constructor(private db: DataSource, private configs: ConfigStore, private log: Logger) {}

  async createRun(prompt: string, role: string, model: string, configVersion = this.configs.current.version): Promise<{ runId: string; taskId: string }> {
    const ids = await this.db.transaction(async (tx) => {
      const run = await tx.save(tx.create(Run, { prompt: clean(prompt), configVersion }));
      const task = await tx.save(
        tx.create(Task, { runId: run.id, role, model, title: clean(prompt).slice(0, 120), prompt: clean(prompt) }),
      );
      await notify(tx);
      return { runId: run.id, taskId: task.id };
    });
    await this.log.info("run.created", `Run created, task "${role}" (${model}) queued, config version ${configVersion}`, ids);
    return ids;
  }

  async claim(agentId: string, model: string, configVersion = this.configs.current.version): Promise<ClaimedTask | null> {
    return this.db.transaction(async (tx) => {
      const task = await tx
        .createQueryBuilder(Task, "t")
        .where("t.status = 'queued' AND t.model = :model AND t.availableAt <= now()", { model })
        .andWhere("t.run_id IN (SELECT id FROM runs WHERE config_version = :configVersion)", { configVersion })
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

  async heartbeat(task: ClaimedTask): Promise<boolean> {
    const res = await this.db
      .getRepository(Task)
      .update({ id: task.id, lockToken: task.lockToken, status: "running" }, { heartbeatAt: () => "now()" });
    return res.affected === 1;
  }

  async saveProgress(task: ClaimedTask, session: Session, usage?: Usage): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.#lockOwned(tx, task);
      await persist(tx, task, session, usage);
    });
  }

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

  async fail(task: ClaimedTask, error: string, retryable: boolean): Promise<"retry" | "failed" | "lost"> {
    return this.db.transaction(async (tx) => {
      const current = await this.#lockOwned(tx, task).catch((err) => {
        if (err instanceof LeaseLostError) return null;
        throw err;
      });
      if (!current) return "lost";
      const { maxAttempts, retryDelayMs } = (await this.configs.forRun(task.runId, tx)).queue;
      if (retryable && current.attempts < maxAttempts) {
        const delay = retryDelayMs * 2 ** (current.attempts - 1);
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

  async release(task: ClaimedTask): Promise<void> {
    await move(this.db.manager, "release", { id: task.id, lockToken: task.lockToken }, { attempts: () => "attempts - 1", ...RELEASED });
  }

  async reapStale(): Promise<void> {
    const stale = (await this.db
      .createQueryBuilder(Task, "t")
      .innerJoin(Run, "r", "r.id = t.run_id")
      .innerJoin(ConfigVersion, "c", "c.version = r.config_version")
      .where("t.status = 'running'")
      .andWhere("t.heartbeatAt < now() - (c.config->'queue'->>'staleAfterMs')::integer * interval '1 millisecond'")
      .getMany()) as ClaimedTask[];
    for (const task of stale) {
      const outcome = await this.fail(task, `Agent ${task.agentId} stopped responding`, true);
      if (outcome !== "lost") {
        await this.log.warn("task.stale", `The agent stopped responding, ${outcome === "retry" ? "the task is queued again" : "no attempts left"}`, ctx(task));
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
    if (cancelled) await this.log.warn("run.cancelled", "Run cancelled", { runId });
    return cancelled;
  }

  subTasks(parentId: string, toolUseIds: string[]): Promise<Task[]> {
    return this.db.getRepository(Task).find({ where: { parentId, toolUseId: In(toolUseIds) }, order: { position: "ASC" } });
  }

  loadSession(taskId: string): Promise<Session | null> {
    return this.db.getRepository(Session).findOneBy({ taskId });
  }

  async activeConfigVersions(): Promise<number[]> {
    const rows = await this.db
      .createQueryBuilder(Run, "r")
      .select("DISTINCT r.config_version", "version")
      .where("r.status = 'running' AND r.config_version IS NOT NULL")
      .orderBy("version", "DESC")
      .getRawMany<{ version: number }>();
    return rows.map((r) => r.version);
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

function move(tx: EntityManager, name: Transition, where: FindOptionsWhere<Task>, patch: TaskPatch): Promise<UpdateResult> {
  const { from, to } = TRANSITIONS[name];
  return tx.update(Task, { ...where, status: In(from) }, { ...patch, status: to });
}

export const ctx = (task: Task) => ({ runId: task.runId, taskId: task.id, agentId: task.agentId });

const lockRun = (tx: EntityManager, id: string) =>
  tx.findOne(Run, { where: { id }, lock: { mode: "pessimistic_write" } });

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

