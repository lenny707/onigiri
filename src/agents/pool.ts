import { EventEmitter, once } from "node:events";
import pg from "pg";
import { In, Not, type DataSource } from "typeorm";
import type { ModelSettings, PoolConfig, Provider } from "../config/schema.ts";
import { CONFIG_CHANNEL, type ConfigStore } from "../config/store.ts";
import { Agent } from "../db/entities.ts";
import type { Logger } from "../log/logger.ts";
import { errorText } from "../shared/text.ts";
import { FatalError, type LlmProvider } from "../llm/types.ts";
import { ctx, LeaseLostError, QUEUE_CHANNEL, type AgentKind, type ClaimedTask, type TaskQueue } from "../queue/queue.ts";
import type { TaskRunner } from "./runner.ts";

const MAINTENANCE_MS = 2000;
const AGENT_EXPIRY_MS = 60_000;
const ORCHESTRATORS = 1;

export interface PoolDeps {
  db: DataSource;
  databaseUrl: string;
  configs: ConfigStore;
  queue: TaskQueue;
  runner: TaskRunner;
  log: Logger;
  providers: Record<Provider, LlmProvider>;
}

interface Slot {
  id: string;
  version: number;
  config: PoolConfig;
  kind: AgentKind;
  settings: ModelSettings;
}
type RunningSlot = Slot & { retired: boolean; done: Promise<void> };

export class AgentPool {
  #stop = new AbortController();
  #wake = new EventEmitter().setMaxListeners(0);
  #slots = new Map<string, RunningSlot>();
  #sync: Promise<void> = Promise.resolve();
  #syncQueued = false;
  #appliedVersion: number | undefined;
  #timer: NodeJS.Timeout | undefined;
  #listener: pg.Client | undefined;

  constructor(private deps: PoolDeps, private instance = process.env.INSTANCE_ID ?? "main") {}

