import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DIRECTORY = ".changeset";
export const APPLICATION = "agent-pipe";
export const HARNESS = "harness";
export const PACKAGES = new Map([[APPLICATION, "."], [HARNESS, HARNESS]]);
export const LEVELS = ["major", "minor", "patch"];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function parseNote(path, source) {
  const [, head = "", text = ""] = /^---\n([\s\S]*?)\n?---\n([\s\S]*)$/u.exec(source) ?? [];
  const releases = head.split("\n").filter(Boolean).map((line) => {
    const [, name = "", level = ""] = /^["']?([^"':]+)["']?:\s*(\S+)$/u.exec(line.trim()) ?? [];
    return { name, level };
  });
  return { path, releases, text: text.trim() };
}

export function readNotes(root) {
  const directory = join(root, DIRECTORY);
  if (!existsSync(directory)) return [];
  const names = readdirSync(directory).filter((name) => name.endsWith(".md") && name !== "README.md");
  return names.map((name) => parseNote(`${DIRECTORY}/${name}`, readFileSync(join(directory, name), "utf8")));
}

export function prerelease(root) {
  const path = join(root, DIRECTORY, "pre.json");
  return existsSync(path) ? readJson(path) : null;
}

export function unreleasedNotes(root) {
  const released = new Set(prerelease(root)?.changesets.map((id) => `${DIRECTORY}/${id}.md`));
  return readNotes(root).filter(({ path }) => !released.has(path));
}

export const versionOf = (root, name) => readJson(join(root, PACKAGES.get(name), "package.json")).version;
