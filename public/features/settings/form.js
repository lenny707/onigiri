import { h } from "../../shared/dom.js";
import { PROVIDERS } from "../../shared/format.js";
import { TIMINGS, findProblems, read, write } from "./draft.js";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function createForm({ onEdit }) {
  const form = h("form", { class: "settings-form" });
  form.addEventListener("submit", (e) => e.preventDefault());

  let draft;
  let models = {};
  let fields = new Map();
  let modelSelects = [];
  let checked = new Set();
  let timings;

  function field(path, label, control) {
    const error = h("span", { class: "error-text", id: `error-${path}`, hidden: true });
    control.setAttribute("aria-label", label);
    control.setAttribute("aria-describedby", error.id);
    control.addEventListener("blur", () => {
      checked.add(path);
      if (path === "queue.heartbeatMs") checked.add("queue.staleAfterMs");
      showProblems();
    });
    fields.set(path, { control, error });
    return h("label", { class: "field" }, h("span", {}, label), control, error);
  }

  function showProblems() {
    const problems = findProblems(draft);
    for (const [path, { control, error }] of fields) {
      const problem = checked.has(path) ? problems[path] : undefined;
      error.textContent = problem ?? "";
      error.hidden = !problem;
      control.setAttribute("aria-invalid", String(Boolean(problem)));
    }
    return problems;
  }

  function number(path, label) {
    const input = h("input", { type: "number", step: 1, value: read(draft, path) });
    input.addEventListener("input", () => {
      write(draft, path, input.value === "" ? null : Number(input.value));
      onEdit();
    });
    return field(path, label, input);
  }

  function choice(path, label, options, onChange = () => {}) {
    const select = h("select");
    fill(select, options, read(draft, path));
    select.addEventListener("change", () => {
      write(draft, path, select.value || undefined);
      onChange();
      onEdit();
    });
    return field(path, label, select);
  }

  function fill(select, options, value) {
    select.replaceChildren(...options.map(([option, text]) => h("option", { value: option, selected: option === (value ?? "") }, text)));
  }

  function modelOptions({ provider, model }) {
    const known = models[provider] ?? [];
    const listed = !model || known.includes(model) ? known : [model, ...known];
    return [...(model ? [] : [["", "choose a model"]]), ...listed.map((m) => [m, m])];
  }

  function modelFields(section) {
    const settings = draft[section];
    const model = choice(`${section}.model`, "Model", modelOptions(settings));
    const refresh = () => fill(model.querySelector("select"), modelOptions(settings), settings.model);
    modelSelects.push(refresh);
    return [
      choice(`${section}.provider`, "Provider", Object.entries(PROVIDERS), () => {
        settings.model = models[settings.provider]?.[0];
        refresh();
        showProblems();
      }),
      model,
      choice(`${section}.effort`, "Effort", [["", "model default"], ...EFFORTS.map((e) => [e, e])]),
    ];
  }

  const category = (title, hint, ...content) =>
    h("section", { class: "category", role: "group", "aria-label": title }, h("h3", {}, title), h("p", { class: "hint" }, hint), h("div", { class: "fields" }, content));

  function render(source, { roles, readOnly }) {
    draft = source;
    fields = new Map();
    modelSelects = [];
    checked = new Set();
    timings = h("details", { class: "category" }, h("summary", {}, "Timings"),
      h("p", { class: "hint" }, "All values are in milliseconds. The defaults suit most cases."),
      h("div", { class: "fields" },
        number("queue.retryDelayMs", "Delay before retry"),
        number("queue.pollIntervalMs", "Queue polling"),
        number("queue.heartbeatMs", "Agent heartbeat"),
        number("queue.staleAfterMs", "Agent considered lost after")));
    form.replaceChildren(h("fieldset", { disabled: readOnly },
      category("Orchestrator", "Splits the task between sub-agents, waits for all of them and writes the final answer.",
        ...modelFields("orchestrator"),
        choice("orchestrator.role", "Role", [...new Set([draft.orchestrator.role, ...roles])].map((r) => [r, r])),
        number("orchestrator.maxSpawnRounds", "Times it can call sub-agents")),
      category("Sub-agents", "Each one does its part of the task and returns the result to the orchestrator.",
        ...modelFields("subAgents"),
        number("subAgents.maxParallel", "Sub-agents at once")),
      timings));
  }

  function validate() {
    for (const path of fields.keys()) checked.add(path);
    const [first] = Object.keys(showProblems());
    if (!first) return true;
    if (TIMINGS.includes(first)) timings.open = true;
    fields.get(first).control.focus();
    return false;
  }

  function setModels(next) {
    models = next;
    for (const refresh of modelSelects) refresh();
  }

  return { element: form, render, validate, setModels };
}
