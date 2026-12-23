import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Window } from "happy-dom";
import { DEFAULT_CONFIG, type PoolConfig } from "../../src/config/schema.ts";

const SPEEDUP = 20;
const page = new URL("../../public/", import.meta.url);
const window = new Window({ url: "http://localhost/" });
const { document } = window;
const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;

const START = "2026-01-02T10:00:00.000Z";
const run = (id: string, status: string, patch: object = {}) => ({ id, status, prompt: `Task ${id}`, createdAt: START, finishedAt: null, configVersion: 1, output: null, error: null, tasks: [], ...patch });
const task = (id: string, status: string, patch: object = {}) => ({
  id, status, title: `Item ${id}`, role: "analyst", model: "claude-opus-5-6", parentId: null, agentId: null, inputTokens: 1000, outputTokens: 5,
  queuedAt: START, startedAt: null, finishedAt: null, prompt: "Assignment", result: null, error: null, session: null, ...patch,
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
  if (route === `/api/config/versions/${server.version}`) return [200, { version: server.version, config: server.config }];
  if (route.startsWith("/api/config/versions/")) return route.endsWith("/1") ? [200, { version: 1, config: DEFAULT_CONFIG }] : [404, { error: "Config version not found" }];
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
  if (route.startsWith("/api/tasks/")) return server.tasks[id] ? [200, server.tasks[id]] : [404, { error: "Task not found" }];
  const found = server.runs.find((r) => r.id === id);
  return found ? [200, found] : [404, { error: "Run not found" }];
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
  assert.fail(`Timed out waiting for: ${what}`);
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
  await until(() => $("#model").options.length > 0, "config loading");
});
beforeEach(() => {
  server.requests = [];
});

test("the main screen shows the pool, the queue and an empty history", async () => {
  await until(() => text("#runs").includes("No sessions yet"), "empty history");
  assert.match(text("#pool"), /have not started yet/);
  assert.match(text("#work"), /queue is empty/);
  assert.equal($("#mock").hidden, false);
  assert.equal($("#model").value, DEFAULT_CONFIG.orchestrator.model);

  server.queue = [task("q", "queued"), task("w", "running", { startedAt: START }), task("p", "waiting", { startedAt: START })];
  server.agents = [agent("opus-1", { taskId: "w", busySince: START }), agent("opus-2"), agent("old-1", { configVersion: 0, provider: "custom" })];
  await until(() => text("#counts").includes("1 of 3"), "counters");
  await until(() => $("#work tbody"), "queue table");
  assert.match(text("#work tbody tr"), /Item w/);
  assert.match(text("#pool"), /custom · claude-opus-5-6 · version 0/);
  const clock = text(".slot.busy [data-since]");
  assert.match(clock, /h \d+m/);
});

test("a submitted task opens its session, an error is shown in the form", async () => {
  const submit = () => $("#new-run").dispatchEvent(new window.Event("submit", { cancelable: true }));
  $("#prompt").value = "Compare";
  server.failNext = { status: 400, error: "There is no role" };
  submit();
  await until(() => !$("#form-error").hidden, "form error");
  assert.match(text("#form-error"), /Could not start: There is no role/);

  submit();
  await until(() => window.location.hash === "#new", "switch to the session");
  assert.equal(sent("POST", "/api/runs").at(-1)!.body.prompt, "Compare");
  assert.equal($("#prompt").value, "");
  assert.equal($("#new-run").hidden, true);
  await until(() => button("Cancel"), "cancel button");
  button("Cancel").click();
  await until(() => sent("POST", "/api/runs/new/cancel").length === 1, "cancellation");
});

