import { readFileSync } from "node:fs";
import { APPLICATION, versionOf } from "./lib/changes.mjs";

const version = versionOf(".", APPLICATION);
const sections = readFileSync("CHANGELOG.md", "utf8").split(/^## /mu).slice(1);
const section = sections.find((text) => text.split("\n", 1)[0]?.trim() === version);
if (section) {
  console.log(section.split("\n").slice(1).join("\n").trim());
} else {
  console.error(`CHANGELOG.md has no section ${version}`);
  process.exitCode = 1;
}
