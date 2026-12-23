import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const STOP_TIMEOUT_MS = 30_000;

function lsof(...args: string[]): string[] {
  try {
    return execFileSync("lsof", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
  } catch (err) {
    if ((err as { status?: number }).status === 1) return [];
    throw err;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function serverOn(port: number): { pid: number; directory: string } | null {
  const [pid] = lsof("-t", "-nP", `-iTCP@127.0.0.1:${port}`, "-sTCP:LISTEN");
  if (!pid) return null;
  const directory = lsof("-a", "-p", pid, "-d", "cwd", "-Fn").find((line) => line.startsWith("n"))?.slice(1) ?? "";
  return { pid: Number(pid), directory };
}

export function runsIn(directory: string, server: { directory: string }): boolean {
  return server.directory !== "" && realpathSync(directory) === server.directory;
}

export async function stopProcess(pid: number): Promise<void> {
  process.kill(pid, "SIGTERM");
  for (const deadline = Date.now() + STOP_TIMEOUT_MS; isAlive(pid); await sleep(100)) {
    if (Date.now() > deadline) throw new Error(`The server (process ${pid}) did not stop in ${STOP_TIMEOUT_MS / 1000} seconds`);
  }
}
