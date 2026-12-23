import type { MigrationInterface, QueryRunner } from "typeorm";

interface OldEntry { model: string; provider: string; effort?: string; subAgentModel?: string }
interface OldConfig {
    orchestrator: { role: string; model: string; maxSubAgents: number; maxSpawnRounds: number };
    subAgents: { defaultModel: string };
    pool: OldEntry[];
    queue: Record<"pollIntervalMs" | "heartbeatMs" | "staleAfterMs" | "retryDelayMs", number>;
}

const MAX_PARALLEL = 100;

function convert({ orchestrator, subAgents, pool, queue }: OldConfig) {
    const settings = (model: string) => {
        const { provider, effort } = pool.find((entry) => entry.model === model)!;
        return { provider: provider === "codex-cli" ? provider : "claude-cli", model, ...(effort && { effort }) };
    };
    const subAgentModel = pool.find((entry) => entry.model === orchestrator.model)?.subAgentModel ?? subAgents.defaultModel;
    const { pollIntervalMs, heartbeatMs, staleAfterMs, retryDelayMs } = queue;
    return {
        orchestrator: { role: orchestrator.role, ...settings(orchestrator.model), maxSpawnRounds: orchestrator.maxSpawnRounds },
        subAgents: { ...settings(subAgentModel), maxParallel: Math.min(orchestrator.maxSubAgents, MAX_PARALLEL) },
        queue: { pollIntervalMs, heartbeatMs, staleAfterMs, retryDelayMs },
    };
}

export class TwoModels1798012800000 implements MigrationInterface {
    name = 'TwoModels1798012800000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        const versions: { version: number; config: OldConfig }[] = await queryRunner.query(`SELECT "version", "config" FROM "config_versions"`);
        for (const { version, config } of versions) {
            const next = convert(config);
            await queryRunner.query(`UPDATE "config_versions" SET "config" = $1 WHERE "version" = $2`, [JSON.stringify(next), version]);
            await queryRunner.query(
                `UPDATE "tasks" SET "model" = CASE WHEN "parent_id" IS NULL THEN $1 ELSE $2 END WHERE "status" IN ('queued', 'running', 'waiting') AND "run_id" IN (SELECT "id" FROM "runs" WHERE "config_version" = $3)`,
                [next.orchestrator.model, next.subAgents.model, version],
            );
        }
        await queryRunner.query(`DROP INDEX "tasks_queue_idx"`);
        await queryRunner.query(`CREATE INDEX "tasks_queue_idx" ON "tasks" ("priority", "queued_at") WHERE status = 'queued'`);
    }

    public async down(): Promise<void> {
        throw new Error("Config versions cannot be converted back to the pool of model groups");
    }

}
