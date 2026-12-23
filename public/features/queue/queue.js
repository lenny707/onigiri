import { h, paint } from "../../shared/dom.js";
import { taskTable } from "../../shared/task-table.js";

export function renderQueue(target, tasks, { onOpenTask }) {
  const order = ["running", "queued", "waiting"];
  const sorted = order.flatMap((s) => tasks.filter((t) => t.status === s));
  paint(target, ["queue", sorted], () => [
    h("h2", {}, "Queue"),
    sorted.length ? taskTable(sorted, { tree: false, onOpen: onOpenTask }) : h("p", { class: "empty" }, "The queue is empty. Submit a task and the orchestrator will appear here."),
  ]);
}
