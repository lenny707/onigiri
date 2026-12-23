import { api, sendJson } from "../../shared/api.js";
import { $, h } from "../../shared/dom.js";
import { dateTime } from "../../shared/format.js";
import { isChanged, toDraft } from "./draft.js";
import { createForm } from "./form.js";

const dialog = $("settings");
const state = h("p", { class: "save-state", role: "status" });
const history = h("div", { class: "versions" });
const heading = h("h2", { id: "settings-title" }, "Pool config");
const actions = h("div", { class: "form-row" });
const form = createForm({ onEdit: showState });

let current;
let draft;
let baseVersion;
let viewing = null;
let saving = false;
let onSaved = () => {};

dialog.append(h("div", { class: "task-body" },
  h("div", { class: "section-head" }, heading, actions),
  state, form.element,
  h("section", {}, h("h3", {}, "Version history"), history)));

const changed = () => dialog.open && isChanged(draft, current.config);

function setState(text, kind = "", ...extra) {
  state.className = `save-state ${kind}`;
  state.replaceChildren(text, ...extra);
}

function showState() {
  setState(changed() ? "There are unsaved changes." : `Version ${baseVersion}. Running sessions continue on their own versions.`);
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

async function loadModels() {
  try {
    form.setModels(await api("/api/models"));
  } catch (err) {
    setState(`Could not load the model lists: ${err.message}`, "bad");
  }
}

const orchestratorRoles = () => current.roles.filter((r) => r.tools.includes("spawn_agents")).map((r) => r.name);

const action = (label, onclick, kind) => h("button", { type: "button", class: kind, onclick }, label);

function showDraft() {
  viewing = null;
  heading.textContent = "Pool config";
  state.hidden = false;
  actions.replaceChildren(action("Cancel", () => dialog.close()), action("Save", save, "primary"));
  form.render(draft, { roles: orchestratorRoles(), readOnly: false });
  showState();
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
  actions.replaceChildren(...[
    action("Back to current", showDraft),
    version !== baseVersion && action("Restore", () => restore(found.config), "primary"),
    action("Close", () => dialog.close()),
  ].filter(Boolean));
  form.render(toDraft(found.config), { roles: orchestratorRoles(), readOnly: true });
  void loadHistory();
}

function restore(config) {
  draft = toDraft(config);
  const version = viewing;
  showDraft();
  setState(`Settings of version ${version} are filled in. Press Save to apply them.`);
}

async function save() {
  if (saving) return;
  if (!form.validate()) return setState("Not saved: some fields need correction.", "bad");
  saving = true;
  setState("Saving…");
  try {
    await sendJson("PUT", "/api/config", { baseVersion, config: draft });
    dialog.close();
    onSaved();
  } catch (err) {
    if (err.status === 409) setState(`${err.message}. Your changes are not saved. `, "bad", action("Load the current version", loadCurrent));
    else setState(`Not saved. ${err.message}`, "bad");
  } finally {
    saving = false;
  }
}

async function loadCurrent() {
  try {
    current = await api("/api/config");
    reset();
    showDraft();
  } catch (err) {
    setState(`Could not load the config: ${err.message}`, "bad");
  }
}

function reset() {
  draft = toDraft(current.config);
  baseVersion = current.version;
}

export function syncSettings(next) {
  if (changed()) return;
  const updated = next.version !== baseVersion;
  current = next;
  reset();
  if (updated && dialog.open && viewing === null) showDraft();
}

export async function openSettings(version) {
  try {
    current = await api("/api/config");
  } catch {
    if (!current) return;
  }
  reset();
  dialog.showModal();
  showDraft();
  void loadModels();
  if (version) await showVersion(version);
}

export const whenSaved = (callback) => (onSaved = callback);

dialog.addEventListener("click", (e) => { if (e.target === dialog && !changed()) dialog.close(); });
addEventListener("beforeunload", (e) => { if (changed()) e.preventDefault(); });
