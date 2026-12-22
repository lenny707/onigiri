import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { In, Raw, type DataSource } from "typeorm";
import { z } from "zod";
import type { ConfigStore } from "./config-store.ts";
import { parsePoolConfig, type PoolConfig } from "./config.ts";
import { Agent, ConfigVersion, Log, Run, Session, Task } from "./db/entities.ts";
import { clean, errorText } from "./logger.ts";
import type { TaskQueue } from "./queue.ts";
import { checkRoles, type Roles } from "./roles.ts";
import { ACTIVE_STATUSES } from "./transitions.ts";

const Id = z.object({ id: z.uuid() });
const NewRun = z.strictObject({
  prompt: z.string().trim().min(1).max(100_000),
  role: z.string().optional(),
  model: z.string().optional(),
});
const VersionId = z.object({ version: z.coerce.number().int().min(1).max(2_147_483_647) });
const ConfigEdit = z.strictObject({ baseVersion: z.number().int().positive(), config: z.unknown() });
const VersionsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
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
  configs: ConfigStore;
  roles: Roles;
  queue: TaskQueue;
  mock: boolean;
  onConfigSaved: (config: PoolConfig) => Promise<void>;
}): Promise<FastifyInstance> {
  const { db, configs, roles, queue, mock, onConfigSaved } = deps;
  const app = Fastify();

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: z.prettifyError(err) });
    const status = err.statusCode ?? 500;
    if (status >= 500) console.error(err);
    return reply.code(status).send({ error: status >= 500 ? "Internal server error" : err.message });
  });

  await app.register(fastifyStatic, { root: fileURLToPath(new URL("../public", import.meta.url)) });

  app.get("/api/config", async () => {
    const { version, config } = configs.current;
    return {
      version,
      config,
      mock: mock || config.pool.some((p) => p.provider === "mock"),
      roles: [...roles.values()].map(({ name, description, tools }) => ({ name, description, tools })),
    };
  });

  app.put("/api/config", async (req) => {
    const { baseVersion, config: raw } = ConfigEdit.parse(req.body);
    const config = parsePoolConfig(raw);
    checkRoles(config, roles);
    const { version } = await configs.save(config, baseVersion);
    onConfigSaved(config).catch((err) => console.error("Checking providers:", errorText(err)));
    return { version };
  });

  app.get("/api/config/versions", async (req) => {
    const { limit } = VersionsQuery.parse(req.query);
    return db
      .createQueryBuilder(ConfigVersion, "c")
      .select(["c.version AS version", 'c.created_at AS "createdAt"'])
      .addSelect((q) => q.select("count(*)::int").from(Run, "r").where("r.config_version = c.version"), "runs")
      .orderBy("c.version", "DESC")
      .limit(limit)
      .getRawMany();
  });

  app.get("/api/config/versions/:version", async (req, reply) => {
    const { version } = VersionId.parse(req.params);
    const found = await db.getRepository(ConfigVersion).findOneBy({ version });
    return found ?? reply.code(404).send({ error: "Config version not found" });
  });

  app.get("/api/state", async () => {
    const [agents, tasks] = await Promise.all([
      db.getRepository(Agent).find({ order: { configVersion: "DESC", model: "ASC", id: "ASC" } }),
      db.getRepository(Task).find({
        select: TASK_SUMMARY,
        where: { status: In(ACTIVE_STATUSES) },
        order: { priority: "DESC", queuedAt: "ASC", position: "ASC" },
      }),
    ]);
    return { now: new Date(), configVersion: configs.current.version, agents, tasks };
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

  app.get("/api/tasks/:id", async (req, reply) => {
    const { id } = Id.parse(req.params);
    const task = await db.getRepository(Task).findOneBy({ id });
    if (!task) return reply.code(404).send({ error: "Task not found" });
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
