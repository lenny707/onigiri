import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

const OWN_KEYS = /^\s*(?:export\s+)?(?:PORT|DATABASE_URL)\s*=/;

export function readEnv(directory: string): NodeJS.Dict<string> {
  const path = join(directory, ".env");
  return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
}

export function writeEnv(mainRoot: string, directory: string, port: number, databaseUrl: string): void {
  const source = join(mainRoot, ".env");
  const inherited = existsSync(source) ? readFileSync(source, "utf8").split("\n").filter((line) => !OWN_KEYS.test(line)) : [];
  const own = [`PORT=${port}`, `DATABASE_URL=${databaseUrl}`];
  writeFileSync(join(directory, ".env"), `${[...own, ...inherited].join("\n").trimEnd()}\n`, { mode: 0o600 });
}
