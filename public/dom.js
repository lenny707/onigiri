export const $ = (id) => document.getElementById(id);

export const PROVIDERS = { "claude-cli": "Claude", anthropic: "Claude API", "codex-cli": "ChatGPT", mock: "Заглушка" };

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

export async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `Ошибка ${res.status}`), { status: res.status });
  return body;
}

export const time = (value) => new Date(value).toLocaleTimeString("ru");
export function dateTime(value) {
  const date = new Date(value);
  if (date.toDateString() === new Date().toDateString()) return time(value);
  return date.toLocaleString("ru", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
