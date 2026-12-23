import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { filesUnder } from "../lib/files.mjs";

const extensions = new Set([".md"]);

export async function checkDocLinks(root) {
  const docsRoot = join(root, "docs");
  const docs = await filesUnder(docsRoot, extensions);
  const inbound = new Map(docs.map((path) => [path, 0]));
  for (const source of await filesUnder(root, extensions)) {
    const text = await readFile(source, "utf8");
    for (const [, target] of text.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/gu)) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(target)) continue;
      const resolved = join(dirname(source), target);
      if (resolved !== source && inbound.has(resolved)) inbound.set(resolved, inbound.get(resolved) + 1);
    }
  }
  return docs
    .filter((path) => relative(docsRoot, path).includes("/") && inbound.get(path) === 0)
    .map((path) => `${relative(root, path)}: nested documentation must be linked from another document`);
}
