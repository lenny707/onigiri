import { api } from "../../shared/api.js";
import { h, paint } from "../../shared/dom.js";
import { dateTime } from "../../shared/format.js";
import { status } from "../../shared/status.js";
import { taskTable } from "../../shared/task-table.js";

async function cancelRun(id, button, onCancelled) {
  button.disabled = true;
  await api(`/api/runs/${id}/cancel`, { method: "POST" }).catch(() => {});
  onCancelled();
}

export function renderRun(target, run, { onOpenTask, onOpenConfig, onCancelled }) {
  paint(target, ["run", run], () => [
    h("div", { class: "section-head" },
      h("h2", {}, "Session ", status(run.status)),
      h("div", { class: "form-row" },
        run.status === "running" && h("button", { class: "danger", "data-key": "cancel", onclick: (e) => cancelRun(run.id, e.currentTarget, onCancelled) }, "Cancel"))),
    h("p", { class: "facts" }, h("span", {}, `Started ${dateTime(run.createdAt)}`), run.finishedAt && h("span", {}, `Finished ${dateTime(run.finishedAt)}`),
      run.configVersion && h("button", { class: "link", "data-key": "config", onclick: () => onOpenConfig(run.configVersion) }, `Config version ${run.configVersion}`)),
    h("p", { class: "prompt", "data-scroll": "prompt" }, run.prompt),
    taskTable(run.tasks, { tree: true, onOpen: onOpenTask }),
    run.output && h("h3", {}, "Orchestrator conclusion"),
    run.output && h("div", { class: "text", "data-scroll": "output" }, run.output),
    run.error && h("div", { class: "text failed" }, run.error),
  ].filter(Boolean));
}
