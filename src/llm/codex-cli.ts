import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  decisionReply, decisionSchema, emptyWorkDir, findSpawnTool, renderHistory, runCli, spawnInstructions, textReply, wantsWebSearch,
  type Decision,
} from "./cli.ts";
import { FatalError, type Completion, type CompletionRequest, type LlmProvider } from "./types.ts";

interface CodexEvent {
  type: string;
  message?: string;
  item?: { type: string; text?: string };
  error?: { message?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
}

interface JsonSchema {
  type?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  [key: string]: unknown;
}

const DISABLED_FEATURES = [
  "shell_tool", "unified_exec", "apps", "plugins", "hooks", "multi_agent", "multi_agent_v2", "image_generation", "view_image",
  "goals", "browser_use", "computer_use", "in_app_browser", "tool_suggest", "sleep_tool", "memories",
  "model_catalog_in_context", "model_catalog_lookup",
];

const ISOLATION_ARGS = [
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  "--skip-git-repo-check",
  "--no-subagents",
  "--sandbox", "read-only",
  ...DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
  ...configArgs({
    approval_policy: "never",
    project_doc_max_bytes: 0,
    "skills.include_instructions": false,
    "skills.bundled.enabled": false,
    include_permissions_instructions: false,
    include_environment_context: false,
  }),
];

const PERMANENT_ERROR = /not logged in|sign in|log in|unauthorized|\b40[013]\b|usage limit|not supported|invalid_request|invalid_json_schema/i;

export const CODEX_MODELS = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"];

export class CodexCliProvider implements LlmProvider {
  constructor(private env: NodeJS.ProcessEnv = codexEnv(process.env), private bin = process.env.CODEX_BIN || "codex") {}

  async complete(req: CompletionRequest): Promise<Completion> {
    const spawnTool = findSpawnTool(req.tools);
    const args = [
      "exec",
      "--json",
      ...ISOLATION_ARGS,
      "--model", req.agent.model,
      ...configArgs({
        developer_instructions: spawnTool ? `${req.system}\n\n${spawnInstructions(spawnTool)}` : req.system,
        web_search: wantsWebSearch(req.tools) ? "live" : "disabled",
        ...(req.agent.effort && { model_reasoning_effort: req.agent.effort }),
      }),
    ];
    const schemaFile = spawnTool && join(emptyWorkDir(), `schema-${randomUUID()}.json`);
    try {
      if (schemaFile) {
        await writeFile(schemaFile, JSON.stringify(strictSchema(decisionSchema(spawnTool) as JsonSchema)));
        args.push("--output-schema", schemaFile);
      }
      const { text, ...usage } = parseEvents(await this.#exec([...args, "-"], renderHistory(req.messages), req.signal));
      return { ...(spawnTool ? decisionReply(parseDecision(text)) : textReply(text)), ...usage };
    } finally {
      if (schemaFile) await rm(schemaFile, { force: true });
    }
  }

  async models(): Promise<string[]> {
    try {
      const { stdout } = await this.#exec(["debug", "models"], "", AbortSignal.timeout(10_000));
      const { models } = JSON.parse(stdout) as { models: { slug: string; visibility: string }[] };
      const listed = models.filter((m) => m.visibility === "list").map((m) => m.slug);
      return listed.length > 0 ? listed : CODEX_MODELS;
    } catch {
      return CODEX_MODELS;
    }
  }

  async problem(): Promise<string | null> {
    try {
      const { code } = await this.#exec(["login", "status"], "", AbortSignal.timeout(15_000));
      return code === 0 ? null : `codex is not signed in. Run: ${this.bin.includes(" ") ? `"${this.bin}"` : this.bin} login`;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  #exec(args: string[], input: string, signal: AbortSignal) {
    const notFound = `codex not found (${this.bin}). Install Codex CLI or set the path in CODEX_BIN`;
    return runCli({ bin: this.bin, args, input, env: this.env, signal, notFound });
  }
}

export function codexEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => k === "CODEX_HOME" || !/^(OPENAI_|CODEX_)/.test(k)));
}

function configArgs(values: Record<string, string | number | boolean>): string[] {
  return Object.entries(values).flatMap(([key, value]) => ["-c", `${key}=${JSON.stringify(value)}`]);
}

function parseEvents({ stdout, stderr, code }: { stdout: string; stderr: string; code: number | null }) {
  const latestFirst = stdout.split("\n").flatMap(parseEvent).reverse();
  const failure = latestFirst.find((e) => e.type === "turn.failed")?.error?.message;
  const completed = latestFirst.find((e) => e.type === "turn.completed");
  if (failure || !completed) {
    const reason = failure ?? latestFirst.find((e) => e.type === "error")?.message ?? (stderr || stdout).trim().slice(-500);
    const message = `codex: ${reason || `code ${code}`}`;
    throw PERMANENT_ERROR.test(message) ? new FatalError(message) : new Error(message);
  }
  return {
    text: latestFirst.find((e) => e.type === "item.completed" && e.item?.type === "agent_message")?.item?.text ?? "",
    inputTokens: completed.usage?.input_tokens ?? 0,
    outputTokens: completed.usage?.output_tokens ?? 0,
  };
}

function parseEvent(line: string): CodexEvent[] {
  try {
    const event = JSON.parse(line) as CodexEvent | null;
    return typeof event?.type === "string" ? [event] : [];
  } catch {
    return [];
  }
}

function parseDecision(text: string): Decision {
  let decision: Decision;
  try {
    decision = JSON.parse(text) as Decision;
  } catch {
    throw new Error("codex did not return a structured answer");
  }
  return { ...decision, agents: decision.agents?.map(withoutNulls) };
}

const withoutNulls = (value: unknown) => Object.fromEntries(Object.entries(value as object).filter(([, v]) => v !== null));

export function strictSchema(schema: JsonSchema): JsonSchema {
  if (schema.items) return { ...schema, items: strictSchema(schema.items) };
  if (!schema.properties) return schema;
  const properties = Object.entries(schema.properties).map(([key, value]) => {
    const strict = strictSchema(value);
    return [key, schema.required?.includes(key) ? strict : nullable(strict)] as const;
  });
  return { ...schema, properties: Object.fromEntries(properties), required: properties.map(([key]) => key), additionalProperties: false };
}

const nullable = (schema: JsonSchema): JsonSchema => ({
  ...schema,
  type: [schema.type, "null"],
  ...(schema.enum && { enum: [...schema.enum, null] }),
});
