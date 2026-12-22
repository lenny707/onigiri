import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Window } from "happy-dom";
import { DEFAULT_CONFIG, type PoolConfig } from "../../src/config.ts";

const SPEEDUP = 20;
const page = new URL("../../public/", import.meta.url);
const window = new Window({ url: "http://localhost/" });
const { document } = window;
const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;

const START = "2026-01-02T10:00:00.000Z";
const run = (id: string, status: string, patch: object = {}) => ({ id, status, prompt: `Задание ${id}`, createdAt: START, finishedAt: null, configVersion: 1, output: null, error: null, tasks: [], ...patch });
const task = (id: string, status: string, patch: object = {}) => ({
  id, status, title: `Задача ${id}`, role: "analyst", model: "claude-opus-5-6", parentId: null, agentId: null, inputTokens: 1000, outputTokens: 5,
  queuedAt: START, startedAt: null, finishedAt: null, prompt: "Поручение", result: null, error: null, session: null, ...patch,
});
const agent = (id: string, patch: object = {}) => ({ id, model: "claude-opus-5-6", provider: "claude-cli", configVersion: 1, taskId: null, busySince: null, ...patch });

const server = {
  offline: false,
  version: 1,
  config: structuredClone(DEFAULT_CONFIG) as PoolConfig,
  agents: [] as object[],
  queue: [] as object[],
  runs: [] as ReturnType<typeof run>[],
  tasks: {} as Record<string, object>,
  logs: [] as object[],
  failNext: null as { status: number; error?: string } | null,
  requests: [] as { path: string; method: string; body: any }[],
};

function respond(path: string, method: string, body: any): [number, unknown] {
  const [route = ""] = path.split("?");
  if (method !== "GET" && server.failNext) {
    const { status, error } = server.failNext;
    server.failNext = null;
    return [status, { error }];
  }
  if (route === "/api/state") return [200, { now: new Date(), configVersion: server.version, agents: server.agents, tasks: server.queue }];
  if (route === "/api/config" && method === "PUT") {
    server.config = body.config;
    return [200, { version: ++server.version }];
  }
  if (route === "/api/config") return [200, { version: server.version, config: server.config, mock: true, roles: [{ name: "orchestrator" }, { name: "analyst" }] }];
  if (route === "/api/config/versions") return [200, Array.from({ length: server.version }, (_, i) => ({ version: server.version - i, createdAt: START, runs: 0 }))];
  if (route.startsWith("/api/config/versions/")) return route.endsWith("/1") ? [200, { version: 1, config: DEFAULT_CONFIG }] : [404, { error: "Версия конфига не найдена" }];
  if (route === "/api/logs") return [200, server.logs];
  if (route === "/api/runs" && method === "POST") {
    server.runs = [run("new", "running"), ...server.runs];
    return [201, { runId: "new" }];
  }
  if (route === "/api/runs") {
    const limit = Number(new URLSearchParams(path.split("?")[1]).get("limit"));
    return [200, { runs: server.runs.slice(0, limit), hasMore: server.runs.length > limit }];
  }
  if (route.endsWith("/cancel")) return [200, { ok: true }];
  const id = route.split("/").at(-1)!;
  if (route.startsWith("/api/tasks/")) return server.tasks[id] ? [200, server.tasks[id]] : [404, { error: "Задача не найдена" }];
  const found = server.runs.find((r) => r.id === id);
  return found ? [200, found] : [404, { error: "Запуск не найден" }];
}

const $ = (selector: string) => document.querySelector(selector) as any;
const text = (selector: string): string => $(selector)?.textContent ?? "";
const button = (label: string, scope = "body") => [...$(scope).querySelectorAll("button")].find((b: any) => b.textContent.includes(label)) as any;
const sent = (method: string, path: string) => server.requests.filter((r) => r.method === method && r.path === path);
function input(element: any, value: string, event = "input") {
  element.value = value;
  element.dispatchEvent(new window.Event(event, { bubbles: true }));
}
async function until(check: () => unknown, what: string) {
  for (const deadline = Date.now() + 5000; Date.now() < deadline; await sleep(5)) if (check()) return;
  assert.fail(`Не дождались: ${what}`);
}

