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
import { checkRoles, loadRoles, parseRole, subAgentModel } from "../../src/roles/roles.ts";
import { collectResults, planSpawn } from "../../src/agents/tools.ts";

const edit = (change: (config: PoolConfig) => void) => {
  const config = structuredClone(DEFAULT_CONFIG);
  change(config);
  return config;
};

test("a contradictory pool config is rejected with a clear reason", () => {
  for (const [change, message] of [
    [(c) => (c.pool[1]!.model = c.pool[0]!.model), /each model must appear only once/],
    [(c) => (c.pool[1]!.name = c.pool[0]!.name), /names must be unique/],
    [(c) => (c.orchestrator.model = "missing"), /orchestrator\.model/],
    [(c) => (c.subAgents.defaultModel = "missing"), /subAgents\.defaultModel/],
    [(c) => (c.pool[0]!.subAgentModel = "missing"), /subAgentModel/],
    [(c) => (c.queue.staleAfterMs = c.queue.heartbeatMs), /three times/],
  ] satisfies [(config: PoolConfig) => unknown, RegExp][]) assert.throws(() => parsePoolConfig(edit(change)), message);
});

test("config errors are in English", () => {
  assert.throws(() => parsePoolConfig(edit((c) => (c.queue.maxAttempts = null as never))), /Invalid input: expected number/);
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

test("roles are checked against the config, a role model outside the pool is not used", () => {
  const roles = loadRoles();
  checkRoles(DEFAULT_CONFIG, roles);
  assert.throws(() => checkRoles(edit((c) => (c.orchestrator.role = "missing")), roles), /There is no orchestrator role/);
  const analyst = { ...roles.get("analyst")!, model: "missing" };
  assert.throws(() => checkRoles(DEFAULT_CONFIG, new Map([...roles, ["analyst", analyst]])), /is not in pool/);
  const [parent] = DEFAULT_CONFIG.pool;
  assert.equal(subAgentModel(analyst, parent!, DEFAULT_CONFIG), DEFAULT_CONFIG.subAgents.defaultModel);
  assert.equal(subAgentModel({ ...analyst, model: "gpt-6.2-sol" }, parent!, DEFAULT_CONFIG), "gpt-6.2-sol");
});

test("an invalid tool call is rejected with an explanation and starts nobody", () => {
  const roles = loadRoles();
  const plan = (input: unknown, patch: { name?: string; role?: string; spawnRounds?: number } = {}) =>
    planSpawn([{ type: "tool_use", id: "1", name: patch.name ?? "spawn_agents", input } as ToolUse], {
      roles, config: DEFAULT_CONFIG, role: roles.get(patch.role ?? "orchestrator")!, agent: DEFAULT_CONFIG.pool[0]!, spawnRounds: patch.spawnRounds ?? 0,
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
  assert.match(rejection({ agents: [{ ...agent, model: "missing" }] }), /Model "missing" is not in the pool/);
  assert.equal(plan({ agents: [{ ...agent, model: "gpt-6.2-sol" }] }).children[0]!.model, "gpt-6.2-sol");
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
