import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_WORDS = 2000;
const MIN_TAGS = 8;
const MAX_TAGS = 12;
const MAX_TOPIC_LENGTH = 60;
const TYPES = ["feature", "fix", "refactor", "test", "docs", "tooling", "research"];
const SECTIONS = ["Задача", "Решение", "Проблемы", "Что улучшить"];
const TOPIC = /^[a-z\d]+(-[a-z\d]+)*$/;
const CHAIN =
  "Ты один из череды агентов, которые развивают этот проект: до тебя были другие, после тебя придут следующие. " +
  "Если пришлось разбираться в базовой вещи (архитектура, запуск, тесты), запиши в «Что улучшить», чего не хватило, чтобы следующий агент не тратил на это время и токены.";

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
    words > MAX_WORDS && `слов ${words}, а можно не больше ${MAX_WORDS}: сократите`,
    !/^\d{4}-\d{2}-\d{2}$/.test(date) && "date: нужна дата ГГГГ-ММ-ДД",
    (!TOPIC.test(topic) || topic.length > MAX_TOPIC_LENGTH) && "topic: нужна тема английскими словами через дефис",
    (types.length === 0 || types.some((type) => !TYPES.includes(type))) && `type: выберите из ${TYPES.join(", ")}`,
    (tags.size < MIN_TAGS || tags.size > MAX_TAGS) && `tags: нужно около десяти, сейчас ${tags.size}`,
    empty.length > 0 && `пустые разделы: ${empty.join(", ")}`,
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
      `Журнал этой сессии: ${path}. Перед последним сообщением каждого хода, в котором была работа, обнови его целиком:`,
      `topic (английские слова через дефис, попадёт в имя файла), type (${TYPES.join(", ")}), около десяти tags, разделы ${SECTIONS.join(", ")}.`,
      "«Что улучшить» — о коде и о работе самого агента: скрипты, тесты, автоматизация, инструменты, расход токенов.",
      `До ${MAX_WORDS} слов, без секретов и личных данных. Опыт прошлых сессий ищи по тегам: grep -il "<тег>" "${directory}"/*.md`,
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
  if (worked) problems.unshift("после последнего обновления была работа, которой в журнале нет");
  if (problems.length > 0) {
    const message = `Обновите журнал сессии ${path}:\n- ${problems.join("\n- ")}`;
    if (input.stop_hook_active) console.log(JSON.stringify({ systemMessage: message }));
    else {
      console.error(`${message}\nПосле этого не повторяйте итоговое сообщение, хватит одной строки.`);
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
