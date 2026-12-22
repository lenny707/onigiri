import { $, PROVIDERS, api, dateTime, h } from "./dom.js";

const SAVE_DELAY = 800;
const RETRY_DELAY = 3000;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const dialog = $("settings");
const state = h("p", { class: "save-state", role: "status" });
const form = h("form", { class: "settings-form" });
const history = h("div", { class: "versions" });
const heading = h("h2", { id: "settings-title" }, "Pool config");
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
  h("section", {}, h("h3", {}, "Version history"), history)));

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
  setState("There are unsaved changes…");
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
  setState("Saving…");
  let next = null;
  try {
    const { version } = await api("/api/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseVersion, config: toConfig(draft) }),
    });
    baseVersion = version;
    if (dirty) next = SAVE_DELAY;
    else setState(`Saved, version ${version}. Running sessions continue on their own versions.`, "ok");
    onSaved();
    if (dialog.open) void loadHistory();
  } catch (err) {
    if (dirty) next = SAVE_DELAY;
    dirty = true;
    if (err.status === 409) {
      setState(`${err.message}. Your changes are not saved. `, "bad", h("button", { type: "button", onclick: loadCurrent }, "Load the current version"));
    } else if (err.status && err.status < 500) {
      setState(`Not saved. ${err.message}`, "bad");
    } else {
      setState("Could not save, retrying…", "bad");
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
    source.pool.map((row, i) => h("option", { value: i, selected: target[key] === row }, row.model || "unnamed")));
  select.addEventListener("change", () => {
    target[key] = source.pool[select.value] ?? null;
    edited();
  });
  return select;
}

function renameModels(source) {
  for (const select of form.querySelectorAll("[data-models]")) {
    source.pool.forEach((row, i) => (select.options[i + 1].textContent = row.model || "unnamed"));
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
  const fallbacks = h("input", { type: "checkbox", checked: row.fallbacks, disabled: row.provider !== "anthropic", "aria-label": "Fallback model" });
  fallbacks.addEventListener("change", () => {
    row.fallbacks = fallbacks.checked;
    edited();
  });
  const providerChanged = () => {
    fallbacks.disabled = row.provider !== "anthropic";
    if (fallbacks.disabled) fallbacks.checked = row.fallbacks = false;
  };
  return h("tr", {},
    h("td", {}, textInput(row, "name", "Group name")),
    h("td", {}, choice(row, "provider", "Provider", Object.entries(PROVIDERS), providerChanged)),
    h("td", { "data-model-name": true }, textInput(row, "model", "Model", () => renameModels(source))),
    h("td", {}, numberInput(row, "count", "Number of agents", 1, 100)),
    h("td", {}, choice(row, "effort", "Effort", [["", "default"], ...EFFORTS.map((e) => [e, e])])),
    h("td", {}, modelChoice(source, row, "subAgentModel", "Sub-agent model", "shared")),
    h("td", {}, fallbacks),
    h("td", {}, h("button", { type: "button", class: "danger", disabled: source.pool.length === 1, "aria-label": `Delete group ${row.name}`, onclick: () => removeRow(source, row) }, "Delete")));
}

function renderForm(source) {
  const { orchestrator, subAgents, queue, limits } = source;
  const columns = ["Group", "Provider", "Model", "Agents", "Effort", "Sub-agent model", "Fallback", ""];
  form.replaceChildren(h("fieldset", { disabled: viewing !== null },
    h("div", { class: "table" }, h("table", { class: "pool-edit" },
      h("thead", {}, h("tr", {}, columns.map((c) => h("th", { scope: "col" }, c)))),
      h("tbody", {}, source.pool.map((row) => poolRow(source, row))))),
    viewing === null && h("div", {}, h("button", { type: "button", onclick: () => addRow(source) }, "Add group")),
    h("div", { class: "fields" },
      field("Orchestrator model", modelChoice(source, orchestrator, "model", "Orchestrator model", "not selected")),
      field("Orchestrator role", choice(orchestrator, "role", "Orchestrator role", [...new Set([orchestrator.role, ...roles])].map((r) => [r, r]))),
      field("Sub-agent model", modelChoice(source, subAgents, "defaultModel", "Default sub-agent model", "not selected")),
      field("Sub-agents at once", numberInput(orchestrator, "maxSubAgents", "Sub-agents at once")),
      field("Sub-agent groups", numberInput(orchestrator, "maxSpawnRounds", "Sub-agent groups per task")),
      field("Turns per task", numberInput(limits, "maxTurns", "Turns per task")),
      field("Tokens per answer (API)", numberInput(limits, "maxTokens", "Tokens per answer")),
      field("Attempts", numberInput(queue, "maxAttempts", "Attempts")),
      field("Delay before retry, ms", numberInput(queue, "retryDelayMs", "Delay before retry", 0)),
      field("Queue polling, ms", numberInput(queue, "pollIntervalMs", "Queue polling")),
      field("Agent heartbeat, ms", numberInput(queue, "heartbeatMs", "Agent heartbeat")),
      field("Agent considered lost after, ms", numberInput(queue, "staleAfterMs", "Agent considered lost after")))));
}

async function loadHistory() {
  try {
    const versions = await api("/api/config/versions");
    history.replaceChildren(...versions.map((v) => h("button", { type: "button", class: "version", "aria-current": String(v.version === (viewing ?? baseVersion)), onclick: () => (v.version === baseVersion ? showDraft() : showVersion(v.version)) },
      h("strong", {}, `Version ${v.version}`),
      h("span", {}, dateTime(v.createdAt)), h("span", {}, `sessions: ${v.runs}`))));
  } catch {
    history.replaceChildren(h("p", { class: "error-text" }, "Could not load the history."));
  }
}

function renderActions(...buttons) {
  actions.replaceChildren(...buttons, h("button", { type: "button", onclick: () => dialog.close() }, "Close"));
}

function showDraft() {
  viewing = null;
  heading.textContent = "Pool config";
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
    return setState(`Could not open version ${version}: ${err.message}`, "bad");
  }
  viewing = version;
  heading.textContent = `Version ${version}, read-only`;
  state.hidden = true;
  renderActions(
    h("button", { type: "button", onclick: showDraft }, "Back to current"),
    version !== baseVersion && h("button", { type: "button", class: "primary", onclick: () => restore(found.config) }, "Restore"));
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
    setState(`Could not load the config: ${err.message}`, "bad");
  }
}

function adopt(current) {
  clearTimeout(timer);
  dirty = false;
  draft = toDraft(current.config);
  baseVersion = current.version;
  roles = current.roles.map((r) => r.name);
  setState(`Changes are saved automatically. Current version ${baseVersion}.`);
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
