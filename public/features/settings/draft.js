const DAY_MS = 86_400_000;

const RULES = {
  "orchestrator.maxSpawnRounds": { min: 1 },
  "subAgents.maxParallel": { min: 1, max: 100 },
  "limits.maxTurns": { min: 1 },
  "queue.maxAttempts": { min: 1 },
  "queue.retryDelayMs": { min: 0, max: DAY_MS },
  "queue.pollIntervalMs": { min: 1, max: DAY_MS },
  "queue.heartbeatMs": { min: 1, max: DAY_MS },
  "queue.staleAfterMs": { min: 1, max: DAY_MS },
};

export const TIMINGS = ["queue.retryDelayMs", "queue.pollIntervalMs", "queue.heartbeatMs", "queue.staleAfterMs"];

export const toDraft = (config) => structuredClone(config);

export const isChanged = (draft, config) => JSON.stringify(draft) !== JSON.stringify(config);

export function read(draft, path) {
  const [section, key] = path.split(".");
  return draft[section][key];
}

export function write(draft, path, value) {
  const [section, key] = path.split(".");
  draft[section][key] = value;
}

function numberProblem(value, { min, max = Infinity }) {
  if (Number.isSafeInteger(value) && value >= min && value <= max) return null;
  return max === Infinity ? `Enter a whole number, ${min} or more` : `Enter a whole number from ${min} to ${max}`;
}

export function findProblems(draft) {
  const problems = {};
  for (const [path, rule] of Object.entries(RULES)) {
    const problem = numberProblem(read(draft, path), rule);
    if (problem) problems[path] = problem;
  }
  for (const section of ["orchestrator", "subAgents"]) {
    if (!draft[section].model) problems[`${section}.model`] = "Choose a model";
  }
  const { heartbeatMs, staleAfterMs } = draft.queue;
  if (!problems["queue.heartbeatMs"] && !problems["queue.staleAfterMs"] && staleAfterMs < heartbeatMs * 3) {
    problems["queue.staleAfterMs"] = `Must be at least three heartbeats: ${heartbeatMs * 3}`;
  }
  return problems;
}
