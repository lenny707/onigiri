import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const CONTAINER = "pipe-postgres";
const VOLUME = "pipe-pgdata";
const IMAGE = "docker.io/library/postgres:17-alpine";
const READY_TIMEOUT_MS = 60_000;
const port = Number(process.env.DB_PORT || 5433);

function podman(...args: string[]) {
  const { error, status, stdout, stderr } = spawnSync("podman", args, { encoding: "utf8" });
  if (error) throw new Error(`Podman could not be started (${error.message}). Install it from https://podman.io or run \`npm run db:local\`.`);
  return { ok: status === 0, stdout: stdout.trim(), stderr: stderr.trim() };
}

function podmanVisibly(...args: string[]) {
  if (spawnSync("podman", args, { stdio: "inherit" }).status !== 0) throw new Error(`Command failed: podman ${args.join(" ")}`);
}

function ensureEngine() {
  const info = podman("info");
  if (info.ok) return;
  if (!podman("machine", "list", "--quiet").stdout) {
    throw new Error(`Podman is not available: ${info.stderr}\nOn macOS and Windows create its virtual machine first: podman machine init`);
  }
  console.log("Podman machine is not running, starting it");
  podmanVisibly("machine", "start");
}

async function portTaken(): Promise<boolean> {
  const socket = connect({ host: "127.0.0.1", port });
  try {
    await once(socket, "connect");
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

async function ensureContainer() {
  if (podman("container", "inspect", "--format", "{{.State.Running}}", CONTAINER).stdout === "true") return;
  if (await portTaken()) {
    throw new Error(`Port ${port} is already in use, probably by \`npm run db:local\`. Use that database or stop it first.`);
  }
  podmanVisibly(
    "run", "--detach", "--replace", "--name", CONTAINER,
    "--env", "POSTGRES_USER=pipe", "--env", "POSTGRES_PASSWORD=pipe", "--env", "POSTGRES_DB=pipe",
    "--publish", `127.0.0.1:${port}:5432`,
    "--volume", `${VOLUME}:/var/lib/postgresql/data`,
    IMAGE,
  );
}

async function waitUntilReady() {
  for (const deadline = Date.now() + READY_TIMEOUT_MS; Date.now() < deadline; await sleep(300)) {
    if (podman("exec", CONTAINER, "pg_isready", "--host", "127.0.0.1", "--username", "pipe").ok) return;
    if (podman("container", "inspect", "--format", "{{.State.Running}}", CONTAINER).stdout !== "true") break;
  }
  throw new Error(`Postgres did not start, see details in: podman logs ${CONTAINER}`);
}

try {
  ensureEngine();
  await ensureContainer();
  await waitUntilReady();
  console.log(`Postgres is running in the Podman container ${CONTAINER}. To stop it: podman stop ${CONTAINER}`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
