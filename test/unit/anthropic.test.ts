import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { AnthropicProvider } from "../../src/llm/anthropic.ts";
import { FatalError, type CompletionRequest } from "../../src/llm/types.ts";

let status = 200;
let received: { body: any; beta: string | undefined };
const events = [
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, cache_read_input_tokens: 3, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "spawn_agents", input: {} } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"agents":' } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "[]}" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  received = { body: JSON.parse(raw), beta: req.headers["anthropic-beta"] as string | undefined };
  if (status !== 200) {
    res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
    return res.end(JSON.stringify({ type: "error", error: { type: "error", message: "missing" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = "test";
});
after(() => server.close());

const request = (): CompletionRequest => ({
  agent: { name: "a", provider: "anthropic", model: "claude-opus-5-6", count: 1, effort: "medium", fallbacks: true },
  maxTokens: 64000, system: "role", tools: [], messages: [{ role: "user", content: "task" }], signal: new AbortController().signal,
});

test("request and parsing of a streamed answer", async () => {
  const out = await new AnthropicProvider().complete(request());
  assert.deepEqual([out.stopReason, out.inputTokens, out.outputTokens], ["tool_use", 10, 9]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.content)), [{ type: "tool_use", id: "t1", name: "spawn_agents", input: { agents: [] } }]);
  assert.equal(received.body.model, "claude-opus-5-6");
  assert.equal(received.body.fallbacks, "default");
  assert.deepEqual(received.body.output_config, { effort: "medium" });
  assert.match(received.beta!, /server-side-fallback/);
});

test("request errors are not retried, overload is retried", async () => {
  status = 401;
  await assert.rejects(new AnthropicProvider().complete(request()), FatalError);
  status = 529;
  await assert.rejects(new AnthropicProvider().complete(request()), (e) => !(e instanceof FatalError));
});

test("without a key or sign-in the error explains what to do and is not retried", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { ANTHROPIC_API_KEY: "", ANTHROPIC_CONFIG_DIR: "/missing", HOME: "/missing" });
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  try {
    await assert.rejects(new AnthropicProvider().complete(request()), (err: Error) => err instanceof FatalError && /ant auth login/.test(err.message));
  } finally {
    Object.assign(process.env, saved);
  }
});
