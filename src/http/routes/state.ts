import type { FastifyInstance } from "fastify";
import { In } from "typeorm";
import { Agent, Task } from "../../db/entities.ts";
import { ACTIVE_STATUSES } from "../../queue/transitions.ts";
import type { ApiDeps } from "../deps.ts";
import { TASK_SUMMARY } from "../schemas.ts";

export function stateRoutes(app: FastifyInstance, { db, configs }: ApiDeps): void {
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
}