  async start(): Promise<void> {
    const first = this.#reconcile();
    this.#sync = first.catch(() => {});
    await first;

    void this.#listen();
    this.#timer = setInterval(() => void this.#maintain(), MAINTENANCE_MS);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    this.#wake.emit("wake");
    clearInterval(this.#timer);
    await this.#sync;
    await Promise.all([...this.#slots.values()].map((s) => s.done));
    await this.#listener?.end().catch(() => {});
    await this.deps.db.getRepository(Agent).delete({ instance: this.instance });
  }

  #requestSync(): Promise<void> {
    if (this.#syncQueued) return this.#sync;
    this.#syncQueued = true;
    this.#sync = this.#sync
      .then(() => {
        this.#syncQueued = false;
        return this.#reconcile();
      })
      .catch((err) => console.error("Applying the config:", errorText(err)));
    return this.#sync;
  }

  async #reconcile(): Promise<void> {
    const { db, configs, log } = this.deps;
    if (this.#stop.signal.aborted) return;
    await configs.refresh();
    const { version, config } = configs.current;
    const desired = await this.#desiredSlots(version);

    for (const slot of this.#slots.values()) slot.retired = !desired.has(slot.id);
    if ([...this.#slots.values()].some((s) => s.retired)) this.#wake.emit("wake");

    const added = [...desired.values()].filter((s) => !this.#slots.has(s.id));
    const agents = db.getRepository(Agent);
    await agents.delete({ instance: this.instance, id: Not(In([...desired.keys(), ...this.#slots.keys()])) });
    if (added.length > 0) {
      await agents.upsert(
        added.map(({ id, version: configVersion, settings }) => ({
          id,
          configVersion,
          model: settings.model,
          provider: settings.provider,
          instance: this.instance,
          taskId: null,
          busySince: null,
          lastSeenAt: () => "now()",
        })),
        ["id"],
      );
    }
    for (const slot of added) this.#startSlot(slot);

    if (this.#appliedVersion !== version) {
      this.#appliedVersion = version;
      await log.info("pool.configured", `Config version ${version}: orchestrator ${config.orchestrator.model}, sub-agents ${config.subAgents.model} × ${config.subAgents.maxParallel}`);
    }
  }

  async #desiredSlots(current: number): Promise<Map<string, Slot>> {
    const slots = new Map<string, Slot>();
    const prefix = this.instance === "main" ? "" : `${this.instance}/`;
    for (const version of new Set([current, ...(await this.deps.queue.activeConfigVersions())])) {
      const config = await this.deps.configs.get(version);
      const add = (kind: AgentKind, settings: ModelSettings, count: number) => {
        for (let i = 1; i <= count; i++) {
          const id = `${prefix}${kind}@v${version}-${i}`;
          slots.set(id, { id, version, config, kind, settings });
        }
      };
      add("orchestrator", config.orchestrator, ORCHESTRATORS);
      add("sub-agent", config.subAgents, config.subAgents.maxParallel);
    }
    return slots;
  }

  #startSlot(slot: Slot): void {
    const running: RunningSlot = { ...slot, retired: false, done: Promise.resolve() };
    this.#slots.set(slot.id, running);
    running.done = this.#slotLoop(running).then(() => {
      this.#slots.delete(slot.id);
      if (!this.#stop.signal.aborted) void this.#requestSync();
    });
  }

  async #slotLoop(slot: RunningSlot): Promise<void> {
    while (!this.#stop.signal.aborted && !slot.retired) {
      try {
        const task = await this.deps.queue.claim(slot.id, slot.kind, slot.version);
        if (task) await this.#execute(task, slot);
        else await this.#idle(slot);
      } catch (err) {
        console.error(`[${slot.id}]`, errorText(err));
        await this.#idle(slot);
      }
    }
  }

  async #execute(task: ClaimedTask, { id, config, settings }: Slot): Promise<void> {
    const { db, queue, runner, log, providers } = this.deps;
    const agents = db.getRepository(Agent);
    const lost = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, lost.signal]);
    const heartbeat = setInterval(() => {
      queue.heartbeat(task).then((ok) => ok || lost.abort(), (err) => console.error(`[${id}] heartbeat:`, errorText(err)));
    }, config.queue.heartbeatMs);

    try {
      await agents.update(id, { taskId: task.id, busySince: () => "now()" });
      await log.info("task.claimed", `Role ${task.role}, attempt ${task.attempts}: ${task.title}`, ctx(task));
      await runner.run(task, config, settings, providers[settings.provider], signal);
    } catch (err) {
      if (this.#stop.signal.aborted) {
        await queue.release(task);
        await log.warn("task.released", "The server is stopping, the task was returned to the queue", ctx(task));
      } else if (lost.signal.aborted || err instanceof LeaseLostError) {
        await log.warn("task.lost", "Work interrupted: the task was cancelled or given to another agent", ctx(task));
      } else {
        const outcome = await queue.fail(task, errorText(err), !(err instanceof FatalError));
        if (outcome === "retry") await log.warn("task.retry", `Error, will retry: ${errorText(err)}`, ctx(task));
        if (outcome === "failed") await log.error("task.failed", errorText(err), ctx(task));
      }
    } finally {
      clearInterval(heartbeat);
      await agents.update(id, { taskId: null, busySince: null });
    }
  }

  async #idle(slot: Slot): Promise<void> {
    const timeout = AbortSignal.timeout(slot.config.queue.pollIntervalMs);
    const signal = AbortSignal.any([timeout, this.#stop.signal]);
    await once(this.#wake, "wake", { signal }).catch(() => {});
  }

  async #maintain(): Promise<void> {
    void this.#requestSync();
    try {
      const agents = this.deps.db.getRepository(Agent);
      await agents.update({ instance: this.instance }, { lastSeenAt: () => "now()" });
      await agents
        .createQueryBuilder()
        .delete()
        .where("last_seen_at < now() - :ms * interval '1 millisecond'", { ms: AGENT_EXPIRY_MS })
        .execute();
      await this.deps.queue.reapStale();
    } catch (err) {
      console.error("Queue maintenance:", errorText(err));
    }
  }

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
    client.on("notification", ({ channel }) => {
      if (channel === CONFIG_CHANNEL) void this.#requestSync();
      else this.#wake.emit("wake");
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${QUEUE_CHANNEL}; LISTEN ${CONFIG_CHANNEL}`);
    } catch {
      reconnect();
    }
  }
}
