import { $, h, paint } from "../../shared/dom.js";
import { dateTime } from "../../shared/format.js";
import { status } from "../../shared/status.js";

const PAGE = 30;
const MAX = 1000;

let limit = PAGE;

const query = () => $("search").value.trim();

export const historyPath = () => `/api/runs?limit=${limit}&q=${encodeURIComponent(query())}`;

export function mountHistory({ onChange }) {
  $("search").addEventListener("input", () => {
    limit = PAGE;
    onChange();
  });
}

export function renderHistory({ runs, hasMore }, { selectedRun, onSelect, onChange }) {
  const searching = Boolean(query());
  paint($("runs"), [selectedRun, runs, hasMore, searching], () => {
    if (runs.length === 0) return h("p", { class: "empty" }, searching ? "Nothing found." : "No sessions yet.");
    const items = runs.map((r) => h("button", { class: "run", "data-key": `run-${r.id}`, "aria-current": String(r.id === selectedRun), onclick: () => onSelect(r.id) },
      h("span", { class: "run-title" }, r.prompt),
      h("span", { class: "run-meta" }, status(r.status), h("span", {}, dateTime(r.createdAt)))));
    if (!hasMore) return items;
    if (limit >= MAX) return [...items, h("p", { class: "empty" }, "Use search to find older sessions.")];
    const showMore = () => {
      limit = Math.min(limit + PAGE, MAX);
      onChange();
    };
    return [...items, h("button", { "data-key": "more", onclick: showMore }, "Show more")];
  });
}
