import { h } from "./dom.js";

const STATUS = {
  queued: "queued", running: "running", waiting: "paused",
  completed: "done", failed: "failed", cancelled: "cancelled",
};

export const status = (value) => h("span", { class: `status s-${value}` }, STATUS[value]);