test("a finished session shows its result, error and logs with a filter", async () => {
  server.runs = [run("done", "failed", {
    finishedAt: "2026-01-02T10:01:05.000Z", output: "Work summary", error: "Source failure",
    tasks: [task("root", "completed", { startedAt: START, finishedAt: "2026-01-02T10:01:05.000Z" }), task("child", "completed", { parentId: "root", finishedAt: START })],
  })];
  server.logs = [{ id: 2, level: "warn", event: "task.retry", message: "retry", agentId: "opus-1", ts: START }, { id: 1, level: "info", event: "run.created", message: "created", agentId: null, ts: START }];
  await until(() => text("#runs").includes("Task done"), "history");
  $("#runs .run").click();
  await until(() => text("#work").includes("Work summary"), "result");
  assert.match(text("#work"), /Source failure/);
  assert.match(text("#work"), /1m 5s/);
  assert.ok($("#work tr.child"));
  await until(() => $("#logs").children.length === 2, "logs");
  $("#problems").checked = true;
  $("#problems").dispatchEvent(new window.Event("change"));
  await until(() => $("#logs").children.length === 1, "log filter");
  assert.match(text("#logs"), /retry/);
  server.logs = [];
  await until(() => text("#logs").includes("No entries"), "empty logs");
});

test("the task card shows the saved dialog, model text does not become markup", async () => {
  const messages = [
    { role: "user", content: "<b>input</b>" },
    { role: "assistant", content: [{ type: "text", text: "thought" }, { type: "thinking" }, { type: "tool_use", name: "spawn_agents", input: { a: 1 } }] },
    { role: "user", content: [{ type: "tool_result", content: '{"b":2}' }, { type: "tool_result", is_error: true, content: "not JSON" }, { type: "image" }] },
  ];
  server.tasks.root = task("root", "failed", { agentId: "opus-1", result: "All done", error: "It broke", session: { messages } });
  button("Item root", "#work").click();
  await until(() => $("#task").open, "dialog");
  const card = text("#task");
  for (const part of ["<b>input</b>", "thought", "[model reasoning]", "→ spawn_agents", '"b": 2', "result (error)\nnot JSON", "[image]", "All done", "It broke"]) assert.ok(card.includes(part), part);
  assert.equal($("#task b"), null);
  button("Close", "#task").click();
  assert.equal($("#task").open, false);
  server.tasks.root = task("root", "completed", { error: "first attempt" });
  button("Item root", "#work").click();
  await until(() => text("#task").includes("Error from the previous attempt"), "reopening");
  $("#task").dispatchEvent(new window.Event("click"));
  assert.equal($("#task").open, false);
});

test("search, loading more history and returning to a new session", async () => {
  server.runs = Array.from({ length: 1001 }, (_, i) => run(`r${i}`, "completed"));
  await until(() => button("Show more"), "load more button");
  button("Show more").click();
  await until(() => server.requests.some((r) => r.path.includes("limit=60")), "second page");
  for (let i = 0; i < 40 && !text("#runs").includes("older sessions"); i++) {
    button("Show more")?.click();
    await sleep(10);
  }
  await until(() => text("#runs").includes("older sessions"), "history limit");
  server.runs = [];
  input($("#search"), "résumé");
  await until(() => text("#runs").includes("Nothing found"), "empty search");
  assert.ok(server.requests.some((r) => r.path.includes(encodeURIComponent("résumé")) && r.path.includes("limit=30")));
  input($("#search"), "");
  $("#new-session").click();
  assert.equal(window.location.hash, "");
  assert.equal($("#new-run").hidden, false);
});

test("a missing session from the address is reset, a lost connection is visible", async () => {
  window.location.hash = "#missing";
  window.dispatchEvent(new window.Event("popstate"));
  await until(() => sent("GET", "/api/runs/missing").length > 0 && !$("#new-run").hidden, "session reset");
  server.offline = true;
  await until(() => !$("#offline").hidden, "lost connection message");
  server.offline = false;
  await until(() => $("#offline").hidden, "connection recovery");
});

const settings = (label: string) => $(`#settings [aria-label="${label}"]`);
const saved = () => sent("PUT", "/api/config");

test("a config edit is saved automatically and creates a version", async () => {
  $("#edit-config").click();
  await until(() => $("#settings").open && text(".versions").includes("Version 1"), "settings");
  input(settings("Number of agents"), "2");
  assert.match(text(".save-state"), /unsaved/);
  await until(() => text(".save-state").includes("Saved, version 2"), "saving");
  assert.equal(saved().at(-1)!.body.config.pool[0].count, 2);
  assert.equal(saved().at(-1)!.body.baseVersion, 1);
});

