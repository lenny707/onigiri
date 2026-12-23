export const $ = (id) => document.getElementById(id);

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

const rendered = new Map();

export function paint(target, data, build) {
  const key = JSON.stringify(data);
  if (rendered.get(target) === key) return;
  rendered.set(target, key);
  const focus = target.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const scrolls = [target, ...target.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop]);
  target.replaceChildren(...[build()].flat());
  for (const [name, top] of scrolls) {
    const el = name ? target.querySelector(`[data-scroll="${name}"]`) : target;
    if (el) el.scrollTop = top;
  }
  if (focus) target.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}

export function clear(target) {
  target.replaceChildren();
  rendered.delete(target);
}