before(async () => {
  const html = readFileSync(new URL("index.html", page), "utf8");
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!;
  Object.assign(globalThis, {
    window, document, location: window.location, history: window.history, CSS: window.CSS,
    addEventListener: window.addEventListener.bind(window),
    setTimeout: (run: () => void, ms = 0) => realSetTimeout(run, ms / SPEEDUP).unref(),
    setInterval: (run: () => void, ms = 0) => realSetInterval(run, ms / SPEEDUP).unref(),
    fetch: async (path: string, options: RequestInit = {}) => {
      const method = options.method ?? "GET";
      const body = options.body ? JSON.parse(options.body as string) : undefined;
      server.requests.push({ path, method, body });
      if (server.offline) throw new TypeError("fetch failed");
      const [status, payload] = respond(path, method, structuredClone(body));
      return new Response(JSON.stringify(payload), { status });
    },
  });
  await import(new URL("app.js", page).href);
  await until(() => $("#model").options.length > 0, "загрузка конфига");
});
beforeEach(() => {
  server.requests = [];
});

test("главный экран показывает пул, очередь и пустую историю", async () => {
  await until(() => text("#runs").includes("Сессий пока нет"), "пустая история");
  assert.match(text("#pool"), /ещё не запущены/);
  assert.match(text("#work"), /Очередь пуста/);
  assert.equal($("#mock").hidden, false);
  assert.equal($("#model").value, DEFAULT_CONFIG.orchestrator.model);

  server.queue = [task("q", "queued"), task("w", "running", { startedAt: START }), task("p", "waiting", { startedAt: START })];
  server.agents = [agent("opus-1", { taskId: "w", busySince: START }), agent("opus-2"), agent("old-1", { configVersion: 0, provider: "свой" })];
  await until(() => text("#counts").includes("1 из 3"), "счётчики");
  await until(() => $("#work tbody"), "таблица очереди");
  assert.match(text("#work tbody tr"), /Задача w/);
  assert.match(text("#pool"), /свой · claude-opus-5-6 · версия 0/);
  const clock = text(".slot.busy [data-since]");
  assert.match(clock, /ч \d+ мин/);
});

test("отправленное задание открывает сессию, ошибка показывается в форме", async () => {
  const submit = () => $("#new-run").dispatchEvent(new window.Event("submit", { cancelable: true }));
  $("#prompt").value = "Сравни";
  server.failNext = { status: 400, error: "Нет роли" };
  submit();
  await until(() => !$("#form-error").hidden, "ошибка формы");
  assert.match(text("#form-error"), /Не удалось запустить: Нет роли/);

  submit();
  await until(() => window.location.hash === "#new", "переход к сессии");
  assert.equal(sent("POST", "/api/runs").at(-1)!.body.prompt, "Сравни");
  assert.equal($("#prompt").value, "");
  assert.equal($("#new-run").hidden, true);
  await until(() => button("Отменить"), "кнопка отмены");
  button("Отменить").click();
  await until(() => sent("POST", "/api/runs/new/cancel").length === 1, "отмена");
});

test("завершённая сессия показывает результат, ошибку и логи с фильтром", async () => {
  server.runs = [run("done", "failed", {
    finishedAt: "2026-01-02T10:01:05.000Z", output: "Итог работы", error: "Сбой источника",
    tasks: [task("root", "completed", { startedAt: START, finishedAt: "2026-01-02T10:01:05.000Z" }), task("child", "completed", { parentId: "root", finishedAt: START })],
  })];
  server.logs = [{ id: 2, level: "warn", event: "task.retry", message: "повтор", agentId: "opus-1", ts: START }, { id: 1, level: "info", event: "run.created", message: "создан", agentId: null, ts: START }];
  await until(() => text("#runs").includes("Задание done"), "история");
  $("#runs .run").click();
  await until(() => text("#work").includes("Итог работы"), "результат");
  assert.match(text("#work"), /Сбой источника/);
  assert.match(text("#work"), /1 мин 5 с/);
  assert.ok($("#work tr.child"));
  await until(() => $("#logs").children.length === 2, "логи");
  $("#problems").checked = true;
  $("#problems").dispatchEvent(new window.Event("change"));
  await until(() => $("#logs").children.length === 1, "фильтр логов");
  assert.match(text("#logs"), /повтор/);
  server.logs = [];
  await until(() => text("#logs").includes("Записей нет"), "пустые логи");
});

