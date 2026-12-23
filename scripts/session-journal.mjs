import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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
const project = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const own = checkoutOf(project);
const current = checkoutOf(input.cwd || project);
const mainCheckout = own.main;
const checkout = current.main === mainCheckout ? current.root : own.root;
const directory = join(checkout, ".claude", "sessions");
const sharedDirectory = join(mainCheckout, ".claude", "sessions");

function checkoutOf(path) {
  try {
    const args = ["-C", path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"];
    const [root, gitDirectory] = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    return { root, main: dirname(gitDirectory) };
  } catch {
    return { root: path, main: path };
  }
}

const localTime = (time) => new Date(time).toLocaleString("sv").slice(0, 16);

function template() {
  return `---
session: ${sessionId}
topic:
type: []
tags: []
---

${SECTIONS.map((title) => `## ${title}\n`).join("\n")}`;
}

function journalIn(path) {
  mkdirSync(path, { recursive: true });
  const name = readdirSync(path).find((file) => file.endsWith(`-${shortId}.md`));
  return name && join(path, name);
}

function copyJournal(source, target) {
  const previous = journalIn(target);
  const path = join(target, basename(source));
  copyFileSync(source, path);
  const { atime, mtime } = statSync(source);
  utimesSync(path, atime, mtime);
  if (previous && previous !== path) rmSync(previous);
  return path;
}

function findJournal() {
  const local = journalIn(directory);
  const shared = journalIn(sharedDirectory);
  if (!shared || (local && statSync(local).mtimeMs >= statSync(shared).mtimeMs)) return local;
  return shared === local ? local : copyJournal(shared, directory);
}

function share(path) {
  if (directory !== sharedDirectory) copyJournal(path, sharedDirectory);
}

function howToCreate() {
  const path = join(directory, `${localTime(Date.now()).slice(0, 10)}-<topic>-${shortId}.md`);
  return `${path}, where <topic> is the topic of the session. The hook adds title, created and updated itself. Template:\n${template()}`;
}

function parse(text) {
  const [, head = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  const field = (name) => new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
  const list = (name) => field(name).replaceAll(/[[\]"']/g, "").split(",").map((item) => item.trim()).filter(Boolean);
  const sections = new Map(body.split(/^## /m).slice(1).map((part) => {
    const [title = "", ...lines] = part.split("\n");
    return [title.trim(), lines.join("\n").trim()];
  }));
  return { head, body, field, topic: field("topic"), types: list("type"), tags: new Set(list("tags")), sections };
}

function problemsOf(text) {
  const { topic, types, tags, sections } = parse(text);
  const words = text.split(/\s+/).filter(Boolean).length;
  const empty = SECTIONS.filter((title) => !sections.get(title));
  return [
    words > MAX_WORDS && `${words} words, but at most ${MAX_WORDS} are allowed: shorten it`,
    (!TOPIC.test(topic) || topic.length > MAX_TOPIC_LENGTH) && "topic: English words joined by hyphens are required",
    (types.length === 0 || types.some((type) => !TYPES.includes(type))) && `type: choose from ${TYPES.join(", ")}`,
    (tags.size < MIN_TAGS || tags.size > MAX_TAGS) && `tags: about ten are needed, now ${tags.size}`,
    empty.length > 0 && `empty sections: ${empty.join(", ")}`,
  ].filter(Boolean);
}

function readHistory() {
  const history = { title: "", startedAt: 0, workedAt: 0 };
  if (!input.transcript_path || !existsSync(input.transcript_path)) return history;
  for (const line of readFileSync(input.transcript_path, "utf8").split("\n")) {
    if (history.startedAt && !line.includes('"tool_use"') && !line.includes('"custom-title"')) continue;
    try {
      const entry = JSON.parse(line);
      const time = Date.parse(entry.timestamp) || 0;
      history.startedAt ||= time;
      if (entry.type === "custom-title") history.title = entry.customTitle;
      if (entry.type === "assistant" && entry.message.content.some(isWork)) history.workedAt = Math.max(history.workedAt, time);
    } catch {
      continue;
    }
  }
  return history;
}

function isWork(block) {
  return block.type === "tool_use" && !JSON.stringify(block.input).includes(shortId) && !/turn__|mark_chapter/.test(block.name);
}

function refreshMetadata(path, { title, startedAt }) {
  const text = readFileSync(path, "utf8");
  const { head, body, field } = parse(text);
  if (!head) return text;
  const { atime, mtime, birthtime } = statSync(path);
  const metadata = [
    `session: ${sessionId}`,
    `title: ${title ? JSON.stringify(title) : field("title")}`,
    `created: ${startedAt ? localTime(startedAt) : field("created") || localTime(birthtime)}`,
    `updated: ${localTime(mtime)}`,
  ];
  const rest = head.split("\n").filter((line) => !/^(session|title|created|updated|date):/.test(line));
  const refreshed = `---\n${[...metadata, ...rest].join("\n")}\n---\n${body}`;
  if (refreshed !== text) {
    writeFileSync(path, refreshed);
    utimesSync(path, atime, mtime);
  }
  return refreshed;
}

function start() {
  const path = findJournal();
  console.log(
    [
      CHAIN,
      "Before the last message of every turn that involved work, create or update the whole journal of this session, in English:",
      `topic (a short name of the session: English words joined by hyphens, part of the file name), type (${TYPES.join(", ")}), about ten tags, sections ${SECTIONS.join(", ")}.`,
      "'What to improve' covers both the code and the work of the agent itself: scripts, tests, automation, tools, token usage.",
      `Up to ${MAX_WORDS} words, no secrets or personal data. Look for experience of past sessions by tags: grep -il "<tag>" "${sharedDirectory}"/*.md`,
      path ? `Journal of this session: ${path}` : `The journal does not exist yet. A session without work needs none. Create it as ${howToCreate()}`,
    ].join("\n"),
  );
}

function stop() {
  const path = findJournal();
  const history = readHistory();
  if (!path && !history.workedAt) return;
  const text = path ? refreshMetadata(path, history) : "";
  if (path) share(path);
  const problems = path ? problemsOf(text) : ["it does not exist yet"];
  if (path && history.workedAt > statSync(path).mtimeMs) problems.unshift("work was done after the last update that the journal does not cover");
  if (problems.length > 0) {
    const message = `Update the session journal ${path ?? howToCreate()}\n- ${problems.join("\n- ")}`;
    if (input.stop_hook_active) console.log(JSON.stringify({ systemMessage: message }));
    else {
      console.error(`${message}\nAfter that, do not repeat the final message, one line is enough.`);
      process.exitCode = 2;
    }
    return;
  }
  const { field, topic } = parse(text);
  const target = join(directory, `${field("created").slice(0, 10)}-${topic}-${shortId}.md`);
  if (target === path) return;
  renameSync(path, target);
  share(target);
}

if (process.argv[2] === "start") start();
else stop();
