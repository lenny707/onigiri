import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Completion, CompletionRequest, LlmProvider, ToolDef } from "./types.ts";

/** Заглушка: проигрывает сценарий «запустить агентов → свести результаты» без обращений к API. */
export class MockProvider implements LlmProvider {
  constructor(private delayMs = Number(process.env.MOCK_DELAY_MS ?? 3000)) {}

  async complete(req: CompletionRequest): Promise<Completion> {
    await sleep(this.delayMs * (0.6 + Math.random() * 0.8), undefined, { signal: req.signal });

    const first = req.messages[0]!.content;
    const prompt = typeof first === "string" ? first : "";
    const last = req.messages.at(-1)!.content;
    const resumed = Array.isArray(last) && last.some((b) => b.type === "tool_result");
    const spawn = req.tools.find((t) => "name" in t && t.name === "spawn_agents");

    if (spawn && !resumed) {
      return this.#reply(req, "tool_use", [
        { type: "text", text: "Разобью задание на независимые части.", citations: null },
        { type: "tool_use", id: `toolu_mock_${randomUUID()}`, name: "spawn_agents", input: this.#plan(spawn, prompt) },
      ]);
    }
    const text = resumed
      ? `[mock] Вывод оркестратора по заданию «${prompt}».\n\nПолучены результаты суб-агентов:\n${this.#summary(last as any[])}`
      : `[mock] Результат агента (${req.agent.model}).\n\nПоручение: ${prompt}`;
    return this.#reply(req, "end_turn", [{ type: "text", text, citations: null }]);
  }

  #summary(blocks: { type: string; content?: unknown }[]) {
    return blocks
      .flatMap((b) => (b.type === "tool_result" ? JSON.parse(String(b.content)) : []))
      .map((r: { role: string; title: string; status: string }) => `- ${r.title} (${r.role}): ${r.status}`)
      .join("\n");
  }

  #plan(tool: ToolDef, prompt: string) {
    const agents = (tool as any).input_schema.properties.agents;
    const roles: string[] = agents.items.properties.role.enum;
    return {
      agents: Array.from({ length: agents.maxItems }, (_, i) => ({
        role: roles[i % roles.length],
        title: `Часть ${i + 1}`,
        task: `Разбери часть ${i + 1} задания: ${prompt}`,
      })),
    };
  }

  #reply(req: CompletionRequest, stopReason: string, content: Completion["content"]): Completion {
    const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);
    return { content, stopReason, inputTokens: tokens(req.messages), outputTokens: tokens(content) };
  }
}