test("карточка задачи показывает сохранённый диалог, текст модели не становится разметкой", async () => {
  const messages = [
    { role: "user", content: "<b>вход</b>" },
    { role: "assistant", content: [{ type: "text", text: "мысль" }, { type: "thinking" }, { type: "tool_use", name: "spawn_agents", input: { a: 1 } }] },
    { role: "user", content: [{ type: "tool_result", content: '{"b":2}' }, { type: "tool_result", is_error: true, content: "не JSON" }, { type: "image" }] },
  ];
  server.tasks.root = task("root", "failed", { agentId: "opus-1", result: "Готово", error: "Сломалось", session: { messages } });
  button("Задача root", "#work").click();
  await until(() => $("#task").open, "диалог");
  const card = text("#task");
  for (const part of ["<b>вход</b>", "мысль", "[размышления модели]", "→ spawn_agents", '"b": 2', "результат (ошибка)\nне JSON", "[image]", "Готово", "Сломалось"]) assert.ok(card.includes(part), part);
  assert.equal($("#task b"), null);
  button("Закрыть", "#task").click();
  assert.equal($("#task").open, false);
  server.tasks.root = task("root", "completed", { error: "первая попытка" });
  button("Задача root", "#work").click();
  await until(() => text("#task").includes("Ошибка прошлой попытки"), "повторное открытие");
  $("#task").dispatchEvent(new window.Event("click"));
  assert.equal($("#task").open, false);
});

test("поиск, подгрузка истории и возврат к новой сессии", async () => {
  server.runs = Array.from({ length: 1001 }, (_, i) => run(`r${i}`, "completed"));
  await until(() => button("Показать ещё"), "кнопка подгрузки");
  button("Показать ещё").click();
  await until(() => server.requests.some((r) => r.path.includes("limit=60")), "вторая страница");
  for (let i = 0; i < 40 && !text("#runs").includes("Более старые"); i++) {
    button("Показать ещё")?.click();
    await sleep(10);
  }
  await until(() => text("#runs").includes("Более старые"), "предел истории");
  server.runs = [];
  input($("#search"), "отчёт");
  await until(() => text("#runs").includes("Ничего не найдено"), "пустой поиск");
  assert.ok(server.requests.some((r) => r.path.includes(encodeURIComponent("отчёт")) && r.path.includes("limit=30")));
  input($("#search"), "");
  $("#new-session").click();
  assert.equal(window.location.hash, "");
  assert.equal($("#new-run").hidden, false);
});

test("несуществующая сессия из адреса сбрасывается, обрыв связи виден", async () => {
  window.location.hash = "#missing";
  window.dispatchEvent(new window.Event("popstate"));
  await until(() => sent("GET", "/api/runs/missing").length > 0 && !$("#new-run").hidden, "сброс сессии");
  server.offline = true;
  await until(() => !$("#offline").hidden, "сообщение об обрыве");
  server.offline = false;
  await until(() => $("#offline").hidden, "восстановление связи");
});

const settings = (label: string) => $(`#settings [aria-label="${label}"]`);
const saved = () => sent("PUT", "/api/config");

test("правка конфига сохраняется сама и создаёт версию", async () => {
  $("#edit-config").click();
  await until(() => $("#settings").open && text(".versions").includes("Версия 1"), "настройки");
  input(settings("Количество агентов"), "2");
  assert.match(text(".save-state"), /несохранённые/);
  await until(() => text(".save-state").includes("Сохранено, версия 2"), "сохранение");
  assert.equal(saved().at(-1)!.body.config.pool[0].count, 2);
  assert.equal(saved().at(-1)!.body.baseVersion, 1);
});

