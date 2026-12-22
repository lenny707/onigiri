import { $, PROVIDERS, api, dateTime, h, time } from "./dom.js";
import { openSettings, syncSettings, whenSaved } from "./settings.js";

const STATUS = {
  queued: "в очереди", running: "в работе", waiting: "на паузе",
  completed: "готово", failed: "ошибка", cancelled: "отменено",
};

let config;
let clockSkew = 0;
let selectedRun = location.hash.slice(1) || null;
const HISTORY_PAGE = 30;
const HISTORY_MAX = 1000;
let historyLimit = HISTORY_PAGE;
let refreshing = false;
let refreshAgain = false;
const rendered = new Map();

function paint(target, data, build) {
  const key = JSON.stringify(data);
  if (rendered.get(target) === key) return;
  rendered.set(target, key);
  const focus = target.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const scrolls = [target, ...target.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop]);
  target.replaceChildren(...[build()].flat());
  for (const [name, top] of scrolls) {
    const el = name ? target.querySelector(`[data-scroll="${name}"]`) : target;
    if (el) el.scrollTop = top;
  }
  if (focus) target.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}

const status = (value) => h("span", { class: `status s-${value}` }, STATUS[value]);

function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} мин ${s % 60} с`;
  return `${Math.floor(s / 3600)} ч ${Math.floor((s % 3600) / 60)} мин`;
}
const since = (from) => h("span", { "data-since": from }, duration(Date.now() + clockSkew - new Date(from)));
function elapsed(task) {
  if (task.finishedAt) return duration(new Date(task.finishedAt) - new Date(task.startedAt ?? task.finishedAt));
  return since(task.status === "queued" ? task.queuedAt : (task.startedAt ?? task.queuedAt));
}

function showView() {
  $("new-run").hidden = Boolean(selectedRun);
  $("logs-section").hidden = !selectedRun;
  $("logs").replaceChildren();
  rendered.delete($("logs"));
}

function select(runId) {
  history.pushState(null, "", runId ? `#${runId}` : location.pathname);
  selectedRun = runId;
  showView();
  refresh();
}

function renderCounts({ tasks, agents }) {
  const count = (s) => tasks.filter((t) => t.status === s).length;
  const items = [
    ["Агенты заняты", `${agents.filter((a) => a.taskId).length} из ${agents.length}`],
    ["В очереди", count("queued")],
    ["На паузе", count("waiting")],
  ];
  paint($("counts"), items, () => items.map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, String(value)))));
}

function renderPool({ agents, tasks, configVersion }) {
  paint($("pool"), [configVersion, agents.map((a) => [a.id, a.taskId, a.busySince]), tasks.map((t) => [t.id, t.title])], () => {
    if (agents.length === 0) return h("p", { class: "empty" }, "Агенты ещё не запущены.");
    const groups = new Map();
    for (const agent of agents) {
      const key = `${agent.configVersion} ${agent.model}`;
      groups.set(key, [...(groups.get(key) ?? []), agent]);
    }
    return h("div", { class: "pool" }, [...groups.values()].map((slots) =>
      h("div", { class: "pool-group" }, h("p", {}, `${PROVIDERS[slots[0].provider] ?? slots[0].provider} · ${slots[0].model}${slots[0].configVersion === configVersion ? "" : ` · версия ${slots[0].configVersion}`}`), h("div", { class: "slots" }, slots.map((agent) => {
        const task = tasks.find((t) => t.id === agent.taskId);
        if (!task) return h("div", { class: "slot" }, h("span", { class: "slot-head" }, agent.id), "свободен");
        return h("button", { class: "slot busy", "data-key": `slot-${agent.id}`, onclick: () => openTask(task.id) },
          h("span", { class: "slot-head" }, agent.id, agent.busySince && since(agent.busySince)),
          h("strong", {}, task.role),
          h("span", { class: "slot-title" }, task.title));
      })))));
  });
}

function taskTable(tasks, { tree }) {
  const head = ["Задача", "Роль", "Модель", "Статус", "Агент", ...(tree ? ["Токены"] : [])];
  return h("div", { class: "table", "data-scroll": "table" }, h("table", {},
    h("thead", {}, h("tr", {}, head.map((t) => h("th", { scope: "col", class: t === "Токены" ? "num" : null }, t)), h("th", { scope: "col", class: "num" }, "Время"))),
    h("tbody", {}, tasks.map((t) => h("tr", { class: tree && t.parentId ? "child" : null },
      h("td", {}, h("button", { class: "link", "data-key": `task-${t.id}`, onclick: () => openTask(t.id) }, t.title)),
      h("td", {}, t.role),
      h("td", { class: "mono" }, t.model),
      h("td", {}, status(t.status)),
      h("td", { class: "mono" }, t.agentId ?? "—"),
      tree && h("td", { class: "num" }, (t.inputTokens + t.outputTokens).toLocaleString("ru")),
      h("td", { class: "num" }, elapsed(t)))))));
}

