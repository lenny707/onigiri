import { h } from "./dom.js";
import { duration } from "./format.js";

let skew = 0;

const passed = (from) => duration(Date.now() + skew - new Date(from));

export function syncClock(serverNow) {
  skew = new Date(serverNow) - Date.now();
}

export const since = (from) => h("span", { "data-since": from }, passed(from));

export function elapsed(task) {
  if (task.finishedAt) return duration(new Date(task.finishedAt) - new Date(task.startedAt ?? task.finishedAt));
  return since(task.status === "queued" ? task.queuedAt : (task.startedAt ?? task.queuedAt));
}

export function startClock() {
  setInterval(() => {
    for (const el of document.querySelectorAll("[data-since]")) {
      const text = passed(el.dataset.since);
      if (el.textContent !== text) el.textContent = text;
    }
  }, 1000);
}
