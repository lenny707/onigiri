import { api, sendJson } from "../../shared/api.js";
import { $, h } from "../../shared/dom.js";
import { dateTime } from "../../shared/format.js";
import { createAutosave } from "./autosave.js";
import { toConfig, toDraft } from "./draft.js";
import { createForm } from "./form.js";

const dialog = $("settings");
const state = h("p", { class: "save-state", role: "status" });
const history = h("div", { class: "versions" });
const heading = h("h2", { id: "settings-title" }, "Pool config");
const actions = h("div", { class: "form-row" });

let draft;
let baseVersion;
let roles = [];
let viewing = null;
let onSaved = () => {};

const autosave = createAutosave({
  async send() {
    const { version } = await sendJson("PUT", "/api/config", { baseVersion, config: toConfig(draft) });
    baseVersion = version;
  },
  onSaving: () => setState("Saving…"),
  onSaved({ upToDate }) {
    if (upToDate) setState(`Saved, version ${baseVersion}. Running sessions continue on their own versions.`, "ok");
    onSaved();
    if (dialog.open) void loadHistory();
  },
  onFailed(err, { willRetry }) {
    if (willRetry) return setState("Could not save, retrying…", "bad");
    if (err.status !== 409) return setState(`Not saved. ${err.message}`, "bad");
    setState(`${err.message}. Your changes are not saved. `, "bad", h("button", { type: "button", onclick: loadCurrent }, "Load the current version"));
  },
});
const form = createForm({ onEdit: edited });

dialog.append(h("div", { class: "task-body" },
  h("div", { class: "section-head" }, heading, actions),
  state, form.element,
  h("section", {}, h("h3", {}, "Version history"), history)));

function setState(text, kind = "", ...extra) {
  state.className = `save-state ${kind}`;
  state.replaceChildren(text, ...extra);
}

function edited() {
  setState("There are unsaved changes…");
  autosave.edited();
}

async function loadHistory() {
  try {
    const versions = await api("/api/config/versions");
    history.replaceChildren(...versions.map((v) => h("button", { type: "button", class: "version", "aria-current": String(v.version === (viewing ?? baseVersion)), onclick: () => (v.version === baseVersion ? showDraft() : showVersion(v.version)) },
      h("strong", {}, `Version ${v.version}`),
      h("span", {}, dateTime(v.createdAt)), h("span", {}, `sessions: ${v.runs}`))));
  } catch {
    history.replaceChildren(h("p", { class: "error-text" }, "Could not load the history."));
  }
}

function renderActions(...buttons) {
  actions.replaceChildren(...buttons.filter(Boolean), h("button", { type: "button", onclick: () => dialog.close() }, "Close"));
}

function showDraft() {
  viewing = null;
  heading.textContent = "Pool config";
  state.hidden = false;
  renderActions();
  form.render(draft, { roles, readOnly: false });
  void loadHistory();
}

async function showVersion(version) {
  let found;
  try {
    found = await api(`/api/config/versions/${version}`);
  } catch (err) {
    return setState(`Could not open version ${version}: ${err.message}`, "bad");
  }
  viewing = version;
  heading.textContent = `Version ${version}, read-only`;
  state.hidden = true;
  renderActions(
    h("button", { type: "button", onclick: showDraft }, "Back to current"),
    version !== baseVersion && h("button", { type: "button", class: "primary", onclick: () => restore(found.config) }, "Restore"));
  form.render(toDraft(found.config), { roles, readOnly: true });
  void loadHistory();
}

function restore(config) {
  draft = toDraft(config);
  showDraft();
  edited();
  void autosave.flush();
}

async function loadCurrent() {
  try {
    adopt(await api("/api/config"));
    showDraft();
  } catch (err) {
    setState(`Could not load the config: ${err.message}`, "bad");
  }
}

function adopt(current) {
  autosave.reset();
  draft = toDraft(current.config);
  baseVersion = current.version;
  roles = current.roles.map((r) => r.name);
  setState(`Changes are saved automatically. Current version ${baseVersion}.`);
}

export function syncSettings(current) {
  if (autosave.pending() || (baseVersion ?? 0) >= current.version) return;
  adopt(current);
  if (dialog.open && viewing === null) showDraft();
}

export async function openSettings(version) {
  if (!draft) return;
  showDraft();
  dialog.showModal();
  if (version) await showVersion(version);
}

export const whenSaved = (callback) => (onSaved = callback);

dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener("close", () => void autosave.flush());
addEventListener("beforeunload", (e) => {
  if (!autosave.pending()) return;
  void autosave.flush();
  e.preventDefault();
});
