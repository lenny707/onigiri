import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectTimes, describeTimes } from "./lib/test-times.mjs";

export default async function* report(events) {
  const root = process.cwd();
  const accepted = JSON.parse(readFileSync(join(root, "test/slow-tests.json"), "utf8"));
  yield describeTimes(await collectTimes(events, root), accepted, { annotate: process.env.GITHUB_ACTIONS === "true" });
}
