import { elapsed } from "./clock.js";
import { h } from "./dom.js";
import { status } from "./status.js";

export function taskTable(tasks, { tree, onOpen }) {
  const head = ["Task", "Role", "Model", "Status", "Agent", ...(tree ? ["Tokens"] : [])];
  return h("div", { class: "table", "data-scroll": "table" }, h("table", {},
    h("thead", {}, h("tr", {}, head.map((t) => h("th", { scope: "col", class: t === "Tokens" ? "num" : null }, t)), h("th", { scope: "col", class: "num" }, "Time"))),
    h("tbody", {}, tasks.map((t) => h("tr", { class: tree && t.parentId ? "child" : null },
      h("td", {}, h("button", { class: "link", "data-key": `task-${t.id}`, onclick: () => onOpen(t.id) }, t.title)),
      h("td", {}, t.role),
      h("td", { class: "mono" }, t.model),
      h("td", {}, status(t.status)),
      h("td", { class: "mono" }, t.agentId ?? "—"),
      tree && h("td", { class: "num" }, (t.inputTokens + t.outputTokens).toLocaleString("en")),
      h("td", { class: "num" }, elapsed(t)))))));
}
