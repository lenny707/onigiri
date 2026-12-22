import { EventEmitter, once } from "node:events";
import pg from "pg";
import type { DataSource } from "typeorm";
import type { Config, PoolEntry } from "./config.ts";
import { Agent } from "./db/entities.ts";
import { errorText, type Logger } from "./logger.ts";
import { FatalError, type LlmProvider } from "./llm/types.ts";
import { ctx, LeaseLostError, QUEUE_CHANNEL, type ClaimedTask, type TaskQueue } from "./queue.ts";
import type { TaskRunner } from "./runner.ts";

export interface PoolDeps {
  db: DataSource;
  databaseUrl: string;
  config: Config;
  queue: TaskQueue;
  runner: TaskRunner;
  log: Logger;
  providers: Record<PoolEntry["provider"], LlmProvider>;
}

/** Пул агентов: каждый слот сам берёт из очереди задачи для своей модели. */
export class AgentPool {
  #stop = new AbortController();
  #wake = new EventEmitter().setMaxListeners(0);
  #slots: Promise<void>[] = [];
  #timer: NodeJS.Timeout | undefined;
  #listener: pg.Client | undefined;

  constructor(private deps: PoolDeps, private instance = process.env.INSTANCE_ID ?? "main") {}

  async start(): Promise<void> {
    const { db, config, log, queue } = this.deps;
    const slots = config.pool.flatMap((entry) =>
      Array.from({ length: entry.count }, (_, i) => ({
        entry,
        // Имя экземпляра нужно, только если серверов несколько.
        id: `${this.instance === "main" ? "" : `${this.instance}/`}${entry.name}-${i + 1}`,
      })),
    );
    await db.getRepository(Agent).delete({ instance: this.instance });
    await db.getRepository(Agent).upsert(
      slots.map(({ entry, id }) => ({
        id,
        instance: this.instance,
        model: entry.model,
        provider: entry.provider,
        taskId: null,
        busySince: null,
        lastSeenAt: () => "now()",
      })),
      ["id"],
    );
    const orphaned = await queue.orphanedModels(config.pool.map((p) => p.model));
    if (orphaned.length > 0) await log.warn("pool.no_agent", `В очереди есть задачи для моделей, которых нет в пуле: ${orphaned.join(", ")}`);

    void this.#listen();
    this.#timer = setInterval(() => void this.#maintain(), config.queue.heartbeatMs);
    this.#slots = slots.map(({ entry, id }) => this.#slotLoop(id, entry));
    await log.info("pool.started", `Пул запущен: ${config.pool.map((p) => `${p.name} × ${p.count}`).join(", ")}`);
  }

  /** Незаконченные задачи возвращаются в очередь; сохранённые ходы не пропадут. */
  async stop(): Promise<void> {
    this.#stop.abort();
    this.#wake.emit("wake");
    clearInterval(this.#timer);
    await Promise.all(this.#slots);
    await this.#listener?.end().catch(() => {});
    await this.deps.db.getRepository(Agent).delete({ instance: this.instance });
  }

  async #slotLoop(id: string, entry: PoolEntry): Promise<void> {
    while (!this.#stop.signal.aborted) {
      try {
        const task = await this.deps.queue.claim(id, entry.model);
        if (task) await this.#execute(task, id, entry);
        else await this.#idle();
      } catch (err) {
        // Сюда попадают сбои самой базы. Задачу, если она осталась за нами, вернёт reapStale.
        console.error(`[${id}]`, errorText(err));
        await this.#idle();
      }
    }
  }

  async #execute(task: ClaimedTask, id: string, entry: PoolEntry): Promise<void> {
    const { db, queue, runner, log, config, providers } = this.deps;
    const agents = db.getRepository(Agent);
    const lost = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, lost.signal]);
    const heartbeat = setInterval(() => {
      queue.heartbeat(task).then((ok) => ok || lost.abort(), (err) => console.error(`[${id}] heartbeat:`, errorText(err)));
    }, config.queue.heartbeatMs);

    try {
      await agents.update(id, { taskId: task.id, busySince: () => "now()" });
      await log.info("task.claimed", `Роль ${task.role}, попытка ${task.attempts}: ${task.title}`, ctx(task));
      await runner.run(task, entry, providers[entry.provider], signal);
    } catch (err) {
      if (this.#stop.signal.aborted) {
        await queue.release(task);
        await log.warn("task.released", "Сервер останавливается, задача возвращена в очередь", ctx(task));
      } else if (lost.signal.aborted || err instanceof LeaseLostError) {
        await log.warn("task.lost", "Работа прервана: задачу отменили или передали другому агенту", ctx(task));
      } else {
        const outcome = await queue.fail(task, errorText(err), !(err instanceof FatalError));
        if (outcome === "retry") await log.warn("task.retry", `Ошибка, будет повтор: ${errorText(err)}`, ctx(task));
        if (outcome === "failed") await log.error("task.failed", errorText(err), ctx(task));
      }
    } finally {
      clearInterval(heartbeat);
      await agents.update(id, { taskId: null, busySince: null });
    }
  }

  /** Ждёт уведомления об очереди; таймаут страхует от пропущенного и ловит отложенные повторы. */
  async #idle(): Promise<void> {
    const timeout = AbortSignal.timeout(this.deps.config.queue.pollIntervalMs);
    const signal = AbortSignal.any([timeout, this.#stop.signal]);
    await once(this.#wake, "wake", { signal }).catch(() => {});
  }

  async #maintain(): Promise<void> {
    try {
      const agents = this.deps.db.getRepository(Agent);
      await agents.update({ instance: this.instance }, { lastSeenAt: () => "now()" });
      await agents
        .createQueryBuilder()
        .delete()
        .where("last_seen_at < now() - :ms * interval '1 millisecond'", { ms: this.deps.config.queue.staleAfterMs })
        .execute();
      await this.deps.queue.reapStale();
    } catch (err) {
      console.error("Обслуживание очереди:", errorText(err));
    }
  }

  /** LISTEN требует постоянного соединения, поэтому живёт вне пула TypeORM. */
  async #listen(): Promise<void> {
    if (this.#stop.signal.aborted) return;
    const client = new pg.Client({ connectionString: this.deps.databaseUrl });
    this.#listener = client;
    let retried = false;
    const reconnect = () => {
      if (retried || this.#stop.signal.aborted) return;
      retried = true;
      client.end().catch(() => {});
      setTimeout(() => void this.#listen(), 2000).unref();
    };
    client.on("error", reconnect);
    client.on("end", reconnect);
    client.on("notification", () => this.#wake.emit("wake"));
    try {
      await client.connect();
      await client.query(`LISTEN ${QUEUE_CHANNEL}`);
    } catch {
      reconnect();
    }
  }
}
