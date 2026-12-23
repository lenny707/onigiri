import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { filesUnder } from "../lib/files.mjs";

const DOCUMENT = "docs/harness.md";
const SOURCES = [
  [".claude/rules", ".md", () => true],
  [".claude/skills", ".md", (path) => path.endsWith("/SKILL.md")],
  [".githooks", "", () => true],
  ["scripts/policies", ".mjs", () => true],
];

export async function checkHarness(root) {
  const text = await readFile(join(root, DOCUMENT), "utf8").catch(() => "");
  const errors = [];
  for (const [directory, extension, matches] of SOURCES) {
    const files = await filesUnder(join(root, directory), new Set([extension])).catch(() => []);
    for (const path of files.map((file) => relative(root, file)).filter(matches)) {
      if (!text.includes(`](../${path})`)) errors.push(`${path}: add it to ${DOCUMENT} under its type`);
    }
  }
  return errors;
}
