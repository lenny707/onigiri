import "reflect-metadata";
import { existsSync } from "node:fs";
import { DataSource } from "typeorm";
import { DEFAULT_DATABASE_URL } from "./default-url.ts";
import { Agent, ConfigVersion, Log, Run, Session, Task } from "./entities.ts";
import * as migrations from "./migrations/index.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

export { DEFAULT_DATABASE_URL };

export function createDataSource(url = process.env.DATABASE_URL || DEFAULT_DATABASE_URL): DataSource {
  return new DataSource({
    type: "postgres",
    url,
    entities: [ConfigVersion, Run, Task, Session, Agent, Log],
    migrations: Object.values(migrations),
    migrationsRun: true,
  });
}

export default createDataSource();
