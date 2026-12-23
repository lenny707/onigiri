import { $, clear, h, paint } from "../../shared/dom.js";
import { time } from "../../shared/format.js";

export function mountLogs({ onChange }) {
  $("problems").addEventListener("change", onChange);
}

export function resetLogs(visible) {
  $("logs-section").hidden = !visible;
  clear($("logs"));
}

export function renderLogs(runId, logs) {
  const visible = $("problems").checked ? logs.filter((l) => l.level !== "info") : logs;
  paint($("logs"), [runId, visible.map((l) => l.id)], () => visible.length === 0
    ? h("p", { class: "empty" }, "No entries.")
    : visible.map((l) => h("div", { class: `log ${l.level}` },
        h("time", { datetime: l.ts }, time(l.ts)), h("span", { class: "event" }, l.event),
        h("span", { class: "who" }, l.agentId ?? "—"), h("span", { class: "message" }, l.message))));
}
