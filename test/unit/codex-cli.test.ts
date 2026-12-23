import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../../src/config/schema.ts";
import { CODEX_MODELS, CodexCliProvider, codexEnv, strictSchema } from "../../src/llm/codex-cli.ts";
import { FatalError, type CompletionRequest } from "../../src/llm/types.ts";
import { loadRoles } from "../../src/roles/roles.ts";
import { buildTools } from "../../src/agents/tools.ts";

function fake(body: string) {
  const bin = join(mkdtempSync(join(tmpdir(), "fake-codex-")), "codex");
  writeFileSync(bin, `#!${process.execPath}
const args = process.argv.slice(2);
const fs = require("fs");
const input = fs.readFileSync(0, "utf8");
const emit = (event) => console.log(JSON.stringify(event));
const say = (text) => {
  emit({ type: "item.completed", item: { type: "agent_message", text: "intermediate message" } });
  emit({ type: "item.completed", item: { type: "agent_message", text } });
  emit({ type: "turn.completed", usage: { input_tokens: 5, cached_input_tokens: 3, output_tokens: 4 } });
};
${body}`);
  chmodSync(bin, 0o755);
  return new CodexCliProvider({}, bin);
}

const config = DEFAULT_CONFIG;
const roles = loadRoles();
const agent = { provider: "codex-cli", model: "gpt-6.2-sol", effort: "medium" } as const;
const request = (role: string, signal = new AbortController().signal): CompletionRequest => ({
  agent, system: roles.get(role)!.prompt, tools: buildTools(roles.get(role)!, roles, config),
  messages: [{ role: "user", content: "task" }], signal,
});
const textOf = async (provider: CodexCliProvider, role: string) => ((await provider.complete(request(role))).content[0] as any).text;

test("a decision to start agents becomes a spawn_agents call without null fields", async () => {
  const out = await fake(`
    const schema = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema") + 1], "utf8"));
    say(JSON.stringify({ action: "spawn_agents", answer: null,
      agents: [{ role: "analyst", title: input, task: String(schema.properties.agents.maxItems), model: null }] }));`)
    .complete(request("orchestrator"));
  assert.deepEqual([out.stopReason, out.inputTokens, out.outputTokens], ["tool_use", 5, 4]);
  assert.deepEqual((out.content[0] as any).input, { agents: [{ role: "analyst", title: "task", task: "3" }] });
});

test("the final orchestrator answer arrives as text", async () => {
  assert.equal(await textOf(fake(`say(JSON.stringify({ action: "answer", answer: "conclusion", agents: null }));`), "orchestrator"), "conclusion");
});

test("a regular role gets the last message, search is enabled only by the role", async () => {
  const echo = fake(`say(args.find((a) => a.startsWith("web_search=")) + args.includes("--output-schema"));`);
  assert.equal(await textOf(echo, "analyst"), 'web_search="disabled"false');
  assert.equal(await textOf(echo, "researcher"), 'web_search="live"false');
});

test("codex's own sub-agents and commands are disabled", async () => {
  const args = JSON.parse(await textOf(fake("say(JSON.stringify(args));"), "analyst")) as string[];
  const disabled = args.filter((_, i) => args[i - 1] === "--disable");
  for (const feature of ["shell_tool", "multi_agent", "multi_agent_v2"]) assert.ok(disabled.includes(feature), feature);
  for (const flag of ["--no-subagents", "--ignore-user-config", "--ephemeral", "read-only"]) assert.ok(args.includes(flag), flag);
});

test("sign-in and limit errors are not retried, a service failure is retried, cancellation stops the process", async () => {
  const failing = (message: string) => fake(`emit({ type: "turn.failed", error: { message: ${JSON.stringify(message)} } }); process.exitCode = 1;`);
  await assert.rejects(failing("You've hit your usage limit.").complete(request("analyst")), FatalError);
  await assert.rejects(fake(`console.error("Error: Not logged in."); process.exitCode = 1;`).complete(request("analyst")), FatalError);
  await assert.rejects(failing("stream disconnected before completion").complete(request("analyst")), (e) => !(e instanceof FatalError));
  await assert.rejects(fake("setTimeout(() => {}, 60000)").complete(request("analyst", AbortSignal.timeout(300))), { name: "AbortError" });
});

test("a missing codex or sign-in is explained clearly", async () => {
  await assert.rejects(new CodexCliProvider({}, "/missing/codex").complete(request("analyst")), FatalError);
  assert.match((await fake("process.exitCode = 1;").problem())!, /codex is not signed in/);
  assert.equal(await fake("").problem(), null);
});

test("the model list comes from codex without hidden models, the built-in list replaces a failure", async () => {
  const list = JSON.stringify({ models: [{ slug: "new", visibility: "list" }, { slug: "internal", visibility: "hide" }] });
  assert.deepEqual(await fake(`if (args.join(" ") === "debug models") console.log(${JSON.stringify(list)});`).models(), ["new"]);
  assert.deepEqual(await fake("console.log('{\"models\":[]}');").models(), CODEX_MODELS);
  assert.deepEqual(await new CodexCliProvider({}, "/missing/codex").models(), CODEX_MODELS);
});

test("in a strict schema all fields are required, and optional ones allow null", () => {
  assert.deepEqual(
    strictSchema({ type: "object", properties: { a: { type: "string" }, b: { type: "string", enum: ["x"] } }, required: ["a"] }),
    {
      type: "object", required: ["a", "b"], additionalProperties: false,
      properties: { a: { type: "string" }, b: { type: ["string", "null"], enum: ["x", null] } },
    },
  );
});

test("codex does not inherit foreign keys but keeps its own folder", () => {
  assert.deepEqual(codexEnv({ PATH: "x", OPENAI_API_KEY: "k", CODEX_API_KEY: "k", CODEX_HOME: "h" }), { PATH: "x", CODEX_HOME: "h" });
});
