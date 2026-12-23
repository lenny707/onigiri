import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../../src/config/schema.ts";
import { ClaudeCliProvider } from "../../src/llm/claude-cli.ts";
import { FatalError } from "../../src/llm/types.ts";

function fake(output: string, prefix = "fake-claude-") {
  const bin = join(mkdtempSync(join(tmpdir(), prefix)), "claude");
  writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\necho '${output}'\n`);
  chmodSync(bin, 0o755);
  return new ClaudeCliProvider({ PATH: process.env.PATH }, bin);
}
const request = { agent: DEFAULT_CONFIG.pool[0]!, maxTokens: 1, system: "", tools: [], messages: [{ role: "user" as const, content: "task" }], signal: new AbortController().signal };

test("the claude check reports that it is not installed or not signed in", async () => {
  assert.equal(await fake('{"loggedIn":true}').problem(), null);
  assert.match((await fake('{"loggedIn":false}').problem())!, /not signed in.*claude auth login/);
  assert.match((await fake('{"loggedIn":false}', "fake claude-").problem())!, /"[^"]+" auth login/);
  assert.match((await new ClaudeCliProvider({}, "/missing/claude").problem())!, /claude not found/);
});

test("unclear claude output is a temporary error, a missing claude is a final one", async () => {
  await assert.rejects(fake("failure").complete(request), (err: Error) => !(err instanceof FatalError) && /failure/.test(err.message));
  await assert.rejects(new ClaudeCliProvider({}, "/missing/claude").complete(request), FatalError);
});
