import { sendJson } from "../../shared/api.js";
import { $, h } from "../../shared/dom.js";
import { PROVIDERS } from "../../shared/format.js";

async function submit(form, onCreated) {
  const button = form.querySelector("button");
  const error = $("form-error");
  button.disabled = true;
  error.hidden = true;
  try {
    const { runId } = await sendJson("POST", "/api/runs", { prompt: $("prompt").value, model: $("model").value || undefined });
    $("prompt").value = "";
    onCreated(runId);
  } catch (err) {
    error.textContent = `Could not start: ${err.message}`;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

export function mountNewRun({ onCreated }) {
  $("new-run").addEventListener("submit", (e) => {
    e.preventDefault();
    void submit(e.currentTarget, onCreated);
  });
}

export function showNewRun(visible) {
  $("new-run").hidden = !visible;
}

export const focusPrompt = () => $("prompt").focus();

export function syncModels(config, previous) {
  const chosen = previous && $("model").value !== previous.orchestrator.model ? $("model").value : null;
  const models = config.pool;
  const selected = models.some((m) => m.model === chosen) ? chosen : config.orchestrator.model;
  const providers = [...new Set(models.map((m) => m.provider))];
  $("model").replaceChildren(...providers.map((provider) => h("optgroup", { label: PROVIDERS[provider] ?? provider },
    models.filter((m) => m.provider === provider).map(({ model }) =>
      h("option", { value: model, selected: model === selected }, model)))));
}
