import "reflect-metadata";
import { existsSync } from "node:fs";
import { DataSource } from "typeorm";
import { Agent, Log, Run, Session, Task } from "./entities.ts";
import * as migrations from "./migrations/index.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

export const DEFAULT_DATABASE_URL = "postgres://pipe:pipe@127.0.0.1:5433/pipe";

export function createDataSource(url = process.env.DATABASE_URL || DEFAULT_DATABASE_URL): DataSource {
  return new DataSource({
    type: "postgres",
    url,
    entities: [Run, Task, Session, Agent, Log],
    migrations: Object.values(migrations),
    migrationsRun: true,
  });
}

/** Для TypeORM CLI. */
export default createDataSource();
