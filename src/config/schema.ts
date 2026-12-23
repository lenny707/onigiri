import { z } from "zod";

const MAX_DELAY_MS = 86_400_000;
const positive = z.number().int().positive();

export const PROVIDERS = ["claude-cli", "codex-cli"] as const;
export type Provider = (typeof PROVIDERS)[number];

const modelSettings = {
  provider: z.enum(PROVIDERS),
  model: z.string().min(1),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
};

const PoolConfigSchema = z
  .strictObject({
    orchestrator: z.strictObject({ role: z.string(), ...modelSettings, maxSpawnRounds: positive }),
    subAgents: z.strictObject({ ...modelSettings, maxParallel: positive.max(100) }),
    queue: z.strictObject({
      pollIntervalMs: positive.max(MAX_DELAY_MS),
      heartbeatMs: positive.max(MAX_DELAY_MS),
      staleAfterMs: positive.max(MAX_DELAY_MS),
      maxAttempts: positive,
      retryDelayMs: z.number().int().min(0).max(MAX_DELAY_MS),
    }),
    limits: z.strictObject({ maxTurns: positive }),
  })
  .refine((c) => c.queue.staleAfterMs >= c.queue.heartbeatMs * 3, "queue.staleAfterMs must be at least three times heartbeatMs");

export type PoolConfig = z.infer<typeof PoolConfigSchema>;
export type ModelSettings = Pick<PoolConfig["subAgents"], "provider" | "model" | "effort">;

export const parsePoolConfig = (raw: unknown): PoolConfig => PoolConfigSchema.parse(raw);

export const DEFAULT_CONFIG = parsePoolConfig({
  orchestrator: { role: "orchestrator", provider: "claude-cli", model: "claude-opus-5-6", effort: "medium", maxSpawnRounds: 3 },
  subAgents: { provider: "claude-cli", model: "claude-sonnet-5-6", effort: "medium", maxParallel: 3 },
  queue: { pollIntervalMs: 1000, heartbeatMs: 3000, staleAfterMs: 30000, maxAttempts: 3, retryDelayMs: 3000 },
  limits: { maxTurns: 20 },
});
