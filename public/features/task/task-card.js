import { api } from "../../shared/api.js";
import { $, h } from "../../shared/dom.js";
import { status } from "../../shared/status.js";

function blockText(block) {
  if (block.type === "text") return block.text;
  if (block.type === "thinking" || block.type === "redacted_thinking") return "[model reasoning]";
  if (block.type === "tool_use" || block.type === "server_tool_use") return `→ ${block.name}\n${JSON.stringify(block.input, null, 2)}`;
  if (block.type === "tool_result") {
    let content = block.content;
    try { content = JSON.stringify(JSON.parse(content), null, 2); } catch {}
    return `← result${block.is_error ? " (error)" : ""}\n${content}`;
  }
  return `[${block.type}]`;
}

export function mountTaskCard() {
  $("task").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
}

export async function openTask(id) {
  const dialog = $("task");
  const task = await api(`/api/tasks/${id}`);
  const turns = task.session?.messages ?? [];
  dialog.replaceChildren(h("div", { class: "task-body" },
    h("div", { class: "section-head" }, h("h2", { id: "task-title" }, task.title), h("button", { onclick: () => dialog.close() }, "Close")),
    h("p", { class: "facts" }, status(task.status), h("span", {}, `role ${task.role}`), h("span", { class: "mono" }, task.model),
      task.agentId && h("span", { class: "mono" }, task.agentId),
      h("span", {}, `tokens: ${task.inputTokens.toLocaleString("en")} in, ${task.outputTokens.toLocaleString("en")} out`)),
    h("div", {}, h("h3", {}, "Assignment"), h("div", { class: "text" }, task.prompt)),
    task.result && h("div", {}, h("h3", {}, "Result"), h("div", { class: "text" }, task.result)),
    task.error && h("div", {}, h("h3", {}, task.status === "failed" ? "Error" : "Error from the previous attempt"), h("div", { class: "text failed" }, task.error)),
    turns.length > 0 && h("details", {}, h("summary", {}, `Saved session, messages: ${turns.length}`),
      turns.map((m) => h("div", { class: "turn" }, h("h3", {}, m.role === "assistant" ? "Model" : "Input"),
        h("div", { class: "text" }, typeof m.content === "string" ? m.content : m.content.map(blockText).join("\n\n")))))));
  if (!dialog.open) dialog.showModal();
}
