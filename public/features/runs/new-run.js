import { sendJson } from "../../shared/api.js";
import { $ } from "../../shared/dom.js";

async function submit(form, onCreated) {
  const button = form.querySelector("button");
  const error = $("form-error");
  button.disabled = true;
  error.hidden = true;
  try {
    const { runId } = await sendJson("POST", "/api/runs", { prompt: $("prompt").value });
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
