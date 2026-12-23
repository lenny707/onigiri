import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { filesUnder } from "../lib/files.mjs";

const sourceRoots = ["src", "test", "scripts", "public"];
const extensions = new Set([".ts", ".js", ".css", ".html"]);

export async function checkComments(root) {
  const errors = [];
  for (const directory of sourceRoots) {
    for (const path of await filesUnder(join(root, directory), extensions)) {
      const text = await readFile(path, "utf8");
      if (/\/\*|(?<!:)\/\/|<!--|-->/u.test(text)) errors.push(`${relative(root, path)}: comments are not allowed`);
    }
  }
  return errors;
}
