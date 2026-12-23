import { fileURLToPath } from "node:url";
import { checkBacklog } from "./policies/backlog.mjs";
import { checkChanges } from "./policies/changes.mjs";
import { checkComments } from "./policies/comments.mjs";
import { checkDocLinks } from "./policies/doc-links.mjs";
import { checkHarness } from "./policies/harness.mjs";
import { checkLanguage } from "./policies/language.mjs";
import { checkModules } from "./policies/modules.mjs";
import { checkTests } from "./policies/tests.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
const errors = (await Promise.all([checkComments, checkLanguage, checkDocLinks, checkModules, checkBacklog, checkHarness, checkTests, checkChanges].map((check) => check(root)))).flat();

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Module boundaries, documentation, backlog, harness, tests, change notes, no-comments and English-only policies passed.");
}
