import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { PRIORITIES, STATUSES, readBacklog } from "./lib/backlog.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const localTime = (time) => new Date(time).toLocaleString("sv").slice(0, 16);

const root = git("rev-parse", "--show-toplevel");
const worktrees = git("worktree", "list", "--porcelain").split("\n\n").map((block) => ({
  path: /^worktree (.+)$/mu.exec(block)?.[1] ?? "",
  branch: /^branch refs\/heads\/(.+)$/mu.exec(block)?.[1] ?? "detached",
}));

const { tasks, reviews } = await readBacklog(root);
const startedIn = new Map();
for (const { path, branch } of worktrees) {
  for (const task of (await readBacklog(path)).tasks) {
    if (task.status === "in-progress") startedIn.set(task.path, branch);
  }
}

const rows = tasks.map((task) => {
  const branch = task.status === "done" ? undefined : startedIn.get(task.path);
  return { ...task, status: branch ? "in-progress" : task.status, branch };
});
const rank = (task) => STATUSES.indexOf(task.status) * PRIORITIES.length + PRIORITIES.indexOf(task.priority);
rows.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));

console.log("| Status | Priority | Category | Task | Sessions |\n|---|---|---|---|---|");
for (const { status, branch, priority, category, title, path, sessions } of rows) {
  console.log(`| ${branch ? `${status} (${branch})` : status} | ${priority} | ${category} | [${title}](${path}) | ${sessions.length} |`);
}

const directory = join(worktrees[0].path, ".claude", "sessions");
const reviewed = new Map(reviews.map(({ id, updated }) => [id, updated]));
let journals = [];
try {
  journals = readdirSync(directory).filter((name) => /-[\da-f]{8}\.md$/u.test(name)).sort();
} catch {
  console.log(`\nNo session journals in ${directory}`);
}
const pending = journals.flatMap((name) => {
  const updated = localTime(statSync(join(directory, name)).mtimeMs);
  const seen = reviewed.get(name.slice(-11, -3));
  return seen && seen >= updated ? [] : [`- ${updated} ${seen ? `(changed since ${seen}) ` : ""}${join(directory, name)}`];
});
console.log(`\nSessions to review: ${pending.length}${pending.length ? `\n${pending.join("\n")}` : ""}`);
