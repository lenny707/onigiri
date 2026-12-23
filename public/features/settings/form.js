import { h } from "../../shared/dom.js";
import { PROVIDERS } from "../../shared/format.js";
import { addGroup, removeGroup } from "./draft.js";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function createForm({ onEdit }) {
  const form = h("form", { class: "settings-form" });
  form.addEventListener("submit", (e) => e.preventDefault());

  const field = (label, control) => h("label", { class: "field" }, h("span", {}, label), control);

  function numberInput(target, key, label, min = 1, max = null) {
    const input = h("input", { type: "number", min, max, step: 1, value: target[key], "aria-label": label });
    input.addEventListener("input", () => {
      target[key] = input.value === "" ? null : Number(input.value);
      onEdit();
    });
    return input;
  }

  function textInput(target, key, label, after = () => {}) {
    const input = h("input", { type: "text", value: target[key], "aria-label": label, spellcheck: "false", autocomplete: "off" });
    input.addEventListener("input", () => {
      target[key] = input.value.trim();
      after();
      onEdit();
    });
    return input;
  }

  function choice(target, key, label, options, after = () => {}) {
    const select = h("select", { "aria-label": label }, options.map(([value, text]) =>
      h("option", { value, selected: value === (target[key] ?? "") }, text)));
    select.addEventListener("change", () => {
      target[key] = select.value || undefined;
      after();
      onEdit();
    });
    return select;
  }

  function modelChoice(source, target, key, label, empty) {
    const select = h("select", { "aria-label": label, "data-models": true },
      h("option", { value: "", selected: !target[key] }, empty),
      source.pool.map((row, i) => h("option", { value: i, selected: target[key] === row }, row.model || "unnamed")));
    select.addEventListener("change", () => {
      target[key] = source.pool[select.value] ?? null;
      onEdit();
    });
    return select;
  }

  function renameModels(source) {
    for (const select of form.querySelectorAll("[data-models]")) {
      source.pool.forEach((row, i) => (select.options[i + 1].textContent = row.model || "unnamed"));
    }
  }

  function poolRow(source, row, change) {
    const fallbacks = h("input", { type: "checkbox", checked: row.fallbacks, disabled: row.provider !== "anthropic", "aria-label": "Fallback model" });
    fallbacks.addEventListener("change", () => {
      row.fallbacks = fallbacks.checked;
      onEdit();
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
      h("td", {}, h("button", { type: "button", class: "danger", disabled: source.pool.length === 1, "aria-label": `Delete group ${row.name}`, onclick: () => change(() => removeGroup(source, row)) }, "Delete")));
  }

  function render(source, { roles, readOnly }) {
    const change = (apply) => {
      apply();
      render(source, { roles, readOnly });
      onEdit();
    };
    const { orchestrator, subAgents, queue, limits } = source;
    const columns = ["Group", "Provider", "Model", "Agents", "Effort", "Sub-agent model", "Fallback", ""];
    form.replaceChildren(h("fieldset", { disabled: readOnly },
      h("div", { class: "table" }, h("table", { class: "pool-edit" },
        h("thead", {}, h("tr", {}, columns.map((c) => h("th", { scope: "col" }, c)))),
        h("tbody", {}, source.pool.map((row) => poolRow(source, row, change))))),
      !readOnly && h("div", {}, h("button", { type: "button", onclick: () => {
        change(() => addGroup(source));
        form.querySelector("tbody tr:last-child [data-model-name] input").focus();
      } }, "Add group")),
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

  return { element: form, render };
}
