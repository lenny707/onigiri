import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { DEFAULT_CONFIG, parsePoolConfig, type PoolConfig } from "../../src/config.ts";
import { decisionReply, renderHistory } from "../../src/llm/cli.ts";
import type { ToolUse } from "../../src/llm/types.ts";
import { errorText, Logger } from "../../src/logger.ts";
import { checkRoles, loadRoles, parseRole, subAgentModel } from "../../src/roles.ts";
import { collectResults, planSpawn } from "../../src/tools.ts";

const edit = (change: (config: PoolConfig) => void) => {
  const config = structuredClone(DEFAULT_CONFIG);
  change(config);
  return config;
};

test("противоречивый конфиг пула отклоняется с понятной причиной", () => {
  for (const [change, message] of [
    [(c) => (c.pool[1]!.model = c.pool[0]!.model), /каждая модель должна встречаться один раз/],
    [(c) => (c.pool[1]!.name = c.pool[0]!.name), /имена должны быть уникальны/],
    [(c) => (c.orchestrator.model = "нет"), /orchestrator\.model/],
    [(c) => (c.subAgents.defaultModel = "нет"), /subAgents\.defaultModel/],
    [(c) => (c.pool[0]!.subAgentModel = "нет"), /subAgentModel/],
    [(c) => (c.queue.staleAfterMs = c.queue.heartbeatMs), /втрое больше/],
  ] satisfies [(config: PoolConfig) => unknown, RegExp][]) assert.throws(() => parsePoolConfig(edit(change)), message);
});

test("описание роли проверяется при загрузке", () => {
  const role = (meta: string, prompt = "Промпт") => `---\n${meta}\n---\n${prompt}\n`;
  assert.throws(() => parseRole("просто текст", "a.md"), /нет frontmatter/);
  assert.throws(() => parseRole(role("name: a"), "a.md"), /description/);
  assert.throws(() => parseRole(role("name: a\ndescription: б", " "), "a.md"), /пустое описание/);

  const dir = mkdtempSync(join(tmpdir(), "pipe-roles-"));
  try {
    for (const file of ["a.md", "b.md"]) writeFileSync(join(dir, file), role("name: same\ndescription: б"));
    assert.throws(() => loadRoles(dir), /уже описана/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("роли сверяются с конфигом, модель роли вне пула не используется", () => {
  const roles = loadRoles();
  checkRoles(DEFAULT_CONFIG, roles);
  assert.throws(() => checkRoles(edit((c) => (c.orchestrator.role = "нет")), roles), /Нет роли оркестратора/);
  const analyst = { ...roles.get("analyst")!, model: "нет" };
  assert.throws(() => checkRoles(DEFAULT_CONFIG, new Map([...roles, ["analyst", analyst]])), /нет в pool/);
  const [parent] = DEFAULT_CONFIG.pool;
  assert.equal(subAgentModel(analyst, parent!, DEFAULT_CONFIG), DEFAULT_CONFIG.subAgents.defaultModel);
  assert.equal(subAgentModel({ ...analyst, model: "gpt-6.2-sol" }, parent!, DEFAULT_CONFIG), "gpt-6.2-sol");
});

test("неверный вызов инструмента отклоняется с объяснением и никого не запускает", () => {
  const roles = loadRoles();
  const plan = (input: unknown, patch: { name?: string; role?: string; spawnRounds?: number } = {}) =>
    planSpawn([{ type: "tool_use", id: "1", name: patch.name ?? "spawn_agents", input } as ToolUse], {
      roles, config: DEFAULT_CONFIG, role: roles.get(patch.role ?? "orchestrator")!, agent: DEFAULT_CONFIG.pool[0]!, spawnRounds: patch.spawnRounds ?? 0,
    });
  const agent = { role: "analyst", title: "т", task: "з" };
  const rejection = (...args: Parameters<typeof plan>) => {
    const { children, rejected } = plan(...args);
    assert.equal(children.length, 0);
    return String(rejected[0]!.content);
  };
  assert.match(rejection({}, { name: "rm" }), /Инструмента rm нет/);
  assert.match(rejection({ agents: [agent] }, { role: "analyst" }), /Инструмента spawn_agents нет/);
  assert.match(rejection({ agents: [] }), /Неверные аргументы/);
  assert.match(rejection({ agents: [agent] }, { spawnRounds: 3 }), /Лимит запусков/);
  assert.match(rejection({ agents: [{ ...agent, role: "orchestrator" }] }), /Роли "orchestrator" нет/);
  assert.match(rejection({ agents: [{ ...agent, model: "нет" }] }), /Модели "нет" нет в пуле/);
  assert.equal(plan({ agents: [{ ...agent, model: "gpt-6.2-sol" }] }).children[0]!.model, "gpt-6.2-sol");
});

test("ответ инструмента помечен ошибкой, только если не справился ни один агент", () => {
  const call = { type: "tool_use", id: "1", name: "spawn_agents", input: {} } as ToolUse;
  const child = (status: string) => ({ toolUseId: "1", role: "analyst", title: "т", status, result: "да", error: "нет" }) as never;
  const [mixed] = collectResults([call], [child("completed"), child("failed")], []);
  assert.equal(mixed!.is_error, false);
  assert.deepEqual(JSON.parse(mixed!.content as string).map((r: any) => r.result ?? r.error), ["да", "нет"]);
  assert.equal(collectResults([call], [child("failed")], [])[0]!.is_error, true);
});

test("сбой записи лога не останавливает работу", async () => {
  const output = mock.method(console, "error", () => {});
  try {
    const db = { getRepository: () => ({ insert: () => Promise.reject(new Error("база недоступна")) }) };
    await new Logger(db as never, true).info("event", "сообщение");
    assert.deepEqual(output.mock.calls[0]!.arguments, ["Не удалось записать лог:", "база недоступна"]);
  } finally {
    output.mock.restore();
  }
  assert.equal(errorText(new TypeError()), "TypeError");
  assert.equal(errorText("строка"), "строка");
});

test("история для CLI переносит текст, ошибки и ответы не в JSON", () => {
  const text = renderHistory([
    { role: "user", content: [{ type: "text", text: "задание блоком" }] },
    { role: "assistant", content: "ответ строкой" },
    { role: "assistant", content: [{ type: "text", text: "ответ блоком" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "1", is_error: true, content: "не JSON" }] },
  ]);
  for (const part of ["задание блоком", "ответ строкой", "ответ блоком", '"ошибка": true', "не JSON"]) assert.ok(text.includes(part), part);
  assert.deepEqual(decisionReply({ action: "answer", answer: null }).content, [{ type: "text", text: "", citations: null }]);
});
