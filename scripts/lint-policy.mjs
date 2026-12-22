import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
const sourceRoots = ["src", "test", "scripts", "public"];
const sourceExtensions = new Set([".ts", ".js", ".css", ".html"]);
const markdownExtensions = new Set([".md"]);
const textExtensions = new Set([".ts", ".js", ".mjs", ".css", ".html", ".md", ".json", ".sh", ".yml", ".yaml", ".example", ""]);
const skippedDirectories = new Set(["node_modules", ".git", ".pgdata", "worktrees", "sessions", "coverage", "dist"]);
const localFiles = new Set([".env", ".DS_Store", "settings.local.json"]);
const errors = [];

async function filesUnder(directory, extensions) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!skippedDirectories.has(entry.name)) found.push(...await filesUnder(path, extensions));
    }
    else if (extensions.has(extname(path))) found.push(path);
  }
  return found;
}

for (const directory of sourceRoots) {
  for (const path of await filesUnder(join(root, directory), sourceExtensions)) {
    const text = await readFile(path, "utf8");
    if (/\/\*|(?<!:)\/\/|<!--|-->/u.test(text)) errors.push(`${relative(root, path)}: comments are not allowed`);
  }
}

for (const path of await filesUnder(root, textExtensions)) {
  if (localFiles.has(basename(path))) continue;
  if (/\p{Script=Cyrillic}/u.test(await readFile(path, "utf8"))) errors.push(`${relative(root, path)}: text must be in English`);
}

const docsRoot = join(root, "docs");
const docs = await filesUnder(docsRoot, markdownExtensions);
const markdown = await filesUnder(root, markdownExtensions);
const inbound = new Map(docs.map((path) => [path, 0]));
for (const source of markdown) {
  const text = await readFile(source, "utf8");
  for (const [, target] of text.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/gu)) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(target)) continue;
    const resolved = join(dirname(source), target);
    if (resolved !== source && inbound.has(resolved)) inbound.set(resolved, inbound.get(resolved) + 1);
  }
}
for (const path of docs) {
  const relativePath = relative(docsRoot, path);
  if (relativePath.includes("/") && inbound.get(path) === 0) errors.push(`${relative(root, path)}: nested documentation must be linked from another document`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Documentation, no-comments and English-only policies passed.");
}
