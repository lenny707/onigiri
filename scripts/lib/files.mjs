import { readdir } from "node:fs/promises";
import { extname, join } from "node:path";

const skippedDirectories = new Set(["node_modules", ".git", ".pgdata", "worktrees", "sessions", "coverage", "dist"]);

export async function filesUnder(directory, extensions) {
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
