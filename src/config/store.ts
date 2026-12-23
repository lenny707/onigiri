import { isDeepStrictEqual } from "node:util";
import { IsNull, type DataSource, type EntityManager } from "typeorm";
import { DEFAULT_CONFIG, parsePoolConfig, type PoolConfig } from "./schema.ts";
import { ConfigVersion, Run } from "../db/entities.ts";

export const CONFIG_CHANNEL = "pipe_config";

export interface ConfigSnapshot {
  version: number;
  config: PoolConfig;
}

export class ConfigConflictError extends Error {
  statusCode = 409;
  constructor(version: number) {
    super(`The config has already changed: the current version is ${version}`);
  }
}

export class ConfigStore {
  #cache = new Map<number, PoolConfig>();
  #current: ConfigSnapshot | undefined;

  constructor(private db: DataSource) {}

  get current(): ConfigSnapshot {
    if (!this.#current) throw new Error("The config is not loaded yet");
    return this.#current;
  }

  async init(initial = DEFAULT_CONFIG): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lock(tx);
      const current = (await latest(tx)) ?? (await insert(tx, initial, null));
      await tx.update(Run, { configVersion: IsNull(), status: "running" }, { configVersion: current.version });
    });
    await this.refresh();
  }

  async save(config: PoolConfig, baseVersion: number): Promise<ConfigSnapshot> {
    const saved = await this.db.transaction(async (tx) => {
      await lock(tx);
      const current = await latest(tx);
      if (current && isDeepStrictEqual(current.config, config)) return current;
      if (current?.version !== baseVersion) throw new ConfigConflictError(current?.version ?? 0);
      return insert(tx, config, current);
    });
    this.#advance(saved);
    return saved;
  }

  async refresh(): Promise<void> {
    const version = await this.db.getRepository(ConfigVersion).maximum("version");
    if (version === null || version === this.#current?.version) return;
    this.#advance({ version, config: await this.get(version) });
  }

  async get(version: number, tx: EntityManager = this.db.manager): Promise<PoolConfig> {
    const cached = this.#cache.get(version);
    if (cached) return cached;
    const config = parsePoolConfig((await tx.findOneByOrFail(ConfigVersion, { version })).config);
    this.#cache.set(version, config);
    return config;
  }

  async forRun(runId: string, tx: EntityManager = this.db.manager): Promise<PoolConfig> {
    const run = await tx.findOneOrFail(Run, { select: { id: true, configVersion: true }, where: { id: runId } });
    return run.configVersion === null ? this.current.config : this.get(run.configVersion, tx);
  }

  #advance(next: ConfigSnapshot): void {
    if (!this.#current || next.version > this.#current.version) this.#current = next;
  }
}

const lock = (tx: EntityManager) => tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [CONFIG_CHANNEL]);

async function latest(tx: EntityManager): Promise<ConfigSnapshot | null> {
  const row = await tx.findOne(ConfigVersion, { where: {}, order: { version: "DESC" } });
  return row && { version: row.version, config: parsePoolConfig(row.config) };
}

async function insert(tx: EntityManager, config: PoolConfig, previous: ConfigSnapshot | null): Promise<ConfigSnapshot> {
  const version = (previous?.version ?? 0) + 1;
  await tx.insert(ConfigVersion, { version, config: config as any });
  await tx.query("SELECT pg_notify($1, '')", [CONFIG_CHANNEL]);
  return { version, config };
}
