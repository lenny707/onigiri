import { execFileSync } from "node:child_process";
import { APPLICATION, DIRECTORY, HARNESS, readNotes, unreleasedNotes } from "./lib/changes.mjs";

const APPLICATION_FILES = /^(src|public|roles)\//u;
const RELEASE_BRANCH = "harness/release-";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const root = git("rev-parse", "--show-toplevel");
const base = process.env.GITHUB_BASE_REF || "stage";
const head = process.env.GITHUB_HEAD_REF || git("branch", "--show-current");
const changed = (...options) => git("-C", root, "diff", "--name-only", ...options, `origin/${base}...HEAD`).split("\n").filter(Boolean);

function checkRelease() {
  if (head !== "stage") return `Only stage is merged into main, not ${head}. Change the base: gh pr edit --base stage`;
  const notes = unreleasedNotes(root);
  return notes.length > 0 && `stage has changes without a version: ${notes.map(({ path }) => path).join(", ")}. Prepare the version first, see the skill release`;
}

function checkFeature() {
  if (head.startsWith(RELEASE_BRANCH)) return false;
  const added = new Set(changed("--diff-filter=A"));
  const described = new Set(readNotes(root).filter(({ path }) => added.has(path)).flatMap(({ releases }) => releases.map(({ name }) => name)));
  const needed = changed().some((path) => APPLICATION_FILES.test(path)) ? APPLICATION : HARNESS;
  if (described.has(needed) || (needed === HARNESS && described.size > 0)) return false;
  return `Describe this change in a new committed file ${DIRECTORY}/<slug>.md for "${needed}", see .claude/rules/changes.md`;
}

const problem = base === "main" ? checkRelease() : checkFeature();
if (problem) {
  console.error(problem);
  process.exitCode = 1;
} else {
  console.log("The change notes are complete.");
}
