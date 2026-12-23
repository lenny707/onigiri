import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { DEFAULT_CONFIG, parsePoolConfig, type PoolConfig } from "../../src/config/schema.ts";
import { decisionReply, renderHistory } from "../../src/llm/cli.ts";
import type { ToolUse } from "../../src/llm/types.ts";
import { Logger } from "../../src/log/logger.ts";
import { errorText } from "../../src/shared/text.ts";
import { checkRoles, loadRoles, parseRole } from "../../src/roles/roles.ts";
import { collectResults, planSpawn } from "../../src/agents/tools.ts";

const edit = (change: (config: PoolConfig) => void) => {
  const config = structuredClone(DEFAULT_CONFIG);
  change(config);
  return config;
};

test("a contradictory pool config is rejected with a clear reason", () => {
  for (const [change, message] of [
    [(c) => (c.orchestrator.model = ""), /model/],
    [(c) => (c.subAgents.provider = "anthropic" as never), /provider/],
    [(c) => (c.subAgents.maxParallel = 101), /maxParallel/],
    [(c) => (c.queue.staleAfterMs = c.queue.heartbeatMs), /three times/],
  ] satisfies [(config: PoolConfig) => unknown, RegExp][]) assert.throws(() => parsePoolConfig(edit(change)), message);
});

test("config errors are in English", () => {
  assert.throws(() => parsePoolConfig(edit((c) => (c.queue.retryDelayMs = null as never))), /Invalid input: expected number/);
});

test("a role description is validated on loading", () => {
  const role = (meta: string, prompt = "Prompt") => `---\n${meta}\n---\n${prompt}\n`;
  assert.throws(() => parseRole("just text", "a.md"), /no frontmatter/);
  assert.throws(() => parseRole(role("name: a"), "a.md"), /description/);
  assert.throws(() => parseRole(role("name: a\ndescription: b", " "), "a.md"), /empty role description/);

  const dir = mkdtempSync(join(tmpdir(), "pipe-roles-"));
  try {
    for (const file of ["a.md", "b.md"]) writeFileSync(join(dir, file), role("name: same\ndescription: b"));
    assert.throws(() => loadRoles(dir), /already defined/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the orchestrator role must exist and be able to start sub-agents", () => {
  const roles = loadRoles();
  checkRoles(DEFAULT_CONFIG, roles);
  for (const role of ["missing", "analyst"]) {
    assert.throws(() => checkRoles(edit((c) => (c.orchestrator.role = role)), roles), /with the tool spawn_agents/);
  }
});

test("an invalid tool call is rejected with an explanation and starts nobody", () => {
  const roles = loadRoles();
  const plan = (input: unknown, patch: { name?: string; role?: string; spawnRounds?: number } = {}) =>
    planSpawn([{ type: "tool_use", id: "1", name: patch.name ?? "spawn_agents", input } as ToolUse], {
      roles, config: DEFAULT_CONFIG, role: roles.get(patch.role ?? "orchestrator")!, spawnRounds: patch.spawnRounds ?? 0,
    });
  const agent = { role: "analyst", title: "t", task: "w" };
  const rejection = (...args: Parameters<typeof plan>) => {
    const { children, rejected } = plan(...args);
    assert.equal(children.length, 0);
    return String(rejected[0]!.content);
  };
  assert.match(rejection({}, { name: "rm" }), /There is no tool rm/);
  assert.match(rejection({ agents: [agent] }, { role: "analyst" }), /There is no tool spawn_agents/);
  assert.match(rejection({ agents: [] }), /Invalid arguments/);
  assert.match(rejection({ agents: [agent] }, { spawnRounds: 3 }), /Spawn limit/);
  assert.match(rejection({ agents: [{ ...agent, role: "orchestrator" }] }), /There is no role "orchestrator"/);
  assert.equal(plan({ agents: [{ ...agent, model: "other" }] }).children[0]!.model, DEFAULT_CONFIG.subAgents.model);
});

test("a tool answer is marked as an error only if no agent succeeded", () => {
  const call = { type: "tool_use", id: "1", name: "spawn_agents", input: {} } as ToolUse;
  const child = (status: string) => ({ toolUseId: "1", role: "analyst", title: "t", status, result: "yes", error: "missing" }) as never;
  const [mixed] = collectResults([call], [child("completed"), child("failed")], []);
  assert.equal(mixed!.is_error, false);
  assert.deepEqual(JSON.parse(mixed!.content as string).map((r: any) => r.result ?? r.error), ["yes", "missing"]);
  assert.equal(collectResults([call], [child("failed")], [])[0]!.is_error, true);
});

test("a log write failure does not stop the work", async () => {
  const output = mock.method(console, "error", () => {});
  try {
    const db = { getRepository: () => ({ insert: () => Promise.reject(new Error("database unavailable")) }) };
    await new Logger(db as never, true).info("event", "message");
    assert.deepEqual(output.mock.calls[0]!.arguments, ["Could not write the log:", "database unavailable"]);
  } finally {
    output.mock.restore();
  }
  assert.equal(errorText(new TypeError()), "TypeError");
  assert.equal(errorText("string"), "string");
});

test("the CLI history carries over text, errors and non-JSON answers", () => {
  const text = renderHistory([
    { role: "user", content: [{ type: "text", text: "task as a block" }] },
    { role: "assistant", content: "answer as a string" },
    { role: "assistant", content: [{ type: "text", text: "answer as a block" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "1", is_error: true, content: "not JSON" }] },
  ]);
  for (const part of ["task as a block", "answer as a string", "answer as a block", '"error": true', "not JSON"]) assert.ok(text.includes(part), part);
  assert.deepEqual(decisionReply({ action: "answer", answer: null }).content, [{ type: "text", text: "", citations: null }]);
});
