import type { DataSource } from "typeorm";
import type { PoolConfig, Provider } from "../config/schema.ts";
import type { ConfigStore } from "../config/store.ts";
import type { TaskQueue } from "../queue/queue.ts";
import type { Roles } from "../roles/roles.ts";

export interface ApiDeps {
  db: DataSource;
  configs: ConfigStore;
  roles: Roles;
  queue: TaskQueue;
  mock: boolean;
  listModels: () => Promise<Record<Provider, string[]>>;
  onConfigSaved: (config: PoolConfig) => Promise<void>;
}
