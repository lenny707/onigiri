import { createApp } from "./app.ts";
import { DEFAULT_DATABASE_URL } from "./db/data-source.ts";
import { errorText } from "./logger.ts";
import { loadRoles } from "./roles.ts";

try {
  const roles = loadRoles();
  const app = await createApp({ roles, mock: process.env.LLM_PROVIDER === "mock", databaseUrl: process.env.DATABASE_URL || DEFAULT_DATABASE_URL });

  const port = Number(process.env.PORT || 3000);
  console.log(`Интерфейс: ${await app.api.listen({ host: process.env.BIND_HOST || "127.0.0.1", port })}`);
  await app.pool.start();

  let stopping = false;
  const shutdown = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log("Останавливаюсь, незаконченные задачи вернутся в очередь…");
    await app.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
} catch (err) {
  const refused = (err as { code?: string }).code === "ECONNREFUSED";
  console.error(refused ? "Postgres недоступен. Запустите `npm run db` (Docker) или `npm run db:local`." : errorText(err));
  process.exit(1);
}
