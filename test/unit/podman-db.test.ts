import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../scripts/podman-db.ts", import.meta.url));

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "pipe-podman-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const flag = (name: string) => writeFileSync(join(root, name), "");
const calls = () => readFileSync(join(root, "calls"), "utf8");

function fakePodman() {
  writeFileSync(join(root, "podman"), `#!/bin/sh
cd "${root}" || exit 1
echo "$*" >> calls
case "$1 $2" in
  "info ") [ -e engine ] || { echo "cannot connect" >&2; exit 125; } ;;
  "machine list") [ ! -e machine ] || echo podman-machine-default ;;
  "machine start") [ ! -e broken-machine ] && : > engine ;;
  "container inspect") if [ -e running ]; then echo true; else exit 125; fi ;;
  "run --detach") [ -e crashing ] || : > running ;;
  "exec pipe-postgres") [ -e running ] && { [ -e warm ] || { : > warm; exit 2; }; } ;;
esac
`);
  chmodSync(join(root, "podman"), 0o755);
}

async function start(port: number) {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), script], {
    env: { ...process.env, PATH: `${root}:/usr/bin:/bin`, DB_PORT: String(port) },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += String(chunk); });
  const [status] = await once(child, "close");
  return { status, output };
}

async function listen() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, port: (server.address() as AddressInfo).port };
}

async function freePort() {
  const { server, port } = await listen();
  server.close();
  await once(server, "close");
  return port;
}

test("a stopped Podman machine is started, then the database keeps its data in a volume", async () => {
  fakePodman();
  flag("machine");
  const port = await freePort();
  const { status, output } = await start(port);
  assert.equal(status, 0, output);
  assert.match(calls(), /^machine start$/m);
  assert.match(calls(), new RegExp(`^run .*--publish 127\\.0\\.0\\.1:${port}:5432 --volume pipe-pgdata:/var/lib/postgresql/data`, "m"));
  assert.equal(calls().match(/^exec /gm)?.length, 2);
});

test("a running container is reused although its port is taken", async () => {
  fakePodman();
  for (const name of ["engine", "running", "warm"]) flag(name);
  const { server, port } = await listen();
  const { status, output } = await start(port);
  server.close();
  assert.equal(status, 0, output);
  assert.doesNotMatch(calls(), /^(run|machine) /m);
});

test("a port taken by another database is reported before a container is created", async () => {
  fakePodman();
  flag("engine");
  const { server, port } = await listen();
  const { status, output } = await start(port);
  server.close();
  assert.equal(status, 1);
  assert.match(output, /already in use/);
  assert.doesNotMatch(calls(), /^run /m);
});

test("failures of Podman and Postgres are explained", async () => {
  const port = await freePort();
  fakePodman();
  assert.match((await start(port)).output, /cannot connect[\s\S]*podman machine init/);
  flag("machine");
  flag("broken-machine");
  assert.match((await start(port)).output, /Command failed: podman machine start/);
  flag("engine");
  flag("crashing");
  const crashed = await start(port);
  assert.equal(crashed.status, 1);
  assert.match(crashed.output, /podman logs pipe-postgres/);
});

test("a missing Podman is reported with an alternative", { skip: existsSync("/usr/bin/podman") }, async () => {
  const { status, output } = await start(await freePort());
  assert.equal(status, 1);
  assert.match(output, /db:local/);
});
