import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../../src/config/schema.ts";
import { ClaudeCliProvider, cleanEnv } from "../../src/llm/claude-cli.ts";
import { renderHistory } from "../../src/llm/cli.ts";
import { FatalError, type CompletionRequest } from "../../src/llm/types.ts";
import { loadRoles } from "../../src/roles/roles.ts";
import { buildTools } from "../../src/agents/tools.ts";

function fake(body: string) {
  const bin = join(mkdtempSync(join(tmpdir(), "fake-claude-")), "claude");
  writeFileSync(bin, `#!${process.execPath}\nconst args = process.argv.slice(2);\nconst input = require("fs").readFileSync(0, "utf8");\n${body}`);
  chmodSync(bin, 0o755);
  return new ClaudeCliProvider({}, bin);
}
const config = DEFAULT_CONFIG;
const roles = loadRoles();
const request = (role: string, signal = new AbortController().signal): CompletionRequest => ({
  agent: config.pool[0]!, maxTokens: 1, system: roles.get(role)!.prompt, tools: buildTools(roles.get(role)!, roles, config),
  messages: [{ role: "user", content: "task" }], signal,
});

test("a decision to start agents becomes a spawn_agents call", async () => {
  const out = await fake(`
    const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]);
    console.log(JSON.stringify({ is_error: false, usage: { input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 },
      structured_output: { action: "spawn_agents", agents: [{ role: "analyst", title: input, task: String(schema.properties.agents.maxItems) }] } }));`)
    .complete(request("orchestrator"));
  assert.deepEqual([out.stopReason, out.inputTokens, out.outputTokens], ["tool_use", 5, 4]);
  assert.deepEqual((out.content[0] as any).input, { agents: [{ role: "analyst", title: "task", task: "3" }] });
});

test("a regular role gets text, tools are limited by the role", async () => {
  const echo = fake(`console.log(JSON.stringify({ is_error: false, result: "[" + args[args.indexOf("--tools") + 1] + "]" + args.includes("--json-schema") }));`);
  assert.equal(((await echo.complete(request("analyst"))).content[0] as any).text, "[]false");
  assert.equal(((await echo.complete(request("researcher"))).content[0] as any).text, "[WebSearch]false");
});

test("a sign-in error is not retried, a service failure is retried, cancellation stops the process", async () => {
  const failing = (status: number) => fake(`console.log(JSON.stringify({ is_error: true, result: "missing", api_error_status: ${status} })); process.exitCode = 1;`);
  await assert.rejects(failing(401).complete(request("analyst")), FatalError);
  await assert.rejects(failing(529).complete(request("analyst")), (e) => !(e instanceof FatalError));
  await assert.rejects(fake("setTimeout(() => {}, 60000)").complete(request("analyst", AbortSignal.timeout(300))), { name: "AbortError" });
});

test("after a pause the model sees the task, its assignments and the results", () => {
  const text = renderHistory([
    { role: "user", content: "task" },
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "spawn_agents", input: { agents: [{ task: "assignment" }] } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: '[{"result":"agent answer"}]' }] },
  ]);
  for (const part of ["task", "assignment", '"result": "agent answer"']) assert.ok(text.includes(part), part);
});

test("claude does not inherit foreign keys or the Claude Code environment", () => {
  assert.deepEqual(cleanEnv({ PATH: "x", ANTHROPIC_API_KEY: "k", CLAUDECODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "t" }), { PATH: "x", CLAUDE_CODE_OAUTH_TOKEN: "t" });
});