function renderQueue(tasks) {
  const order = ["running", "queued", "waiting"];
  const sorted = order.flatMap((s) => tasks.filter((t) => t.status === s));
  paint($("work"), ["queue", sorted], () => [
    h("h2", {}, "Очередь"),
    sorted.length ? taskTable(sorted, { tree: false }) : h("p", { class: "empty" }, "Очередь пуста. Отправьте задание, и оркестратор появится здесь."),
  ]);
}

function renderRun(run) {
  paint($("work"), ["run", run], () => [
    h("div", { class: "section-head" },
      h("h2", {}, "Сессия ", status(run.status)),
      h("div", { class: "form-row" },
        run.status === "running" && h("button", { class: "danger", "data-key": "cancel", onclick: (e) => cancelRun(run.id, e.currentTarget) }, "Отменить"))),
    h("p", { class: "facts" }, h("span", {}, `Начата ${dateTime(run.createdAt)}`), run.finishedAt && h("span", {}, `Закончена ${dateTime(run.finishedAt)}`),
      run.configVersion && h("button", { class: "link", "data-key": "config", onclick: () => openSettings(run.configVersion) }, `Версия конфига ${run.configVersion}`)),
    h("p", { class: "prompt", "data-scroll": "prompt" }, run.prompt),
    taskTable(run.tasks, { tree: true }),
    run.output && h("h3", {}, "Вывод оркестратора"),
    run.output && h("div", { class: "text", "data-scroll": "output" }, run.output),
    run.error && h("div", { class: "text failed" }, run.error),
  ].filter(Boolean));
}

function renderRuns({ runs, hasMore }) {
  const query = $("search").value.trim();
  paint($("runs"), [selectedRun, runs, hasMore, Boolean(query)], () => {
    if (runs.length === 0) return h("p", { class: "empty" }, query ? "Ничего не найдено." : "Сессий пока нет.");
    const items = runs.map((r) => h("button", { class: "run", "data-key": `run-${r.id}`, "aria-current": String(r.id === selectedRun), onclick: () => select(r.id) },
      h("span", { class: "run-title" }, r.prompt),
      h("span", { class: "run-meta" }, status(r.status), h("span", {}, dateTime(r.createdAt)))));
    if (!hasMore) return items;
    if (historyLimit >= HISTORY_MAX) return [...items, h("p", { class: "empty" }, "Более старые сессии ищите по заданию.")];
    return [...items, h("button", { "data-key": "more", onclick: showMore }, "Показать ещё")];
  });
}

function showMore() {
  historyLimit = Math.min(historyLimit + HISTORY_PAGE, HISTORY_MAX);
  refresh();
}

function renderLogs(logs) {
  const visible = $("problems").checked ? logs.filter((l) => l.level !== "info") : logs;
  paint($("logs"), [selectedRun, visible.map((l) => l.id)], () => visible.length === 0
    ? h("p", { class: "empty" }, "Записей нет.")
    : visible.map((l) => h("div", { class: `log ${l.level}` },
        h("time", { datetime: l.ts }, time(l.ts)), h("span", { class: "event" }, l.event),
        h("span", { class: "who" }, l.agentId ?? "—"), h("span", { class: "message" }, l.message))));
}

async function refresh() {
  if (refreshing) return void (refreshAgain = true);
  refreshing = true;
  try {
    const runId = selectedRun;
    const [state, past, logs, run] = await Promise.all([
      api("/api/state"),
      api(`/api/runs?limit=${historyLimit}&q=${encodeURIComponent($("search").value.trim())}`),
      runId && api(`/api/logs?limit=300&runId=${encodeURIComponent(runId)}`),
      runId && api(`/api/runs/${encodeURIComponent(runId)}`),
    ]);
    $("offline").hidden = true;
    if (config && state.configVersion > config.version) void loadConfig().catch(() => {});
    clockSkew = new Date(state.now) - Date.now();
    renderCounts(state);
    renderPool(state);
    if (runId === selectedRun) {
      renderRuns(past);
      if (logs) renderLogs(logs);
      run ? renderRun(run) : renderQueue(state.tasks);
    }
  } catch (err) {
    if (selectedRun && /не найден|Invalid/i.test(err.message)) {
      selectedRun = null;
      showView();
      history.replaceState(null, "", location.pathname);
      refreshAgain = true;
    } else $("offline").hidden = false;
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refresh();
    }
  }
}