test("pool groups are added, renamed and deleted together with references to them", async () => {
  button("Add group", "#settings").click();
  const row = () => $("#settings tbody tr:last-child");
  const control = (label: string) => row().querySelector(`[aria-label="${label}"]`);
  input(control("Group name"), "custom");
  input(control("Provider"), "anthropic", "change");
  assert.equal(control("Fallback model").disabled, false);
  control("Fallback model").checked = true;
  control("Fallback model").dispatchEvent(new window.Event("change"));
  input(control("Model"), "claude-new");
  input(control("Effort"), "", "change");
  const added = DEFAULT_CONFIG.pool.length;
  for (const label of ["Orchestrator model", "Default sub-agent model"]) input(settings(label), String(added), "change");
  input($("#settings tbody tr [aria-label='Sub-agent model']"), String(added), "change");
  await until(() => saved().at(-1)?.body.config.orchestrator.model === "claude-new", "group saving");
  const { config } = saved().at(-1)!.body;
  assert.deepEqual(config.pool.at(-1), { name: "custom", provider: "anthropic", model: "claude-new", count: 1, fallbacks: true });
  assert.equal(config.pool[0].subAgentModel, "claude-new");

  input(control("Provider"), "mock", "change");
  assert.equal(control("Fallback model").checked, false);
  button("Delete", "#settings tbody tr:last-child").click();
  await until(() => saved().at(-1)!.body.config.pool.length === added, "group deletion");
  assert.equal(saved().at(-1)!.body.config.orchestrator.model, "");
  assert.equal(saved().at(-1)!.body.config.pool[0].subAgentModel, undefined);
});

test("an old version can be viewed and restored", async () => {
  await until(() => button("Version 1", ".versions"), "version history");
  button("Version 1", ".versions").click();
  await until(() => text("#settings-title").includes("read-only"), "viewing");
  assert.equal($("#settings fieldset").disabled, true);
  button("Back to current", "#settings").click();
  assert.equal(text("#settings-title"), "Pool config");
  button("Version 1", ".versions").click();
  await until(() => button("Restore", "#settings"), "restore button");
  button("Restore", "#settings").click();
  await until(() => saved().length > 0 && text(".save-state").includes("Saved"), "restoring");
  assert.equal(saved().at(-1)!.body.config.orchestrator.model, DEFAULT_CONFIG.orchestrator.model);
});

test("a conflict, a rejection and a save failure are explained, a failure is retried", async () => {
  const change = (value: string) => input(settings("Attempts"), value);
  server.failNext = { status: 400, error: "Invalid number" };
  change("");
  await until(() => text(".save-state").includes("Not saved. Invalid number"), "rejection");
  assert.equal(saved().at(-1)!.body.config.queue.maxAttempts, null);

  server.failNext = { status: 500 };
  change("4");
  await until(() => text(".save-state").includes("retrying"), "failure");
  await until(() => text(".save-state").includes("Saved"), "retry");

  server.failNext = { status: 409, error: "The config has already changed" };
  change("5");
  await until(() => button("Load the current version", "#settings"), "conflict");
  button("Load the current version", "#settings").click();
  await until(() => text(".save-state").includes("Current version"), "loading the current version");
  assert.equal(settings("Attempts").value, "4");
});

test("closing and leaving the page do not lose an edit, a foreign version is picked up", async () => {
  input(settings("Attempts"), "6");
  const leaving = new window.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  assert.equal(leaving.defaultPrevented, true);
  await until(() => saved().at(-1)?.body.config.queue.maxAttempts === 6 && text(".save-state").includes("Saved"), "saving on leave");
  server.config = { ...server.config, queue: { ...server.config.queue, maxAttempts: 9 } };
  server.version++;
  await until(() => settings("Attempts").value === "9", "foreign version");
  $("#settings form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  $("#settings").dispatchEvent(new window.Event("click"));
  assert.equal($("#settings").open, false);
});

test("a session on the current config version opens it without a restore button", async () => {
  server.runs = [run("current", "completed", { configVersion: server.version })];
  await until(() => text("#runs").includes("Task current"), "history");
  $("#runs .run").click();
  await until(() => button("Config version", "#work"), "session page");
  button("Config version", "#work").click();
  await until(() => text("#settings-title").includes("read-only"), "viewing");
  assert.equal(text("#settings .section-head .form-row"), "Back to currentClose");
  button("Close", "#settings").click();
});
