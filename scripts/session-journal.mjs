import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_WORDS = 2000;
const MIN_TAGS = 8;
const MAX_TAGS = 12;
const MAX_TOPIC_LENGTH = 60;
const TYPES = ["feature", "fix", "refactor", "test", "docs", "tooling", "research"];
const SECTIONS = ["Task", "Solution", "Problems", "What to improve"];
const TOPIC = /^[a-z\d]+(-[a-z\d]+)*$/;
const CHAIN =
  "You are one in a line of agents developing this project: others came before you, and others will come after you. " +
  "If you had to figure out something basic (architecture, startup, tests), write down in 'What to improve' what was missing, so that the next agent does not spend time and tokens on it.";

const input = JSON.parse(readFileSync(0, "utf8"));
const sessionId = String(input.session_id ?? "").replaceAll(/[^\w-]/g, "");
if (!sessionId) process.exit(0);
const shortId = sessionId.slice(0, 8);
const directory = join(mainRoot(), ".claude", "sessions");

function mainRoot() {
  const project = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  try {
    const args = ["-C", project, "rev-parse", "--path-format=absolute", "--git-common-dir"];
    return dirname(execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    return project;
  }
}

function template(date) {
  return `---
session: ${sessionId}
date: ${date}
topic:
type: []
tags: []
---

${SECTIONS.map((title) => `## ${title}\n`).join("\n")}`;
}

function openJournal() {
  mkdirSync(directory, { recursive: true });
  const existing = readdirSync(directory).find((name) => name.endsWith(`-${shortId}.md`));
  if (existing) return { path: join(directory, existing), created: false };
  const date = new Date().toLocaleDateString("sv");
  const path = join(directory, `${date}-${shortId}.md`);
  writeFileSync(path, template(date));
  return { path, created: true };
}

function parse(text) {
  const [, head = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  const field = (name) => new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
  const list = (name) => field(name).replaceAll(/[[\]"']/g, "").split(",").map((item) => item.trim()).filter(Boolean);
  const sections = new Map(body.split(/^## /m).slice(1).map((part) => {
    const [title = "", ...lines] = part.split("\n");
    return [title.trim(), lines.join("\n").trim()];
  }));
  return { date: field("date"), topic: field("topic"), types: list("type"), tags: new Set(list("tags")), sections };
}

function problemsOf(text) {
  const { date, topic, types, tags, sections } = parse(text);
  const words = text.split(/\s+/).filter(Boolean).length;
  const empty = SECTIONS.filter((title) => !sections.get(title));
  return [
    words > MAX_WORDS && `${words} words, but at most ${MAX_WORDS} are allowed: shorten it`,
    !/^\d{4}-\d{2}-\d{2}$/.test(date) && "date: a YYYY-MM-DD date is required",
    (!TOPIC.test(topic) || topic.length > MAX_TOPIC_LENGTH) && "topic: English words joined by hyphens are required",
    (types.length === 0 || types.some((type) => !TYPES.includes(type))) && `type: choose from ${TYPES.join(", ")}`,
    (tags.size < MIN_TAGS || tags.size > MAX_TAGS) && `tags: about ten are needed, now ${tags.size}`,
    empty.length > 0 && `empty sections: ${empty.join(", ")}`,
  ].filter(Boolean);
}

function workSince(updatedAt) {
  if (!input.transcript_path || !existsSync(input.transcript_path)) return false;
  let worked = false;
  for (const line of readFileSync(input.transcript_path, "utf8").split("\n")) {
    if (!line.includes('"tool_use"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type !== "assistant" || Date.parse(entry.timestamp) <= updatedAt) continue;
      worked ||= entry.message.content.some((block) => block.type === "tool_use" && !JSON.stringify(block.input).includes(shortId) && !/turn__|mark_chapter/.test(block.name));
    } catch {
      continue;
    }
  }
  return worked;
}

function start() {
  const { path } = openJournal();
  console.log(
    [
      CHAIN,
      `Journal of this session: ${path}. Before the last message of every turn that involved work, update all of it, in English:`,
      `topic (English words joined by hyphens, becomes part of the file name), type (${TYPES.join(", ")}), about ten tags, sections ${SECTIONS.join(", ")}.`,
      "'What to improve' covers both the code and the work of the agent itself: scripts, tests, automation, tools, token usage.",
      `Up to ${MAX_WORDS} words, no secrets or personal data. Look for experience of past sessions by tags: grep -il "<tag>" "${directory}"/*.md`,
    ].join("\n"),
  );
}

function stop() {
  const { path, created } = openJournal();
  const text = readFileSync(path, "utf8");
  const worked = workSince(created ? 0 : statSync(path).mtimeMs);
  const untouched = !parse(text).topic;
  if (untouched && !worked && !workSince(0)) return;
  const problems = problemsOf(text);
  if (worked) problems.unshift("work was done after the last update that the journal does not cover");
  if (problems.length > 0) {
    const message = `Update the session journal ${path}:\n- ${problems.join("\n- ")}`;
    if (input.stop_hook_active) console.log(JSON.stringify({ systemMessage: message }));
    else {
      console.error(`${message}\nAfter that, do not repeat the final message, one line is enough.`);
      process.exitCode = 2;
    }
    return;
  }
  const { date, topic } = parse(text);
  const target = join(directory, `${date}-${topic}-${shortId}.md`);
  if (target !== path) renameSync(path, target);
}

if (process.argv[2] === "start") start();
else stop();
