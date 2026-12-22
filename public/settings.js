import { $, PROVIDERS, api, dateTime, h } from "./dom.js";

const SAVE_DELAY = 800;
const RETRY_DELAY = 3000;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const dialog = $("settings");
const state = h("p", { class: "save-state", role: "status" });
const form = h("form", { class: "settings-form" });
const history = h("div", { class: "versions" });
const heading = h("h2", { id: "settings-title" }, "Конфиг пула");
const actions = h("div", { class: "form-row" });

let draft;
let baseVersion;
let roles = [];
let viewing = null;
let dirty = false;
let saving = false;
let timer;
let onSaved = () => {};

dialog.append(h("div", { class: "task-body" },
  h("div", { class: "section-head" }, heading, actions),
  state, form,
  h("section", {}, h("h3", {}, "История версий"), history)));

function toDraft(config) {
  const pool = config.pool.map((entry) => ({ ...entry }));
  const row = (model) => pool.find((entry) => entry.model === model) ?? null;
  for (const entry of pool) entry.subAgentModel = row(entry.subAgentModel);
  return {
    pool,
    orchestrator: { ...config.orchestrator, model: row(config.orchestrator.model) },
    subAgents: { defaultModel: row(config.subAgents.defaultModel) },
    queue: { ...config.queue },
    limits: { ...config.limits },
  };
}

function toConfig({ pool, orchestrator, subAgents, queue, limits }) {
  return {
    pool: pool.map(({ subAgentModel, effort, ...entry }) => ({
      ...entry,
      ...(effort && { effort }),
      ...(subAgentModel && { subAgentModel: subAgentModel.model }),
    })),
    orchestrator: { ...orchestrator, model: orchestrator.model?.model ?? "" },
    subAgents: { defaultModel: subAgents.defaultModel?.model ?? "" },
    queue,
    limits,
  };
}

function setState(text, kind = "", ...extra) {
  state.className = `save-state ${kind}`;
  state.replaceChildren(text, ...extra);
}

function edited() {
  dirty = true;
  setState("Есть несохранённые изменения…");
  schedule(SAVE_DELAY);
}

function schedule(delay) {
  clearTimeout(timer);
  timer = setTimeout(save, delay);
}

async function save() {
  clearTimeout(timer);
  if (!dirty || saving) return;
  saving = true;
  dirty = false;
  setState("Сохраняю…");
  let next = null;
  try {
    const { version } = await api("/api/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseVersion, config: toConfig(draft) }),
    });
    baseVersion = version;
    if (dirty) next = SAVE_DELAY;
    else setState(`Сохранено, версия ${version}. Идущие сессии продолжают на своих версиях.`, "ok");
    onSaved();
    if (dialog.open) void loadHistory();
  } catch (err) {
    if (dirty) next = SAVE_DELAY;
    dirty = true;
    if (err.status === 409) {
      setState(`${err.message}. Ваши изменения не сохранены. `, "bad", h("button", { type: "button", onclick: loadCurrent }, "Загрузить текущую версию"));
    } else if (err.status && err.status < 500) {
      setState(`Не сохранено. ${err.message}`, "bad");
    } else {
      setState("Не удалось сохранить, повторяю…", "bad");
      next = RETRY_DELAY;
    }
  } finally {
    saving = false;
    if (next !== null) schedule(next);
  }
}

const field = (label, control) => h("label", { class: "field" }, h("span", {}, label), control);

function numberInput(target, key, label, min = 1, max = null) {
  const input = h("input", { type: "number", min, max, step: 1, value: target[key], "aria-label": label });
  input.addEventListener("input", () => {
    target[key] = input.value === "" ? null : Number(input.value);
    edited();
  });
  return input;
}

function textInput(target, key, label, after = () => {}) {
  const input = h("input", { type: "text", value: target[key], "aria-label": label, spellcheck: "false", autocomplete: "off" });
  input.addEventListener("input", () => {
    target[key] = input.value.trim();
    after();
    edited();
  });
  return input;
}