async function cancelRun(id, button) {
  button.disabled = true;
  await api(`/api/runs/${id}/cancel`, { method: "POST" }).catch(() => {});
  refresh();
}

function blockText(block) {
  if (block.type === "text") return block.text;
  if (block.type === "thinking" || block.type === "redacted_thinking") return "[размышления модели]";
  if (block.type === "tool_use" || block.type === "server_tool_use") return `→ ${block.name}\n${JSON.stringify(block.input, null, 2)}`;
  if (block.type === "tool_result") {
    let content = block.content;
    try { content = JSON.stringify(JSON.parse(content), null, 2); } catch {}
    return `← результат${block.is_error ? " (ошибка)" : ""}\n${content}`;
  }
  return `[${block.type}]`;
}

async function openTask(id) {
  const dialog = $("task");
  let task;
  try { task = await api(`/api/tasks/${id}`); } catch { return void ($("offline").hidden = false); }
  const turns = task.session?.messages ?? [];
  dialog.replaceChildren(h("div", { class: "task-body" },
    h("div", { class: "section-head" }, h("h2", { id: "task-title" }, task.title), h("button", { onclick: () => dialog.close() }, "Закрыть")),
    h("p", { class: "facts" }, status(task.status), h("span", {}, `роль ${task.role}`), h("span", { class: "mono" }, task.model),
      task.agentId && h("span", { class: "mono" }, task.agentId),
      h("span", {}, `токены: ${task.inputTokens.toLocaleString("ru")} на входе, ${task.outputTokens.toLocaleString("ru")} на выходе`)),
    h("div", {}, h("h3", {}, "Поручение"), h("div", { class: "text" }, task.prompt)),
    task.result && h("div", {}, h("h3", {}, "Результат"), h("div", { class: "text" }, task.result)),
    task.error && h("div", {}, h("h3", {}, task.status === "failed" ? "Ошибка" : "Ошибка прошлой попытки"), h("div", { class: "text failed" }, task.error)),
    turns.length > 0 && h("details", {}, h("summary", {}, `Сохранённая сессия, сообщений: ${turns.length}`),
      turns.map((m) => h("div", { class: "turn" }, h("h3", {}, m.role === "assistant" ? "Модель" : "Вход"),
        h("div", { class: "text" }, typeof m.content === "string" ? m.content : m.content.map(blockText).join("\n\n")))))));
  if (!dialog.open) dialog.showModal();
}

$("task").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("problems").addEventListener("change", refresh);
addEventListener("popstate", () => {
  selectedRun = location.hash.slice(1) || null;
  showView();
  refresh();
});
$("new-session").addEventListener("click", () => {
  if (selectedRun) select(null);
  $("prompt").focus();
});
$("search").addEventListener("input", () => {
  historyLimit = HISTORY_PAGE;
  refresh();
});
$("edit-config").addEventListener("click", () => openSettings());
whenSaved(() => loadConfig().catch(() => {}));
showView();

$("new-run").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.currentTarget.querySelector("button");
  const error = $("form-error");
  button.disabled = true;
  error.hidden = true;
  try {
    const { runId } = await api("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: $("prompt").value, model: $("model").value || undefined }),
    });
    $("prompt").value = "";
    select(runId);
  } catch (err) {
    error.textContent = `Не удалось запустить: ${err.message}`;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});

setInterval(() => {
  for (const el of document.querySelectorAll("[data-since]")) {
    const text = duration(Date.now() + clockSkew - new Date(el.dataset.since));
    if (el.textContent !== text) el.textContent = text;
  }
}, 1000);

async function loadConfig() {
  const next = await api("/api/config");
  if (config && next.version < config.version) return;
  const chosen = config && $("model").value !== config.config.orchestrator.model ? $("model").value : null;
  config = next;
  syncSettings(config);
  const models = config.config.pool;
  const selected = models.some((m) => m.model === chosen) ? chosen : config.config.orchestrator.model;
  $("mock").hidden = !config.mock;
  const providers = [...new Set(models.map((m) => m.provider))];
  $("model").replaceChildren(...providers.map((provider) => h("optgroup", { label: PROVIDERS[provider] ?? provider },
    models.filter((m) => m.provider === provider).map(({ model }) =>
      h("option", { value: model, selected: model === selected }, model)))));
}

(async function loop() {
  if (!config) await loadConfig().catch(() => {});
  if (!document.hidden) await refresh();
  setTimeout(loop, 1000);
})();
