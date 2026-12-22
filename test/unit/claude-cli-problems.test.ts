import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../../src/config.ts";
import { ClaudeCliProvider } from "../../src/llm/claude-cli.ts";
import { FatalError } from "../../src/llm/types.ts";

function fake(output: string, prefix = "fake-claude-") {
  const bin = join(mkdtempSync(join(tmpdir(), prefix)), "claude");
  writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\necho '${output}'\n`);
  chmodSync(bin, 0o755);
  return new ClaudeCliProvider({ PATH: process.env.PATH }, bin);
}
const request = { agent: DEFAULT_CONFIG.pool[0]!, maxTokens: 1, system: "", tools: [], messages: [{ role: "user" as const, content: "задание" }], signal: new AbortController().signal };

test("проверка claude сообщает, что он не установлен или не авторизован", async () => {
  assert.equal(await fake('{"loggedIn":true}').problem(), null);
  assert.match((await fake('{"loggedIn":false}').problem())!, /не авторизован.*claude auth login/);
  assert.match((await fake('{"loggedIn":false}', "fake claude-").problem())!, /"[^"]+" auth login/);
  assert.match((await new ClaudeCliProvider({}, "/нет/claude").problem())!, /Не найден claude/);
});

test("непонятный вывод claude — временная ошибка, отсутствие claude — окончательная", async () => {
  await assert.rejects(fake("сбой").complete(request), (err: Error) => !(err instanceof FatalError) && /сбой/.test(err.message));
  await assert.rejects(new ClaudeCliProvider({}, "/нет/claude").complete(request), FatalError);
});
