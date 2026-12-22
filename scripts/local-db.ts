/** Postgres без Docker: бинарники из npm-пакета embedded-postgres, данные в .pgdata. */
import { existsSync } from "node:fs";
import EmbeddedPostgres from "embedded-postgres";

const pg = new EmbeddedPostgres({
  databaseDir: ".pgdata",
  user: "pipe",
  password: "pipe",
  port: 5433,
  persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
  onLog: () => {},
});
const fresh = !existsSync(".pgdata/PG_VERSION");
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase("pipe");
console.log("Postgres: postgres://pipe:pipe@127.0.0.1:5433/pipe (Ctrl+C — остановить)");

const keepAlive = setInterval(() => {}, 1 << 30);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(keepAlive);
    void pg.stop().finally(() => process.exit(0));
  });
}
