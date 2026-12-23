import { relative, sep } from "node:path";

export const LEVELS = [
  { name: "unit", prefix: "test/unit/", limitMs: 1000 },
  { name: "integration", prefix: "test/", limitMs: 3000 },
];
const FILES_SHOWN = 10;

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`.padStart(8);
const sum = (tests) => tests.reduce((total, test) => total + test.ms, 0);
const escaped = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

export function describeTimes(tests, accepted, { annotate = false } = {}) {
  if (tests.length === 0) return "";
  const levels = LEVELS.map((level) => ({ ...level, tests: [] }));
  const files = new Map();
  for (const test of tests) {
    levels.find((level) => test.file.startsWith(level.prefix))?.tests.push(test);
    files.set(test.file, (files.get(test.file) ?? 0) + test.ms);
  }
  const slow = levels.flatMap(({ tests: own, limitMs }) => own.filter((test) => test.ms > limitMs).map((test) => ({ ...test, limitMs })))
    .sort((a, b) => b.ms - a.ms);
  const unexplained = slow.filter((test) => !accepted[test.name]);

  const lines = ["", "Test times (tests of other files run at the same time, so a busy machine inflates them)"];
  for (const { name, tests: own, limitMs } of levels) lines.push(`${seconds(sum(own))}  ${name}: ${own.length} tests, limit ${limitMs / 1000} s each`);
  lines.push("", "Longest files");
  for (const [file, ms] of [...files].sort((a, b) => b[1] - a[1]).slice(0, FILES_SHOWN)) lines.push(`${seconds(ms)}  ${file}`);
  if (slow.length) lines.push("", "Slow tests");
  for (const test of slow) lines.push(`${seconds(test.ms)}  ${test.file}:${test.line} ${test.name}${accepted[test.name] ? ` (accepted: ${accepted[test.name]})` : ""}`);
  if (unexplained.length) lines.push("", "If your change added or slowed down one of these tests, speed it up before merging: .claude/rules/tests.md");
  if (annotate) {
    for (const { file, line, name, ms, limitMs } of unexplained) {
      lines.push(`::warning file=${file},line=${line},title=Slow test::${escaped(`"${name}" took ${seconds(ms).trim()}, the limit is ${limitMs / 1000} s`)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function collectTimes(events, root) {
  const tests = [];
  let failed = false;
  for await (const { type, data } of events) {
    if (type === "test:fail") failed = true;
    if (type !== "test:pass" || data.nesting !== 0 || data.skip !== undefined || !data.file) continue;
    const file = relative(root, data.file).split(sep).join("/");
    if (file.startsWith("test/")) tests.push({ file, line: data.line, name: data.name, ms: data.details.duration_ms });
  }
  return failed ? [] : tests;
}
