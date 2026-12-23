import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "./deps.ts";
import { configRoutes } from "./routes/config.ts";
import { logRoutes } from "./routes/logs.ts";
import { runRoutes } from "./routes/runs.ts";
import { stateRoutes } from "./routes/state.ts";
import { taskRoutes } from "./routes/tasks.ts";

export async function createApi(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify();

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: z.prettifyError(err) });
    const status = err.statusCode ?? 500;
    if (status >= 500) console.error(err);
    return reply.code(status).send({ error: status >= 500 ? "Internal server error" : err.message });
  });

  await app.register(fastifyStatic, { root: fileURLToPath(new URL("../../public", import.meta.url)) });

  for (const register of [configRoutes, stateRoutes, runRoutes, taskRoutes, logRoutes]) register(app, deps);
  return app;
}