test("группы пула добавляются, переименовываются и удаляются вместе со ссылками на них", async () => {
  button("Добавить группу", "#settings").click();
  const row = () => $("#settings tbody tr:last-child");
  const control = (label: string) => row().querySelector(`[aria-label="${label}"]`);
  input(control("Имя группы"), "свой");
  input(control("Провайдер"), "anthropic", "change");
  assert.equal(control("Запасная модель").disabled, false);
  control("Запасная модель").checked = true;
  control("Запасная модель").dispatchEvent(new window.Event("change"));
  input(control("Модель"), "claude-new");
  input(control("Усилие"), "", "change");
  const added = DEFAULT_CONFIG.pool.length;
  for (const label of ["Модель оркестратора", "Модель суб-агентов по умолчанию"]) input(settings(label), String(added), "change");
  input($("#settings tbody tr [aria-label='Модель суб-агентов']"), String(added), "change");
  await until(() => saved().at(-1)?.body.config.orchestrator.model === "claude-new", "сохранение группы");
  const { config } = saved().at(-1)!.body;
  assert.deepEqual(config.pool.at(-1), { name: "свой", provider: "anthropic", model: "claude-new", count: 1, fallbacks: true });
  assert.equal(config.pool[0].subAgentModel, "claude-new");

  input(control("Провайдер"), "mock", "change");
  assert.equal(control("Запасная модель").checked, false);
  button("Удалить", "#settings tbody tr:last-child").click();
  await until(() => saved().at(-1)!.body.config.pool.length === added, "удаление группы");
  assert.equal(saved().at(-1)!.body.config.orchestrator.model, "");
  assert.equal(saved().at(-1)!.body.config.pool[0].subAgentModel, undefined);
});

test("старую версию можно посмотреть и восстановить", async () => {
  await until(() => button("Версия 1", ".versions"), "история версий");
  button("Версия 1", ".versions").click();
  await until(() => text("#settings-title").includes("только просмотр"), "просмотр");
  assert.equal($("#settings fieldset").disabled, true);
  button("К текущей", "#settings").click();
  assert.equal(text("#settings-title"), "Конфиг пула");
  button("Версия 1", ".versions").click();
  await until(() => button("Восстановить", "#settings"), "кнопка восстановления");
  button("Восстановить", "#settings").click();
  await until(() => saved().length > 0 && text(".save-state").includes("Сохранено"), "восстановление");
  assert.equal(saved().at(-1)!.body.config.orchestrator.model, DEFAULT_CONFIG.orchestrator.model);
});

test("конфликт, отказ и сбой сохранения объясняются, после сбоя идёт повтор", async () => {
  const change = (value: string) => input(settings("Попыток"), value);
  server.failNext = { status: 400, error: "Неверное число" };
  change("");
  await until(() => text(".save-state").includes("Не сохранено. Неверное число"), "отказ");
  assert.equal(saved().at(-1)!.body.config.queue.maxAttempts, null);

  server.failNext = { status: 500 };
  change("4");
  await until(() => text(".save-state").includes("повторяю"), "сбой");
  await until(() => text(".save-state").includes("Сохранено"), "повтор");

  server.failNext = { status: 409, error: "Конфиг уже изменён" };
  change("5");
  await until(() => button("Загрузить текущую версию", "#settings"), "конфликт");
  button("Загрузить текущую версию", "#settings").click();
  await until(() => text(".save-state").includes("Текущая версия"), "загрузка текущей");
  assert.equal(settings("Попыток").value, "4");
});

test("закрытие и уход со страницы не теряют правку, чужая версия подхватывается", async () => {
  input(settings("Попыток"), "6");
  const leaving = new window.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  assert.equal(leaving.defaultPrevented, true);
  await until(() => saved().at(-1)?.body.config.queue.maxAttempts === 6 && text(".save-state").includes("Сохранено"), "сохранение при уходе");
  server.config = { ...server.config, queue: { ...server.config.queue, maxAttempts: 9 } };
  server.version++;
  await until(() => settings("Попыток").value === "9", "чужая версия");
  $("#settings form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  $("#settings").dispatchEvent(new window.Event("click"));
  assert.equal($("#settings").open, false);
});
