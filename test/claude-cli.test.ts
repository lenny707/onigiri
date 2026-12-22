import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { ClaudeCliProvider, cleanEnv, renderHistory } from "../src/llm/claude-cli.ts";
import { FatalError, type CompletionRequest } from "../src/llm/types.ts";
import { loadRoles } from "../src/roles.ts";
import { buildTools } from "../src/tools.ts";

/** Подменный claude печатает заданный ответ и записывает, с чем его вызвали. */
function fake(body: string) {
  const bin = join(mkdtempSync(join(tmpdir(), "fake-claude-")), "claude");
  writeFileSync(bin, `#!${process.execPath}\nconst args = process.argv.slice(2);\nconst input = require("fs").readFileSync(0, "utf8");\n${body}`);
  chmodSync(bin, 0o755);
  return new ClaudeCliProvider({}, bin);
}
const config = loadConfig("config.json");
const roles = loadRoles(config);
const request = (role: string, signal = new AbortController().signal): CompletionRequest => ({
  agent: config.pool[0]!, maxTokens: 1, system: roles.get(role)!.prompt, tools: buildTools(roles.get(role)!, roles, config),
  messages: [{ role: "user", content: "задание" }], signal,
});

test("решение запустить агентов превращается в вызов spawn_agents", async () => {
  const out = await fake(`
    const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]);
    console.log(JSON.stringify({ is_error: false, usage: { input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 },
      structured_output: { action: "spawn_agents", agents: [{ role: "analyst", title: input, task: String(schema.properties.agents.maxItems) }] } }));`)
    .complete(request("orchestrator"));
  assert.deepEqual([out.stopReason, out.inputTokens, out.outputTokens], ["tool_use", 5, 4]);
  assert.deepEqual((out.content[0] as any).input, { agents: [{ role: "analyst", title: "задание", task: "3" }] });
});

test("обычная роль получает текст, инструменты ограничены ролью", async () => {
  const echo = fake(`console.log(JSON.stringify({ is_error: false, result: "[" + args[args.indexOf("--tools") + 1] + "]" + args.includes("--json-schema") }));`);
  assert.equal(((await echo.complete(request("analyst"))).content[0] as any).text, "[]false");
  assert.equal(((await echo.complete(request("researcher"))).content[0] as any).text, "[WebSearch]false");
});

test("ошибка входа не повторяется, сбой сервиса повторяется, отмена прерывает процесс", async () => {
  const failing = (status: number) => fake(`console.log(JSON.stringify({ is_error: true, result: "нет", api_error_status: ${status} })); process.exitCode = 1;`);
  await assert.rejects(failing(401).complete(request("analyst")), FatalError);
  await assert.rejects(failing(529).complete(request("analyst")), (e) => !(e instanceof FatalError));
  await assert.rejects(fake("setTimeout(() => {}, 60000)").complete(request("analyst", AbortSignal.timeout(300))), { name: "AbortError" });
});

test("после паузы модель видит задание, свои поручения и результаты", () => {
  const text = renderHistory([
    { role: "user", content: "задание" },
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "spawn_agents", input: { agents: [{ task: "поручение" }] } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: '[{"result":"ответ агента"}]' }] },
  ]);
  for (const part of ["задание", "поручение", '"result": "ответ агента"']) assert.ok(text.includes(part), part);
});

test("claude не наследует чужие ключи и окружение Claude Code", () => {
  assert.deepEqual(cleanEnv({ PATH: "x", ANTHROPIC_API_KEY: "k", CLAUDECODE: "1", CLAUDE_CODE_OAUTH_TOKEN: "t" }), { PATH: "x", CLAUDE_CODE_OAUTH_TOKEN: "t" });
});
