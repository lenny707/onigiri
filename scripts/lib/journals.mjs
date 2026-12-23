import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { basename, join } from "node:path";

const JOURNAL = /-([\w-]{8})\.md$/;

export function journalIn(directory, shortId) {
  mkdirSync(directory, { recursive: true });
  const name = readdirSync(directory).find((file) => file.endsWith(`-${shortId}.md`));
  return name && join(directory, name);
}

export function copyJournal(source, target) {
  const shortId = JOURNAL.exec(basename(source))?.[1];
  const previous = journalIn(target, shortId);
  const path = join(target, basename(source));
  copyFileSync(source, path);
  const { atime, mtime } = statSync(source);
  utimesSync(path, atime, mtime);
  if (previous && previous !== path) rmSync(previous);
  return path;
}

export function copyNewerJournals(source, target) {
  if (!existsSync(source)) return [];
  return readdirSync(source).flatMap((name) => {
    const shortId = JOURNAL.exec(name)?.[1];
    if (!shortId) return [];
    const path = join(source, name);
    const shared = journalIn(target, shortId);
    if (shared && statSync(shared).mtimeMs >= statSync(path).mtimeMs) return [];
    return [copyJournal(path, target)];
  });
}
