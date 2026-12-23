import { CATEGORIES, LEDGER, PRIORITIES, STATUSES, readBacklog } from "../lib/backlog.mjs";

const PATH = new RegExp(`^backlog/(${CATEGORIES.join("|")})/[a-z\\d]+(-[a-z\\d]+)*\\.md$`, "u");

function problemsOf(task) {
  const required = ["Problem", "Idea", ...(task.status === "done" ? ["Result"] : [])];
  return [
    !PATH.test(task.path) && `move it to backlog/<${CATEGORIES.join("|")}>/<slug>.md`,
    !STATUSES.includes(task.status) && `status must be one of ${STATUSES.join(", ")}`,
    !PRIORITIES.includes(task.priority) && `priority must be one of ${PRIORITIES.join(", ")}`,
    !task.title && "a title is missing",
    ...required.filter((name) => !task.sections.includes(name)).map((name) => `section "${name}" is missing`),
  ].filter(Boolean).map((problem) => `${task.path}: ${problem}`);
}

export async function checkBacklog(root) {
  const { tasks, reviews } = await readBacklog(root);
  const errors = tasks.flatMap(problemsOf);
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  const byId = new Map(reviews.map((review) => [review.id, review]));
  if (byId.size < reviews.length) errors.push(`${LEDGER}: a session has more than one row`);
  for (const { id, updated, tasks: linked } of reviews) {
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/u.test(updated)) errors.push(`${LEDGER}: session ${id} needs the time printed by npm run backlog`);
    for (const path of linked) {
      if (!byPath.has(path)) errors.push(`${LEDGER}: session ${id} links to ${path}, which does not exist`);
      else if (!byPath.get(path).sessions.includes(id)) errors.push(`${path}: add a link to session ${id}, as in ${LEDGER}`);
    }
  }
  for (const { path, sessions } of tasks) {
    for (const id of sessions) {
      if (byId.has(id) && !byId.get(id).tasks.includes(path)) errors.push(`${LEDGER}: the row of session ${id} must link to ${path}`);
    }
  }
  return errors;
}
