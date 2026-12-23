import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Log } from "../../db/entities.ts";
import type { ApiDeps } from "../deps.ts";

const LogsQuery = z.object({
  runId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

export function logRoutes(app: FastifyInstance, { db }: ApiDeps): void {
  app.get("/api/logs", async (req) => {
    const { runId, taskId, limit } = LogsQuery.parse(req.query);
    return db.getRepository(Log).find({ where: { ...(runId && { runId }), ...(taskId && { taskId }) }, order: { id: "DESC" }, take: limit });
  });
}