function choice(target, key, label, options, after = () => {}) {
  const select = h("select", { "aria-label": label }, options.map(([value, text]) =>
    h("option", { value, selected: value === (target[key] ?? "") }, text)));
  select.addEventListener("change", () => {
    target[key] = select.value || undefined;
    after();
    edited();
  });
  return select;
}

function modelChoice(source, target, key, label, empty) {
  const select = h("select", { "aria-label": label, "data-models": true },
    h("option", { value: "", selected: !target[key] }, empty),
    source.pool.map((row, i) => h("option", { value: i, selected: target[key] === row }, row.model || "без названия")));
  select.addEventListener("change", () => {
    target[key] = source.pool[select.value] ?? null;
    edited();
  });
  return select;
}

function renameModels(source) {
  for (const select of form.querySelectorAll("[data-models]")) {
    source.pool.forEach((row, i) => (select.options[i + 1].textContent = row.model || "без названия"));
  }
}

function removeRow(source, row) {
  source.pool.splice(source.pool.indexOf(row), 1);
  for (const other of source.pool) if (other.subAgentModel === row) other.subAgentModel = null;
  if (source.orchestrator.model === row) source.orchestrator.model = null;
  if (source.subAgents.defaultModel === row) source.subAgents.defaultModel = null;
  renderForm(source);
  edited();
}

function addRow(source) {
  const names = new Set(source.pool.map((row) => row.name));
  let n = source.pool.length + 1;
  while (names.has(`agent-${n}`)) n++;
  source.pool.push({ name: `agent-${n}`, provider: source.pool.at(-1)?.provider ?? "claude-cli", model: "", count: 1, effort: "medium", fallbacks: false, subAgentModel: null });
  renderForm(source);
  edited();
  form.querySelector("tbody tr:last-child [data-model-name] input").focus();
}

function poolRow(source, row) {
  const fallbacks = h("input", { type: "checkbox", checked: row.fallbacks, disabled: row.provider !== "anthropic", "aria-label": "Запасная модель" });
  fallbacks.addEventListener("change", () => {
    row.fallbacks = fallbacks.checked;
    edited();
  });
  const providerChanged = () => {
    fallbacks.disabled = row.provider !== "anthropic";
    if (fallbacks.disabled) fallbacks.checked = row.fallbacks = false;
  };
  return h("tr", {},
    h("td", {}, textInput(row, "name", "Имя группы")),
    h("td", {}, choice(row, "provider", "Провайдер", Object.entries(PROVIDERS), providerChanged)),
    h("td", { "data-model-name": true }, textInput(row, "model", "Модель", () => renameModels(source))),
    h("td", {}, numberInput(row, "count", "Количество агентов", 1, 100)),
    h("td", {}, choice(row, "effort", "Усилие", [["", "по умолчанию"], ...EFFORTS.map((e) => [e, e])])),
    h("td", {}, modelChoice(source, row, "subAgentModel", "Модель суб-агентов", "общая")),
    h("td", {}, fallbacks),
    h("td", {}, h("button", { type: "button", class: "danger", disabled: source.pool.length === 1, "aria-label": `Удалить группу ${row.name}`, onclick: () => removeRow(source, row) }, "Удалить")));
}

