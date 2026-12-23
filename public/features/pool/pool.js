import { since } from "../../shared/clock.js";
import { $, h, paint } from "../../shared/dom.js";
import { PROVIDERS } from "../../shared/format.js";

export function renderCounts({ tasks, agents }) {
  const count = (s) => tasks.filter((t) => t.status === s).length;
  const items = [
    ["Agents busy", `${agents.filter((a) => a.taskId).length} of ${agents.length}`],
    ["Queued", count("queued")],
    ["Paused", count("waiting")],
  ];
  paint($("counts"), items, () => items.map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, String(value)))));
}

export function renderPool({ agents, tasks, configVersion }, { onOpenTask }) {
  paint($("pool"), [configVersion, agents.map((a) => [a.id, a.taskId, a.busySince]), tasks.map((t) => [t.id, t.title])], () => {
    if (agents.length === 0) return h("p", { class: "empty" }, "Agents have not started yet.");
    const groups = new Map();
    for (const agent of agents) {
      const key = `${agent.configVersion} ${agent.model}`;
      groups.set(key, [...(groups.get(key) ?? []), agent]);
    }
    return h("div", { class: "pool" }, [...groups.values()].map((slots) =>
      h("div", { class: "pool-group" }, h("p", {}, `${PROVIDERS[slots[0].provider] ?? slots[0].provider} · ${slots[0].model}${slots[0].configVersion === configVersion ? "" : ` · version ${slots[0].configVersion}`}`), h("div", { class: "slots" }, slots.map((agent) => {
        const task = tasks.find((t) => t.id === agent.taskId);
        if (!task) return h("div", { class: "slot" }, h("span", { class: "slot-head" }, agent.id), "idle");
        return h("button", { class: "slot busy", "data-key": `slot-${agent.id}`, onclick: () => onOpenTask(task.id) },
          h("span", { class: "slot-head" }, agent.id, agent.busySince && since(agent.busySince)),
          h("strong", {}, task.role),
          h("span", { class: "slot-title" }, task.title));
      })))));
  });
}
