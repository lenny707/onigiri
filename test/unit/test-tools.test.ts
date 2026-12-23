import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const load = (path: string) => import(new URL(`../../scripts/${path}`, import.meta.url).href);
const { checkTests } = await load("policies/tests.mjs");
const { default: report } = await load("test-reporter.mjs");
const { GITHUB_ACTIONS } = process.env;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "pipe-tests-")); });
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (GITHUB_ACTIONS === undefined) delete process.env.GITHUB_ACTIONS;
  else process.env.GITHUB_ACTIONS = GITHUB_ACTIONS;
});

function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

test("the policy linter accepts real tests and explains what is wrong with empty, disabled, repeated and misplaced ones", async () => {
  const good = 'import pg from "pg";\ntest("a", () => {\n  assert.equal(1, 1);\n});\ntest("b", { skip: existsSync("x") }, async () => {\n  await until(() => ready, "x");\n});\n';
  write("test/good.test.ts", good);
  write("test/slow-tests.json", '{ "a": "reason" }');
  assert.deepEqual(await checkTests(root), []);

  write("test/slow-tests.json", '{ "gone": "reason" }');
  write("test/unit/bad.test.ts", [
    'import { openPostgres } from "../support.ts";',
    'test("a", () => {\n  assert.ok(true);\n});',
    'test("empty", () => {\n  run();\n});',
    'test.only("focused", () => {\n  assert.ok(true);\n});',
    'test("disabled", { skip: true }, () => {\n  assert.ok(true);\n});',
    "test(name, () => {\n  assert.ok(true);\n});",
  ].join("\n"));
  const errors = await checkTests(root);
  for (const [i, expected] of [
    /bad\.test\.ts: "a": the same name is used in test\/good\.test\.ts/,
    /"empty": checks nothing/,
    /"focused": remove only/,
    /"disabled": remove only, skip/,
    /write the name of a test as a string/,
    /unit tests run without a database/,
    /slow-tests\.json: there is no test "gone"/,
  ].entries()) assert.match(errors[i]!, expected);
  assert.equal(errors.length, 7);
});

const finished = (file: string, name: string, ms: number, patch: object = {}) =>
  ({ type: "test:pass", data: { file: resolve(file), line: 7, name, nesting: 0, details: { duration_ms: ms }, ...patch } });
async function print(...events: object[]) {
  let text = "";
  for await (const part of report((async function* () { yield* events; })())) text += part;
  return text;
}

test("the time report sums tests by level and names slow ones with their limit", async () => {
  delete process.env.GITHUB_ACTIONS;
  const text = await print(
    finished("test/unit/a.test.ts", "quick", 900),
    finished("test/unit/a.test.ts", "over the unit limit", 1100),
    finished("test/b.test.ts", "within the integration limit", 2900),
    finished("test/b.test.ts", "over the integration limit", 3100),
    finished("test/b.test.ts", "part of a test", 9000, { nesting: 1 }),
    finished("test/b.test.ts", "skipped", 9000, { skip: true }),
    { type: "test:diagnostic", data: { message: "ignored" } },
  );
  assert.match(text, /2\.0 s {2}unit: 2 tests/);
  assert.match(text, /6\.0 s {2}integration: 2 tests/);
  const slow = text.slice(text.indexOf("Slow tests")).split("\n").slice(1, 3).map((line) => line.trim());
  assert.deepEqual(slow, ["3.1 s  test/b.test.ts:7 over the integration limit", "1.1 s  test/unit/a.test.ts:7 over the unit limit"]);
  assert.match(text, /speed it up before merging/);
  assert.doesNotMatch(text, /::warning/);
  assert.doesNotMatch(await print(finished("test/unit/a.test.ts", "quick", 900)), /Slow tests|speed it up/);
});

test("a failed run prints no times, so the failure stays in the last lines that the Stop hook shows", async () => {
  const slow = finished("test/b.test.ts", "slow", 4000);
  assert.notEqual(await print(slow), "");
  assert.equal(await print(slow, { ...finished("test/b.test.ts", "part", 5, { nesting: 1 }), type: "test:fail" }), "");
});

test("in CI a slow test becomes a warning in the pull request unless its time is accepted", async () => {
  process.env.GITHUB_ACTIONS = "true";
  const text = await print(
    finished("test/b.test.ts", "100% slow", 4000),
    finished("test/invariants.test.ts", "random sequences of operations do not break queue invariants", 9000),
  );
  assert.deepEqual(text.split("\n").filter((line) => line.startsWith("::")), [
    '::warning file=test/b.test.ts,line=7,title=Slow test::"100%25 slow" took 4.0 s, the limit is 3 s',
  ]);
  assert.match(text, /9\.0 s .*\(accepted: 20 random sequences/);
});
