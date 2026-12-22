import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FatalError, type Completion, type CompletionRequest, type ContentBlock, type ToolDef } from "./types.ts";

export type SpawnTool = Extract<ToolDef, { input_schema: unknown }>;
export interface Decision {
  action: "answer" | "spawn_agents";
  answer?: string | null;
  agents?: unknown[] | null;
}

let emptyDir: string | undefined;
export const emptyWorkDir = () => (emptyDir ??= mkdtempSync(join(tmpdir(), "pipe-agent-")));

export function runCli(opts: {
  bin: string;
  args: string[];
  input: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  notFound: string;
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.bin, opts.args, { cwd: emptyWorkDir(), env: opts.env, signal: opts.signal });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new FatalError(opts.notFound) : err));
    child.on("close", (code) => resolve({ stdout, stderr, code }));
    const ignoreEarlyExit = () => {};
    child.stdin.on("error", ignoreEarlyExit);
    child.stdin.end(opts.input);
  });
}

export const findSpawnTool = (tools: ToolDef[]) =>
  tools.find((t): t is SpawnTool => "input_schema" in t && t.name === "spawn_agents");

export const wantsWebSearch = (tools: ToolDef[]) => tools.some((t) => "name" in t && t.name === "web_search");

export const spawnInstructions = (tool: SpawnTool) => `# How to call spawn_agents
${tool.description}

Reply only with a structured answer. To start sub-agents, return action = "spawn_agents" and the agents list. To finish the task, return action = "answer" and the full text of the conclusion in answer.`;

export function decisionSchema(tool: SpawnTool) {
  const { agents } = tool.input_schema.properties as Record<string, unknown>;
  return {
    type: "object",
    properties: {
      action: { type: "string", enum: ["spawn_agents", "answer"] },
      agents,
      answer: { type: "string", description: "The final conclusion, if action = answer" },
    },
    required: ["action"],
  };
}

export function decisionReply(decision: Decision): Pick<Completion, "content" | "stopReason"> {
  if (decision.action !== "spawn_agents") return textReply(decision.answer ?? "");
  const call = { type: "tool_use", id: `toolu_${randomUUID()}`, name: "spawn_agents", input: { agents: decision.agents } };
  return { content: [call as ContentBlock], stopReason: "tool_use" };
}

export const textReply = (text: string): Pick<Completion, "content" | "stopReason"> => ({
  content: [{ type: "text", text, citations: null }],
  stopReason: "end_turn",
});

export function renderHistory(messages: CompletionRequest["messages"]): string {
  const [first, ...rest] = messages;
  const task = typeof first!.content === "string" ? first!.content : JSON.stringify(first!.content);
  if (rest.length === 0) return task;
  const steps = rest.map((m) => ({
    [m.role === "assistant" ? "your_turn" : "results"]:
      typeof m.content === "string"
        ? m.content
        : (m.content ?? []).map((b) => {
            if (b.type === "text") return b.text;
            if (b.type === "tool_use") return { [b.name]: b.input };
            if (b.type === "tool_result") return { error: b.is_error ?? false, answer: parseJson(b.content) };
            return b;
          }),
  }));
  return `Task:\n${task}\n\nYou have already started working on it. Progress so far in JSON:\n${JSON.stringify(steps, null, 2)}\n\nContinue from this point.`;
}

function parseJson(value: unknown): unknown {
  try {
    return JSON.parse(String(value));
  } catch {
    return value;
  }
}
