import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parsePoolConfig } from "../../config/schema.ts";
import { ConfigVersion, Run } from "../../db/entities.ts";
import { checkRoles } from "../../roles/roles.ts";
import { errorText } from "../../shared/text.ts";
import type { ApiDeps } from "../deps.ts";

const VersionId = z.object({ version: z.coerce.number().int().min(1).max(2_147_483_647) });
const ConfigEdit = z.strictObject({ baseVersion: z.number().int().positive(), config: z.unknown() });
const VersionsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

export function configRoutes(app: FastifyInstance, { db, configs, roles, mock, listModels, onConfigSaved }: ApiDeps): void {
  app.get("/api/config", async () => {
    const { version, config } = configs.current;
    return {
      version,
      config,
      mock,
      roles: [...roles.values()].map(({ name, description, tools }) => ({ name, description, tools })),
    };
  });

  app.get("/api/models", () => listModels());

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
}