function renderForm(source) {
  const { orchestrator, subAgents, queue, limits } = source;
  const columns = ["Группа", "Провайдер", "Модель", "Агентов", "Усилие", "Модель суб-агентов", "Запасная", ""];
  form.replaceChildren(h("fieldset", { disabled: viewing !== null },
    h("div", { class: "table" }, h("table", { class: "pool-edit" },
      h("thead", {}, h("tr", {}, columns.map((c) => h("th", { scope: "col" }, c)))),
      h("tbody", {}, source.pool.map((row) => poolRow(source, row))))),
    viewing === null && h("div", {}, h("button", { type: "button", onclick: () => addRow(source) }, "Добавить группу")),
    h("div", { class: "fields" },
      field("Модель оркестратора", modelChoice(source, orchestrator, "model", "Модель оркестратора", "не выбрана")),
      field("Роль оркестратора", choice(orchestrator, "role", "Роль оркестратора", [...new Set([orchestrator.role, ...roles])].map((r) => [r, r]))),
      field("Модель суб-агентов", modelChoice(source, subAgents, "defaultModel", "Модель суб-агентов по умолчанию", "не выбрана")),
      field("Суб-агентов за раз", numberInput(orchestrator, "maxSubAgents", "Суб-агентов за раз")),
      field("Групп суб-агентов", numberInput(orchestrator, "maxSpawnRounds", "Групп суб-агентов за задание")),
      field("Ходов на задачу", numberInput(limits, "maxTurns", "Ходов на задачу")),
      field("Токенов на ответ (API)", numberInput(limits, "maxTokens", "Токенов на ответ")),
      field("Попыток", numberInput(queue, "maxAttempts", "Попыток")),
      field("Пауза перед повтором, мс", numberInput(queue, "retryDelayMs", "Пауза перед повтором", 0)),
      field("Опрос очереди, мс", numberInput(queue, "pollIntervalMs", "Опрос очереди")),
      field("Сигнал агента, мс", numberInput(queue, "heartbeatMs", "Сигнал агента")),
      field("Агент считается пропавшим, мс", numberInput(queue, "staleAfterMs", "Агент считается пропавшим")))));
}

async function loadHistory() {
  try {
    const versions = await api("/api/config/versions");
    history.replaceChildren(...versions.map((v) => h("button", { type: "button", class: "version", "aria-current": String(v.version === (viewing ?? baseVersion)), onclick: () => (v.version === baseVersion ? showDraft() : showVersion(v.version)) },
      h("strong", {}, `Версия ${v.version}`),
      h("span", {}, dateTime(v.createdAt)), h("span", {}, `сессий: ${v.runs}`))));
  } catch {
    history.replaceChildren(h("p", { class: "error-text" }, "Не удалось загрузить историю."));
  }
}

function renderActions(...buttons) {
  actions.replaceChildren(...buttons, h("button", { type: "button", onclick: () => dialog.close() }, "Закрыть"));
}

function showDraft() {
  viewing = null;
  heading.textContent = "Конфиг пула";
  state.hidden = false;
  renderActions();
  renderForm(draft);
  void loadHistory();
}

async function showVersion(version) {
  let found;
  try {
    found = await api(`/api/config/versions/${version}`);
  } catch (err) {
    return setState(`Не удалось открыть версию ${version}: ${err.message}`, "bad");
  }
  viewing = version;
  heading.textContent = `Версия ${version}, только просмотр`;
  state.hidden = true;
  renderActions(
    h("button", { type: "button", onclick: showDraft }, "К текущей"),
    version !== baseVersion && h("button", { type: "button", class: "primary", onclick: () => restore(found.config) }, "Восстановить"));
  renderForm(toDraft(found.config));
  void loadHistory();
}

function restore(config) {
  draft = toDraft(config);
  showDraft();
  edited();
  void save();
}

async function loadCurrent() {
  try {
    adopt(await api("/api/config"));
    showDraft();
  } catch (err) {
    setState(`Не удалось загрузить конфиг: ${err.message}`, "bad");
  }
}

function adopt(current) {
  clearTimeout(timer);
  dirty = false;
  draft = toDraft(current.config);
  baseVersion = current.version;
  roles = current.roles.map((r) => r.name);
  setState(`Изменения сохраняются автоматически. Текущая версия ${baseVersion}.`);
}

export function syncSettings(current) {
  if (dirty || saving || (baseVersion ?? 0) >= current.version) return;
  adopt(current);
  if (dialog.open && viewing === null) showDraft();
}

export async function openSettings(version) {
  if (!draft) return;
  showDraft();
  dialog.showModal();
  if (version) await showVersion(version);
}

export const whenSaved = (callback) => (onSaved = callback);

form.addEventListener("submit", (e) => e.preventDefault());
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener("close", save);
addEventListener("beforeunload", (e) => {
  if (!dirty && !saving) return;
  void save();
  e.preventDefault();
});
