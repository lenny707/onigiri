import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../../src/config.ts";
import { CodexCliProvider, codexEnv, strictSchema } from "../../src/llm/codex-cli.ts";
import { FatalError, type CompletionRequest } from "../../src/llm/types.ts";
import { loadRoles } from "../../src/roles.ts";
import { buildTools } from "../../src/tools.ts";

function fake(body: string) {
  const bin = join(mkdtempSync(join(tmpdir(), "fake-codex-")), "codex");
  writeFileSync(bin, `#!${process.execPath}
const args = process.argv.slice(2);
const fs = require("fs");
const input = fs.readFileSync(0, "utf8");
const emit = (event) => console.log(JSON.stringify(event));
const say = (text) => {
  emit({ type: "item.completed", item: { type: "agent_message", text: "промежуточная реплика" } });
  emit({ type: "item.completed", item: { type: "agent_message", text } });
  emit({ type: "turn.completed", usage: { input_tokens: 5, cached_input_tokens: 3, output_tokens: 4 } });
};
${body}`);
  chmodSync(bin, 0o755);
  return new CodexCliProvider({}, bin);
}

const config = DEFAULT_CONFIG;
const roles = loadRoles();
const agent = config.pool.find((p) => p.provider === "codex-cli")!;
const request = (role: string, signal = new AbortController().signal): CompletionRequest => ({
  agent, maxTokens: 1, system: roles.get(role)!.prompt, tools: buildTools(roles.get(role)!, roles, config),
  messages: [{ role: "user", content: "задание" }], signal,
});
const textOf = async (provider: CodexCliProvider, role: string) => ((await provider.complete(request(role))).content[0] as any).text;

test("решение запустить агентов превращается в вызов spawn_agents без null-полей", async () => {
  const out = await fake(`
    const schema = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema") + 1], "utf8"));
    say(JSON.stringify({ action: "spawn_agents", answer: null,
      agents: [{ role: "analyst", title: input, task: String(schema.properties.agents.maxItems), model: null }] }));`)
    .complete(request("orchestrator"));
  assert.deepEqual([out.stopReason, out.inputTokens, out.outputTokens], ["tool_use", 5, 4]);
  assert.deepEqual((out.content[0] as any).input, { agents: [{ role: "analyst", title: "задание", task: "3" }] });
});

test("итоговый ответ оркестратора приходит текстом", async () => {
  assert.equal(await textOf(fake(`say(JSON.stringify({ action: "answer", answer: "вывод", agents: null }));`), "orchestrator"), "вывод");
});

test("обычная роль получает последнюю реплику, поиск включён только по роли", async () => {
  const echo = fake(`say(args.find((a) => a.startsWith("web_search=")) + args.includes("--output-schema"));`);
  assert.equal(await textOf(echo, "analyst"), 'web_search="disabled"false');
  assert.equal(await textOf(echo, "researcher"), 'web_search="live"false');
});

test("собственные суб-агенты и команды codex отключены", async () => {
  const args = JSON.parse(await textOf(fake("say(JSON.stringify(args));"), "analyst")) as string[];
  const disabled = args.filter((_, i) => args[i - 1] === "--disable");
  for (const feature of ["shell_tool", "multi_agent", "multi_agent_v2"]) assert.ok(disabled.includes(feature), feature);
  for (const flag of ["--no-subagents", "--ignore-user-config", "--ephemeral", "read-only"]) assert.ok(args.includes(flag), flag);
});

test("вход и лимит не повторяются, сбой сервиса повторяется, отмена прерывает процесс", async () => {
  const failing = (message: string) => fake(`emit({ type: "turn.failed", error: { message: ${JSON.stringify(message)} } }); process.exitCode = 1;`);
  await assert.rejects(failing("You've hit your usage limit.").complete(request("analyst")), FatalError);
  await assert.rejects(fake(`console.error("Error: Not logged in."); process.exitCode = 1;`).complete(request("analyst")), FatalError);
  await assert.rejects(failing("stream disconnected before completion").complete(request("analyst")), (e) => !(e instanceof FatalError));
  await assert.rejects(fake("setTimeout(() => {}, 60000)").complete(request("analyst", AbortSignal.timeout(300))), { name: "AbortError" });
});

test("отсутствие codex и входа объясняется понятно", async () => {
  await assert.rejects(new CodexCliProvider({}, "/нет/codex").complete(request("analyst")), FatalError);
  assert.match((await fake("process.exitCode = 1;").problem())!, /codex не авторизован/);
  assert.equal(await fake("").problem(), null);
});

test("в строгой схеме все поля обязательны, а необязательные допускают null", () => {
  assert.deepEqual(
    strictSchema({ type: "object", properties: { a: { type: "string" }, b: { type: "string", enum: ["x"] } }, required: ["a"] }),
    {
      type: "object", required: ["a", "b"], additionalProperties: false,
      properties: { a: { type: "string" }, b: { type: ["string", "null"], enum: ["x", null] } },
    },
  );
});

test("codex не наследует чужие ключи, но сохраняет свою папку", () => {
  assert.deepEqual(codexEnv({ PATH: "x", OPENAI_API_KEY: "k", CODEX_API_KEY: "k", CODEX_HOME: "h" }), { PATH: "x", CODEX_HOME: "h" });
});
