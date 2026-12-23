# HTTP API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/runs` | Create a run with `{ "prompt": "…" }` |
| `GET` | `/api/runs?q=&limit=` | List run history, newest first; `q` searches prompts |
| `GET` | `/api/runs/:id` | Read a run, output, and tasks |
| `POST` | `/api/runs/:id/cancel` | Cancel a run |
| `GET` | `/api/tasks/:id` | Read a task, result, and session |
| `GET` | `/api/config` | Read the current config version and roles |
| `PUT` | `/api/config` | Save `{ "baseVersion": 3, "config": {…} }` as a new version; `409` if version 3 is no longer current |
| `GET` | `/api/models` | List models of each provider |
| `GET` | `/api/config/versions?limit=` | List versions, newest first |
| `GET` | `/api/config/versions/:version` | Read one version |
| `GET` | `/api/state` | Read pool and queue |
| `GET` | `/api/logs?runId=&taskId=&limit=` | Read operation logs |
