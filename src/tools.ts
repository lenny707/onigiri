import { z } from "zod";
import type { Config } from "./config.ts";
import type { Task } from "./db/entities.ts";
import type { ToolDef, ToolResult, ToolUse } from "./llm/types.ts";
import type { NewSubTask } from "./queue.ts";
import { defaultModel, type Role, type Roles } from "./roles.ts";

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

/** Роли, доступные суб-агентам: те, что сами не запускают агентов. */
const subRoles = (roles: Roles) => [...roles.values()].filter((r) => !r.tools.includes("spawn_agents"));

export function buildTools(role: Role, roles: Roles, config: Config): ToolDef[] {
  return role.tools.map((name): ToolDef => {
    if (name === "web_search") {
      // direct: поиск без контейнера выполнения кода, который пришлось бы хранить в сессии.
      return { type: "web_search_20260318", name: "web_search", max_uses: 8, allowed_callers: ["direct"] };
    }
    const available = subRoles(roles);
    const max = config.orchestrator.maxSubAgents;
    return {
      name: "spawn_agents",
      description: [
        `Запускает суб-агентов параллельно, не больше ${max} за раз. Твоя сессия встаёт на паузу и продолжается, когда закончат все; ответ содержит результат каждого.`,
        `Группу агентов можно запустить не больше ${config.orchestrator.maxSpawnRounds} раз за задание.`,
        "Роли:",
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
                title: { type: "string", description: "Короткое название поручения, до 80 символов" },
                task: { type: "string", description: "Полный самодостаточный текст поручения" },
                model: {
                  type: "string",
                  enum: config.pool.map((p) => p.model),
                  description: "Не указывай, если подходит модель по умолчанию для роли",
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

/** Делит вызовы модели на суб-задачи и отказы, которые модель увидит как ошибки инструмента. */
export function planSpawn(
  calls: ToolUse[],
  opts: { roles: Roles; config: Config; role: Role; spawnRounds: number },
): { children: NewSubTask[]; rejected: ToolResult[] } {
  const { roles, config, role, spawnRounds } = opts;
  const { maxSubAgents, maxSpawnRounds } = config.orchestrator;
  const allowed = new Set(subRoles(roles).map((r) => r.name));
  const children: NewSubTask[] = [];
  const rejected: ToolResult[] = [];

  for (const call of calls) {
    const reject = (content: string) =>
      rejected.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content });

    if (call.name !== "spawn_agents" || !role.tools.includes("spawn_agents")) {
      reject(`Инструмента ${call.name} нет.`);
      continue;
    }
    const input = SpawnInput.safeParse(call.input);
    if (!input.success) {
      reject(`Неверные аргументы: ${z.prettifyError(input.error)}`);
      continue;
    }
    const { agents } = input.data;
    if (spawnRounds >= maxSpawnRounds) {
      reject(`Лимит запусков (${maxSpawnRounds}) исчерпан. Заверши задание на основе имеющихся результатов.`);
      continue;
    }
    if (children.length + agents.length > maxSubAgents) {
      reject(`За раз можно запустить не больше ${maxSubAgents} агентов, запрошено ${children.length + agents.length}. Никто из этого вызова не запущен.`);
      continue;
    }
    const badRole = agents.find((a) => !allowed.has(a.role));
    if (badRole) {
      reject(`Роли "${badRole.role}" нет. Доступны: ${[...allowed].join(", ")}.`);
      continue;
    }
    const badModel = agents.find((a) => a.model && !config.pool.some((p) => p.model === a.model));
    if (badModel) {
      reject(`Модели "${badModel.model}" нет в пуле. Доступны: ${config.pool.map((p) => p.model).join(", ")}.`);
      continue;
    }
    agents.forEach((a, position) =>
      children.push({
        role: a.role,
        model: a.model ?? defaultModel(roles.get(a.role)!, config),
        title: a.title.slice(0, 120),
        prompt: a.task,
        toolUseId: call.id,
        position,
      }),
    );
  }
  return { children, rejected };
}

/** Собирает ответы на все вызовы последнего хода в порядке самих вызовов. */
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
