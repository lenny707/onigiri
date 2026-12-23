export const PROVIDERS = { "claude-cli": "Claude", anthropic: "Claude API", "codex-cli": "ChatGPT", mock: "Mock" };

export const time = (value) => new Date(value).toLocaleTimeString("en");
export function dateTime(value) {
  const date = new Date(value);
  if (date.toDateString() === new Date().toDateString()) return time(value);
  return date.toLocaleString("en", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
