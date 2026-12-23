import { z } from "zod";
import type { PoolConfig, PoolEntry } from "../config/schema.ts";
import type { Task } from "../db/entities.ts";
import type { ToolDef, ToolResult, ToolUse } from "../llm/types.ts";
import type { NewSubTask } from "../queue/queue.ts";
import { subAgentModel, type Role, type Roles } from "../roles/roles.ts";

const SpawnInput = z.object({
  agents: z
    .array(
      z.object({
        role: z.string(),
        title: z.string().min(1),
        task: z.string().min(1),
        model: z.string().optional(),
      }),
    )
    .min(1),
});

const subRoles = (roles: Roles) => [...roles.values()].filter((r) => !r.tools.includes("spawn_agents"));

export function buildTools(role: Role, roles: Roles, config: PoolConfig): ToolDef[] {
  return role.tools.map((name): ToolDef => {
    if (name === "web_search") {
      return { type: "web_search_20260318", name: "web_search", max_uses: 8, allowed_callers: ["direct"] };
    }
    const available = subRoles(roles);
    const max = config.orchestrator.maxSubAgents;
    return {
      name: "spawn_agents",
      description: [
        `Starts sub-agents in parallel, at most ${max} at a time. Your session pauses and continues when all of them finish; the answer contains the result of each one.`,
        `A group of agents can be started at most ${config.orchestrator.maxSpawnRounds} times per task.`,
        "Roles:",
        ...available.map((r) => `- ${r.name}: ${r.description}`),
      ].join("\n"),
      eager_input_streaming: true,
      input_schema: {
        type: "object",
        properties: {
          agents: {
            type: "array",
            minItems: 1,
            maxItems: max,
            items: {
              type: "object",
              properties: {
                role: { type: "string", enum: available.map((r) => r.name) },
                title: { type: "string", description: "Short title of the assignment, up to 80 characters" },
                task: { type: "string", description: "Full self-contained text of the assignment" },
                model: {
                  type: "string",
                  enum: config.pool.map((p) => p.model),
                  description: "Omit if the default model for the role is suitable",
                },
              },
              required: ["role", "title", "task"],
            },
          },
        },
        required: ["agents"],
      },
    };
  });
}

export function planSpawn(
  calls: ToolUse[],
  opts: { roles: Roles; config: PoolConfig; role: Role; agent: PoolEntry; spawnRounds: number },
): { children: NewSubTask[]; rejected: ToolResult[] } {
  const { roles, config, role, agent, spawnRounds } = opts;
  const { maxSubAgents, maxSpawnRounds } = config.orchestrator;
  const allowed = new Set(subRoles(roles).map((r) => r.name));
  const children: NewSubTask[] = [];
  const rejected: ToolResult[] = [];

  for (const call of calls) {
    const reject = (content: string) =>
      rejected.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content });

    if (call.name !== "spawn_agents" || !role.tools.includes("spawn_agents")) {
      reject(`There is no tool ${call.name}.`);
      continue;
    }
    const input = SpawnInput.safeParse(call.input);
    if (!input.success) {
      reject(`Invalid arguments: ${z.prettifyError(input.error)}`);
      continue;
    }
    const { agents } = input.data;
    if (spawnRounds >= maxSpawnRounds) {
      reject(`Spawn limit (${maxSpawnRounds}) reached. Finish the task using the results you have.`);
      continue;
    }
    if (children.length + agents.length > maxSubAgents) {
      reject(`At most ${maxSubAgents} agents can be started at a time, ${children.length + agents.length} requested. None from this call were started.`);
      continue;
    }
    const badRole = agents.find((a) => !allowed.has(a.role));
    if (badRole) {
      reject(`There is no role "${badRole.role}". Available: ${[...allowed].join(", ")}.`);
      continue;
    }
    const badModel = agents.find((a) => a.model && !config.pool.some((p) => p.model === a.model));
    if (badModel) {
      reject(`Model "${badModel.model}" is not in the pool. Available: ${config.pool.map((p) => p.model).join(", ")}.`);
      continue;
    }
    agents.forEach((a, position) =>
      children.push({
        role: a.role,
        model: a.model ?? subAgentModel(roles.get(a.role)!, agent, config),
        title: a.title.slice(0, 120),
        prompt: a.task,
        toolUseId: call.id,
        position,
      }),
    );
  }
  return { children, rejected };
}

export function collectResults(calls: ToolUse[], children: Task[], pending: ToolResult[]): ToolResult[] {
  return calls.map((call) => {
    const rejected = pending.find((r) => r.tool_use_id === call.id);
    if (rejected) return rejected;
    const own = children.filter((c) => c.toolUseId === call.id);
    return {
      type: "tool_result",
      tool_use_id: call.id,
      is_error: own.every((c) => c.status !== "completed"),
      content: JSON.stringify(
        own.map((c) => ({
          role: c.role,
          title: c.title,
          status: c.status,
          ...(c.status === "completed" ? { result: c.result } : { error: c.error }),
        })),
      ),
    };
  });
}
