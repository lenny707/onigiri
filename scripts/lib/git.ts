import { execFileSync } from "node:child_process";
import { dirname } from "node:path";

export function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

export function gitSucceeds(...args: string[]): boolean {
  try {
    execFileSync("git", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function mainCheckout(): string {
  return dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
}
