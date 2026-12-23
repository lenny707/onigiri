import { readFile } from "node:fs/promises";
import { basename, relative } from "node:path";
import { filesUnder } from "../lib/files.mjs";

const extensions = new Set([".ts", ".js", ".mjs", ".css", ".html", ".md", ".json", ".sh", ".yml", ".yaml", ".example", ""]);
const localFiles = new Set([".env", ".DS_Store", "settings.local.json"]);

export async function checkLanguage(root) {
  const errors = [];
  for (const path of await filesUnder(root, extensions)) {
    if (localFiles.has(basename(path))) continue;
    if (/\p{Script=Cyrillic}/u.test(await readFile(path, "utf8"))) errors.push(`${relative(root, path)}: text must be in English`);
  }
  return errors;
}
