import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { filesUnder } from "../lib/files.mjs";

const DOCUMENT = "docs/architecture.md";
const sourceRoots = ["src", "public", "scripts"];
const extensions = new Set([".ts", ".js", ".mjs"]);
const FROM = /\b(?:import|export)\s+(type\s+)?[\w$*{},\s]+?\s+from\s+["'](\.[^"']+)["']/gu;
const DIRECT = /\bimport\s*\(?\s*["'](\.[^"']+)["']/gu;

const covers = (entry, path) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry);
const pathsIn = (cell) => [...cell.matchAll(/`([^`]+)`/gu)].map(([, path]) => path);

function parseModules(text) {
  return text.split("\n").flatMap((line) => {
    const cells = line.split("|").slice(1, -1);
    const [path] = pathsIn(cells[0] ?? "");
    if (cells.length !== 4 || !path) return [];
    return [{ path, imports: pathsIn(cells[2]), types: pathsIn(cells[3]) }];
  });
}

function importsOf(text) {
  return [
    ...[...text.matchAll(FROM)].map(([, type, target]) => ({ target, typeOnly: Boolean(type) })),
    ...[...text.matchAll(DIRECT)].map(([, target]) => ({ target, typeOnly: false })),
  ];
}

export async function checkModules(root) {
  const modules = parseModules(await readFile(join(root, DOCUMENT), "utf8").catch(() => ""));
  if (modules.length === 0) return [`${DOCUMENT}: the module tables are missing`];
  const moduleOf = (path) => modules.filter((m) => covers(m.path, path)).sort((a, b) => b.path.length - a.path.length)[0];
  const errors = [];
  const used = new Set();

  for (const directory of sourceRoots) {
    for (const file of await filesUnder(join(root, directory), extensions)) {
      const path = relative(root, file);
      const owner = moduleOf(path);
      if (!owner) {
        errors.push(`${path}: belongs to no module. Move it to a module from ${DOCUMENT}, or describe a new module there`);
        continue;
      }
      used.add(owner);
      for (const { target, typeOnly } of importsOf(await readFile(file, "utf8"))) {
        const imported = relative(root, join(dirname(file), target));
        if (moduleOf(imported) === owner) continue;
        const allowed = typeOnly ? [...owner.imports, ...owner.types] : owner.imports;
        if (allowed.some((entry) => covers(entry, imported))) continue;
        const hint = owner.types.some((entry) => covers(entry, imported)) ? "only import type is allowed" : `not allowed by ${DOCUMENT}`;
        errors.push(`${path}: ${owner.path} must not import ${imported}, ${hint}`);
      }
    }
  }
  for (const module of modules) if (!used.has(module)) errors.push(`${DOCUMENT}: module ${module.path} has no files`);
  return errors;
}
