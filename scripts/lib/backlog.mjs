import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { filesUnder } from "./files.mjs";

export const CATEGORIES = ["codebase", "environment", "harness", "workflow"];
export const STATUSES = ["in-progress", "todo", "done"];
export const PRIORITIES = ["high", "medium", "low"];
export const LEDGER = "backlog/sessions.md";

const LINK = /\]\(([^)#]+)\)/gu;
const SESSION = /\.claude\/sessions\/[^)\s]*-([\da-f]{8})\.md\)/gu;

const sessionsIn = (text) => [...new Set([...text.matchAll(SESSION)].map(([, id]) => id))];

function parseTask(path, text) {
  const [, head = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text) ?? [];
  const field = (name) => new RegExp(`^${name}:[ \\t]*(.*)$`, "mu").exec(head)?.[1]?.trim() ?? "";
  return {
    path,
    category: basename(dirname(path)),
    status: field("status"),
    priority: field("priority"),
    title: /^# (.+)$/mu.exec(body)?.[1] ?? "",
    sections: [...body.matchAll(/^## (.+)$/gmu)].map(([, name]) => name.trim()),
    sessions: sessionsIn(body),
  };
}

function parseLedger(text) {
  return text.split("\n").flatMap((line) => {
    const [session = "", updated = "", tasks = ""] = line.split("|").slice(1, -1).map((cell) => cell.trim());
    const [id] = sessionsIn(session);
    return id ? [{ id, updated, tasks: [...tasks.matchAll(LINK)].map(([, target]) => join("backlog", target)) }] : [];
  });
}

export async function readBacklog(root) {
  const paths = await filesUnder(join(root, "backlog"), new Set([".md"])).catch(() => []);
  const files = paths.map((path) => relative(root, path)).filter((path) => path !== LEDGER).sort();
  const tasks = await Promise.all(files.map(async (path) => parseTask(path, await readFile(join(root, path), "utf8"))));
  return { tasks, reviews: parseLedger(await readFile(join(root, LEDGER), "utf8").catch(() => "")) };
}
