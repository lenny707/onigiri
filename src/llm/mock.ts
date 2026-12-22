import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Completion, CompletionRequest, LlmProvider, ToolDef } from "./types.ts";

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
        { type: "text", text: "I will split the task into independent parts.", citations: null },
        { type: "tool_use", id: `toolu_mock_${randomUUID()}`, name: "spawn_agents", input: this.#plan(spawn, prompt) },
      ]);
    }
    const text = resumed
      ? `[mock] Orchestrator conclusion for the task "${prompt}".\n\nSub-agent results received:\n${this.#summary(last as any[])}`
      : `[mock] Agent result (${req.agent.model}).\n\nAssignment: ${prompt}`;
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
        title: `Part ${i + 1}`,
        task: `Work on part ${i + 1} of the task: ${prompt}`,
      })),
    };
  }

  #reply(req: CompletionRequest, stopReason: string, content: Completion["content"]): Completion {
    const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);
    return { content, stopReason, inputTokens: tokens(req.messages), outputTokens: tokens(content) };
  }
}
