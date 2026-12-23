import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { filesUnder } from "../lib/files.mjs";

const START = /^test(?:\.(\w+))?\(\s*(["'`])((?:\\.|(?!\2).)*)\2/u;
const DATABASE = /^import\b[^;"]*"(?:pg|typeorm|(?:\.\.?\/)+(?:support|harness)\.ts)"/mu;

function problemsOf(path, block, seen) {
  const [, modifier, , name] = START.exec(block) ?? [];
  if (name === undefined) return [`${path}: write the name of a test as a string right after test(`];
  const earlier = seen.get(name);
  seen.set(name, path);
  return [
    (modifier || /\{\s*(?:only|skip|todo):\s*true/u.test(block.split("\n")[0])) && "remove only, skip or todo: a test that never runs protects nothing. Fix the test, or delete it and explain why",
    !/\bassert|\b(?:until|finished)\(/u.test(block) && "checks nothing. Assert a result that users of the code can observe",
    earlier && `the same name is used in ${earlier}. If both check the same behavior, keep one`,
  ].filter(Boolean).map((problem) => `${path}: "${name}": ${problem}`);
}

export async function checkTests(root) {
  const errors = [];
  const seen = new Map();
  for (const file of (await filesUnder(join(root, "test"), new Set([".ts"]))).sort()) {
    if (!file.endsWith(".test.ts")) continue;
    const path = relative(root, file);
    const text = await readFile(file, "utf8");
    for (const block of text.split(/^(?=test[.(])/mu).slice(1)) errors.push(...problemsOf(path, block, seen));
    if (path.startsWith(join("test", "unit")) && DATABASE.test(text)) errors.push(`${path}: unit tests run without a database. Move the test that needs it to test/`);
  }
  const accepted = join(root, "test/slow-tests.json");
  if (existsSync(accepted)) {
    for (const name of Object.keys(JSON.parse(await readFile(accepted, "utf8")))) {
      if (!seen.has(name)) errors.push(`test/slow-tests.json: there is no test "${name}". Remove the entry`);
    }
  }
  return errors;
}
