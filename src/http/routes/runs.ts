import type { FastifyInstance } from "fastify";
import { Raw } from "typeorm";
import { z } from "zod";
import { Run, Task } from "../../db/entities.ts";
import { clean } from "../../shared/text.ts";
import type { ApiDeps } from "../deps.ts";
import { Id, TASK_SUMMARY } from "../schemas.ts";

const NewRun = z.strictObject({
  prompt: z.string().trim().min(1).max(100_000),
  role: z.string().optional(),
  model: z.string().optional(),
});
const RunsQuery = z.object({
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(1000).default(30),
});

export function runRoutes(app: FastifyInstance, { db, configs, roles, queue }: ApiDeps): void {
  app.get("/api/runs", async (req) => {
    const { q, limit } = RunsQuery.parse(req.query);
    const pattern = clean(q).replace(/[\\%_]/g, "\\$&");
    const runs = await db.getRepository(Run).find({
      select: { id: true, prompt: true, status: true, createdAt: true, finishedAt: true },
      where: pattern ? { prompt: Raw((column) => `${column} COLLATE "und-x-icu" ILIKE :pattern`, { pattern: `%${pattern}%` }) } : {},
      order: { createdAt: "DESC", id: "DESC" },
      take: limit + 1,
    });
    return {
      runs: runs.slice(0, limit).map((r) => ({ ...r, prompt: r.prompt.slice(0, 200) })),
      hasMore: runs.length > limit,
    };
  });

  app.post("/api/runs", async (req, reply) => {
    const body = NewRun.parse(req.body);
    const { version, config } = configs.current;
    const role = body.role ?? config.orchestrator.role;
    const model = body.model ?? config.orchestrator.model;
    if (!roles.has(role)) return reply.code(400).send({ error: `There is no role "${role}"` });
    if (!config.pool.some((p) => p.model === model)) return reply.code(400).send({ error: `Model "${model}" is not in the pool` });
    return reply.code(201).send(await queue.createRun(body.prompt, role, model, version));
  });

  app.get("/api/runs/:id", async (req, reply) => {
    const { id } = Id.parse(req.params);
    const run = await db.getRepository(Run).findOneBy({ id });
    if (!run) return reply.code(404).send({ error: "Run not found" });
    const tasks = await db.getRepository(Task).find({
      select: TASK_SUMMARY,
      where: { runId: id },
      order: { createdAt: "ASC", position: "ASC" },
    });
    return { ...run, tasks };
  });

  app.post("/api/runs/:id/cancel", async (req, reply) => {
    const { id } = Id.parse(req.params);
    if (await queue.cancelRun(id)) return { ok: true };
    return reply.code(409).send({ error: "Run not found or already finished" });
  });
}
