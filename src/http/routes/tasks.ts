import type { FastifyInstance } from "fastify";
import { Session, Task } from "../../db/entities.ts";
import type { ApiDeps } from "../deps.ts";
import { Id } from "../schemas.ts";

export function taskRoutes(app: FastifyInstance, { db }: ApiDeps): void {
  app.get("/api/tasks/:id", async (req, reply) => {
    const { id } = Id.parse(req.params);
    const task = await db.getRepository(Task).findOneBy({ id });
    if (!task) return reply.code(404).send({ error: "Task not found" });
    const { lockToken: _, ...rest } = task;
    const session = await db.getRepository(Session).findOneBy({ taskId: id });
    return { ...rest, session };
  });
}
