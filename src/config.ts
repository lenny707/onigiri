import { z } from "zod";

const MAX_DELAY_MS = 86_400_000;
const positive = z.number().int().positive();

const PoolEntrySchema = z.strictObject({
  name: z.string().regex(/^[\w.-]+$/),
  provider: z.enum(["claude-cli", "codex-cli", "anthropic", "mock"]),
  model: z.string().min(1),
  count: positive.max(100),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  fallbacks: z.boolean().default(false),
  subAgentModel: z.string().optional(),
});

const PoolConfigSchema = z
  .strictObject({
    orchestrator: z.strictObject({
      role: z.string(),
      model: z.string(),
      maxSubAgents: positive,
      maxSpawnRounds: positive,
    }),
    subAgents: z.strictObject({ defaultModel: z.string() }),
    pool: z.array(PoolEntrySchema).min(1),
    queue: z.strictObject({
      pollIntervalMs: positive.max(MAX_DELAY_MS),
      heartbeatMs: positive.max(MAX_DELAY_MS),
      staleAfterMs: positive.max(MAX_DELAY_MS),
      maxAttempts: positive,
      retryDelayMs: z.number().int().min(0).max(MAX_DELAY_MS),
    }),
    limits: z.strictObject({
      maxTurns: positive,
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
    for (const { name, subAgentModel } of c.pool) {
      if (subAgentModel && !models.includes(subAgentModel)) fail(`pool "${name}": subAgentModel "${subAgentModel}" нет в pool`);
    }
    if (c.queue.staleAfterMs < c.queue.heartbeatMs * 3) fail("queue.staleAfterMs должен быть хотя бы втрое больше heartbeatMs");
  });

export type PoolConfig = z.infer<typeof PoolConfigSchema>;
export type PoolEntry = PoolConfig["pool"][number];

export const parsePoolConfig = (raw: unknown): PoolConfig => PoolConfigSchema.parse(raw, { error: z.locales.ru().localeError });

export const DEFAULT_CONFIG = parsePoolConfig({
  orchestrator: { role: "orchestrator", model: "claude-opus-5-6", maxSubAgents: 3, maxSpawnRounds: 3 },
  subAgents: { defaultModel: "claude-sonnet-5-6" },
  pool: [
    { name: "opus", provider: "claude-cli", model: "claude-opus-5-6", count: 1, effort: "medium" },
    { name: "sonnet", provider: "claude-cli", model: "claude-sonnet-5-6", count: 3, effort: "medium" },
    { name: "gpt-astra", provider: "codex-cli", model: "gpt-6.3-astra", count: 1, effort: "medium", subAgentModel: "gpt-6.2-sol" },
    { name: "gpt-sol", provider: "codex-cli", model: "gpt-6.2-sol", count: 3, effort: "medium" },
  ],
  queue: { pollIntervalMs: 1000, heartbeatMs: 3000, staleAfterMs: 30000, maxAttempts: 3, retryDelayMs: 3000 },
  limits: { maxTurns: 20, maxTokens: 64000 },
});
