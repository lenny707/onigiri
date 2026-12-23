import { mountLogs, renderLogs, resetLogs } from "./features/logs/logs.js";
import { renderCounts, renderPool } from "./features/pool/pool.js";
import { renderQueue } from "./features/queue/queue.js";
import { historyPath, mountHistory, renderHistory } from "./features/runs/history.js";
import { focusPrompt, mountNewRun, showNewRun, syncModels } from "./features/runs/new-run.js";
import { renderRun } from "./features/runs/run-page.js";
import { openSettings, syncSettings, whenSaved } from "./features/settings/settings.js";
import { mountTaskCard, openTask } from "./features/task/task-card.js";
import { api } from "./shared/api.js";
import { startClock, syncClock } from "./shared/clock.js";
import { $ } from "./shared/dom.js";

const runFromAddress = () => location.hash.slice(1) || null;

let config;
let selectedRun = runFromAddress();
let refreshing = false;
let refreshAgain = false;

const setOffline = (offline) => ($("offline").hidden = !offline);
const onOpenTask = (id) => openTask(id).catch(() => setOffline(true));

function showView() {
  showNewRun(!selectedRun);
  resetLogs(Boolean(selectedRun));
}

function select(runId) {
  history.pushState(null, "", runId ? `#${runId}` : location.pathname);
  selectedRun = runId;
  showView();
  void refresh();
}

function render({ state, past, logs, run }) {
  renderHistory(past, { selectedRun, onSelect: select, onChange: refresh });
  if (logs) renderLogs(selectedRun, logs);
  if (run) renderRun($("work"), run, { onOpenTask, onOpenConfig: openSettings, onCancelled: refresh });
  else renderQueue($("work"), state.tasks, { onOpenTask });
}

async function refresh() {
  if (refreshing) return void (refreshAgain = true);
  refreshing = true;
  try {
    const runId = selectedRun;
    const [state, past, logs, run] = await Promise.all([
      api("/api/state"),
      api(historyPath()),
      runId && api(`/api/logs?limit=300&runId=${encodeURIComponent(runId)}`),
      runId && api(`/api/runs/${encodeURIComponent(runId)}`),
    ]);
    setOffline(false);
    if (config && state.configVersion > config.version) void loadConfig().catch(() => {});
    syncClock(state.now);
    renderCounts(state);
    renderPool(state, { onOpenTask });
    if (runId === selectedRun) render({ state, past, logs, run });
  } catch (err) {
    if (selectedRun && /not found|Invalid/i.test(err.message)) {
      selectedRun = null;
      showView();
      history.replaceState(null, "", location.pathname);
      refreshAgain = true;
    } else setOffline(true);
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      void refresh();
    }
  }
}

async function loadConfig() {
  const next = await api("/api/config");
  if (config && next.version < config.version) return;
  syncModels(next.config, config?.config);
  config = next;
  syncSettings(config);
  $("mock").hidden = !config.mock;
}

mountTaskCard();
mountLogs({ onChange: refresh });
mountHistory({ onChange: refresh });
mountNewRun({ onCreated: select });
whenSaved(() => void loadConfig().catch(() => {}));
$("edit-config").addEventListener("click", () => void openSettings());
$("new-session").addEventListener("click", () => {
  if (selectedRun) select(null);
  focusPrompt();
});
addEventListener("popstate", () => {
  selectedRun = runFromAddress();
  showView();
  void refresh();
});
showView();
startClock();

void (async function loop() {
  if (!config) await loadConfig().catch(() => {});
  if (!document.hidden) await refresh();
  setTimeout(loop, 1000);
})();
