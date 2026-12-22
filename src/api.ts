import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { In, Raw, type DataSource } from "typeorm";
import { z } from "zod";
import type { Config } from "./config.ts";
import { Agent, Log, Run, Session, Task } from "./db/entities.ts";
import { clean } from "./logger.ts";
import type { TaskQueue } from "./queue.ts";
import type { Roles } from "./roles.ts";
import { ACTIVE_STATUSES } from "./transitions.ts";

const Id = z.object({ id: z.uuid() });
const NewRun = z.strictObject({
  prompt: z.string().trim().min(1).max(100_000),
  role: z.string().optional(),
  model: z.string().optional(),
});
const RunsQuery = z.object({
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(1000).default(30),
});
const LogsQuery = z.object({
  runId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

const TASK_SUMMARY = {
  id: true, runId: true, parentId: true, role: true, model: true, title: true, status: true, error: true,
  attempts: true, agentId: true, position: true, inputTokens: true, outputTokens: true,
  createdAt: true, queuedAt: true, startedAt: true, finishedAt: true,
} as const;

export async function createApi(deps: {
  db: DataSource;
  config: Config;
  roles: Roles;
  queue: TaskQueue;
}): Promise<FastifyInstance> {
  const { db, config, roles, queue } = deps;
  const app = Fastify();

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: z.prettifyError(err) });
    const status = err.statusCode ?? 500;
    if (status >= 500) console.error(err);
    return reply.code(status).send({ error: status >= 500 ? "Внутренняя ошибка сервера" : err.message });
  });

  await app.register(fastifyStatic, { root: fileURLToPath(new URL("../public", import.meta.url)) });

  app.get("/api/config", async () => ({
    mock: config.pool.some((p) => p.provider === "mock"),
    maxSubAgents: config.orchestrator.maxSubAgents,
    orchestrator: { role: config.orchestrator.role, model: config.orchestrator.model },
    models: config.pool.map(({ model, provider }) => ({ model, provider })),
    roles: [...roles.values()].map(({ name, description, tools }) => ({ name, description, tools })),
  }));

  app.get("/api/state", async () => {
    const [agents, tasks] = await Promise.all([
      db.getRepository(Agent).find({ order: { model: "ASC", id: "ASC" } }),
      db.getRepository(Task).find({
        select: TASK_SUMMARY,
        where: { status: In(ACTIVE_STATUSES) },
        order: { priority: "DESC", queuedAt: "ASC", position: "ASC" },
      }),
    ]);
    return { now: new Date(), agents, tasks };
  });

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
    const role = body.role ?? config.orchestrator.role;
    const model = body.model ?? config.orchestrator.model;
    if (!roles.has(role)) return reply.code(400).send({ error: `Нет роли "${role}"` });
    if (!config.pool.some((p) => p.model === model)) return reply.code(400).send({ error: `Модели "${model}" нет в пуле` });
    return reply.code(201).send(await queue.createRun(body.prompt, role, model));
  });

  app.get("/api/runs/:id", async (req, reply) => {
    const { id } = Id.parse(req.params);
    const run = await db.getRepository(Run).findOneBy({ id });
    if (!run) return reply.code(404).send({ error: "Запуск не найден" });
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
    return reply.code(409).send({ error: "Запуск не найден или уже завершён" });
  });

  app.get("/api/tasks/:id", async (req, reply) => {
    const { id } = Id.parse(req.params);
    const task = await db.getRepository(Task).findOneBy({ id });
    if (!task) return reply.code(404).send({ error: "Задача не найдена" });
    const { lockToken: _, ...rest } = task;
    const session = await db.getRepository(Session).findOneBy({ taskId: id });
    return { ...rest, session };
  });

  app.get("/api/logs", async (req) => {
    const { runId, taskId, limit } = LogsQuery.parse(req.query);
    return db.getRepository(Log).find({ where: { ...(runId && { runId }), ...(taskId && { taskId }) }, order: { id: "DESC" }, take: limit });
  });

  return app;
}
