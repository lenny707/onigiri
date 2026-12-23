export function toDraft(config) {
  const pool = config.pool.map((entry) => ({ ...entry }));
  const row = (model) => pool.find((entry) => entry.model === model) ?? null;
  for (const entry of pool) entry.subAgentModel = row(entry.subAgentModel);
  return {
    pool,
    orchestrator: { ...config.orchestrator, model: row(config.orchestrator.model) },
    subAgents: { defaultModel: row(config.subAgents.defaultModel) },
    queue: { ...config.queue },
    limits: { ...config.limits },
  };
}

export function toConfig({ pool, orchestrator, subAgents, queue, limits }) {
  return {
    pool: pool.map(({ subAgentModel, effort, ...entry }) => ({
      ...entry,
      ...(effort && { effort }),
      ...(subAgentModel && { subAgentModel: subAgentModel.model }),
    })),
    orchestrator: { ...orchestrator, model: orchestrator.model?.model ?? "" },
    subAgents: { defaultModel: subAgents.defaultModel?.model ?? "" },
    queue,
    limits,
  };
}

export function removeGroup(draft, row) {
  draft.pool.splice(draft.pool.indexOf(row), 1);
  for (const other of draft.pool) if (other.subAgentModel === row) other.subAgentModel = null;
  if (draft.orchestrator.model === row) draft.orchestrator.model = null;
  if (draft.subAgents.defaultModel === row) draft.subAgents.defaultModel = null;
}

export function addGroup(draft) {
  const names = new Set(draft.pool.map((row) => row.name));
  let n = draft.pool.length + 1;
  while (names.has(`agent-${n}`)) n++;
  draft.pool.push({ name: `agent-${n}`, provider: draft.pool.at(-1)?.provider ?? "claude-cli", model: "", count: 1, effort: "medium", fallbacks: false, subAgentModel: null });
}
