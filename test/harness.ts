import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp, type App } from "../src/app.ts";
import { Agent, Run } from "../src/db/entities.ts";
import type { Completion, CompletionRequest, ToolResult } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles/roles.ts";
import { makeConfig, openPostgres } from "./support.ts";

export type Script = (req: CompletionRequest) => Promise<Completion> | Completion;

let pg: Awaited<ReturnType<typeof openPostgres>>;
export let databaseUrl: string;
export const apps: App[] = [];

before(async () => {
  pg = await openPostgres();
});
after(() => pg.close());
afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();
});

export async function newDatabase() {
  databaseUrl = await pg.createDatabase();
}

export async function start(script: Script, config = makeConfig(), opts: { pool?: boolean } = {}) {
  const provider = { complete: async (req: CompletionRequest) => script(structuredClone({ ...req, signal: undefined }) as any) };
  const app = await createApp({ initialConfig: config, roles: loadRoles(), databaseUrl, providers: { "claude-cli": provider, "codex-cli": provider }, quiet: true });
  apps.push(app);
  if (opts.pool !== false) await app.pool.start();
  return app;
}

const reply = (stopReason: string, content: any[]): Completion => ({ stopReason, content, inputTokens: 10, outputTokens: 5 });
export const say = (text: string) => reply("end_turn", [{ type: "text", text, citations: null }]);
export const spawn = (n: number, id: string = randomUUID()) =>
  reply("tool_use", [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "tool_use", id, name: "spawn_agents", input: { agents: Array.from({ length: n }, (_, i) => ({ title: `part ${i}`, role: "analyst", task: `task ${i}` })) } },
  ]);
export const isOrchestrator = (req: CompletionRequest) => req.tools.length > 0;
export const results = (req: CompletionRequest) => {
  const { content } = req.messages.at(-1)!;
  return Array.isArray(content) ? (content.filter((b) => b.type === "tool_result") as ToolResult[]) : [];
};

export async function until<T>(check: () => Promise<T | null | undefined | false>, what: string): Promise<T> {
  for (const deadline = Date.now() + 8000; Date.now() < deadline; await sleep(20)) {
    const value = await check();
    if (value) return value;
  }
  assert.fail(`Timed out waiting for: ${what}`);
}
export const finished = (app: App, id: string) =>
  until(async () => {
    const run = await app.db.getRepository(Run).findOneByOrFail({ id });
    return run.status !== "running" && run;
  }, "run completion");
export const createRun = (app: App) => app.queue.createRun("task", "orchestrator", "big");

export const edit = async (app: App, patch: object, baseVersion = app.configs.current.version) =>
  app.api.inject({ method: "PUT", url: "/api/config", payload: { baseVersion, config: { ...app.configs.current.config, ...patch } } });
export const agentIds = async (app: App) => (await app.db.getRepository(Agent).find({ order: { id: "ASC" } })).map((a) => a.id);
