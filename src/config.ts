import { readFileSync } from "node:fs";
import { z } from "zod";

const positive = z.number().int().positive();

const PoolEntrySchema = z.strictObject({
  name: z.string().regex(/^[\w.-]+$/),
  provider: z.enum(["claude-cli", "anthropic", "mock"]),
  model: z.string().min(1),
  count: positive,
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  /** Только для anthropic: передать другой модели запрос, отклонённый классификатором. */
  fallbacks: z.boolean().default(false),
});

const ConfigSchema = z
  .strictObject({
    server: z.strictObject({ host: z.string(), port: z.number().int().min(0) }),
    orchestrator: z.strictObject({
      role: z.string(),
      model: z.string(),
      /** Сколько суб-агентов можно запустить за одну паузу оркестратора. */
      maxSubAgents: positive,
      /** Сколько раз оркестратор может запускать группы суб-агентов. */
      maxSpawnRounds: positive,
    }),
    subAgents: z.strictObject({ defaultModel: z.string() }),
    pool: z.array(PoolEntrySchema).min(1),
    queue: z.strictObject({
      pollIntervalMs: positive,
      heartbeatMs: positive,
      staleAfterMs: positive,
      maxAttempts: positive,
      retryDelayMs: z.number().int().min(0),
    }),
    limits: z.strictObject({
      maxTurns: positive,
      /** Только для anthropic. */
      maxTokens: positive,
    }),
  })
  .superRefine((c, ctx) => {
    const models = c.pool.map((p) => p.model);
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    if (new Set(models).size !== models.length) fail("pool: каждая модель должна встречаться один раз");
    if (new Set(c.pool.map((p) => p.name)).size !== c.pool.length) fail("pool: имена должны быть уникальны");
    if (!models.includes(c.orchestrator.model)) fail(`orchestrator.model "${c.orchestrator.model}" нет в pool`);
    if (!models.includes(c.subAgents.defaultModel)) fail(`subAgents.defaultModel "${c.subAgents.defaultModel}" нет в pool`);
    if (c.queue.staleAfterMs < c.queue.heartbeatMs * 3) fail("queue.staleAfterMs должен быть хотя бы втрое больше heartbeatMs");
  });

export type Config = z.infer<typeof ConfigSchema>;
export type PoolEntry = Config["pool"][number];

export function parseConfig(raw: unknown): Config {
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Ошибка в config.json:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadConfig(path = process.env.CONFIG_PATH ?? "config.json"): Config {
  const config = parseConfig(JSON.parse(readFileSync(path, "utf8")));
  if (process.env.LLM_PROVIDER === "mock") for (const entry of config.pool) entry.provider = "mock";
  return config;
}
